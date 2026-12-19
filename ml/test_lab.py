import unittest
import joblib
import numpy as np
from lab import ARTIFACT, KINDS, encode, forward, gradients, investigate, simulate, train


class LabTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.bundle = joblib.load(ARTIFACT) if ARTIFACT.exists() else train()

    def test_scenarios_and_evidence(self):
        for kind in KINDS:
            report = investigate(self.bundle, kind, 42)
            self.assertEqual(report, investigate(self.bundle, kind, 42))
            self.assertEqual(len(report["events"]), 16)
            self.assertEqual(len(report["models"]), 4)
            self.assertTrue(all(a != b and p > 0 for a, b, p, _ in report["events"]))
            for model in report["models"]:
                self.assertTrue(1 <= model["event"] <= 16)
                self.assertEqual(model["flagged"], model["score"] > model["threshold"])
                self.assertTrue(np.isfinite(model["without"]))
                self.assertTrue(0 <= model["f1"] <= 1)
            self.assertEqual(report["testSize"], 600)

    def test_graph_is_invariant_to_aliases(self):
        events = simulate("collection", 11)
        renamed = events.copy()
        renamed[:, :2] = (events[:, :2] + 3) % 10
        graphs = np.stack([encode(e)[0] for e in (events, renamed)])
        predictions = forward(graphs, self.bundle["graph"], False)[0]
        self.assertAlmostEqual(*predictions)

    def test_backpropagation_matches_numeric_derivatives(self):
        for recurrent in [False, True]:
            x = np.stack([encode(simulate(kind, 17))[int(recurrent)] for kind in KINDS])
            y = np.array([0, 1, 1, 1])
            rng = np.random.default_rng(5)
            weights = [rng.normal(0, .1, shape) for shape in [(x.shape[-1], 4), (4,4), 4, 4, 1]]

            def loss():
                p = forward(x, weights, recurrent)[0]
                return -np.mean(y*np.log(p) + (1-y)*np.log(1-p))

            for w, grad in zip(weights, gradients(x, y, weights, recurrent)):
                w.flat[0] += 1e-5
                plus = loss()
                w.flat[0] -= 2e-5
                minus = loss()
                w.flat[0] += 1e-5
                self.assertAlmostEqual(grad.flat[0], (plus-minus)/2e-5, places=6)
