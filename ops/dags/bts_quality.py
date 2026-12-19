"""Airflow 3 workers need BTS_ROOT mounted with the prepared Python environment."""
import os
from datetime import datetime, timezone
from pathlib import Path
import subprocess
from airflow.sdk import dag, task


def run(*args):
    root = Path(os.environ["BTS_ROOT"]).resolve(strict=True)
    python = os.environ.get("BTS_PYTHON", str(root / ".venv/bin/python"))
    subprocess.run([python, *args], cwd=root, check=True, timeout=1800)


@dag(schedule="0 2 * * *", start_date=datetime(2026, 1, 1, tzinfo=timezone.utc),
     catchup=False, max_active_runs=1, tags=["bts"])
def bts_quality():
    @task
    def evaluate():
        run("ml/evaluate.py")

    @task
    def contracts():
        run("-m", "unittest", "discover", "-s", "ml")

    @task
    def candidate():
        run("ml/retrain.py", os.environ["BTS_VERIFIED_JSONL"])

    [evaluate(), contracts()] >> candidate()


pipeline = bts_quality()
