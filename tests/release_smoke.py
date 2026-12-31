"""Verify local candidate images using fresh, disposable Compose resources."""
import argparse
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
from datetime import datetime
import tempfile
import time
import http.client

from run_integrity import port

ROOT = Path(__file__).resolve().parents[1]


def main():
    sys.path.insert(0, str(ROOT))
    from ops.log_age import inspect_project, retention_cutoff
    parser = argparse.ArgumentParser()
    parser.add_argument('--image',required=True)
    parser.add_argument('--postgres',required=True)
    args = parser.parse_args()
    project = 'nosurat-check-' + secrets.token_hex(8)
    env = dict(PATH=os.environ['PATH'], HOME=str(Path.home()), SQL_USER='qa_owner',
               SQL_DB_NAME='qa_release',SQL_PASSWORD=secrets.token_hex(24),
               SQL_WEB_PASSWORD=secrets.token_hex(24),MFA_ENCRYPTION_KEY=secrets.token_hex(32),
               APP_URL='https://qa.invalid',INITIAL_ADMIN_EMAIL='qa@example.org',
               INITIAL_ADMIN_PASSWORD=secrets.token_hex(24),APP_PORT=port(),
               DB_CONTAINER=project+'-db',APP_CONTAINER=project+'-web')
    with tempfile.TemporaryDirectory() as tmp:
        override = Path(tmp)/'images.json'
        services = {name:dict(image=args.image) for name in ('app','migrate','prepare-uploads')}
        services['postgres'] = dict(image=args.postgres)
        override.write_text(json.dumps(dict(services=services)))
        cmd = ['docker','compose','-p',project,'--env-file',os.devnull,'-f',ROOT/'docker-compose.yml','-f',override]

        def compose(*arguments):
            subprocess.run(cmd+list(arguments),env=env,check=True,timeout=480)

        def healthy():
            for i in range(150):
                connection = http.client.HTTPConnection('127.0.0.1',int(env['APP_PORT']),timeout=5)
                try:
                    connection.request('GET','/api/health')
                    res = connection.getresponse()
                    if res.status == 200 and json.load(res).get('status') == 'ok':
                        print('Web health OK',flush=True)
                        return
                    if i % 15 == 0:
                        print('Health status',res.status,flush=True)
                except (OSError,ValueError,http.client.HTTPException) as error:
                    if i % 15 == 0:
                        print('Waiting for web',type(error).__name__,flush=True)
                finally:
                    connection.close()
                time.sleep(1)
            raise RuntimeError('Health endpoint unavailable')

        try:
            compose('up','-d','--no-build','--pull','never')
            healthy()
            compose('exec','-T','app','sh','-ec',
                    'test "$(id -u)" = 1000 && test -w /app/uploads && ! command -v npm')
            counts, expired = inspect_project(project, retention_cutoff(datetime.now()).timestamp())
            if expired or set(counts) != set(services) or any(group['expired'] for group in counts.values()):
                raise AssertionError('Unexpected log retention status')
            print('Docker log bounds and database audit age passed',flush=True)
            compose('restart','postgres')
            compose('exec','-T','postgres','sh','-ec',
                    'for i in $(seq 1 60); do pg_isready -h 127.0.0.1 -U qa_owner -d qa_release && exit 0; sleep 1; done; exit 1')
            healthy()
            print('Migration, uploads, web UID, health and PostgreSQL restart passed')
        except Exception:
            subprocess.run(cmd+['logs','--tail','8','app','migrate'],env=env,timeout=45)
            raise
        finally:
            compose('down','--volumes')


if __name__ == '__main__':
    main()
