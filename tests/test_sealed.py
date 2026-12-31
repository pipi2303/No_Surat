import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

from ops import sealed, operations as op


class BackupSecurityTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.base = Path(folder.name)
        self.primary = self.base / 'primary'
        self.remote = self.base / 'remote'
        self.primary.mkdir()
        self.remote.mkdir()
        self.archive = self.primary / time.strftime('surat-%Y%m%dT%H%M%SZ',time.gmtime())
        self.archive.mkdir()
        (self.archive / sealed.BUNDLE).write_bytes(b'synthetic')
        (self.archive / 'sha256').write_text(sealed.checksum(self.archive / sealed.BUNDLE))
        (self.archive / 'verified').touch()
        env = patch.dict(os.environ, BACKUP_OFFSITE=str(self.remote))
        env.start()
        self.addCleanup(env.stop)

    def test_private_key_required(self):
        key = self.base / 'test.key'
        key.write_text('0'*64)
        with patch.dict(os.environ, BACKUP_KEY_FILE=str(key)), patch.object(sealed.shutil,'which',return_value='gpg'):
            key.chmod(0o644)
            with self.assertRaises(ValueError):
                sealed.key_file([self.primary])
            key.chmod(0o600)
            self.assertEqual(sealed.key_file([self.primary]), key)
            with self.assertRaises(ValueError):
                sealed.key_file([self.base])

    def test_mount_required_and_failure_keeps_primary(self):
        with self.assertRaises(RuntimeError):
            op.exercise(self.primary,self.archive,None,True)
        self.assertTrue(sealed.checked(self.archive).is_file())
        self.assertFalse(list(self.remote.iterdir()))

    def test_tampering_blocks_prune_and_success(self):
        dest = self.remote / self.archive.name
        sealed.replicate(self.archive,dest)
        (dest / sealed.BUNDLE).write_bytes(b'corrupt')
        op.record(self.primary)
        with patch.object(op,'offsite',return_value=self.remote), patch.object(op,'prune') as prune:
            with self.assertRaises(ValueError):
                op.exercise(self.primary,self.archive,None,True)
            prune.assert_not_called()
        self.assertFalse((dest / 'verified').exists())
        self.assertFalse(json.loads((self.primary/'.recovery.json').read_text())['ok'])

    @patch.object(op,'probe',return_value=(True,5))
    def test_monitor_report(self, probe):
        dest = self.remote / self.archive.name
        sealed.replicate(self.archive,dest)
        (dest / 'verified').touch()
        op.record(self.primary,self.archive)
        log = self.base/'monitor'
        with patch.object(op,'offsite',return_value=self.remote):
            for expected in (True,False):
                with log.open('w') as out, redirect_stdout(out):
                    op.monitor(self.primary)
                sample = json.loads(log.read_text())
                self.assertTrue(sample['encrypted'])
                self.assertEqual(sample['offsite_ok'],expected)
                output = io.StringIO()
                with redirect_stdout(output):
                    op.report(log)
                self.assertIn('Salinan eksternal dan uji restore '+('OK' if expected else 'perlu diperiksa'), output.getvalue())
                op.record(self.primary)
