"""Single-host operations for the Office Letter System Compose stack."""
import argparse
import calendar
from datetime import datetime, timezone
import re
from urllib.parse import urlsplit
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

if __package__:
    from . import sealed
else:
    import sealed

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


def month_index(date):
    return date.year * 12 + date.month


def archives(root):
    for path in root.glob('surat-*'):
        if not re.fullmatch(r'surat-[0-9]{8}T[0-9]{6}Z', path.name) or path.is_symlink():
            continue
        try:
            stamp = datetime.strptime(path.name, 'surat-%Y%m%dT%H%M%SZ')
        except ValueError:
            continue
        names = ('verified', sealed.BUNDLE, 'sha256') if (path / sealed.BUNDLE).exists() else (
            'verified', 'manifest.json', 'database.dump')
        if all((path / name).is_file() and not (path / name).is_symlink() for name in names):
            yield path, stamp.replace(tzinfo=timezone.utc).astimezone()


def prune(root, newest):
    # Only the scheduled job calls this, after a successful restore test.
    items = dict(archives(root))
    cutoff = month_index(items[newest]) - 3
    for path, stamp in items.items():
        if month_index(stamp) <= cutoff and not path.is_mount():
            shutil.rmtree(path)
            print('Removed expired archive', path.name)


def monitor(root):
    ok, latency = probe()
    now = datetime.now()
    due = month_index(now) - int(now.day == 1 and now.hour < 6)
    latest = None
    free = None
    disk_ok = False
    protected = None
    drill = None
    remote_ok = None
    try:
        if root is not None:
            disk = shutil.disk_usage(root)
            free = disk.free
            disk_ok = free >= max(1024**3, disk.total * .1)
            path, latest = max(((p, stamp) for p, stamp in archives(root) if stamp.timestamp() <= time.time()),
                               key=lambda row: row[1], default=(None,None))
            protected = bool(path and (path / sealed.BUNDLE).is_file())
            if os.getenv('BACKUP_OFFSITE'):
                remote_ok = False
                status = root / '.recovery.json'
                if status.is_file():
                    try:
                        state = json.loads(status.read_text())
                        if state['ok'] and path and state['archive'] == path.name:
                            drill = datetime.fromtimestamp(state['time']).isoformat()
                            remote = offsite(root) / path.name
                            remote_ok = (0 <= time.time()-state['time'] <= 9*86400 and
                                         not remote.is_symlink() and (remote / 'verified').is_file() and
                                         (remote / sealed.BUNDLE).stat().st_size == (path / sealed.BUNDLE).stat().st_size)
                    except (OSError, ValueError, KeyError, TypeError, RuntimeError):
                        pass
    except OSError:
        disk_ok = False
    current = latest is not None and month_index(latest) >= due
    healthy = ok and disk_ok and current and remote_ok is not False
    print(json.dumps(dict(timestamp=time.time(), healthy=healthy, api=ok, latency_ms=latency,
                          free_bytes=free, disk_ok=disk_ok, backup_current=current, encrypted=protected,
                          offsite_ok=remote_ok, last_restore=drill,
                          latest_backup=latest.isoformat() if latest else None)))
    return healthy


def retention_cutoff(now):
    year, month = divmod(month_index(now) - 4, 12)
    month += 1
    return now.replace(year=year, month=month, day=min(now.day, calendar.monthrange(year, month)[1]))


def rotated_files(log):
    for path in log.parent.glob(log.name + '.*'):
        if (re.fullmatch(r'[0-9]{8}T[0-9]{6}', path.suffix[1:]) and
                not path.is_symlink() and path.is_file()):
            yield path


def rotate_logs(directory, external=False):
    names = ['reachability'] if external else ['monitor', 'backup', 'maintenance']
    now = datetime.now()
    cutoff = retention_cutoff(now).timestamp()
    for name in names:
        log = directory / ('nosurat-' + name + '.log')
        if not log.is_symlink() and log.is_file() and log.stat().st_size:
            target = log.with_name(log.name + now.strftime('.%Y%m%dT%H%M%S'))
            if not target.exists() and not target.is_symlink():
                log.rename(target)
        for path in rotated_files(log):
            if path.stat().st_mtime < cutoff:
                path.unlink()


