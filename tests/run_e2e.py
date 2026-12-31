"""Local end-to-end tests. Each suite gets a new database, server and upload directory."""
import argparse
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from contextlib import contextmanager
from run_integrity import run

SUITES = {
    'browser': ['workflow', 'mobile', 'roleButtons', 'slowLogin'],
    'access': ['production', 'customRoles', 'roles'],
    'tenants': ['tenancy', 'subscriptions', 'platform'],
    'security': ['security'],
    'otp': ['ownerOtp'],
    'mail': [],
    'integrity': [],
}


def check_suite(suite, work, env, password):
    client = dict(PATH=os.environ['PATH'], HOME=str(Path.home()), QA_PORT=env['PORT'],
                  APP_URL=env['APP_URL'], QA_EMAIL=env['INITIAL_ADMIN_EMAIL'],
                  QA_MAIN_PASSWORD=password, QA_BETA_PASSWORD=password, QA_E2E='disposable')
    if suite == 'browser' and 'NODE_PATH' in os.environ:
        client['NODE_PATH'] = os.environ['NODE_PATH']
    for name in SUITES[suite]:
        print('Running', name, flush=True)
        command = ['node', 'tests/' + name + '.integration.cjs'] if suite == 'browser' else [
            'node', '--import', 'tsx', 'tests/' + name + '.integration.ts']
        subprocess.run(command, cwd=work, env=client, check=True, timeout=240)


@contextmanager
def database(secret):
    cid = subprocess.check_output(['docker','run','--rm','-d','--tmpfs','/var/lib/postgresql/data:rw,size=512m','-p','127.0.0.1::5432',
                                   '-e','POSTGRES_PASSWORD','postgres:16-alpine'],
                                  env=dict(os.environ, POSTGRES_PASSWORD=secret),text=True).strip()
    try:
        yield cid
    finally:
        subprocess.run(['docker', 'stop', '--time', '45', cid], check=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--suite', choices=SUITES, action='append')
    args = parser.parse_args()
    selected = list(dict.fromkeys(args.suite or SUITES))
    root = Path(__file__).resolve().parents[1]
    if 'browser' in selected:
        probe = "require('playwright').chromium.launch().then(browser => browser.close())"
        try:
            subprocess.run(['node', '-e', probe], cwd=root, check=True, timeout=60)
        except subprocess.SubprocessError:
            raise SystemExit('Check Playwright, Chromium and NODE_PATH. See ops/testing.md.') from None
        subprocess.run(['npm','run','build'], cwd=root, check=True, timeout=180)
    secret = secrets.token_hex(24)
    failures = []
    with database(secret) as cid:
        for suite in selected:
            print('Suite:', suite, flush=True)
            with tempfile.TemporaryDirectory() as folder:
                try:
                    run(Path(folder), cid, secret, suite=None if suite == 'integrity' else suite, check_suite=check_suite)
                except (subprocess.SubprocessError, RuntimeError, AssertionError) as error:
                    failures.append(suite)
                    print('FAILED', suite, error, flush=True)
    if failures:
        raise SystemExit('Failed: ' + ', '.join(failures))
    print('Passed:', ', '.join(selected))


if __name__ == '__main__':
    main()
