"""Local inference only. No database or transfer credentials."""
from collections import Counter, deque
from time import perf_counter
from threading import Lock
import math
import os
import json
import re
import httpx
import joblib
import tracing
import shadow
import lineage
from fastapi import FastAPI
from pydantic import BaseModel, Field, PositiveInt
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.ensemble import IsolationForest
from typing import Annotated
from typing import Literal
import lab
import cohorts
from fastapi import HTTPException
from features import ROOT, features
from functools import lru_cache
from pipeline import active, directory
from risk_signals import signals
from spending import ARTIFACT, analyze
from reader import load_reader, lock

model_dir = directory(os.environ["BTS_ML_CANDIDATE"]) if os.getenv("BTS_ML_CANDIDATE") else active()
signal_path = model_dir / "signals.joblib"
if (model_dir / "lineage.json").exists():
    lineage.verify(model_dir)
reference = joblib.load(signal_path) if signal_path.exists() else None
version, risk, category = joblib.load(model_dir / "models.joblib")
metrics = json.loads((model_dir / "metrics.json").read_text())
if "isolation_f1" in metrics and reference is None:
    raise RuntimeError("Missing isolation model and reference")
if version != metrics["version"]:
    raise RuntimeError("Model and metrics versions disagree")
app = FastAPI(title="BTS insights")
tracing.configure(app)
challenger = shadow.load(version)
counts = Counter()
spending = joblib.load(ARTIFACT) if ARTIFACT.exists() else None
experiment = joblib.load(lab.ARTIFACT) if lab.ARTIFACT.exists() else None
activity_model = joblib.load(cohorts.ARTIFACT) if cohorts.ARTIFACT.exists() else None
reader = load_reader() if not os.getenv("BTS_OLLAMA_MODEL") else None

# The only knowledge passages available to generation.
docs = {
    "funding": ("how do I add funds top up deposit deposits money demo funding enabled disabled",
                "Demo deposits are disabled by default. When demo deposits are enabled, use Add funds on the dashboard. Funding is shown separately from incoming transfers."),
    "alerts": ("why unusual large transfer flagged anomaly alert risk check block payments",
               "The history alert compares outgoing amounts with earlier transfers. The optional transfer check uses a separate experimental model trained on simulated data. Neither the alert nor the transfer check blocks payments."),
    "flow": ("what counts as cash flow internal transfers between own accounts",
             "Cash flow includes completed INR transfers in India time. Transfers between your own accounts and funding are excluded."),
    "estimate": ("how is forecast prediction estimated calculated missing unavailable",
                 "With five active months, BTS can use a neural network trained on simulated data. The fallback averages outgoing transfers over the last four complete calendar months. A forecast is unavailable if any of those four months has no outgoing transfers."),
    "category": ("how does category suggestion work note automatic classification",
                 "Enter a transfer note and select Check amount and suggest category. A suggestion changes your category only when you choose to apply it."),
    "memory": ("remember topic assistant memory forget clear saved conversation",
               "Ask BTS can remember the last monthly topic when you opt in. Turn off Remember topic to delete the saved topic."),
    "related": ("similar payments semantic search related purchases",
                "Related payment search compares words and concepts in notes and categories. It checks up to 1,000 outgoing transfers from six months."),
    "privacy": ("what can assistant access send move money read only",
                "Ask BTS can show monthly totals and category breakdowns. The assistant cannot send money or change your accounts."),
}
tools = {
    "categories": r"categories|category|breakdown|where did .* go",
    "net": r"net",
    "forecast": r"predict|forecast|estimated?",
    "incoming": r"receive[d]?|incoming|inflow",
    "outgoing": r"spend|spent|spending|paid|sent|expenses|outgoing|outflow",
}
vectorizer = TfidfVectorizer(stop_words="english")
matrix = vectorizer.fit_transform(value[0] for value in docs.values())
tool_examples = {
    "budget": "budget remaining daily allowance left spend afford today limit overspending",
    "goals": "goal goals savings target targets progress reach saving close far",
    "trend": "expenses spending changing changed compare comparison trend trends time months",
}
tool_encoder = TfidfVectorizer()
tool_vectors = tool_encoder.fit_transform(tool_examples.values())


