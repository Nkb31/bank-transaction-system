"""Synthetic, graph-level screening experiments. No customer data or model promotion."""
import json
import joblib
import numpy as np
from scipy.special import expit
from sklearn.metrics import precision_recall_fscore_support
from sklearn.neural_network import MLPRegressor
from sklearn.ensemble import IsolationForest
from threadpoolctl import threadpool_limits
from features import ROOT

ARTIFACT = ROOT / "lab.joblib"
KINDS = ("ordinary", "loop", "burst", "collection")
MODELS = ("Graph network", "Recurrent network", "Autoencoder", "Isolation Forest")
SIZE = 10
STEPS = 16


def simulate(kind, seed):
    """Every example has the same length. Amounts are in paise, time in minutes."""
    rng = np.random.default_rng(seed)
    senders = rng.integers(SIZE, size=STEPS)
    recipients = (senders + rng.integers(1, SIZE, size=STEPS)) % SIZE
    amounts = np.maximum(100, np.rint(rng.lognormal(10.7, .85, STEPS)).astype(int))
    gaps = rng.integers(2, 100, size=STEPS)
    length = 3 if kind == "loop" else int(rng.integers(4, 7))
    start = int(rng.integers(1, STEPS - length + 1))
    window = slice(start, start + length)
    ids = rng.permutation(SIZE)
    if kind == "loop":
        senders[window], recipients[window] = ids[:3], np.roll(ids[:3], -1)
        amounts[window] = np.rint(amounts[start] * rng.uniform(.96, 1.04, 3))
        gaps[start+1:start+3] = rng.integers(2, 18, 2)
    elif kind == "burst":
        senders[window], recipients[window] = ids[0], ids[1:length+1]
        gaps[start+1:start+length] = rng.integers(1, 5, length-1)
    elif kind == "collection":
        senders[window], recipients[window] = ids[1:length+1], ids[0]
        amounts[window] = np.rint(amounts[start] * rng.uniform(.8, 1.2, length))
    elif kind != "ordinary":
        raise ValueError("Unknown scenario")
    return np.column_stack((senders, recipients, amounts, gaps.cumsum()))


def encode(events):
    src, dst, amount, minute = events.T
    adj = np.zeros((SIZE, SIZE))
    np.add.at(adj, (src, dst), 1)
    outgoing, incoming = adj.sum(1), adj.sum(0)
    totals = np.bincount(src, weights=amount, minlength=SIZE)
    received = np.bincount(dst, weights=amount, minlength=SIZE)
    x = np.column_stack((outgoing, incoming, (adj > 0).sum(1), (adj > 0).sum(0),
                         np.log1p(totals / 50000), np.log1p(received / 50000)))
    # Self and directed, mean-aggregated neighbor messages. A shared trainable
    # projection is applied at every node, followed by graph pooling.
    graph = np.hstack([x, adj @ x / outgoing.clip(1)[:, None],
                       adj.T @ x / incoming.clip(1)[:, None]]) / 4
    seq = np.column_stack((np.log(amount / 50000), np.diff(minute, prepend=minute[0]) / 60,
                           src == np.roll(src, 1), dst == np.roll(dst, 1),
                           src == np.roll(dst, 1), dst == np.roll(src, 2),
                           np.abs(np.log(amount / np.roll(amount, 1)))))
    seq[0, 2:] = 0
    seq[1, 5] = 0
    summary = np.r_[graph[:, :6].max(0), graph[:, :6].std(0), seq.mean(0), seq.std(0)]
    return graph, seq, summary


def forward(x, weights, recurrent):
    w, u, b, v, bias = weights
    if recurrent:
        states = [np.zeros((len(x), len(b)))]
        for step in x.transpose(1, 0, 2):
            states.append(np.tanh(step @ w + states[-1] @ u + b))
        pooled = states[-1]
    else:
        states = np.tanh(x @ w + b)
        pooled = states.mean(1)
    return expit(pooled @ v + bias), pooled, states


def gradients(x, y, weights, recurrent):
    w, u, b, v, _ = weights
    scores, pooled, states = forward(x, weights, recurrent)
    error = (scores - y) / len(x)
    dw, du, db = np.zeros_like(w), np.zeros_like(u), np.zeros_like(b)
    delta = error[:, None] * v
    if recurrent:
        for t in reversed(range(x.shape[1])):
            dz = delta * (1 - states[t+1] ** 2)
            dw += x[:, t].T @ dz
            du += states[t].T @ dz
            db += dz.sum(0)
            delta = dz @ u.T
    else:
        dz = (1 - states ** 2) * delta[:, None, :] / x.shape[1]
        dw = x.reshape(-1, x.shape[-1]).T @ dz.reshape(-1, len(b))
        db = dz.sum((0, 1))
    return dw, du, db, pooled.T @ error, np.array([error.sum()])


