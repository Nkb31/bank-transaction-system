"""Offline monthly forecasting and descriptive clustering, using simulated INR paise."""
import json
import joblib
import numpy as np
from sklearn.cluster import KMeans
from sklearn.neural_network import MLPRegressor
from sklearn.metrics import mean_absolute_error
from threadpoolctl import threadpool_limits
from features import ROOT
import cohorts

ARTIFACT = ROOT / "spending.joblib"


def simulate(seed=42):
    rng = np.random.default_rng(seed)
    level = rng.uniform(400000, 6000000, (600, 1))
    pattern = rng.integers(4, size=(600, 1))
    trend = np.array([-.06, 0, .06, 0])[pattern]
    noise = np.array([.045, .035, .045, .21])[pattern]
    series = level * np.exp(trend * np.arange(18) + rng.normal(size=(600, 18)) * noise)
    return np.rint(series).astype(int)


def windows(series, targets):
    return np.vstack([series[:, t-5:t+1] for t in targets])


def profiles(history):
    normalized = history / history.mean(axis=1, keepdims=True)
    # Fitted slope and deviations from the fitted line, independent of account scale.
    slope = (normalized @ np.arange(-2, 3)) / 10
    residual = normalized - 1 - slope[:, None] * np.arange(-2, 3)
    return np.column_stack([slope * 1.25, residual.std(axis=1)])


def calibrate(model, use_neural):
    # One window per independent synthetic customer. Separate calibration
    # and evaluation cohorts, both disjoint from model selection.
    def residuals(seed):
        outgoing = simulate(seed)[:, -6:]
        incoming = simulate(seed + 1)[:, -6:]
        x, z = outgoing[:, :5], incoming[:, :5]
        scale = x.mean(axis=1)
        predicted = model.predict(x / scale[:, None]) * scale if use_neural else x[:, 1:].mean(axis=1)
        out_error = outgoing[:, 5] - np.maximum(0, predicted)
        in_error = incoming[:, 5] - z.mean(axis=1)
        return {"outgoing": abs(out_error) / scale, "incoming": abs(in_error) / z.mean(axis=1),
                "net": abs(in_error - out_error) / (scale + z.mean(axis=1))}

    calibration, evaluation = residuals(200), residuals(300)
    bounds = {}
    for name, values in calibration.items():
        k = int(np.ceil(.90 * (len(values) + 1)))
        radius = float(np.sort(values)[k-1])
        bounds[name] = {"radius": radius, "coverage": float(np.mean(evaluation[name] <= radius))}
    return bounds


def train():
    series = simulate()
    train_rows = windows(series[:400], range(5, 14))
    validation = windows(series[400:480], range(14, 16))
    test_rows = windows(series[480:], range(14, 18))
    scale = train_rows[:, :5].mean(axis=1)
    model = MLPRegressor(hidden_layer_sizes=(32, 16), max_iter=400, random_state=42)
    model.fit(train_rows[:, :5] / scale[:, None], train_rows[:, 5] / scale)
    clusters = KMeans(n_clusters=4, n_init=10, random_state=42).fit(profiles(train_rows[:, :5]))
    x, y = test_rows[:, :5], test_rows[:, 5]
    scales = x.mean(axis=1)
    estimates = model.predict(x / scales[:, None]) * scales
    baseline = x[:, 1:].mean(axis=1)
    vx, vy = validation[:, :5], validation[:, 5]
    vs = vx.mean(axis=1)
    selected = mean_absolute_error(vy, model.predict(vx / vs[:, None]) * vs) < mean_absolute_error(vy, vx[:, 1:].mean(axis=1))
    scores = {"use_neural": bool(selected),"neural_mae_inr": mean_absolute_error(y, estimates) / 100,
              "baseline_mae_inr": mean_absolute_error(y, baseline) / 100,
              "test_windows": len(y), "bounds": calibrate(model, selected)}
    return model, clusters, scores


def analyze(bundle, amounts, incoming=None):
    model, clusters, scores = bundle
    x = np.array([amounts], dtype=float)
    index = int(clusters.predict(profiles(x))[0])
    slope, noise = clusters.cluster_centers_[index]
    pattern = "Variable" if noise > .13 else "Rising" if slope > .05 else "Falling" if slope < -.05 else "Steady"
    use_neural = scores["use_neural"]
    forecast = model.predict(x / x.mean())[0] * x.mean() if use_neural else x[0, 1:].mean()
    estimate = max(0, round(forecast))
    result = {"pattern": pattern, "estimate": estimate,
              "method": "Neural network" if use_neural else "Four-month average"}
    if "bounds" not in scores:
        return result

    def interval(name, center, scale):
        bound = scores["bounds"][name]
        width = int(np.ceil(scale * bound["radius"]))
        lower = center - width
        return {"low": lower if name == "net" else max(0, lower), "estimate": center,
                "high": center + width, "coverage": bound["coverage"]}

    result["ranges"] = {"outgoing": interval("outgoing", estimate, x.mean())}
    if incoming:
        inflow = round(sum(incoming) / len(incoming))
        result["ranges"]["incoming"] = interval("incoming", inflow, np.mean(incoming))
        result["ranges"]["net"] = interval("net", inflow - estimate, x.mean() + np.mean(incoming))
    return result


if __name__ == "__main__":
    with threadpool_limits(limits=1):
        bundle = train()
        activity = cohorts.train()
    print(json.dumps(activity["metrics"], indent=2))
    joblib.dump(activity, cohorts.ARTIFACT)
    print(json.dumps(bundle[2], indent=2))
    print(bundle[1].cluster_centers_)
    joblib.dump(bundle, ARTIFACT)
