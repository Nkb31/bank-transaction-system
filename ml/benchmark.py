"""Exercise the running loopback service with synthetic requests only."""
from math import ceil
from time import perf_counter
import json
import httpx


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def measure(client, requests):
    times, predictions = [], []
    for body in requests:
        start = perf_counter()
        result = client.post("/preview", json=body).raise_for_status().json()
        times.append((perf_counter() - start) * 1000)
        predictions.append(result)
    times.sort()
    return predictions, {f"p{p}Ms": round(times[ceil(len(times) * p / 100) - 1], 2) for p in (50, 95)}


def benchmark(client):
    health = client.get("/health").raise_for_status().json()
    version, metrics = health["version"], health["metrics"]
    require(metrics["version"] == version, "Model version mismatch")
    require(metrics["f1"] >= .75 and metrics["precision"] >= .80 and metrics["recall"] >= .65,
            "Synthetic accuracy regression")
    baseline = health["inference"]["baseline"]
    if baseline:
        require(metrics["test_size"] == baseline["test_size"] and metrics["f1"] >= baseline["f1"],
                "Baseline comparison failed")
    requests = [dict(note="", amount=1000 + i if i % 2 == 0 else 50000 + i, history=[1000] * 20)
                for i in range(40)]
    first, initial = measure(client, requests)
    before = client.get("/health").raise_for_status().json()["inference"]["hits"]
    repeated, warm = measure(client, requests)
    hits = client.get("/health").raise_for_status().json()["inference"]["hits"] - before
    require(first == repeated, "Repeated predictions changed")
    for i, item in enumerate(first):
        require(item["version"] == version and item["flagged"] is bool(i % 2)
                and 0 <= item["anomalyScore"] <= 1, "Unexpected scoring result")
    require(hits >= len(requests), "Expected repeated requests to hit the cache")
    require(max(initial["p95Ms"], warm["p95Ms"]) < 2000, "Preview p95 exceeds Express timeout")
    return {"version": version, "requestsPerPass": len(requests), "initial": initial,
            "repeat": warm, "repeatHits": hits, "syntheticF1": metrics["f1"]}


if __name__ == "__main__":
    with httpx.Client(base_url="http://127.0.0.1:8765", timeout=5, trust_env=False) as client:
        print(json.dumps(benchmark(client), indent=2))
