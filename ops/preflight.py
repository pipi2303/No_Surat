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

if __package__:
    from . import sealed
else:
    import sealed

ROOT = Path(__file__).resolve().parents[1]


def email(value):
    return bool(re.fullmatch(r'[^@\s]+@[^@\s]+\.[^@\s]+', value or ''))


def inspect_release(config):
    """Additional checks on the resolved Compose model, never return field values."""
    services = config['services']
    app = services['app']
    web = app['environment']
    migration = services['migrate']['environment']
    database = services['postgres']['environment']
    errors = []
    for name in ('app', 'postgres', 'migrate', 'prepare-uploads'):
        logging = services.get(name, {}).get('logging') or {}
        options = logging.get('options') or {}
        if (logging.get('driver') != 'json-file' or options.get('max-size') != '10m'
                or str(options.get('max-file')) != '3'):
            errors.append('Periksa batas ukuran log Docker untuk ' + name + '.')
    if any(service.get('privileged') or service.get('network_mode') == 'host' or
           any('docker.sock' in str(volume) for volume in service.get('volumes', []))
           for service in services.values()):
        errors.append('Periksa hak istimewa, jaringan host dan socket Docker.')
    for name in ('app','migrate'):
        service = services[name]
        if (service['environment'].get('NODE_ENV') != 'production' or
                not service.get('read_only') or service.get('user') != '1000:1000' or
                'ALL' not in service.get('cap_drop', []) or service.get('cap_add') or
                not any(v in ('no-new-privileges:true','no-new-privileges=true')
                        for v in service.get('security_opt', []))):
            errors.append('Periksa isolasi container ' + name + '.')
    if (not re.fullmatch(r'(?:[1-9]|[1-4][0-9]|50)',web.get('DB_POOL_MAX') or '') or
            web.get('PORT') != '3000' or any(str(p.get('target')) != '3000' for p in app.get('ports', []))):
        errors.append('Periksa port aplikasi dan DB_POOL_MAX.')
    if (not database.get('POSTGRES_DB') or not database.get('POSTGRES_USER') or
            any(e.get('SQL_HOST') != 'postgres' or e.get('SQL_DB_NAME') != database['POSTGRES_DB']
                for e in (web,migration)) or
            migration.get('SQL_USER') != database['POSTGRES_USER'] or
            migration.get('SQL_PASSWORD') != database.get('POSTGRES_PASSWORD') or
            migration.get('SQL_USER') in ('nosurat_runtime','nosurat_web') or
            len((migration.get('SQL_PASSWORD') or '').strip()) < 24 or
            len((web.get('SQL_PASSWORD') or '').strip()) < 24):
        errors.append('Cocokkan koneksi PostgreSQL dan gunakan sandi database minimal 24 karakter.')
    if any(web.get(k) for k in ('INITIAL_ADMIN_PASSWORD','SQL_WEB_PASSWORD','SQL_ADMIN_PASSWORD',
                                'POSTGRES_PASSWORD','BACKUP_KEY_FILE')):
        errors.append('Hapus kredensial bootstrap, backup dan pemilik database dari container web.')
    values = [migration.get('SQL_PASSWORD'),web.get('SQL_PASSWORD'),migration.get('INITIAL_ADMIN_PASSWORD'),
              web.get('MFA_ENCRYPTION_KEY'),web.get('GMAIL_APP_PASSWORD'),web.get('RESEND_API_KEY')]
    secrets = [v.strip() for v in values if v]
    if (len(set(secrets)) != len(secrets) or any(len(set(v)) < 2 or
            re.match(r'(?i)^(changeme|replace[-_ ]?me|your[-_ ]|example[-_ ])',v) for v in secrets)):
        errors.append('Ganti kredensial contoh, berulang atau digunakan ulang.')
    if ((web.get('RESET_MAIL_PROVIDER') == 'gmail' and
         (not email(web.get('GMAIL_USER')) or not (web.get('GMAIL_APP_PASSWORD') or '').strip())) or
        (web.get('RESET_MAIL_PROVIDER') == 'resend' and
         (not email(web.get('RESET_EMAIL_FROM')) or re.search(r'\s',web.get('RESEND_API_KEY') or '')))):
        errors.append('Periksa format pengirim email dan kredensial penyedia.')
    try:
        overrides = json.loads(web.get('TENANT_RESET_SMTP') or '{}')
        if not isinstance(overrides,dict) or any(
            not re.fullmatch('[a-z0-9][a-z0-9-]{0,47}',slug) or not isinstance(entry,dict)
            or set(entry) - {'from','host','port','password'} or not email(entry.get('from'))
            or not isinstance(entry.get('password'),str) or not entry['password'].strip()
            or not re.fullmatch('[a-zA-Z0-9.-]+',entry.get('host','smtp.gmail.com'))
            or entry.get('port',465) not in (465,587) for slug,entry in overrides.items()):
            raise ValueError()
    except (TypeError,ValueError):
        errors.append('Periksa format TENANT_RESET_SMTP tanpa menampilkan isinya.')
    return errors


