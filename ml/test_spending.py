import unittest
import numpy as np
from threadpoolctl import threadpool_limits
from spending import analyze, profiles, simulate, train, windows


class SpendingTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with threadpool_limits(limits=1):
            cls.bundle = train()

    def test_no_target_in_features(self):
        rows = simulate()
        window = windows(rows[:1], [14])[0]
        np.testing.assert_array_equal(window[:5], rows[0, 9:14])
        self.assertEqual(window[5], rows[0, 14])
        self.assertEqual(self.bundle[2]["test_windows"], 480)

    def test_scale_independent_clusters(self):
        cases = {"Steady": [100]*5, "Rising": [80,90,100,110,120],
                 "Falling": [120,110,100,90,80], "Variable": [70,130,70,130,70]}
        for expected, history in cases.items():
            first = analyze(self.bundle, history)
            larger = analyze(self.bundle, [n * 100 for n in history])
            self.assertEqual(first["pattern"], expected)
            self.assertEqual(first["pattern"], larger["pattern"])
            self.assertGreater(first["estimate"], 0)
        np.testing.assert_allclose(profiles(np.ones((1,5))), [[0,0]])

    def test_baseline_if_validation_favors_average(self):
        bundle = (*self.bundle[:2], {"use_neural": False})
        self.assertEqual(analyze(bundle, [20,50,60,70,80])["estimate"], 65)
