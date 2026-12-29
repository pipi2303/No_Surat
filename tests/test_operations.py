import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from ops import operations as op


class OperationsTests(unittest.TestCase):
    @patch.object(op, 'probe', return_value=(True, 12))
    @patch.object(op.shutil, 'disk_usage')
    def test_monitor(self, disk, probe):
        disk.return_value.free = 5 * 1024**3
        disk.return_value.total = 20 * 1024**3
        with tempfile.TemporaryDirectory() as base:
            root = Path(base)
            self.assertFalse(op.monitor(root))
            backup = root / 'surat-test'
            backup.mkdir()
            for name in ('verified', 'database.dump', 'manifest.json'):
                (backup / name).touch()
            self.assertTrue(op.monitor(root))
            with patch.object(op.time, 'time', return_value=op.time.time() + 27 * 3600):
                self.assertFalse(op.monitor(root))
            probe.return_value = (False, 100)
            self.assertFalse(op.monitor(root))
            probe.return_value = (True, 10)
            disk.return_value.free = 100
            self.assertFalse(op.monitor(root))

    @patch.object(op, 'probe', return_value=(True, 5))
    @patch.object(op, 'docker')
    def test_restart_after_copy_failure(self, docker, probe):
        docker.side_effect = ['qa','qa','app','postgres','','owner','db','',OSError('copy failed'),'']
        with tempfile.TemporaryDirectory() as base:
            with self.assertRaises(OSError):
                op.backup(Path(base), Path(base))
            docker.assert_called_with('start', op.APP)

    @patch.object(op, 'probe', return_value=(True, 5))
    @patch.object(op, 'docker')
    def test_wrong_project_never_stopped(self, docker, probe):
        docker.side_effect = ['qa','other']
        with self.assertRaises(RuntimeError):
            op.backup(None, None)
        self.assertEqual(docker.call_count, 2)