def inspect_backup(primary, remote, key, config):
    errors = []
    if (not remote.is_mount() or remote == Path('/') or not remote.is_dir() or
            remote.stat().st_mode & 0o077 or ROOT in (remote,*remote.parents) or
            primary in remote.parents or remote in primary.parents or not primary.exists() or
            primary.stat().st_dev == remote.stat().st_dev):
        errors.append('Mount eksternal wajib privat dan pada filesystem berbeda dari backup utama.')
    try:
        checked = sealed.key_file([primary, remote], key)
        secret = checked.read_text().strip()
        if len(set(secret)) < 2 or any(secret.lower() == str(v).strip().lower()
                for svc in config['services'].values() for v in svc.get('environment',{}).values()):
            errors.append('Kunci backup harus acak dan terpisah dari rahasia aplikasi.')
    except (OSError,ValueError):
        errors.append('Periksa GnuPG, lokasi, pemilik, izin dan format kunci backup.')
    return errors


def inspect_template(config, fresh=False):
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
    owner_otp = env.get('OWNER_EMAIL_OTP', 'false')
    check(owner_otp in ('true', 'false') and
          (owner_otp != 'true' or (env.get('PLATFORM_OWNER_UID') or '').strip()),
          'Periksa OWNER_EMAIL_OTP dan UID pemilik platform.')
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
              email(migration.get('INITIAL_ADMIN_EMAIL')) and
              not migration['INITIAL_ADMIN_EMAIL'].endswith('.local'), 'Periksa admin awal.')
    if env.get('RESET_MAIL_PROVIDER') == 'gmail':
        check(env.get('GMAIL_USER') and env.get('GMAIL_APP_PASSWORD'), 'Pengirim Gmail belum lengkap.')
    else:
        check(env.get('RESET_MAIL_PROVIDER') == 'resend' and env.get('RESEND_API_KEY') and
              env.get('RESET_EMAIL_FROM'), 'Konfigurasi pengirim reset belum lengkap.')
    return errors


def inspect_config(config, backup, fresh=False):
    errors = inspect_template(config, fresh)
    if (not backup.is_dir() or not backup.is_mount() or backup == Path('/') or
            backup.stat().st_mode & 0o077 or ROOT in (backup, *backup.parents)):
        errors.append('Siapkan mount backup privat di luar repo dan verifikasi tujuan eksternalnya.')
    return errors


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--env-file', type=Path, required=True)
    parser.add_argument('--backup-root', type=Path, required=True)
    parser.add_argument('--offsite', type=Path, default=Path('/mnt/nosurat-offsite'))
    parser.add_argument('--backup-key', type=Path, default=Path('/etc/nosurat/backup.key'))
    parser.add_argument('--audit-images',action='store_true')
    parser.add_argument('--fresh', action='store_true')
    args = parser.parse_args()
    path = args.env_file.resolve(strict=True)
    if args.env_file.is_symlink() or path.stat().st_uid != os.geteuid() or ROOT in path.parents or not path.is_file() or stat.S_IMODE(path.stat().st_mode) & 0o077:
        print('Gunakan file env privat di luar repo dengan izin 0600.')
        return 1
    # Only use settings from the selected file, not inherited application secrets.
    result = subprocess.run(['docker', 'compose', '--env-file', str(path), '-f',
                             str(ROOT / 'docker-compose.yml'), 'config', '--format', 'json'],
                            capture_output=True, env={k: os.environ[k] for k in ('HOME','PATH') if k in os.environ})
    if result.returncode:
        print('Compose gagal. Periksa SQL_DB_NAME, SQL_USER, SQL_PASSWORD, SQL_WEB_PASSWORD, MFA_ENCRYPTION_KEY dan APP_URL.')
        return 1
    config = json.loads(result.stdout)
    errors = inspect_config(config, args.backup_root.resolve(), args.fresh)
    errors.extend(inspect_release(config))
    errors.extend(inspect_backup(args.backup_root.resolve(), args.offsite.resolve(), args.backup_key, config))
    if (ROOT / '.env.production').exists():
        errors.append('Pisahkan .env.production dari direktori rilis.')
    if not args.fresh and config['services']['migrate']['environment'].get('INITIAL_ADMIN_PASSWORD'):
        errors.append('Kosongkan sandi bootstrap setelah instalasi awal.')
    for message in errors:
        print(message)
    if not errors and args.audit_images:
        project = config['name']
        cmd = [sys.executable, '-B', str(ROOT/'ops/audit_release.py')]
        for name in ('app','migrate','prepare-uploads'):
            cmd.extend(['--image',config['services'][name].get('image') or project+'-'+name])
        cmd.extend(['--postgres',config['services']['postgres'].get('image') or project+'-postgres'])
        if subprocess.run(cmd).returncode:
            return 1
    if not errors:
        print('Konfigurasi lolos. Verifikasi host, TLS, email dan restore tetap diperlukan.')
    return int(bool(errors))


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError, TypeError, AttributeError):
        sys.exit('Pemeriksaan gagal. Periksa file, izin dan format Compose.')
