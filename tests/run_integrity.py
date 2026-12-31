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


def run(work, container, password, scale=False, suite=None, check_suite=None, minutes=3):
    root = Path(__file__).resolve().parents[1]
    for name in ('src', 'tests'):
        shutil.copytree(root / name, work / name)
    for name in ('package.json', 'tsconfig.json'):
        shutil.copy(root / name, work)
    (work / 'node_modules').symlink_to(root / 'node_modules', target_is_directory=True)
    source = (root / 'server.ts').read_text()
    if "app.listen(PORT, '0.0.0.0'" not in source:
        raise RuntimeError('Check loopback binding before running')
    (work / 'server.ts').write_text(source.replace("app.listen(PORT, '0.0.0.0'", "app.listen(PORT, '127.0.0.1'"))
    if scale in ('capacity', 'stability'):
        target = work / 'server.ts'
        gate = "app.use('/api', readCapacity(pool.options.max ?? 10));"
        if gate not in target.read_text():
            raise RuntimeError('Check capacity middleware before measuring')
        instrumented = target.read_text().replace(gate, """
const qaGate = readCapacity(pool.options.max ?? 10);
app.use('/api', (req,res,next) => {
  const start = performance.now();
  qaGate(req,res,err => {
    const times = req.method === 'POST' ? qaWriteWait : qaReadWait;
    times.push(performance.now()-start);
    next(err);
  });
});""")
        target.write_text(instrumented.replace('const app = express();', """
const app = express();
const qaReadWait:number[]=[], qaWriteWait:number[]=[];
function wait95(ms:number[]) {
  ms.sort((a,b)=>a-b);
  const result = ms.length ? Math.round(ms[Math.ceil(ms.length*.95)-1]) : null;
  ms.length=0;
  return result;
}
let qaConnections=0, qaPeak=0, qaQueued=0, qaReceived=0;
app.use('/api', (_req,_res,next)=>{ qaReceived++; next(); });
setInterval(()=>{
  qaConnections=Math.max(qaConnections,pool.totalCount-pool.idleCount);
  qaPeak=Math.max(qaPeak,process.memoryUsage.rss());
  qaQueued=Math.max(qaQueued,pool.waitingCount);
},20).unref();
app.get('/qa-stats', (_req,res)=>{
  if (process.env.QA_STABILITY && _req.query.sample) global.gc();
  const cpu=process.cpuUsage();
  res.json({readWait95:wait95(qaReadWait),writeWait95:wait95(qaWriteWait),peakConnections:qaConnections,heap:process.memoryUsage().heapUsed,active:pool.totalCount-pool.idleCount,waiting:pool.waitingCount,cpu:cpu.user+cpu.system,rss:Math.round(qaPeak/1048576),queued:qaQueued,received:qaReceived});
  qaConnections=qaPeak=qaQueued=qaReceived=0;
});"""))
    db = ['docker', 'exec', '-i', container]
    host = subprocess.check_output(['docker','port',container,'5432/tcp'], timeout=30, text=True).strip()
    if not host.startswith('127.0.0.1:'):
        raise RuntimeError('Expected loopback PostgreSQL')
    for _ in range(60):
        if subprocess.run(db + ['pg_isready','-h','127.0.0.1','-U','postgres'], stdout=subprocess.DEVNULL, timeout=30).returncode == 0:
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
    if suite:
        database = 'nosurat_reset_test' if suite == 'mail' else 'qa_' + suite
        subprocess.run(db + ['createdb', '-U', 'postgres', database], timeout=60, check=True)
        env['SQL_DB_NAME'] = database
        if suite == 'otp':
            env.update(INITIAL_ADMIN_EMAIL='pinus.admin888@gmail.com', OWNER_EMAIL_OTP='true',
                       RESET_MAIL_PROVIDER='resend', RESET_EMAIL_FROM='test@example.org',
                       RESEND_API_KEY='disposable', MFA_REQUIRE_ADMINS='true', MFA_ENCRYPTION_KEY=secrets.token_hex(32))
        if suite == 'mail':
            subprocess.run(node + ['tests/resetMail.integration.ts'], cwd=work, env=env, check=True, timeout=180)
            return
    subprocess.run(node + ['src/db/migrate.ts'], cwd=work, env=env, check=True, timeout=180)
    sql = db + ['psql','-X','-U','postgres','-At','-v','ON_ERROR_STOP=1']
    if suite:
        sql.extend(['-d', env['SQL_DB_NAME']])
        env['PLATFORM_OWNER_UID'] = subprocess.check_output(sql, timeout=60, text=True,
            input="SELECT uid FROM users WHERE tenant_id=1 AND role_code='SUPER_ADMIN'").strip()
        env['ALLOWED_ORIGINS'] = 'http://127.0.0.1:' + http_port
        if suite == 'security':
            env.update(MFA_ENCRYPTION_KEY=secrets.token_hex(32), MFA_REQUIRE_ADMINS='true')
    elif scale:
        subprocess.run(sql, text=True, check=True, timeout=900, input=(work / 'tests/scale.sql').read_text())
        if scale in ('capacity', 'stability'):
            subprocess.run(sql, text=True, check=True, timeout=90, input=(work / 'tests/capacity.sql').read_text())
        if scale == 'capacity':
            subprocess.run(sql, text=True, check=True, timeout=60,
                           input=(work / 'tests/capacity-plans.sql').read_text())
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
        subprocess.run(sql, text=True, check=True, timeout=180, input="""
            INSERT INTO departments(tenant_id,code,name,description,is_active)
              VALUES(1,'ZZQA','Inactive QA','Test',false);
            CREATE FUNCTION qa_rollback() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF NEW.action='REGISTER_LETTER' AND EXISTS (
                SELECT FROM letters WHERE id::text=NEW.entity_id AND subject='QA_FORCE_LOCK_TIMEOUT'
              ) THEN RAISE EXCEPTION 'QA busy' USING ERRCODE='55P03'; END IF;
              IF NEW.action='UPLOAD_ATTACHMENT' OR (NEW.action='REGISTER_LETTER' AND EXISTS (
                SELECT FROM letters WHERE id::text=NEW.entity_id AND subject='QA_FORCE_ROLLBACK'
              )) THEN RAISE EXCEPTION 'QA rollback'; END IF;
              RETURN NEW;
            END $$;
            CREATE TRIGGER qa_rollback BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION qa_rollback();
        """)
    if not suite and not scale:
        env['DB_POOL_MAX'] = '2'
    env.update(SQL_USER='nosurat_web', SQL_PASSWORD=web)
    for key in ['INITIAL_ADMIN_PASSWORD','SQL_WEB_PASSWORD']:
        del env[key]
    if suite:
        subprocess.run(node + ['src/db/provision.ts','beta','PT Beta','BTA',env['INITIAL_ADMIN_EMAIL']],
                       cwd=work, env=dict(env,TENANT_ADMIN_PASSWORD=admin), timeout=120, check=True)
        if suite == 'browser':
            shutil.copytree(root / 'dist', work / 'dist')
    server_cmd = node + ['server.ts']
    if suite == 'otp':
        server_cmd = node + ['tests/otp.server.ts']
    if scale == 'stability':
        env['QA_STABILITY'] = 'disposable'
        server_cmd = node + ['--expose-gc', 'tests/stability.server.ts']
    app = subprocess.Popen(server_cmd, cwd=work, env=env)
    try:
        for _ in range(300):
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
        if suite:
            check_suite(suite, work, env, admin)
            return
        if scale:
            scenario = 'capacity' if scale in ('capacity', 'stability') else 'scale'
            client = subprocess.run(node + ['tests/' + scenario + '.integration.ts'], cwd=work,
                           env=dict(env, QA_SCALE='disposable', QA_MINUTES=str(minutes)),
                           check=False, timeout=480 + minutes * 60)
            if scale in ('capacity', 'stability'):
                expected = 75 if scale == 'capacity' else 30 + (minutes - 1) * 15
                result = subprocess.check_output(sql, timeout=60, text=True,
                    input=(work / 'tests/stability.sql').read_text()).strip()
                if result != '|'.join([str(expected)] * 4):
                    raise AssertionError(result)
                print('Verified registrations, per-tenant sequences, request keys and audits:', expected, flush=True)
            client.check_returncode()
            return
        subprocess.run(node + ['tests/integrity.integration.ts'], cwd=work, check=True,
                       env=dict(PATH=env['PATH'], QA_INTEGRITY='disposable', QA_PORT=http_port,
                                QA_EMAIL=env['INITIAL_ADMIN_EMAIL'], QA_MAIN_PASSWORD=admin))
        result = subprocess.check_output(sql, timeout=60, text=True, input="""
            SELECT action,count(*) FROM audit_logs WHERE entity_type='LETTER' GROUP BY action ORDER BY action;
            SELECT count(*) FROM letter_attachments;
        """).splitlines()
        if result != ['CANCEL_LETTER|1','CREATE_DRAFT|1','REGISTER_LETTER|27','UPDATE_LETTER|1','0']:
            raise AssertionError(result)
        if list((work / 'uploads').iterdir()):
            raise AssertionError('Orphaned attachment')
        review = subprocess.check_output(sql + ['-v','days=30'], timeout=60, text=True,
            input=(root / 'ops/audit-review.sql').read_text())
        if not any(line.startswith('main|') and line.endswith('|0|1') for line in review.splitlines()):
            raise AssertionError(review)
        print('Audit counts, retention review and attachment rollback passed')
    finally:
        app.terminate()
        app.wait(timeout=35)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--scale', action='store_true')
    mode.add_argument('--capacity', dest='scale', action='store_const', const='capacity')
    mode.add_argument('--stability', dest='scale', action='store_const', const='stability')
    parser.add_argument('--minutes', type=int, help='Stability duration in minutes (3–60)')
    args = parser.parse_args()
    if args.minutes is not None and (args.scale != 'stability' or not 3 <= args.minutes <= 60):
        parser.error('--minutes requires --stability and a value from 3 to 60')
    with tempfile.TemporaryDirectory() as folder:
        secret = secrets.token_hex(24)
        storage = ['--tmpfs', '/var/lib/postgresql/data:rw,size=768m'] if args.scale in ('capacity', 'stability') else []
        cid = subprocess.check_output(['docker','run','--rm','-d',*storage,'-p','127.0.0.1::5432',
                                       '-e','POSTGRES_PASSWORD','postgres:16-alpine'],
                                      env=dict(os.environ, POSTGRES_PASSWORD=secret), text=True).strip()
        try:
            run(Path(folder), cid, secret, args.scale, minutes=args.minutes or 3)
        finally:
            subprocess.run(['docker','stop',cid], check=True)
