import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from ops import verify_rc as rc


class CandidateTests(unittest.TestCase):
    def test_metadata_mismatch_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            for name in ('package.json','package-lock.json'):
                (root/name).write_bytes((rc.ROOT/name).read_bytes())
            self.assertEqual(rc.version(root),rc.version(rc.ROOT))
            lock = json.loads((root/'package-lock.json').read_text())
            lock['packages']['']['version'] = '0.0.0'
            (root/'package-lock.json').write_text(json.dumps(lock))
            with self.assertRaises(ValueError):
                rc.version(root)

    def test_build_audit_and_smoke_use_same_tags(self):
        tasks = dict(rc.steps('1.0.0-rc.1',True,15))
        for step in ('Image aplikasi','Image PostgreSQL'):
            tag = tasks[step][-2]
            self.assertIn(tag,tasks['Audit Trivy'])
            self.assertIn(tag,tasks['Compose terisolasi'])
        self.assertIn('--offline',tasks['Audit Trivy'])
        self.assertNotIn('--offline',dict(rc.steps('1.0.0-rc.1'))['Audit Trivy'])
        self.assertEqual(tasks['Stabilitas'][-1],'15')

    @patch('sys.argv',['verify_rc.py'])
    @patch.object(rc.subprocess,'run',side_effect=subprocess.CalledProcessError(1,['npm']))
    def test_failure_stops_verification(self, run):
        with patch("builtins.print"):
            self.assertEqual(rc.main(),1)
        run.assert_called_once()
