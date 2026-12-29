"""Read-only checks for the single-host Compose deployment. Never print secrets."""
import argparse
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]


def inspect_config(config, backup, fresh=False):
    services = config['services']
    app = services['app']
    env = app['environment']
    migration = services['migrate']['environment']
    db = services['postgres']
    errors = []

    def check(ok, message):
        if not ok:
            errors.append(message)

    url = env.get('APP_URL') or ''
    host = urlsplit(url).hostname or ''
    check(url in ('https://' + host, 'https://' + host + '/') and
          re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}', host)
          and not host.endswith(('.example.org', '.invalid', '.local', '.test')),
          'APP_URL harus memakai domain HTTPS produksi tanpa path.')
    origins = (env.get('ALLOWED_ORIGINS') or '').split(',')
    check(all(not origin.strip() or origin.strip() == 'https://' + host for origin in origins),
          'Tinjau ALLOWED_ORIGINS untuk deployment satu domain.')
    check(env.get('TRUST_PROXY_HOPS') == '1', 'Template Nginx memerlukan satu proxy.')
    check(env.get('MFA_REQUIRE_ADMINS') == 'true' and
          re.fullmatch('[0-9a-fA-F]{64}', env.get('MFA_ENCRYPTION_KEY') or ''),
          'Gunakan kunci MFA tetap 32 byte dalam format hex dan wajibkan MFA admin.')
    password = env.get('SQL_PASSWORD') or ''
    check(env.get('SQL_USER') == 'nosurat_web' and len(password) >= 24 and
          password == migration.get('SQL_WEB_PASSWORD') and password != migration.get('SQL_PASSWORD'),
          'Periksa pemisahan kredensial web dan migrasi.')
    check(not db.get('ports') and len(app.get('ports', [])) == 1 and
          app['ports'][0].get('host_ip') == '127.0.0.1' and
          str(app['ports'][0].get('published')) == '8080', 'Periksa port database dan loopback Nginx 8080.')
    check(app.get('user') == '1000:1000' and app.get('read_only') and 'ALL' in app.get('cap_drop', []),
          'Periksa UID, filesystem dan kapabilitas container.')
    check(not env.get('GCS_BUCKET'), 'Backup lokal tidak mencakup GCS.')
    if fresh:
        check(12 <= len(migration.get('INITIAL_ADMIN_PASSWORD') or '') <= 128 and
              '@' in (migration.get('INITIAL_ADMIN_EMAIL') or '') and
              not migration['INITIAL_ADMIN_EMAIL'].endswith('.local'), 'Periksa admin awal.')
    if env.get('RESET_MAIL_PROVIDER') == 'gmail':
        check(env.get('GMAIL_USER') and env.get('GMAIL_APP_PASSWORD'), 'Pengirim Gmail belum lengkap.')
    else:
        check(env.get('RESET_MAIL_PROVIDER') == 'resend' and env.get('RESEND_API_KEY') and
              env.get('RESET_EMAIL_FROM'), 'Konfigurasi pengirim reset belum lengkap.')
    check(backup.is_dir() and backup.is_mount() and backup != Path('/') and
          not backup.stat().st_mode & 0o077 and ROOT not in (backup, *backup.parents),
          'Siapkan mount backup privat di luar repo dan verifikasi tujuan eksternalnya.')
    return errors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--backup-root', type=Path, required=True)
    parser.add_argument('--fresh', action='store_true')
    args = parser.parse_args()
    path = args.env_file.resolve(strict=True)
    if ROOT in path.parents or not path.is_file() or stat.S_IMODE(path.stat().st_mode) & 0o077:
        print('Gunakan file env privat di luar repo dengan izin 0600.')
        return 1
    # Only use settings from the selected file, not inherited application secrets.
    result = subprocess.run(['docker', 'compose', '--env-file', str(path), '-f',
                             str(ROOT / 'docker-compose.yml'), 'config', '--format', 'json'],
                            capture_output=True, env={k: os.environ[k] for k in ('HOME','PATH') if k in os.environ})
    if result.returncode:
        print('Compose gagal. Periksa SQL_DB_NAME, SQL_USER, SQL_PASSWORD, SQL_WEB_PASSWORD, MFA_ENCRYPTION_KEY dan APP_URL.')
        return 1
    errors = inspect_config(json.loads(result.stdout), args.backup_root.resolve(), args.fresh)
    for message in errors:
        print(message)
    if not errors:
        print('Konfigurasi lolos. Verifikasi host, TLS, email dan restore tetap diperlukan.')
    return int(bool(errors))


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        sys.exit('Pemeriksaan gagal. Periksa file, izin dan format Compose.')
