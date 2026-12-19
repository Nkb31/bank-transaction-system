"""Curated feedback intake and explicit, atomic model selection."""
from pathlib import Path
import json
import math
import re
from features import ROOT


def feedback(path):
    rows = []
    for number, line in enumerate(Path(path).read_text(encoding="utf-8-sig").splitlines(), 1):
        item = json.loads(line)
        if not isinstance(item, dict) or item.get("verified") is not True or type(item.get("confirmedAnomaly")) is not bool:
            raise ValueError(f"Line {number} requires independent verification and a boolean confirmedAnomaly")
        values = [item.get("medianRatio"), item.get("thirdLargestRatio")]
        if not all(type(v) in (int, float) and 0 < v <= 1e8 and math.isfinite(v) for v in values):
            raise ValueError(f"Invalid ratios on line {number}")
        if values[1] > values[0]:
            raise ValueError(f"Inconsistent ratios on line {number}")
        rows.append((values, item["confirmedAnomaly"]))
    if not rows:
        raise ValueError("No validated feedback")
    return rows


def directory(version, root=ROOT):
    if version == "baseline":
        return root
    if not re.fullmatch(r"[a-f0-9]{32}", version):
        raise ValueError("Expected a candidate run ID or baseline")
    return root / "candidates" / version


def active(root=ROOT):
    pointer = root / "active.json"
    return directory(json.loads(pointer.read_text())["version"], root) if pointer.exists() else root


def check_metrics(metrics, root=ROOT):
    baseline = json.loads((root / "metrics.json").read_text())
    for report in (baseline, metrics):
        for key in ("precision", "recall", "f1"):
            if type(report.get(key)) not in (float, int) or not 0 <= report[key] <= 1:
                raise ValueError("Invalid model metrics")
        if type(report.get("test_size")) is not int or report["test_size"] <= 0:
            raise ValueError("Missing holdout size")
    if metrics["test_size"] != baseline["test_size"] or metrics["f1"] < baseline["f1"]:
        raise ValueError("Candidate needs the baseline holdout size and at least baseline F1")


def promote(version, root=ROOT):
    path = directory(version, root)
    metrics = json.loads((path / "metrics.json").read_text())
    if not (path / "models.joblib").is_file() or (version != "baseline" and metrics["version"] != version):
        raise ValueError("Incomplete candidate")
    if "isolation_f1" in metrics and not (path / "signals.joblib").is_file():
        raise ValueError("Missing isolation model and reference")
    if version != "baseline":
        check_metrics(metrics, root)
    temp = root / "active.tmp"
    temp.write_text(json.dumps({"version": version}))
    temp.replace(root / "active.json")


if __name__ == "__main__":
    import sys
    if len(sys.argv) != 2:
        raise SystemExit("Specify the candidate run ID or baseline")
    promote(sys.argv[1])
    print("Model selected. Restart FastAPI to load it.")
