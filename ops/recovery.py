"""Backup or verify No Surat using PostgreSQL client tools and a local upload directory."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess

os.umask(0o077)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('operation', choices=['backup', 'verify'])
parser.add_argument('archive', type=Path)
parser.add_argument('--uploads', type=Path, default=Path('uploads'))
parser.add_argument('--container', help='Use the PostgreSQL tools inside this local database container')
parser.add_argument('--database', help='New verification database, must start with nosurat_check_')
args = parser.parse_args()
root = args.archive.resolve()
source = os.environ.get('PGDATABASE')
if not source:
    parser.error('Set PGDATABASE, PGHOST, PGPORT and PGUSER for PostgreSQL client tools')


prefix = ['docker', 'exec', '-i', args.container] if args.container else []
user = ['-U', os.environ.get('PGUSER', 'postgres')] if args.container else []


def query(database, sql):
    return subprocess.check_output(prefix + ['psql'] + user + [ '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1',
                                    '-d', database, '-c', sql], text=True).strip()


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            result.update(chunk)
    return result.hexdigest()


def snapshot(database):
    tables = query(database, "SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename NOT IN ('login_sessions', 'admin_invitations', 'password_resets') ORDER BY tablename").splitlines()
    if not tables or any(not re.fullmatch('[a-z_][a-z_0-9]*', table) for table in tables):
        raise ValueError('Missing or unexpected table name')
    # Keep all counts in one statement and one PostgreSQL snapshot, even in Docker.
    counts_sql = ' UNION ALL '.join(
        f"""SELECT '{table}' AS name, count(*) AS n FROM public."{table}" """ for table in tables)
    counts = json.loads(query(database, f'SELECT json_object_agg(name,n) FROM ({counts_sql}) AS totals'))
    files = json.loads(query(database, "SELECT coalesce(json_agg(stored_name ORDER BY id),'[]') FROM letter_attachments"))
    if any(not re.fullmatch('[a-zA-Z0-9_.-]+', name) or name in ('.', '..') for name in files):
        raise ValueError('Invalid attachment path')
    return {'counts': counts, 'files': files}


version = int(query(source, 'SHOW server_version_num')) // 10000
for tool in ['pg_dump', 'pg_restore']:
    client = subprocess.check_output(prefix + [tool, '--version'], text=True)
    if int(client.split()[2].split('.')[0]) != version:
        parser.error(f'Use PostgreSQL {version} client tools or specify --container')


if args.operation == 'backup':
    if os.environ.get('GCS_BUCKET'):
        parser.error('This tool covers local uploads only. Export GCS objects separately.')
    root.mkdir(mode=0o700)
    (root / 'uploads').mkdir()
    before = snapshot(source)
    with (root / 'database.dump').open('xb') as out:
        subprocess.run(prefix + ['pg_dump'] + user + ['--format=custom',
                       '--exclude-table-data=public.login_sessions', '--exclude-table-data=public.admin_invitations', '--exclude-table-data=public.password_resets', source], stdout=out, check=True)
    checks = {'database.dump': digest(root / 'database.dump')}
    for name in before['files']:
        path = args.uploads / name
        if path.is_symlink() or not path.is_file():
            raise ValueError('Missing attachment or symbolic link')
        shutil.copyfile(path, root / 'uploads' / name)
        checks['uploads/' + name] = digest(path)
        if digest(root / 'uploads' / name) != checks['uploads/' + name]:
            raise ValueError('Attachment changed during backup')
    if snapshot(source) != before:
        raise ValueError('Database changed during backup. Pause writes and retry in a fresh directory.')
    (root / 'manifest.json').write_text(json.dumps({'snapshot': before, 'checks': checks}, indent=2))
    print('Backup complete', before['counts'])
else:
    db = args.database or ''
    if not re.fullmatch('nosurat_check_[a-z0-9_]{1,40}', db) or db == source:
        parser.error('Use a new --database nosurat_check_NAME')
    manifest = json.loads((root / 'manifest.json').read_text())
    files = manifest['snapshot']['files']
    if not isinstance(files, list) or any(
        not isinstance(name, str) or not re.fullmatch('[a-zA-Z0-9_.-]+', name) or name in ('.', '..')
        for name in files
    ):
        raise ValueError('Invalid attachment list')
    required = {'database.dump'} | {'uploads/' + name for name in files}
    if set(manifest['checks']) != required:
        raise ValueError('Incomplete archive checksums')
    if (root / 'uploads').is_symlink():
        raise ValueError('Invalid archive directory')
    for name, expected in manifest['checks'].items():
        path = (root / name).resolve()
        if (root / name).is_symlink() or root not in path.parents or not path.is_file() or digest(path) != expected:
            raise ValueError('Archive checksum mismatch')
    if args.uploads.exists():
        parser.error('Use a fresh --uploads directory for verification')
    subprocess.run(prefix + ['createdb'] + user + [db], check=True)
    with (root / 'database.dump').open('rb') as dump:
        subprocess.run(prefix + ['pg_restore'] + user + ['--exit-on-error', '--single-transaction',
                       '--no-owner', '--no-privileges', '-d', db], stdin=dump, check=True)
    result = snapshot(db)
    if result != manifest['snapshot'] or query(db, 'SELECT count(*) FROM login_sessions') != '0':
        raise ValueError('Restored database mismatch or active session found')
    if query(db, "SELECT to_regclass('public.admin_invitations')") and query(db, 'SELECT count(*) FROM admin_invitations') != '0':
        raise ValueError('Restored database contains administrator invitations')
    if query(db, "SELECT to_regclass('public.password_resets')") and query(db, 'SELECT count(*) FROM password_resets') != '0':
        raise ValueError('Restored database contains password resets')
    args.uploads.mkdir(mode=0o700)
    for name in result['files']:
        shutil.copyfile(root / 'uploads' / name, args.uploads / name)
        if digest(args.uploads / name) != manifest['checks']['uploads/' + name]:
            raise ValueError('Restored attachment mismatch')
    print('Restore verified', db, result['counts'], 'sessions=0')