def maintain():
    rotate_logs(Path('/var/log'))
    if docker('inspect', '-f', '{{index .Config.Labels "com.docker.compose.service"}}', DB) != 'postgres':
        raise RuntimeError('Layanan database tidak sesuai')
    with Path(__file__).with_name('audit-prune.sql').open('rb') as script:
        subprocess.run(['docker', 'exec', '-i', DB, 'psql', '-X', '-U',
                        docker('exec', DB, 'printenv', 'POSTGRES_USER'), '-d',
                        docker('exec', DB, 'printenv', 'POSTGRES_DB')],
                       stdin=script, timeout=150, check=True)
    return True


def recent_samples(log, field):
    now = time.time()
    samples = []
    for path in [*rotated_files(log), log]:
        if path.is_symlink() or not path.is_file() or path.stat().st_mtime < now - 86400:
            continue
        samples.extend(read_samples(path, field, now))
    return sorted(samples, key=lambda row: row['timestamp'])


def read_samples(log, field, now):
    samples = []
    try:
        with log.open('rb') as stream:
            stream.seek(max(0, os.fstat(stream.fileno()).st_size - 65536))
            for line in stream:
                try:
                    row = json.loads(line)
                    if 0 <= now - row['timestamp'] < 86400 and isinstance(row[field], bool):
                        samples.append(row)
                except (ValueError, TypeError, KeyError):
                    continue
    except OSError:
        pass
    return samples


def report(log):
    samples = recent_samples(log, 'api')
    now = time.time()
    print('Office Letter System — laporan operasional 24 jam')
    if os.getenv('REACHABILITY_LOG'):
        remote = recent_samples(Path(os.environ['REACHABILITY_LOG']), 'reachable')
        status = 'tidak diketahui'
        if remote and now - remote[-1]['timestamp'] <= 2400:
            status = 'online' if remote[-1]['reachable'] else 'tidak terjangkau'
        print('VPS via HTTPS', status, '| pemeriksaan', len(remote),
              '| gagal', sum(not row['reachable'] for row in remote))
    print('Pemeriksaan tercatat', len(samples), 'dari sekitar 48')
    print('API tersedia', sum(row['api'] for row in samples),
          '| gagal', sum(not row['api'] for row in samples))
    if not samples or now - samples[-1]['timestamp'] > 2400:
        print('Status terbaru tidak diketahui. Periksa VPS dan cron.')
        return False
    last = samples[-1]
    print('API terakhir', 'online' if last['api'] else 'offline')
    print('Backup terverifikasi', last.get('latest_backup') or 'tidak ditemukan',
          '|', 'sesuai jadwal' if last.get('backup_current') else 'perlu diperiksa')
    print('Enkripsi backup', 'aktif' if last.get('encrypted') else 'belum terkonfirmasi')
    print('Salinan eksternal dan uji restore', 'OK' if last.get('offsite_ok') else 'perlu diperiksa',
          '| verifikasi', last.get('last_restore') or 'belum terkonfirmasi')
    print('Penyimpanan backup', 'cukup' if last.get('disk_ok') else 'perlu diperiksa')
    return last.get('healthy', False)


def remote_probe():
    target = urlsplit(os.environ['VPS_URL'])
    if target.scheme != 'https' or not target.hostname or target.username or target.path not in ('', '/'):
        raise ValueError('Gunakan origin HTTPS VPS')
    conn = http.client.HTTPSConnection(target.hostname, target.port, timeout=10)
    try:
        conn.request('GET', '/api/health')
        response = conn.getresponse()
        ok = response.status == 200 and json.loads(response.read(4096)).get('status') == 'ok'
    except (ValueError, OSError, http.client.HTTPException, AttributeError):
        ok = False
    finally:
        conn.close()
    print(json.dumps(dict(timestamp=time.time(), reachable=ok)))
    return ok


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
    for _ in range(60):
        if probe()[0]:
            break
        time.sleep(1)
    else:
        raise RuntimeError('Aplikasi belum pulih setelah backup')
    key = sealed.key_file([root])
    sealed.seal(archive, destination, key)
    verify_encrypted(destination, key)
    (destination / 'verified').touch()
    print('Verified', destination)
    return destination


