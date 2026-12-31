"""Offline repository and Compose template checks. No live credentials or containers."""
import argparse
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys

if __package__:
    from .preflight import ROOT, inspect_template, inspect_release
else:
    from preflight import ROOT, inspect_template, inspect_release


MARKERS = re.compile(rb'-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|(?:AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[a-zA-Z0-9]{36,}|github_pat_[a-zA-Z0-9_]{60,}')
SENSITIVE = re.compile(rb"(?im)^[ \t]*(?:export[ \t]+)?(?:SQL_(?:WEB_|ADMIN_)?PASSWORD|INITIAL_ADMIN_PASSWORD|GMAIL_APP_PASSWORD|RESEND_API_KEY|MFA_ENCRYPTION_KEY|TENANT_RESET_SMTP|GEMINI_API_KEY)[ \t]*=[ \t]*([^\r\n]*)")


def sensitive_name(path):
    name = path.name.lower()
    return ((name.startswith('.env') and name != '.env.example') or
            name in {'production.env','id_rsa','id_ed25519','credentials.json','.npmrc'} or
            path.suffix.lower() in {'.pem','.key','.p12','.pfx','.gpg','.kbx','.dump'})


def sensitive_data(data, path):
    if MARKERS.search(data):
        return True
    # dotenv syntax does not apply to named Python arguments.
    if path.suffix == '.py':
        return False
    for value in SENSITIVE.findall(data):
        value = value.strip().strip(b"'\"")
        if path.suffix == '.md' and b'"password":"REPLACE_WITH_SMTP_SECRET"' in value:
            continue
        if value and not value.startswith((b'$', b'process.env.', b'os.environ', b'#')):
            return True
    return False


def inspect_files(root, staged):
    args = (['diff','--cached','--name-only','--diff-filter=ACMRT','-z'] if staged else
            ['ls-files','-z','--cached','--others','--exclude-standard'])
    names = subprocess.check_output(['git',*args],cwd=root).split(b'\0')
    risky = matches = 0
    for raw in filter(None,names):
        name = os.fsdecode(raw)
        path = root/name
        if sensitive_name(path):
            risky += 1
            continue
        if staged:
            data = subprocess.check_output(['git','cat-file','blob',':'+name],cwd=root,stderr=subprocess.DEVNULL)
        else:
            if path.is_symlink() or not path.is_file() or name.startswith('memory/'):
                continue
            data = path.read_bytes()
        if sensitive_data(data, path):
            matches += 1
    if risky or matches:
        return [f'Berkas sensitif kandidat rilis: {risky}. Berkas dengan pola rahasia: {matches}.']
    return []


def staged_files():
    errors = inspect_files(ROOT,True)
    if subprocess.run(['git','diff','--cached','--check'],cwd=ROOT,capture_output=True).returncode:
        errors.append('Periksa git diff --cached --check.')
    return errors


def repository():
    errors = inspect_files(ROOT,False)
    env = ROOT/'.env.production'
    if env.exists() or env.is_symlink():
        errors.append('Ada .env.production dalam direktori proyek. Gunakan berkas produksi di luar repo.')
        if env.lstat().st_mode & 0o077:
            errors.append('Izin .env.production mengizinkan akses grup atau pengguna lain.')
    if subprocess.run(['git','diff','--check','HEAD'],cwd=ROOT,capture_output=True).returncode:
        errors.append('Periksa git diff --check HEAD.')
    return errors


def template():
    env = dict(PATH=os.environ['PATH'], HOME=str(Path.home()), SQL_USER='qa_owner',
               SQL_PASSWORD=secrets.token_hex(24), SQL_DB_NAME='qa_release',
               SQL_WEB_PASSWORD=secrets.token_hex(24), MFA_ENCRYPTION_KEY=secrets.token_hex(32),
               APP_URL='https://surat.company.id', GMAIL_APP_PASSWORD=secrets.token_hex(8),
               GMAIL_USER='qa@example.org', INITIAL_ADMIN_PASSWORD=secrets.token_hex(16),
               INITIAL_ADMIN_EMAIL='qa@example.org')
    result = subprocess.run(['docker','compose','--env-file',os.devnull,'-f',str(ROOT/'docker-compose.yml'),
                             'config','--format','json'],env=env,capture_output=True,timeout=45)
    if result.returncode:
        return ['Gagal merender template Compose sintetis.']
    config = json.loads(result.stdout)
    return inspect_template(config,fresh=True) + inspect_release(config)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--staged',action='store_true')
    args = parser.parse_args()
    blocked = False
    checks = [('Git staging',staged_files)] if args.staged else [
        ('Repositori lokal',repository),('Git staging',staged_files),('Compose sintetis',template)]
    for label,check in checks:
        try:
            issues = check()
        except (ValueError,TypeError,KeyError,AttributeError,OSError,subprocess.SubprocessError):
            issues = ['Pemeriksaan tidak selesai. Periksa Git, Docker Compose dan izin.']
        print(label, 'GAGAL' if issues else 'LULUS')
        for issue in issues:
            print('-',issue)
        blocked |= bool(issues)
    if not args.staged:
        print('NO-GO lokal' if blocked else 'Pemeriksaan lokal lulus. Bukti host produksi tetap diperlukan.')
    sys.exit(int(blocked))
