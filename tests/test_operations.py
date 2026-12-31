import tempfile
import io
import json
from contextlib import redirect_stdout
from datetime import datetime, timezone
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
            backup = root / datetime.now(timezone.utc).strftime('surat-%Y%m%dT%H%M%SZ')
            backup.mkdir()
            for name in ('verified', 'database.dump', 'manifest.json'):
                (backup / name).touch()
            self.assertTrue(op.monitor(root))
            with patch.object(op, 'datetime', wraps=datetime) as clock:
                clock.now.return_value = datetime(datetime.now().year + 1, 3, 2)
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

    def test_retention_calendar_and_exclusions(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            def archive(name):
                item = root / name
                item.mkdir()
                for file in ('verified', 'database.dump', 'manifest.json'):
                    (item / file).touch()
                return item
            expired = archive('surat-20250915T120000Z')
            kept = archive('surat-20251015T120000Z')
            latest = archive('surat-20251215T120000Z')
            manual = archive('surat-manual')
            failed = archive('surat-20250815T120000Z')
            (failed / 'verified').unlink()
            link = root / 'surat-20250715T120000Z'
            link.symlink_to(manual)
            with self.assertRaises(KeyError):
                op.prune(root, failed)
            self.assertTrue(expired.exists())
            op.prune(root, latest)
            self.assertFalse(expired.exists())
            self.assertTrue(all(x.exists() for x in [kept, latest, failed, manual, link]))

    @patch.object(op, 'probe', return_value=(True, 5))
    def test_missing_mount_still_probes_api(self, probe):
        output = io.StringIO()
        with redirect_stdout(output):
            self.assertFalse(op.monitor(None))
        self.assertTrue(json.loads(output.getvalue())['api'])
        probe.assert_called_once()

    def test_daily_report(self):
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / 'monitor.log'
            now = op.time.time()
            log.write_text('invalid line\n' + ''.join(json.dumps(dict(timestamp=now-age,
                api=ok, healthy=ok, backup_current=True, disk_ok=True))+'\n'
                for age,ok in [(90000,False),(1800,False),(30,True)]))
            out = io.StringIO()
            with redirect_stdout(out):
                self.assertTrue(op.report(log))
            self.assertIn('API tersedia 1 | gagal 1', out.getvalue())
            with patch.object(op.time, 'time', return_value=now+3600):
                self.assertFalse(op.report(log))

    @patch.object(op.http.client, 'HTTPSConnection')
    def test_external_probe(self, connection):
        with patch.dict(op.os.environ, VPS_URL='https://surat.example.org'):
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = b'{"status":"ok"}'
            self.assertTrue(op.remote_probe())
            connection.return_value.request.side_effect = TimeoutError()
            self.assertFalse(op.remote_probe())

    def test_external_status_available_when_vps_logs_missing(self):
        with tempfile.TemporaryDirectory() as folder:
            log = Path(folder) / 'remote'
            log.write_text(json.dumps(dict(timestamp=op.time.time(), reachable=False)))
            out = io.StringIO()
            with patch.dict(op.os.environ, REACHABILITY_LOG=str(log)), redirect_stdout(out):
                self.assertFalse(op.report(Path(folder) / 'missing'))
            self.assertIn('VPS via HTTPS tidak terjangkau', out.getvalue())

    def test_calendar_retention(self):
        self.assertEqual(op.retention_cutoff(datetime(2024, 5, 31)), datetime(2024, 2, 29))
        self.assertEqual(op.retention_cutoff(datetime(2026, 1, 19)), datetime(2025, 10, 19))

    def test_rotation_preserves_digest_and_unrelated_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            monitor = root / 'nosurat-monitor.log'
            monitor.write_text(json.dumps(dict(timestamp=op.time.time(), api=True)))
            old = root / 'nosurat-backup.log.20240101T120000'
            external = root / 'nosurat-reachability.log'
            unrelated = root / 'other.log'
            link = root / 'nosurat-monitor.log.20240101T120000'
            for path in (old, external, unrelated):
                path.write_text('log')
                op.os.utime(path, (1, 1))
            link.symlink_to(unrelated)
            op.rotate_logs(root)
            self.assertFalse(old.exists())
            self.assertTrue(link.is_symlink() and unrelated.exists() and external.exists())
            self.assertFalse(monitor.exists())
            monitor.write_text(json.dumps(dict(timestamp=op.time.time(), api=False)))
            self.assertEqual([r['api'] for r in op.recent_samples(monitor, 'api')], [True, False])
            op.rotate_logs(root, external=True)
            self.assertFalse(external.exists())
            self.assertTrue(monitor.exists())
