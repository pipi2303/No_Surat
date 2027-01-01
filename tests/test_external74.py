import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
from datetime import datetime, timezone
import hashlib
from ops import external74 as ext


class ExternalTests(unittest.TestCase):
    def test_publish_only_verified_ciphertext(self):
        stamp = datetime.now(timezone.utc).strftime('surat-%Y%m%dT%H%M%SZ')
        with TemporaryDirectory() as tmp, patch.object(ext.grp, 'getgrnam'), patch.object(ext.os, 'chown'), patch.object(ext.os, 'fchown'):
            root = Path(tmp)
            source = root / stamp
            source.mkdir()
            (source/'private.key').write_text('test-only')
            (source/'backup.tar.gpg').write_bytes(b'example')
            (source/'sha256').write_text(hashlib.sha256(b'example').hexdigest())
            target = root / 'export'
            with patch.object(ext,'OUT',target):
                with self.assertRaises(RuntimeError):
                    ext.publish(root)
                (source/'verified').touch()
                ext.publish(root)
                ext.publish(root)
                self.assertEqual(set(p.name for p in (target/stamp).iterdir()),
                                 {'verified','backup.tar.gpg','sha256'})
                self.assertEqual((target/'index').read_text().split()[0],stamp)

    def test_pull_is_atomic_and_rejects_damaged_and_unsafe_entries(self):
        stamp = datetime.now(timezone.utc).strftime('surat-%Y%m%dT%H%M%SZ')
        digest = hashlib.sha256(b'example').hexdigest()
        with TemporaryDirectory() as tmp, patch.object(ext.subprocess,'check_output') as listing, \
                patch.object(ext.subprocess,'run') as run:
            root = Path(tmp)
            listing.return_value='../input '+digest
            with self.assertRaises(ValueError):
                ext.pull(root)
            run.assert_not_called()
            listing.return_value=stamp+' '+digest
            with self.assertRaises(ValueError):
                ext.pull(root)
            self.assertFalse((root/stamp).exists())
            run.side_effect = lambda *args,**kwargs: kwargs['stdout'].write(b'example')
            ext.pull(root)
            ext.pull(root)
            self.assertEqual(run.call_count,2)
            self.assertEqual(ext.index(root),[root/stamp])

    def test_wib_month_boundary_and_grace_period(self):
        zone = ext.ZoneInfo('Asia/Jakarta')
        previous = datetime(2026, 12, 1, tzinfo=timezone.utc)
        now = datetime(2027, 1, 1, 5, 59, tzinfo=zone)
        self.assertTrue(ext.current(previous, now))
        now = now.replace(hour=6, minute=0)
        self.assertFalse(ext.current(previous, now))
        self.assertTrue(ext.current(datetime(2026, 12, 31, 17, tzinfo=timezone.utc), now))

    def test_status_tracks_https_and_transfer_independently(self):
        with TemporaryDirectory() as tmp, patch.object(ext, 'monitor') as probe, \
                patch.object(ext, 'pull') as pull:
            root = Path(tmp)
            status = root/'status.json'
            probe.return_value = False
            pull.return_value = datetime.now(timezone.utc)
            self.assertFalse(ext.check(root))
            self.assertEqual(ext.json.loads(status.read_text())['backup'], 'current')
            probe.return_value = True
            self.assertTrue(ext.check(root))
            pull.return_value = datetime(2000, 1, 1, tzinfo=timezone.utc)
            self.assertFalse(ext.check(root))
            self.assertEqual(ext.json.loads(status.read_text())['backup'], 'stale')
            pull.side_effect = ValueError('bad checksum')
            with self.assertRaises(ValueError):
                ext.check(root)
            self.assertEqual(ext.json.loads(status.read_text())['backup'], 'failed')
