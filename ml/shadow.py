"""Randomized shadow traffic. Only aggregate counters leave this process."""
from collections import Counter
from secrets import randbelow
from threading import Lock
import os
import joblib
import lineage
import math
from pipeline import directory


class Shadow:
    def __init__(self, version, model, percent):
        if not 0 <= percent <= 100:
            raise ValueError("Invalid shadow percentage")
        self.model = model
        self.lock = Lock()
        self.stats = Counter(sampled=0, control=0, compared=0, champion=0, challenger=0,
                             disagreements=0, errors=0)
        self.version = version
        self.percent = percent

    def compare(self, values, flag):
        if randbelow(100) >= self.percent:
            with self.lock:
                self.stats["control"] += 1
            return
        result = {"sampled": 1}
        try:
            probability = float(self.model.predict_proba([values])[0, 1])
            if not math.isfinite(probability) or not 0 <= probability <= 1:
                raise ValueError("Bad probability")
            other = probability > .5
            result.update(compared=1, champion=int(flag), challenger=int(other),
                          disagreements=int(flag != other))
        except Exception:
            result.update(errors=1)
        with self.lock:
            self.stats.update(result)

    def snapshot(self):
        with self.lock:
            return dict(self.stats, version=self.version, percent=self.percent)


def load(serving):
    name = os.getenv("BTS_SHADOW_MODEL")
    if not name:
        return None
    folder = directory(name)
    if (folder / "lineage.json").exists():
        lineage.verify(folder)
    version, model, _ = joblib.load(folder / "models.joblib")
    if version == serving or (name != "baseline" and version != name):
        raise ValueError("Choose a distinct, matching shadow candidate")
    return Shadow(version, model, int(os.getenv("BTS_SHADOW_PERCENT", "10")))
