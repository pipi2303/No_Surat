from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
import os
import subprocess
import unittest

from ops import log_age


class LogAgeTests(unittest.TestCase):
    def test_age_boundary_and_scope_without_writes(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            for name, stamp in [('monitor', 99), ('maintenance', 100), ('reachability', 1), ('other', 1)]:
                file = root / ('nosurat-' + name + '.log.20250101T101010')
                file.write_text('SECRET')
                os.utime(file, (stamp, stamp))
            counts = log_age.file_counts(root, 100)
            self.assertEqual(counts, {'monitor': dict(files=1, expired=1),
                                      'maintenance': dict(files=1, expired=0),
                                      'backup': dict(files=0, expired=0)})
            self.assertEqual(log_age.file_counts(root, 100, True)['reachability']['expired'], 1)
            self.assertEqual(len(list(root.iterdir())), 4)
            (root / 'nosurat-monitor.log').symlink_to(root / 'private')
            with self.assertRaises(ValueError):
                log_age.file_counts(root, 100)

    @patch.object(log_age, 'expired_output', side_effect=[True,False])
    @patch.object(log_age, 'docker')
    def test_scope_and_read_only_query(self, docker, expired):
        docker.side_effect = ['a'*64+' app\n'+'b'*64+' postgres', 'json-file 10m 3', 'json-file 10m 3', '5']
        services, count = log_age.inspect_project('qa-32', 100)
        self.assertEqual(services['app']['expired'], 1)
        self.assertEqual(services['postgres']['expired'], 0)
        self.assertEqual(count, 5)
        self.assertIn('label=com.docker.compose.project=qa-32',docker.call_args_list[0].args)
        self.assertIn('BEGIN READ ONLY',docker.call_args.args[-1])
        self.assertEqual(expired.call_count, 2)

    @patch.object(log_age, 'docker')
    def test_incomplete_or_unbounded_project_cannot_pass(self, docker):
        for listing in ['', 'a'*64+' app']:
            docker.side_effect = [listing, 'json-file  ']
            with self.assertRaises(ValueError):
                log_age.inspect_project('qa-32', 100)

    @patch.object(log_age.subprocess, 'run')
    def test_no_log_contents_returned(self, run):
        run.return_value = subprocess.CompletedProcess([], 0, stdout=b'SECRET')
        self.assertIs(log_age.expired_output('a'*64, 100), True)
        self.assertEqual(run.call_args.args[0],['docker','logs','--until','100','a'*64])
        self.assertTrue(run.call_args.kwargs['check'])
