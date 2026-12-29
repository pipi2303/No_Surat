import unittest
from pathlib import Path
from unittest.mock import patch
from tempfile import TemporaryDirectory
from ops.preflight import inspect_config


class PreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.env = dict(APP_URL='https://surat.company.id', TRUST_PROXY_HOPS='1',
                        SQL_USER='nosurat_web', SQL_PASSWORD='w'*32,
                        MFA_REQUIRE_ADMINS='true', MFA_ENCRYPTION_KEY='b'*64,
                        RESET_MAIL_PROVIDER='gmail', GMAIL_USER='user@example.org',
                        GMAIL_APP_PASSWORD='test-only')
        self.app = dict(environment=self.env, user='1000:1000', read_only=True,
                        cap_drop=['ALL'], ports=[dict(host_ip='127.0.0.1', published='8080')])
        self.config = dict(services=dict(app=self.app, postgres={},
                           migrate=dict(environment=dict(SQL_PASSWORD='owner', SQL_WEB_PASSWORD='w'*32))))

    @patch.object(Path, 'is_mount', return_value=True)
    def test_valid_upgrade_and_missing_bootstrap(self, _):
        self.assertEqual(inspect_config(self.config, self.root), [])
        self.assertEqual(len(inspect_config(self.config, self.root, True)), 1)

    def test_missing_mount(self):
        self.assertEqual(len(inspect_config(self.config, self.root)), 1)

    @patch.object(Path, 'is_mount', return_value=True)
    def test_unsafe_settings(self, _):
        self.env.update(APP_URL='http://localhost', ALLOWED_ORIGINS='*', SQL_PASSWORD='owner',
                        MFA_ENCRYPTION_KEY='', TRUST_PROXY_HOPS='0')
        self.app['ports'][0]['host_ip'] = '0.0.0.0'
        self.assertEqual(len(inspect_config(self.config, self.root)), 6)
