"""Single-host operations for dev-app.surat. External copies are pulled separately."""
import contextlib
from datetime import datetime
from email.message import EmailMessage
import fcntl
import io
import json
import os
from pathlib import Path
import shutil
import smtplib
import ssl
import subprocess
import sys
import tempfile
import time

if __package__:
    from . import operations as op, sealed, security74
else:
    import operations as op
    import sealed
    import security74


def latest(root):
    return max(((p, stamp) for p, stamp in op.archives(root)
                if (p / sealed.BUNDLE).is_file() and stamp.timestamp() <= time.time()),
               key=lambda item: item[1], default=(None, None))


def run_backup(root, action):
    key = sealed.key_file([root])
    archive, stamp = latest(root)
    if action == 'scheduled-backup' and stamp and op.month_index(stamp) == op.month_index(datetime.now()):
        print('Already verified this month')
        return
    if action == 'rehearse':
        if not archive:
            raise RuntimeError('No verified backup')
        op.verify_encrypted(archive, key)
    else:
        with tempfile.TemporaryDirectory() as folder:
            if min(shutil.disk_usage(p).free for p in (root, folder)) < 1024**3:
                raise RuntimeError('Insufficient disk')
            archive = op.backup(root, Path(folder))
    op.record(root, archive)
    if action == 'scheduled-backup':
        op.prune(root, archive)


def drill(root):
    # Test snapshot and restore without stopping the application or retaining a second archive.
    key = sealed.key_file([root])
    env = dict(os.environ, PGUSER=op.docker('exec', op.DB, 'printenv', 'POSTGRES_USER'),
               PGDATABASE=op.docker('exec', op.DB, 'printenv', 'POSTGRES_DB'))
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        op.docker('cp', op.APP + ':/app/uploads', str(work / 'uploads'))
        subprocess.run([sys.executable, op.RECOVERY, 'backup', work / 'archive', '--container', op.DB,
                        '--uploads', work / 'uploads'], env=env, check=True)
        sealed.seal(work / 'archive', work / 'encrypted', key)
        op.verify_encrypted(work / 'encrypted', key)
    print('DRILL_OK')


def proxy_probe():
    # The public address is not reachable from this host. Keep SNI and certificate validation.
    target = 'surat.raksadigital.com'
    try:
        data = subprocess.check_output(['curl', '--noproxy', '*', '-fsS', '--max-time', '10',
            '--resolve', target + ':443:127.0.0.1', 'https://' + target + '/api/health'],
            timeout=15, stderr=subprocess.DEVNULL)
        ok = json.loads(data).get('status') == 'ok'
    except (ValueError, OSError, subprocess.SubprocessError, AttributeError):
        ok = False
    print(json.dumps(dict(timestamp=time.time(), proxy=ok)))


def summary(root, logs):
    output = io.StringIO()
    with contextlib.redirect_stdout(output):
        op.report(logs / 'nosurat-monitor.log')
    probes = op.recent_samples(logs / 'nosurat-reachability.log', 'proxy')
    online = 'belum diketahui'
    if probes and time.time() - probes[-1]['timestamp'] < 2400:
        online = 'online' if probes[-1]['proxy'] else 'tidak terjangkau'
    print('HTTPS Caddy dari dalam VPS:', online, '| pemeriksaan', len(probes),
          '| gagal', sum(not row['proxy'] for row in probes), file=output)
    print('Pemeriksaan lokal tidak membuktikan akses dari internet.', file=output)
    archive, _ = latest(root)
    try:
        state = json.loads((root / '.recovery.json').read_text())
        verified = archive and state['ok'] and archive.name == state['archive']
        date = datetime.fromtimestamp(state['time']).strftime('%d-%m-%Y %H:%M WIB') if verified else 'belum ada'
    except (OSError, ValueError, TypeError, KeyError):
        date = 'belum ada'
    print(security74.summary(root / '.security.json'), file=output)
    return output.getvalue() + 'Uji pemulihan lokal terakhir: ' + date + '\n'


def credentials(address):
    # Read the protected server file so reporting still works if the app is down.
    with Path('/opt/dev-app.surat/.env').open() as stream:
        mail = dict(line.strip().split('=', 1) for line in stream
                    if line.startswith(('GMAIL_USER=', 'GMAIL_APP_PASSWORD=')))
    if mail.get('GMAIL_USER') != address:
        raise RuntimeError('Unexpected Gmail sender')
    return mail['GMAIL_APP_PASSWORD']


def email(root, logs):
    address = 'pinus.admin888@gmail.com'
    password = credentials(address)
    today = datetime.now().date().isoformat()
    marker = root / '.last-report'
    if marker.exists() and marker.read_text() == today:
        return
    message = EmailMessage()
    message['From'] = message['To'] = address
    message['Subject'] = 'Office Letter System | Laporan VPS 74 | ' + today
    message.set_content(summary(root, logs))
    with smtplib.SMTP_SSL('smtp.gmail.com', 465, timeout=20, context=ssl.create_default_context()) as smtp:
        smtp.login(address, password)
        smtp.send_message(message)
        marker.write_text(today)
    print('Daily report accepted')


def main(action):
    os.umask(0o077)
    root = Path(os.environ['BACKUP_ROOT'])
    logs = Path('/var/log')
    if root != Path('/var/backups/dev-app.surat') or root.resolve(strict=True) != root or root.stat().st_mode & 0o077:
        raise RuntimeError('Invalid local storage')
    if action == 'proxy':
        proxy_probe()
        return
    if action == 'monitor':
        op.monitor(root)
        return
    if action == 'maintain':
        op.maintain()
        op.rotate_logs(logs, external=True)
        return
    if action == 'preview':
        print(summary(root, logs))
        return
    with (root / ('.mail.lock' if action == 'report' else '.lock')).open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if action == 'report':
            email(root, logs)
        elif action == 'drill':
            drill(root)
        elif action in ('scheduled-backup', 'rehearse'):
            run_backup(root, action)
        else:
            raise ValueError('Unknown job')


if __name__ == '__main__':
    try:
        main(sys.argv[1])
    except Exception as exc:
        print('Job failed:', type(exc).__name__, file=sys.stderr)
        sys.exit(1)