def offsite(root):
    path = Path(os.environ['BACKUP_OFFSITE']).resolve(strict=True)
    if (not path.is_mount() or path == Path('/') or path.stat().st_dev == root.stat().st_dev or
            path.stat().st_mode & 0o077 or root in path.parents or path in root.parents or
            Path(__file__).resolve().parents[1] in (path, *path.parents)):
        raise RuntimeError('Periksa mount eksternal privat di perangkat terpisah')
    return path


def verify_encrypted(directory, key):
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder)
        verify(sealed.unseal(directory, work, key), work)


def record(root, archive=None):
    with tempfile.NamedTemporaryFile(mode='w', dir=root, delete=False) as handle:
        json.dump(dict(ok=bool(archive), archive=archive.name if archive else None, time=time.time()), handle)
    os.replace(handle.name, root / '.recovery.json')


def exercise(root, destination, key, scheduled=False):
    external = offsite(root)
    copy = external / destination.name
    if not copy.exists():
        sealed.replicate(destination, copy)
    if not copy.is_dir() or copy.is_symlink() or (copy / 'sha256').is_symlink() or (copy / 'verified').is_symlink():
        raise ValueError('Invalid external archive')
    if not (copy / 'sha256').is_file() or (copy / 'sha256').stat().st_size != 64:
        raise ValueError('Invalid external checksum')
    if (copy / 'sha256').read_bytes() != (destination / 'sha256').read_bytes():
        raise ValueError('External checksum differs from primary')
    verify_encrypted(copy, key)
    (copy / 'verified').touch()
    if scheduled:
        prune(external, copy)
        prune(root, destination)
    record(root, destination)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['monitor', 'load', 'backup', 'scheduled-backup', 'rehearse', 'verify', 'report', 'remote', 'maintain', 'rotate-external'])
    parser.add_argument('--archive', type=Path)
    args = parser.parse_args()
    if args.action == 'load':
        return load()
    if args.action == 'maintain':
        return maintain()
    if args.action == 'rotate-external':
        rotate_logs(Path('/var/log'), external=True)
        return True
    if args.action == 'report':
        return report(Path(os.getenv('MONITOR_LOG', '/var/log/nosurat-monitor.log')))
    if args.action == 'remote':
        return remote_probe()
    root = Path(os.environ['BACKUP_ROOT'])
    if args.action == 'monitor' and os.getenv('REQUIRE_MOUNT') == '1' and not root.is_mount():
        return monitor(None)
    root = root.resolve(strict=True)
    if root == Path('/') or root.stat().st_mode & 0o077 or Path(__file__).resolve().parents[1] in [root, *root.parents]:
        parser.error('Gunakan direktori privat 0700 di luar repositori')
    if args.action == 'monitor':
        return monitor(root)
    with (root / '.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if os.getenv('REQUIRE_MOUNT') == '1' and not root.is_mount():
            raise RuntimeError('Mount backup tidak tersedia')
        if args.action == 'verify':
            if not args.archive or args.archive.is_symlink() or args.archive.resolve().parent != root:
                parser.error('Pilih --archive di dalam BACKUP_ROOT')
            directory = args.archive.resolve()
            if (directory / sealed.BUNDLE).exists():
                verify_encrypted(directory, sealed.key_file([root]))
            else:
                with tempfile.TemporaryDirectory() as folder:
                    verify(directory, Path(folder))
            return True
        record(root)
        key = sealed.key_file([root, Path(os.environ['BACKUP_OFFSITE']).resolve()])
        if args.action == 'rehearse':
            items = [(p, stamp) for p, stamp in archives(root) if (p / sealed.BUNDLE).is_file()]
            if not items:
                raise RuntimeError('Belum ada backup terenkripsi')
            destination = max(items, key=lambda row: row[1])[0]
            sealed.checked(destination)
        else:
            with tempfile.TemporaryDirectory() as folder:
                if min(shutil.disk_usage(p).free for p in (root, folder)) < 1024**3:
                    raise RuntimeError('Ruang backup kurang dari 1 GiB')
                destination = backup(root, Path(folder))
        exercise(root, destination, key, scheduled=args.action == 'scheduled-backup')
    return True


if __name__ == '__main__':
    sys.exit(0 if main() else 1)
