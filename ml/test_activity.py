import unittest
import numpy as np
from threadpoolctl import threadpool_limits
from fastapi.testclient import TestClient
from api import app
import cohorts
import spending


class IntelligenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with threadpool_limits(limits=1):
            cls.model = cohorts.train()
            cls.spending = spending.train()

    def test_activity_segments(self):
        declining = cohorts.evaluate(self.model, [18, 13, 7, 3, 1])
        rising = cohorts.evaluate(self.model, [1, 3, 7, 13, 18])
        self.assertGreater(declining["probability"], rising["probability"])
        self.assertEqual(sum(s["customers"] for s in declining["segments"]), declining["metrics"]["samples"])
        self.assertLess(declining["metrics"]["brier"], declining["metrics"]["baseline"])
        client = TestClient(app)
        for row in [[0]*5, [1]*6, [-1]*5, [True]*5, [101]*5]:
            self.assertEqual(client.post("/activity", json={"history": row}).status_code, 422)

    def test_intervals_allow_negative_net_and_exclude_missing_inflows(self):
        amounts = [100000]*5
        result = spending.analyze(self.spending, amounts, [10000]*5)
        self.assertLess(result["ranges"]["net"]["estimate"], 0)
        self.assertEqual(result["ranges"]["net"]["estimate"], 10000-result["estimate"])
        for row in result["ranges"].values():
            self.assertLessEqual(row["low"], row["estimate"])
            self.assertGreaterEqual(row["high"], row["estimate"])
            self.assertTrue(0 < row["coverage"] <= 1)
        self.assertEqual(list(spending.analyze(self.spending, amounts)["ranges"]), ["outgoing"])
        np.testing.assert_array_equal(amounts, [100000]*5)
