import tempfile
from datetime import datetime, timezone
from pathlib import Path
import unittest
from unittest.mock import patch
from ops import surat74 as jobs


class HostTests(unittest.TestCase):
    def test_no_duplicate_or_prune_before_restore(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(jobs.sealed, 'key_file'), \
                patch.object(jobs.op, 'backup') as backup, patch.object(jobs.op, 'prune') as prune:
            root = Path(tmp)
            backup.side_effect = RuntimeError('restore failed')
            with self.assertRaises(RuntimeError):
                jobs.run_backup(root, 'scheduled-backup')
            prune.assert_not_called()
            folder = root / datetime.now(timezone.utc).strftime('surat-%Y%m%dT%H%M%SZ')
            folder.mkdir()
            for file in ['verified', 'sha256', jobs.sealed.BUNDLE]:
                (folder / file).touch()
            jobs.run_backup(root, 'scheduled-backup')
            backup.assert_called_once()
            prune.assert_not_called()

    def test_daily_limit(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(jobs.smtplib, 'SMTP_SSL') as smtp, \
                patch.object(jobs, 'summary', return_value='status'), patch.object(jobs, 'credentials', return_value='test'):
            root = Path(tmp)
            jobs.email(root, root)
            jobs.email(root, root)
            smtp.return_value.__enter__.return_value.send_message.assert_called_once()

    def test_local_proxy_does_not_include_failed_hairpin(self):
        import json
        import time
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'nosurat-reachability.log').write_text(''.join(
                json.dumps(dict(timestamp=time.time(), **entry)) + '\n'
                for entry in [{'reachable': False}, {'proxy': True}]))
            self.assertIn('HTTPS Caddy dari dalam VPS: online | pemeriksaan 1 | gagal 0', jobs.summary(root, root))

    def test_missing_monitor_data(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertIn('tidak diketahui', jobs.summary(Path(tmp), Path(tmp)))
