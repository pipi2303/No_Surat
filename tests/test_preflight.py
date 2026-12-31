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

    @patch.object(Path, 'is_mount', return_value=True)
    def test_owner_email_otp_requires_uid_and_explicit_mode(self, _):
        self.env.update(OWNER_EMAIL_OTP='true')
        self.assertEqual(len(inspect_config(self.config, self.root)), 1)
        self.env.update(PLATFORM_OWNER_UID='owner')
        self.assertEqual(inspect_config(self.config, self.root), [])
        self.env.update(OWNER_EMAIL_OTP='yes')
        self.assertEqual(len(inspect_config(self.config, self.root)), 1)

    def test_missing_mount(self):
        self.assertEqual(len(inspect_config(self.config, self.root)), 1)

    @patch.object(Path, 'is_mount', return_value=True)
    def test_unsafe_settings(self, _):
        self.env.update(APP_URL='http://localhost', ALLOWED_ORIGINS='*', SQL_PASSWORD='owner',
                        MFA_ENCRYPTION_KEY='', TRUST_PROXY_HOPS='0')
        self.app['ports'][0]['host_ip'] = '0.0.0.0'
        self.assertEqual(len(inspect_config(self.config, self.root)), 6)


class ReleaseChecks(unittest.TestCase):
    def setUp(self):
        from ops.preflight import inspect_release
        self.inspect = inspect_release
        self.owner = 'qa-owner-password-for-test-only'
        web = 'qa-web-password-for-test-only'
        common = dict(NODE_ENV='production',SQL_DB_NAME='qa',SQL_HOST='postgres')
        self.app = dict(common,SQL_PASSWORD=web,SQL_USER='nosurat_web',DB_POOL_MAX='10',
                        PORT='3000',MFA_ENCRYPTION_KEY='ab'*32,RESET_MAIL_PROVIDER='gmail',
                        GMAIL_USER='qa@example.org',GMAIL_APP_PASSWORD='synthetic')
        migration = dict(common,SQL_PASSWORD=self.owner,SQL_USER='owner',SQL_WEB_PASSWORD=web)
        def service(env):
            return dict(environment=env,user='1000:1000',cap_drop=['ALL'],read_only=True,
                        security_opt=['no-new-privileges:true'])
        database = dict(POSTGRES_PASSWORD=self.owner,POSTGRES_USER='owner',POSTGRES_DB='qa')
        self.config = dict(services=dict(app=service(self.app),migrate=service(migration),
                                         postgres=dict(environment=database)))

        self.config['services']['prepare-uploads'] = {}
        for service_config in self.config['services'].values():
            service_config['logging'] = {'driver':'json-file', 'options':{'max-file':'3', 'max-size':'10m'}}

    def test_all_services_require_log_bounds(self):
        for name, service in self.config['services'].items():
            with self.subTest(service=name), patch.dict(service, logging={}):
                self.assertEqual(self.inspect(self.config), ['Periksa batas ukuran log Docker untuk ' + name + '.'])

    def test_runtime_and_smtp(self):
        self.assertEqual(self.inspect(self.config),[])
        self.app['TENANT_RESET_SMTP']='{"beta":{"from":"qa@example.org","password":"private","port":587}}'
        self.assertEqual(self.inspect(self.config),[])
        for bad in ['[]','null','{','{"beta":{"password":"private"}}']:
            self.app['TENANT_RESET_SMTP']=bad
            result = self.inspect(self.config)
            self.assertTrue(result)
            self.assertNotIn('private',str(result))

    def test_reuse_and_privileged_container(self):
        self.app.update(SQL_PASSWORD=self.owner,DB_POOL_MAX='51',INITIAL_ADMIN_PASSWORD='private')
        self.config['services']['app']['privileged']=True
        result = self.inspect(self.config)
        self.assertGreaterEqual(len(result),4)
        self.assertNotIn(self.owner,str(result))
        self.assertNotIn('private',str(result))

    def test_backup_role_separation(self):
        from ops.preflight import inspect_backup
        with TemporaryDirectory() as d, patch('ops.sealed.shutil.which',return_value='gpg'):
            folder = Path(d).resolve()
            primary, external, key = folder/'a', folder/'b', folder/'key'
            primary.mkdir(mode=0o700)
            external.mkdir(mode=0o700)
            key.write_text(self.app['MFA_ENCRYPTION_KEY'])
            key.chmod(0o600)
            with patch.object(Path,'is_mount',return_value=True):
                issues = inspect_backup(primary,external,key,self.config)
                self.assertEqual(len(issues),2)
                self.assertNotIn(key.read_text(),str(issues))
                key.write_text('cd'*32)
                self.assertEqual(len(inspect_backup(primary,external,key,self.config)),1)
