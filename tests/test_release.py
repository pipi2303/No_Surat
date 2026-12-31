from pathlib import Path
import os
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from ops.release_check import inspect_files
from ops.audit_release import summarize


class ReleaseTests(unittest.TestCase):
    def test_git_index_is_scanned_instead_of_working_copy(self):
        with tempfile.TemporaryDirectory() as temp, patch.dict(os.environ,{'PATH': os.environ['PATH'], 'HOME':temp},clear=True):
            root = Path(temp)
            def git(*args):
                subprocess.run(['git',*args],cwd=root,check=True)
            git('init','-q')
            path = root/'settings.conf'
            secret = 'synthetic-only-for-test'
            path.write_text('SQL_PASSWORD='+secret)
            git('add','settings.conf')
            path.write_text('SQL_PASSWORD=')
            issues = inspect_files(root,True)
            self.assertTrue(issues)
            self.assertNotIn(secret,str(issues))
            git('add','settings.conf')
            self.assertEqual(inspect_files(root,True),[])
            (root/'.env.production').write_text('')
            git('add','-f','.env.production')
            self.assertTrue(inspect_files(root,True))

    def test_private_key_content(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            subprocess.run(['git','init','-q'],cwd=root,check=True)
            (root/'config.txt').write_text('-----BEGIN '+'PRIVATE KEY-----')
            self.assertTrue(inspect_files(root,False))

    def test_scan_requires_packages(self):
        with self.assertRaises(ValueError):
            summarize({'Results':[]})
        counts=summarize({'Results':[{'Packages':[{}],'Vulnerabilities':[{'Severity':'HIGH'}]}]})
        self.assertEqual(counts['HIGH'],1)
        self.assertEqual(counts['CRITICAL'],0)
