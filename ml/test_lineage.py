from pathlib import Path
import json
import tempfile
import unittest

from lineage import manifest, verify


class TestLineage(unittest.TestCase):
    def test_artifact_change(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            (folder / "models.joblib").write_bytes(b"test")
            (folder / "signals.joblib").write_bytes(b"ref")
            (folder / "metrics.json").write_text('{"version":"v1"}')
            record = manifest(folder, "v1", [])
            (folder / "lineage.json").write_text(json.dumps(record))
            self.assertEqual(verify(folder), "v1")
            (folder / "models.joblib").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "checksum"):
                verify(folder)
