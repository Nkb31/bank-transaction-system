from statistics import median
from pathlib import Path

ROOT = Path(__file__).parent.resolve()


def features(history, amount):
    prior = sorted(history[-100:])
    return [amount / median(prior), amount / prior[-3]]
