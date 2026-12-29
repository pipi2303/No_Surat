"""Run from the repository with npm ci, Docker and PostgreSQL 16 Alpine available."""
import http.client
import os
from pathlib import Path
import secrets
import shutil
import socket
import argparse
import subprocess
import tempfile
import time


def port():
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        return str(sock.getsockname()[1])


def run(work, container, password, scale=False):
    root = Path(__file__).resolve().parents[1]
    for name in ('src', 'tests'):
        shutil.copytree(root / name, work / name)
    for name in ('firebase-applet-config.json', 'package.json', 'tsconfig.json'):
        shutil.copy(root / name, work)
    (work / 'node_modules').symlink_to(root / 'node_modules', target_is_directory=True)
    source = (root / 'server.ts').read_text()
    if "app.listen(PORT, '0.0.0.0'" not in source:
        raise RuntimeError('Check loopback binding before running')
    (work / 'server.ts').write_text(source.replace("app.listen(PORT, '0.0.0.0'", "app.listen(PORT, '127.0.0.1'"))
    db = ['docker', 'exec', '-i', container]
    host = subprocess.check_output(['docker','port',container,'5432/tcp'], text=True).strip()
    if not host.startswith('127.0.0.1:'):
        raise RuntimeError('Expected loopback PostgreSQL')
    for _ in range(60):
        if subprocess.run(db + ['pg_isready','-h','127.0.0.1','-U','postgres'], stdout=subprocess.DEVNULL).returncode == 0:
            break
        time.sleep(1)
    else:
        raise RuntimeError('PostgreSQL unavailable')
    admin, web, http_port = secrets.token_hex(16), secrets.token_hex(24), port()
    env = dict(PATH=os.environ['PATH'], NODE_ENV='production', SQL_HOST='127.0.0.1',
               PGPORT=host.split(':')[1], SQL_USER='postgres', SQL_DB_NAME='postgres',
               SQL_PASSWORD=password, SQL_WEB_PASSWORD=web, INITIAL_ADMIN_PASSWORD=admin,
               INITIAL_ADMIN_EMAIL='qa@example.org', PORT=http_port, APP_URL='https://qa.invalid')
    node = ['node', '--import', 'tsx']
    subprocess.run(node + ['src/db/migrate.ts'], cwd=work, env=env, check=True)
    sql = db + ['psql','-U','postgres','-At','-v','ON_ERROR_STOP=1']
    if scale:
        subprocess.run(sql, text=True, check=True, input=(work / 'tests/scale.sql').read_text())
        with (work / 'server.ts').open('a') as server:
            server.write("""
let peak=0, waiting=0;
setInterval(()=>{
  peak=Math.max(peak,process.memoryUsage.rss());
  waiting=Math.max(waiting,pool.waitingCount);
},20).unref();
process.on('SIGTERM',()=>console.log('peak RSS MiB',Math.round(peak/1048576),'pool',pool.totalCount,'peak queued',waiting));
""")
    else:
        subprocess.run(sql, text=True, check=True, input="""
            INSERT INTO departments(tenant_id,code,name,description,is_active)
              VALUES(1,'ZZQA','Inactive QA','Test',false);
            ALTER TABLE audit_logs ADD CONSTRAINT qa_rollback CHECK(description NOT LIKE '%QA_FORCE_ROLLBACK%');
        """)
    env.update(SQL_USER='nosurat_web', SQL_PASSWORD=web)
    for key in ['INITIAL_ADMIN_PASSWORD','SQL_WEB_PASSWORD']:
        del env[key]
    app = subprocess.Popen(node + ['server.ts'], cwd=work, env=env)
    try:
        for _ in range(60):
            if app.poll() is not None:
                raise RuntimeError('Server failed to start')
            conn = http.client.HTTPConnection('127.0.0.1', int(http_port), timeout=3)
            try:
                conn.request('GET','/api/health')
                if conn.getresponse().status == 200:
                    break
            except OSError:
                pass
            finally:
                conn.close()
            time.sleep(0.5)
        else:
            raise RuntimeError('Application unavailable')
        if scale:
            subprocess.run(node + ['tests/scale.integration.ts'], cwd=work,
                           env=dict(env, QA_SCALE='disposable'), check=True)
            return
        subprocess.run(node + ['tests/integrity.integration.ts'], cwd=work, check=True,
                       env=dict(PATH=env['PATH'], QA_INTEGRITY='disposable', QA_PORT=http_port,
                                QA_EMAIL=env['INITIAL_ADMIN_EMAIL'], QA_MAIN_PASSWORD=admin))
        result = subprocess.check_output(sql, text=True, input="""
            SELECT action,count(*) FROM audit_logs WHERE entity_type='LETTER' GROUP BY action ORDER BY action;
            SELECT count(*) FROM letter_attachments;
        """).splitlines()
        if result != ['CANCEL_LETTER|1','CREATE_DRAFT|1','REGISTER_LETTER|27','UPDATE_LETTER|1','0']:
            raise AssertionError(result)
        if list((work / 'uploads').iterdir()):
            raise AssertionError('Orphaned attachment')
        print('Audit counts and attachment rollback passed')
    finally:
        app.terminate()
        app.wait(timeout=35)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--scale', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        secret = secrets.token_hex(24)
        cid = subprocess.check_output(['docker','run','--rm','-d','-p','127.0.0.1::5432',
                                       '-e','POSTGRES_PASSWORD','postgres:16-alpine'],
                                      env=dict(os.environ, POSTGRES_PASSWORD=secret), text=True).strip()
        try:
            run(Path(folder), cid, secret, args.scale)
        finally:
            subprocess.run(['docker','stop',cid], check=True)