class Preview(BaseModel):
    note: str = Field(max_length=120)
    amount: PositiveInt | None = None
    history: list[PositiveInt] = Field(max_length=100)


class Question(BaseModel):
    question: str = Field(min_length=1, max_length=240)
    select_tool: bool = False


@lru_cache(maxsize=2048)
def score(model_version, median_ratio, third_ratio):
    return signals(risk, [median_ratio, third_ratio], reference)


preview_times = deque(maxlen=200)
preview_lock = Lock()
baseline_path = ROOT / "metrics.json"
baseline = json.loads(baseline_path.read_text()) if baseline_path.exists() else None


def inference_stats():
    with preview_lock:
        recent = sorted(preview_times)
    cache = score.cache_info()
    return {"hits": cache.hits, "misses": cache.misses, "entries": cache.currsize,
            "capacity": cache.maxsize, "samples": len(recent),
            "p95Ms": round(recent[math.ceil(len(recent) * .95) - 1], 2) if recent else None,
            "baseline": baseline, "shadow": challenger.snapshot() if challenger else None}


@app.get("/health")
def health():
    return {"version": version, "metrics": metrics, "counts": dict(counts), "inference": inference_stats(), "assistant": assistant_stats(), "qwen_loaded": reader is not None}


@app.post("/preview")
def preview(data: Preview):
    start = perf_counter()
    try:
        return predict(data)
    finally:
        with preview_lock:
            preview_times.append((perf_counter() - start) * 1000)


def predict(data):
    counts["previews"] += 1
    label = None
    if data.note.strip():
        probs = category.predict_proba([data.note])[0]
        label = str(category.classes_[probs.argmax()]) if max(probs) >= 0.45 else None
    details = {}
    flagged = None
    if data.amount and len(data.history) >= 20:
        values = features(data.history, data.amount)
        details = score(version, *values)
        flagged = details["anomalyScore"] > 0.5
        if challenger:
            challenger.compare(values, flagged)
        counts["scored"] += 1
        counts["flagged"] += int(flagged)
    return {**details, "category": label, "flagged": flagged, "version": version}


telemetry = Counter()
latencies = deque(maxlen=200)
telemetry_lock = Lock()


def assistant_stats():
    with telemetry_lock:
        recent = sorted(latencies)
        return {**telemetry, "samples": len(recent),
                "p95Ms": round(recent[math.ceil(len(recent) * .95) - 1], 1) if recent else None}


@app.post("/ask")
def ask(data: Question):
    start = perf_counter()
    usage = Counter()
    outcome = "errors"
    try:
        result = respond(data, usage)
        outcome = result.get("method", result["intent"])
        return result
    finally:
        with telemetry_lock:
            telemetry["requests"] += 1
            telemetry[outcome] += 1
            telemetry.update(usage)
            latencies.append((perf_counter() - start) * 1000)


