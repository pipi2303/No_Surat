"""Single-host operations for the No Surat Compose stack."""
import argparse
import concurrent.futures
import fcntl
import http.client
import json
import os
from pathlib import Path
import secrets
import shutil
import statistics
import subprocess
import sys
import tempfile
import time

APP = os.getenv('APP_CONTAINER', 'nosurat_app')
DB = os.getenv('DB_CONTAINER', 'nosurat_db')
RECOVERY = Path(__file__).with_name('recovery.py')


def docker(*args):
    return subprocess.check_output(['docker', *args], text=True).strip()


def probe():
    start = time.monotonic()
    conn = http.client.HTTPConnection('127.0.0.1', int(os.getenv('APP_PORT', '8080')), timeout=5)
    try:
        conn.request('GET', '/api/health')
        r = conn.getresponse()
        ok = r.status == 200 and json.loads(r.read(4096)).get('status') == 'ok'
    except (ValueError, OSError, http.client.HTTPException, AttributeError):
        ok = False
    finally:
        conn.close()
    return ok, round((time.monotonic() - start) * 1000, 2)


def load():
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as executor:
        results = list(executor.map(lambda _: probe(), range(100)))
    times = sorted(ms for _, ms in results)
    failed = sum(not ok for ok, _ in results)
    print(json.dumps(dict(requests=len(times), concurrency=5, failed=failed,
                          median_ms=statistics.median(times), p95_ms=times[94], max_ms=max(times))))
    return failed == 0 and times[94] <= 1000


def monitor(root):
    ok, latency = probe()
    disk = shutil.disk_usage(root)
    latest = max((p.stat().st_mtime for p in root.glob('surat-*/verified')
                  if p.is_file() and (p.parent / 'manifest.json').is_file()
                  and (p.parent / 'database.dump').is_file()), default=0)
    age = (time.time() - latest) / 3600 if latest else None
    healthy = ok and disk.free >= max(1024**3, disk.total * .1) and age is not None and 0 <= age <= 26
    print(json.dumps(dict(healthy=healthy, api=ok, latency_ms=latency,
                          free_bytes=disk.free, backup_age_hours=age)))
    return healthy


def verify(archive, work):
    name = 'nosurat-dr-' + secrets.token_hex(8)
    image = docker('inspect', '-f', '{{.Image}}', DB)
    docker('run', '--rm', '-d', '--network', 'none', '--name', name,
           '-e', 'POSTGRES_PASSWORD=' + secrets.token_hex(32), image)
    try:
        for _ in range(90):
            if subprocess.run(['docker', 'exec', name, 'pg_isready', '-h', '127.0.0.1',
                               '-U', 'postgres'], stdout=subprocess.DEVNULL).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError('Database uji belum siap')
        subprocess.run([sys.executable, RECOVERY, 'verify', archive, '--container', name,
                        '--database', 'nosurat_check_restore', '--uploads', work / 'restored'],
                       env=dict(os.environ, PGUSER='postgres', PGDATABASE='postgres'), check=True)
    finally:
        docker('stop', name)


def backup(root, work):
    # Confirm that both containers belong to the same Compose project before downtime.
    fmt = '{{index .Config.Labels "com.docker.compose.project"}}'
    project = docker('inspect', '-f', fmt, APP)
    if not project or project == '<no value>' or project != docker('inspect', '-f', fmt, DB):
        raise RuntimeError('Periksa proyek Compose')
    for container, service in [(APP, 'app'), (DB, 'postgres')]:
        if docker('inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}}', container) != service:
            raise RuntimeError('Layanan Compose tidak sesuai')
    if not probe()[0] or docker('exec', APP, 'printenv', 'GCS_BUCKET') or os.getenv('GCS_BUCKET'):
        raise RuntimeError('Periksa health dan penyimpanan lokal')
    env = dict(os.environ, PGUSER=docker('exec', DB, 'printenv', 'POSTGRES_USER'),
               PGDATABASE=docker('exec', DB, 'printenv', 'POSTGRES_DB'))
    archive = work / 'archive'
    try:
        docker('stop', '-t', '35', APP)
        docker('cp', APP + ':/app/uploads', str(work / 'uploads'))
        subprocess.run([sys.executable, RECOVERY, 'backup', archive, '--container', DB,
                        '--uploads', work / 'uploads'], env=env, check=True)
    finally:
        docker('start', APP)
    destination = root / ('surat-' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()))
    archive.rename(destination)
    for _ in range(60):
        if probe()[0]:
            break
        time.sleep(1)
    else:
        raise RuntimeError('Aplikasi belum pulih setelah backup')
    verify(destination, work)
    (destination / 'verified').touch()
    print('Verified', destination)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['monitor', 'load', 'backup', 'verify'])
    parser.add_argument('--archive', type=Path)
    args = parser.parse_args()
    if args.action == 'load':
        return load()
    root = Path(os.environ['BACKUP_ROOT']).resolve(strict=True)
    if root.stat().st_mode & 0o077 or Path(__file__).resolve().parents[1] in [root, *root.parents]:
        parser.error('Gunakan direktori privat 0700 di luar repositori')
    if args.action == 'monitor':
        return monitor(root)
    with (root / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        with tempfile.TemporaryDirectory(dir=root) as folder:
            if args.action == 'backup':
                if shutil.disk_usage(root).free < 1024**3:
                    raise RuntimeError('Ruang backup kurang dari 1 GiB')
                backup(root, Path(folder))
            elif args.archive and args.archive.resolve().parent == root:
                verify(args.archive.resolve(), Path(folder))
            else:
                parser.error('Pilih --archive di dalam BACKUP_ROOT')
    return True


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
