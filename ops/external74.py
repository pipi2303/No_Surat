"""Publish only verified ciphertext on the VPS, or pull it from an authorized Mac."""
from datetime import datetime, timezone
import grp
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
from zoneinfo import ZoneInfo

if __package__:
    from . import operations as op, sealed
else:
    import operations as op
    import sealed

OUT = Path('/var/lib/nosurat-export')
LOCAL = Path.home() / 'Library/Application Support/OfficeLetterSystem'
NAME = r'surat-[0-9]{8}T[0-9]{6}Z'
SSH = ['/usr/bin/ssh','-F',str(Path.home()/'.ssh/kc74/config'),'-o','BatchMode=yes',
       '-o','StrictHostKeyChecking=yes','-o','ConnectTimeout=12','kc74']


def index(root):
    return sorted((p for p, ts in op.archives(root)
                   if (p / sealed.BUNDLE).is_file() and ts.timestamp() <= time.time()), reverse=True)


def publish(root=Path('/var/backups/dev-app.surat')):
    gid = grp.getgrnam('pipi').gr_gid
    OUT.mkdir(mode=0o700, exist_ok=True)
    if OUT.is_symlink() or OUT.stat().st_uid != os.geteuid() or OUT.stat().st_mode & 0o027:
        raise RuntimeError('Unsafe export path')
    os.chown(OUT, 0, gid)
    OUT.chmod(0o750)
    entries = index(root)
    if not entries:
        raise RuntimeError('No verified archive')
    lines = []
    for p in entries:
        sealed.checked(p)
        dest = OUT / p.name
        if not dest.exists():
            sealed.replicate(p, dest)
            (dest / 'verified').touch()
        sealed.checked(dest)
        if (p/'sha256').read_bytes() != (dest/'sha256').read_bytes():
            raise RuntimeError('Export differs')
        for f in (dest/sealed.BUNDLE, dest/'sha256'):
            os.chown(f, 0, gid)
            f.chmod(0o640)
        os.chown(dest, 0, gid)
        dest.chmod(0o750)
        lines.append(p.name + ' ' + (p/'sha256').read_text())
    with tempfile.NamedTemporaryFile(mode='w', dir=OUT, delete=False) as out:
        out.write('\n'.join(lines)+'\n')
        os.fchown(out.fileno(),0,gid)
        os.fchmod(out.fileno(),0o640)
    os.replace(out.name, OUT/'index')
    op.prune(OUT, OUT/entries[0].name)


def pull(root):
    listing = subprocess.check_output(SSH + ['cat '+str(OUT/'index')], timeout=25, text=True)
    if not listing.strip():
        raise ValueError('Empty index')
    latest = None
    for line in listing.splitlines():
        if not re.fullmatch(NAME + ' [0-9a-f]{64}', line):
            raise ValueError('Invalid index')
        name, digest = line.split()
        ts = datetime.strptime(name,'surat-%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc)
        if ts.timestamp() > time.time():
            raise ValueError('Future timestamp')
        latest = max(ts, latest) if latest else ts
        dest = root/name
        if dest.exists():
            sealed.checked(dest)
            if not (dest/'verified').is_file() or (dest/'verified').is_symlink():
                raise ValueError('Missing local verification')
            if (dest/'sha256').read_text() != digest:
                raise ValueError('Local checksum mismatch')
            continue
        with tempfile.TemporaryDirectory(dir=root) as tmp:
            stage = Path(tmp)/'bundle'
            stage.mkdir(mode=0o700)
            with (stage/sealed.BUNDLE).open('xb') as f:
                subprocess.run(SSH+['cat '+str(OUT/name/sealed.BUNDLE)], stdout=f, check=True, timeout=3600)
            (stage/'sha256').write_text(digest)
            sealed.checked(stage)
            (stage/'verified').touch()
            stage.rename(dest)
    # Calculate retention from WIB timestamps, even when the Mac travels.
    os.environ['TZ']='Asia/Jakarta'
    time.tzset()
    items = index(root)
    if items:
        op.prune(root, items[0])
    return latest


def current(latest, now):
    due = op.month_index(now) - int(now.day == 1 and now.hour < 6)
    return op.month_index(latest.astimezone(now.tzinfo)) >= due


def check(root):
    status = dict(timestamp=time.time(), reachable=None, backup='failed')
    try:
        status['reachable'] = monitor(root)
        latest = pull(root)
        status['latest'] = latest.isoformat()
        status['backup'] = 'current' if current(latest, datetime.now(ZoneInfo('Asia/Jakarta'))) else 'stale'
    finally:
        with tempfile.NamedTemporaryFile('w', dir=root, delete=False) as out:
            json.dump(status, out)
        os.replace(out.name, root/'status.json')
        print(json.dumps(status))
    return status['reachable'] and status['backup'] == 'current'



def monitor(root):
    os.environ['VPS_URL']='https://surat.raksadigital.com'
    os.environ['TZ']='Asia/Jakarta'
    time.tzset()
    daily = root / ('https-' + datetime.now(ZoneInfo('Asia/Jakarta')).date().isoformat() + '.jsonl')
    import contextlib
    with daily.open('a') as f, contextlib.redirect_stdout(f):
        ok = op.remote_probe()
    for f in root.glob('https-*.jsonl'):
        if re.fullmatch('https-[0-9]{4}-[0-9]{2}-[0-9]{2}.jsonl', f.name) and not f.is_symlink() and \
                f.stat().st_mtime < op.retention_cutoff(datetime.now()).timestamp():
            f.unlink()
    return ok


def main():
    os.umask(0o077)
    if sys.argv[1:] == ['publish']:
        publish()
        return
    if sys.argv[1:] != ['check']:
        raise ValueError('Expected publish or check')
    LOCAL.mkdir(mode=0o700,parents=True,exist_ok=True)
    if LOCAL.is_symlink() or LOCAL.stat().st_mode & 0o077:
        raise PermissionError('Private directory required')
    return 0 if check(LOCAL) else 1


if __name__ == '__main__':
    sys.exit(main())
