import unittest
from unittest.mock import Mock
from shadow import Shadow
from evaluate import evaluate


class TestShadow(unittest.TestCase):
    def test_comparison(self):
        model = Mock()
        model.predict_proba.return_value.__getitem__ = Mock(return_value=.9)
        trial = Shadow("trial", model, 100)
        trial.compare([1, 1], False)
        self.assertEqual(trial.snapshot()["disagreements"], 1)
        model.predict_proba.side_effect = RuntimeError()
        trial.compare([1, 1], True)
        self.assertEqual(trial.snapshot()["errors"], 1)
        self.assertEqual(trial.snapshot()["compared"], 1)
        control = Shadow("trial", model, 0)
        control.compare([1, 1], True)
        self.assertEqual(control.snapshot()["control"], 1)
        self.assertEqual(model.predict_proba.call_count, 2)

    def test_grounding(self):
        self.assertEqual(evaluate()["failures"], [])
