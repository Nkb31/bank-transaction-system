"""Local provenance for trained model artifacts, without storing examples."""
import hashlib
import json
from pathlib import Path
import sklearn

from features import ROOT


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def manifest(folder, version, examples):
    sources = [ROOT / filename for filename in ("features.py", "train.py", "risk_signals.py")]
    sources.extend([ROOT.parent / "scripts/synthetic.js", ROOT.parent / "src/services/analytics.js"])
    return {"version": version, "contract": "amount-ratios-v1", "sklearn": sklearn.__version__,
            "verifiedRows": len(examples),
            "dataset": hashlib.sha256(json.dumps(sorted(examples)).encode()).hexdigest(),
            "sources": {p.relative_to(ROOT.parent).as_posix(): digest(p) for p in sources},
            "artifacts": {name: digest(folder / name) for name in ("models.joblib", "signals.joblib", "metrics.json")}}


def verify(folder):
    record = json.loads((folder / "lineage.json").read_text())
    if (record["version"] != json.loads((folder / "metrics.json").read_text())["version"]
            or record["contract"] != "amount-ratios-v1"):
        raise ValueError("Model contract mismatch")
    for name in ("models.joblib", "signals.joblib", "metrics.json"):
        if record["artifacts"][name] != digest(folder / name):
            raise ValueError("Artifact checksum mismatch")
    return record["version"]