def fit_classifier(x, y, recurrent):
    rng = np.random.default_rng(31)
    hidden = 16
    weights = [rng.normal(0, .3, (x.shape[-1], hidden)), rng.normal(0, .15, (hidden, hidden)),
               np.zeros(hidden), rng.normal(0, .25, hidden), np.zeros(1)]
    first, second = [[np.zeros_like(w) for w in weights] for _ in range(2)]
    step = 0
    for _ in range(35):
        order = rng.permutation(len(x))
        for start in range(0, len(x), 64):
            idx = order[start:start+64]
            step += 1
            for i, grad in enumerate(gradients(x[idx], y[idx], weights, recurrent)):
                grad = np.clip(grad, -1, 1)
                first[i] = .9 * first[i] + .1 * grad
                second[i] = .999 * second[i] + .001 * grad ** 2
                weights[i] -= .012 * (first[i] / (1 - .9**step)) / (np.sqrt(second[i] / (1 - .999**step)) + 1e-8)
    return weights


def dataset(start, count):
    kinds = ("ordinary", "ordinary", "ordinary", "loop", "burst", "collection")
    examples = [encode(simulate(kinds[i % 6], start + i)) for i in range(count)]
    return tuple(np.stack(part) for part in zip(*examples)), np.arange(count) % 6 >= 3


def scores(bundle, data):
    graphs, sequences, summaries = data
    z = (summaries - bundle["mean"]) / bundle["scale"]
    return np.column_stack((forward(graphs, bundle["graph"], False)[0],
                            forward(sequences, bundle["sequence"], True)[0],
                            ((bundle["encoder"].predict(z) - z)**2).mean(1),
                            -bundle["forest"].score_samples(z)))


@threadpool_limits.wrap(limits=1)
def train():
    data, labels = dataset(100000, 1200)
    normal = data[2][~labels]
    mean, scale = normal.mean(0), normal.std(0).clip(.01)
    z = (normal - mean) / scale
    bundle = dict(mean=mean, scale=scale, graph=fit_classifier(data[0], labels, False),
                  sequence=fit_classifier(data[1], labels, True),
                  encoder=MLPRegressor(hidden_layer_sizes=(16, 5, 16), max_iter=600,
                                       random_state=42, activation="tanh").fit(z, z),
                  forest=IsolationForest(n_estimators=80, random_state=42).fit(z))
    validation, truth = dataset(200000, 300)
    thresholds = np.quantile(scores(bundle, validation)[~truth], .95, axis=0)
    test, truth = dataset(300000, 600)
    predictions = scores(bundle, test) > thresholds
    metrics = []
    for col, name in enumerate(MODELS):
        p, r, f1, _ = precision_recall_fscore_support(truth, predictions[:, col], average="binary", zero_division=0)
        metrics.append(dict(name=name, precision=float(p), recall=float(r), f1=float(f1),
                            falseAlerts=int(predictions[~truth, col].sum())))
    bundle.update(thresholds=thresholds, metrics=metrics, testSize=len(truth), version="lab-v1")
    return bundle


def investigate(bundle, kind, seed):
    events = simulate(kind, seed)
    # The recurrent model consumes 16 steps in the original and 15 in each
    # counterfactual. Score each length separately so no padding affects state.
    original = scores(bundle, tuple(part[None, ...] for part in encode(events)))
    variants = [encode(np.delete(events, i, axis=0)) for i in range(STEPS)]
    removed = scores(bundle, tuple(np.stack(part) for part in zip(*variants)))
    values = np.vstack((original, removed))
    models = []
    for col, metric in enumerate(bundle["metrics"]):
        changes = values[0, col] - values[1:, col]
        index = int(np.argmax(np.abs(changes)))
        threshold = float(bundle["thresholds"][col])
        score = float(values[0, col])
        models.append(dict(**metric, score=score, threshold=threshold, flagged=score > threshold,
                           event=index+1, without=float(values[index+1, col])))
    return dict(scenario=kind, seed=seed, events=events.tolist(), models=models,
                testSize=bundle["testSize"], version=bundle["version"])


if __name__ == "__main__":
    trained = train()
    temp = ARTIFACT.with_suffix(".joblib.tmp")
    joblib.dump(trained, temp)
    temp.replace(ARTIFACT)
    print(json.dumps(trained["metrics"], indent=2))
