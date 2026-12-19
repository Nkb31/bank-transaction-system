"""Run from the BTS root. No MongoDB access."""
import os
os.environ["MLFLOW_ENABLE_TELEMETRY"] = "false"
import argparse
from pathlib import Path
from pipeline import feedback, directory
import json
import subprocess
import joblib
import mlflow
import lineage
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import precision_score, recall_score, f1_score
from sklearn.pipeline import make_pipeline
from features import ROOT, features
from risk_signals import fit_signals

parser = argparse.ArgumentParser()
parser.add_argument("--feedback", type=Path)
parser.add_argument("--receipt", type=Path)
parser.add_argument("--candidate", action="store_true")
args = parser.parse_args()
extra = feedback(args.feedback) if args.feedback else []

examples = {
    "Food": "lunch,dinner,groceries,breakfast,pizza,zomato,swiggy,cafe,restaurant,coffee,meal,food",
    "Transport": "uber,ola,taxi,cab,metro,bus,train,flight,fuel,petrol,transport,ride",
    "Shopping": "shopping,amazon,flipkart,myntra,shoes,clothes,electronics,clothing,shirt,bookstore",
    "Bills": "electricity,water bill,phone bill,mobile recharge,utilities,broadband,wifi,internet,airtel,bills",
    "Rent": "rent,monthly rent,landlord,apartment rent,flat rent,house rent,hostel rent,room rent",
}
notes = [(word, label) for label, words in examples.items() for word in words.split(",")]
category = make_pipeline(TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5)),
                         LogisticRegression(alpha=0.05, max_iter=500))
category.fit(*zip(*notes))
held_out = ["team dinner", "airport taxi", "new shoes", "electricity bill", "june rent"]

histories = {}
train, test = [], []
output = subprocess.check_output(["node", "scripts/synthetic.js"], cwd=ROOT.parent)
for line in output.splitlines():
    row = json.loads(line)
    user = row["fromAccount"]
    history = histories.setdefault(user, [])
    amount = row["amountPaise"]
    if len(history) >= 20:
        split = train if int(user.split("-")[1]) < 80 else test
        split.append((features(history, amount), row["anomaly"]))
    history.append(amount)

risk = LogisticRegression(max_iter=500)
risk.fit(*zip(*(train + extra)))
x, y = zip(*test)
reference = fit_signals(train, extra)
isolated = reference[1].predict(x) == -1
predicted = risk.predict(x)
metrics = dict(isolation_precision=float(precision_score(y, isolated, zero_division=0)),
               isolation_recall=float(recall_score(y, isolated, zero_division=0)),
               isolation_f1=float(f1_score(y, isolated, zero_division=0)),
               precision=float(precision_score(y, predicted)), recall=float(recall_score(y, predicted)),
               f1=float(f1_score(y, predicted)), test_size=len(y),
               category_smoke_accuracy=float(category.score(held_out, list(examples))))
mlflow.set_tracking_uri("sqlite:///" + (ROOT / "tracking.db").as_posix())
if not mlflow.get_experiment_by_name("bts-synthetic"):
    mlflow.create_experiment("bts-synthetic", artifact_location=(ROOT / "runs").as_uri())
mlflow.set_experiment("bts-synthetic")
with mlflow.start_run() as run:
    mlflow.log_params({"seed": 42, "train_users": 80, "test_users": 20, "window": 100,
                       "category_notes": len(notes), "risk_model": "logistic-regression", "shadow_model": "isolation-forest"})
    mlflow.log_param("verified_rows", len(extra))
    mlflow.log_metrics(metrics)
    version = run.info.run_id
    target = directory(version) if extra or args.candidate or (ROOT / "models.joblib").exists() else ROOT
    target.mkdir(parents=True, exist_ok=True)
    joblib.dump(reference, target / "signals.joblib")
    joblib.dump((version, risk, category), target / "models.joblib")
    (target / "metrics.json").write_text(json.dumps({"version": version, **metrics}, indent=2))
    record = lineage.manifest(target, version, extra)
    (target / "lineage.json").write_text(json.dumps(record, indent=2))
    mlflow.log_params({"dataset_sha256": record["dataset"], "contract": record["contract"]})
    mlflow.log_dict(record, "lineage.json")
    print(target, version, metrics)

if args.receipt:
    args.receipt.write_text(version)
