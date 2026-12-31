"""Verify an application candidate locally without loading production credentials or deploying."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]


def version(root):
    package = json.loads((root / 'package.json').read_text())
    lock = json.loads((root / 'package-lock.json').read_text())
    release = package['version']
    if package['name'] != 'nosurat' or not re.fullmatch(r'\d+\.\d+\.\d+(?:-rc\.[1-9]\d*)?', release):
        raise ValueError('Nama atau versi No Surat tidak valid.')
    for metadata in (lock, lock['packages']['']):
        if metadata['version'] != release or metadata['name'] != package['name']:
            raise ValueError('Versi package-lock.json berbeda dari package.json.')
    for group in ('dependencies', 'devDependencies'):
        if package[group] != lock['packages'][''][group]:
            raise ValueError('Daftar dependensi berbeda dari package-lock.json.')
    return release


def steps(release, cached_db=False, minutes=None):
    python = [sys.executable, '-B']
    app = 'nosurat-rc:' + release
    postgres = 'nosurat-postgres-rc:' + release
    images = ['--image', app, '--postgres', postgres]
    tests = sorted(str(path.relative_to(ROOT)) for path in (ROOT/'tests').glob('*.test.*')
                   if path.suffix in ('.ts', '.mjs', '.js', '.cjs'))
    if not tests:
        raise ValueError('Tes Node tidak ditemukan.')
    yield 'Repositori dan Compose', ['npm','run','check:release']
    yield 'TypeScript', ['npm','run','lint']
    yield 'Unit Node', ['node','--import','tsx','--test',*tests]
    yield 'Unit Python', python + ['-m','unittest','discover','-s','tests','-p','test_*.py']
    yield 'Build dan regresi', ['npm','run','test:e2e']
    yield 'Pemulihan terenkripsi', ['npm','run','test:recovery','--','--encrypted']
    yield 'Image aplikasi', ['docker','build','-t',app,'.']
    yield 'Image PostgreSQL', ['docker','build','-t',postgres,'ops/postgres']
    yield 'Audit Trivy', python + ['ops/audit_release.py',*images] + (['--offline'] if cached_db else [])
    yield 'Compose terisolasi', python + ['tests/release_smoke.py',*images]
    if minutes is not None:
        yield 'Stabilitas', ['npm','run','test:stability','--','--minutes',str(minutes)]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cached-db', action='store_true', help='Use cached Trivy advisories only')
    parser.add_argument('--minutes',type=int,help='Include a stability test lasting 3 to 60 minutes')
    args = parser.parse_args()
    if args.minutes is not None and not 3 <= args.minutes <= 60:
        parser.error('--minutes harus antara 3 dan 60')
    label = 'Metadata kandidat'
    start = time.monotonic()
    try:
        release = version(ROOT)
        print('No Surat',release,flush=True)
        for label, command in steps(release,args.cached_db,args.minutes):
            print('>>>',label,flush=True)
            subprocess.run(command,cwd=ROOT,check=True)
            print('LULUS',label,flush=True)
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        print('NO-GO lokal —',label, type(error).__name__,file=sys.stderr)
        return 1
    if args.cached_db:
        print('Audit memakai cache Trivy. Perbarui advisori sebelum rilis.')
    print('LULUS lokal',release,round(time.monotonic()-start),'detik. Verifikasi host dan UAT tetap diperlukan.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
