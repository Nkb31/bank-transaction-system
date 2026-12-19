"""Two independent amount signals. Only the supervised model opens cases."""
import numpy as np
from sklearn.ensemble import IsolationForest


def fit_signals(train, extra):
    x = np.asarray([values for values, _ in train + extra])
    # Keep verified anomalies out of the reference distribution for the forest.
    normal = [values for values, anomaly in train + extra if not anomaly]
    forest = IsolationForest(n_estimators=100, contamination=0.01, random_state=42).fit(normal)
    return x.mean(axis=0), forest


def signals(model, values, reference=None):
    result = {"anomalyScore": float(model.predict_proba([values])[0, 1])}
    if reference is not None:
        mean, forest = reference
        # Exact interventional linear SHAP in log-odds space, using the training mean.
        weights = model.coef_[0]
        contributions = weights * (np.asarray(values) - mean)
        result.update(
            baseLogOdds=float(model.intercept_[0] + weights @ mean),
            medianImpact=float(contributions[0]),
            thirdLargestImpact=float(contributions[1]),
            isolated=bool(forest.predict([values])[0] == -1),
        )
    return result
