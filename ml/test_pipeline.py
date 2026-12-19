from pathlib import Path
import json
import tempfile
import unittest
from pipeline import feedback, active, promote


class Pipeline(unittest.TestCase):
    def test_review_opinions_are_not_labels(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "feedback.jsonl"
            row = dict(status="SUSPICIOUS", medianRatio=4, thirdLargestRatio=2)
            path.write_text(json.dumps(row))
            with self.assertRaises(ValueError):
                feedback(path)
            row.update(verified=True, confirmedAnomaly=False)
            path.write_text(json.dumps(row))
            self.assertEqual(feedback(path), [([4, 2], False)])
            row["medianRatio"] = -1
            path.write_text(json.dumps(row))
            with self.assertRaises(ValueError):
                feedback(path)

    def test_selection_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            version = "a" * 32
            candidate = root / "candidates" / version
            candidate.mkdir(parents=True)
            for folder in (candidate, root):
                (folder / "metrics.json").write_text(json.dumps(dict(version=version, test_size=100, precision=0.8, recall=0.8, f1=0.8)))
                (folder / "models.joblib").touch()
            self.assertEqual(active(root), root)
            promote(version, root)
            self.assertEqual(active(root), candidate)
            with self.assertRaises(ValueError):
                promote("../other", root)
            promote("baseline", root)
            self.assertEqual(active(root), root)
