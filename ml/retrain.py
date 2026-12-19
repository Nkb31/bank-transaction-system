"""Opt-in local retraining. The watcher has no promotion step."""
import argparse
import hashlib
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time

from features import ROOT
from pipeline import feedback, directory, check_metrics


def train(snapshot, receipt):
    subprocess.run([sys.executable, str(ROOT / "train.py"), "--candidate", "--feedback", str(snapshot),
                    "--receipt", str(receipt)], check=True, cwd=ROOT.parent)


def refresh(source, root=ROOT, trainer=train):
    with tempfile.TemporaryDirectory() as tmp:
        snapshot = Path(tmp) / "feedback.jsonl"
        snapshot.write_bytes(source.read_bytes())
        rows = feedback(snapshot)
        # The training data, not timestamps, comments or row ordering, identifies a batch.
        digest = hashlib.sha256(json.dumps(sorted(rows)).encode()).hexdigest()
        db = sqlite3.connect(root / "retraining.db", timeout=1)
        try:
            db.execute("CREATE TABLE IF NOT EXISTS batches (digest TEXT PRIMARY KEY, version TEXT, quality TEXT)")
            db.execute("BEGIN IMMEDIATE")
            old = db.execute("SELECT version, quality FROM batches WHERE digest=?", (digest,)).fetchone()
            if old:
                return {"status": "unchanged", "version": old[0], "quality": old[1]}
            receipt = Path(tmp) / "run.txt"
            trainer(snapshot, receipt)
            version = receipt.read_text().strip()
            if version == "baseline":
                raise ValueError("Expected candidate ID")
            folder = directory(version, root)
            metrics = json.loads((folder / "metrics.json").read_text())
            if metrics["version"] != version or not all((folder / name).is_file() for name in ("signals.joblib", "models.joblib")):
                raise ValueError("Incomplete training output")
            try:
                check_metrics(metrics, root)
                quality = "awaiting approval"
            except ValueError:
                quality = "blocked"
            db.execute("INSERT INTO batches VALUES (?, ?, ?)", (digest, version, quality))
            db.commit()
            return {"status": "trained", "version": version, "quality": quality}
        finally:
            db.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("--watch", type=int, help="Polling interval in seconds (minimum 60)")
    args = parser.parse_args()
    if args.watch is not None and args.watch < 60:
        parser.error("Choose an interval of at least 60 seconds")
    while True:
        try:
            print(json.dumps(refresh(args.source)), flush=True)
        except (ValueError, OSError, sqlite3.Error, subprocess.CalledProcessError) as error:
            if not args.watch:
                raise
            print("Retraining skipped:", type(error).__name__, file=sys.stderr, flush=True)
        if not args.watch:
            break
        time.sleep(args.watch)
