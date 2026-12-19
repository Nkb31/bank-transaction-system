"""A simulated activity lab. No transaction or customer identifiers are inputs."""
import numpy as np
from sklearn.cluster import KMeans
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler
from features import ROOT

ARTIFACT = ROOT / "activity.joblib"


def simulate(count, seed):
    rng = np.random.default_rng(seed)
    # Latent activity trajectories drive six months of transfer counts.
    mode = rng.integers(4, size=count)
    rates = np.array([[3, 4, 3, 4, 3, 4], [16, 15, 16, 15, 16, 15],
                      [15, 12, 8, 4, 2, .8], [2, 4, 7, 9, 12, 15]])
    scale = rng.lognormal(0, .32, size=(count, 1))
    series = rng.poisson(rates[mode] * scale)
    series[rng.random(series.shape) < .055] = 0
    return series[series[:, :5].sum(axis=1) > 0]


def features(history):
    counts = np.log1p(history)
    return np.column_stack((counts.mean(axis=1), counts[:, -1], counts[:, -2:].mean(axis=1)
                            - counts[:, :2].mean(axis=1), (history == 0).sum(axis=1)))


def train():
    training = simulate(4800, 101)
    test = simulate(1200, 102)
    x, y = features(training[:, :5]), training[:, 5] == 0
    future = test[:, 5] == 0
    model = make_pipeline(StandardScaler(), LogisticRegression(random_state=42)).fit(x, y)
    clusters = KMeans(n_clusters=4, random_state=42, n_init=10).fit(np.log1p(training[:, :5]))
    scores = model.predict_proba(features(test[:, :5]))[:, 1]
    groups = clusters.predict(np.log1p(test[:, :5]))
    segments = []
    for i, center in enumerate(np.expm1(clusters.cluster_centers_)):
        members = groups == i
        ratio = center[-2:].mean() / max(.1, center[:2].mean())
        name = "Rising" if ratio > 1.6 else "Declining" if ratio < .6 else "Frequent" if center.mean() >= 8 else "Occasional"
        segments.append(dict(name=name, customers=int(members.sum()),
                             counts=test[members, :5].mean(axis=0).round(2).tolist(),
                             predicted=float(scores[members].mean()), observed=float(future[members].mean())))
    metrics = dict(samples=len(test), auc=float(roc_auc_score(future, scores)),
                   brier=float(brier_score_loss(future, scores)),
                   baseline=float(brier_score_loss(future, np.full(len(test), y.mean()))))
    return dict(classifier=model, clusters=clusters, segments=segments, metrics=metrics)


def evaluate(bundle, history):
    row = np.array([history])
    group = int(bundle["clusters"].predict(np.log1p(row))[0])
    probability = float(bundle["classifier"].predict_proba(features(row))[0, 1])
    return dict(group=group, probability=probability, segments=bundle["segments"], metrics=bundle["metrics"])
