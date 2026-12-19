import json
from pathlib import Path
import tempfile
import unittest

from retrain import refresh
from pipeline import active, promote


class Retraining(unittest.TestCase):
    def test_verification_deduplication_and_promotion(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            path = root / "feedback.jsonl"
            metrics = dict(precision=.8, recall=.8, f1=.8, test_size=100)
            (root / "metrics.json").write_text(json.dumps(metrics))
            path.write_text('{"status":"SUSPICIOUS"}')
            with self.assertRaises(ValueError):
                refresh(path, root, self.fail)
            version = "b" * 32
            folder = root / "candidates" / version
            first = json.dumps(dict(medianRatio=3, thirdLargestRatio=1, verified=True, confirmedAnomaly=False))
            second = json.dumps(dict(medianRatio=4, thirdLargestRatio=2, verified=True, confirmedAnomaly=True))
            path.write_text(first + "\n" + second)

            def train(snapshot, receipt):
                self.assertEqual(snapshot.read_bytes(), path.read_bytes())
                folder.mkdir(parents=True)
                for name in ("models.joblib", "signals.joblib"):
                    (folder / name).touch()
                (folder / "metrics.json").write_text(json.dumps(dict(metrics, version=version, f1=.6)))
                receipt.write_text(version)

            self.assertEqual(refresh(path, root, train)["quality"], "blocked")
            path.write_text(second + "\n" + first)
            self.assertEqual(refresh(path, root, self.fail)["status"], "unchanged")
            with self.assertRaises(ValueError):
                promote(version, root)
            self.assertEqual(active(root), root)
            (folder / "metrics.json").write_text(json.dumps(dict(metrics, version=version)))
            promote(version, root)
            self.assertEqual(active(root), folder)