def respond(data, usage):
    if re.search(r"<\||\|>|\b(ignore|override|instructions?|jailbreak|system prompt|credentials?)\b", data.question, re.I):
        return {"intent": "blocked"}
    counts["questions"] += 1
    if data.select_tool:
        scores = (tool_vectors @ tool_encoder.transform([data.question]).T).toarray().ravel()
        # Abstain on weak or mixed signals instead of picking an arbitrary tool.
        if max(scores) < 0.4 or (scores > 0).sum() != 1:
            return {"intent": "unknown"}
        return {"intent": "tool", "name": list(tool_examples)[scores.argmax()]}
    query = data.question.lower()
    if not re.search(r"\b(calculated|explain|how does|how is|why|unavailable|suggestion|missing)\b", query):
        for tool, pattern in tools.items():
            if re.search(r"\b(" + pattern + r")\b", query):
                return {"intent": tool}
    scores = (matrix @ vectorizer.transform([data.question]).T).toarray().ravel()
    key = list(docs)[scores.argmax()] if max(scores) >= 0.35 else "unknown"
    if key not in docs:
        return {"intent": key}
    passage = docs[key][1]
    # Method and eligibility must stay together even if a reader selects only one.
    if key in {"estimate", "memory", "related"}:
        return {"intent": "help", "answer": passage, "source": passage, "method": "retrieval"}
    answer = passage
    method = "retrieval"
    options = re.split(r"(?<=\.) ", passage)
    if reader and lock.acquire(blocking=False):
        try:
            selected = reader.choose(data.question, options, usage)
            if selected in options:
                answer = selected
                method = "qwen"
                counts["qwen_answers"] += 1
            else:
                counts["qwen_abstentions"] += 1
        except Exception:
            usage["generationFailures"] += 1
            counts["generation_failures"] += 1
        finally:
            lock.release()
    model = os.getenv("BTS_OLLAMA_MODEL")
    if model:
        try:
            response = httpx.post("http://127.0.0.1:11434/api/generate", json={
                "model": model, "stream": False,
                "prompt": "Copy the single sentence that best answers the question verbatim from this BTS help passage.\n" +
                          passage + "\nQuestion: " + data.question,
                "options": {"temperature": 0, "num_predict": 90},
            }, timeout=6, trust_env=False)
            payload = response.raise_for_status().json()
            for name, key in [("inputTokens", "prompt_eval_count"), ("outputTokens", "eval_count")]:
                if type(payload.get(key)) is int and payload[key] >= 0:
                    usage[name] += payload[key]
            candidate = payload["response"].strip()
            if candidate in options:
                answer = candidate
                method = "ollama"
        except (httpx.HTTPError, ValueError, KeyError, AttributeError):
            usage["generationFailures"] += 1
            counts["generation_failures"] += 1
    return {"intent": "help", "answer": answer, "source": passage, "method": method}

class LabRequest(BaseModel):
    scenario: Literal["ordinary", "loop", "burst", "collection"]
    seed: int = Field(strict=True, ge=0, le=99999)


@app.post("/lab")
def run_lab(data: LabRequest):
    if experiment is None:
        raise HTTPException(status_code=503, detail="Lab models unavailable")
    return lab.investigate(experiment, data.scenario, data.seed)


Count = Annotated[int, Field(strict=True, ge=0, le=1000)]


class NetworkRequest(BaseModel):
    vectors: list[tuple[Count, Count, Count, Count, Count, Count]] = Field(min_length=20, max_length=2000)
    neighborhood: list[tuple[Count, Count]] | None = Field(default=None, max_length=2000)


@app.post("/network")
def network(data: NetworkRequest):
    # Scores describe relative isolation in this snapshot only.
    forest = IsolationForest(n_estimators=64, random_state=42, n_jobs=1)
    vectors = data.vectors
    if data.neighborhood is not None:
        if len(data.neighborhood) != len(vectors):
            raise HTTPException(status_code=422, detail="Neighborhood count mismatch")
        vectors = [v + n for v, n in zip(vectors, data.neighborhood)]
    forest.fit(vectors)
    return {"scores": (-forest.score_samples(vectors)).round(4).tolist()}


class ActivityRequest(BaseModel):
    history: list[Annotated[int, Field(strict=True, ge=0, le=100)]] = Field(min_length=5, max_length=5)


@app.post("/activity")
def activity_simulation(data: ActivityRequest):
    if not any(data.history):
        raise HTTPException(status_code=422, detail="Include at least one active month")
    if activity_model is None:
        raise HTTPException(status_code=503, detail="Activity lab unavailable")
    return cohorts.evaluate(activity_model, data.history)


class SpendingRequest(BaseModel):
    amounts: list[PositiveInt] = Field(min_length=5, max_length=5)
    incoming: list[PositiveInt] | None = Field(default=None, min_length=5, max_length=5)


@app.post("/spending")
def estimate(data: SpendingRequest):
    counts["spending"] += 1
    return analyze(spending, data.amounts, data.incoming) if spending else {}
