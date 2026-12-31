"""Compare the npm lockfile and local image packages with the Trivy advisory database."""
import argparse
from collections import Counter
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def summarize(report):
    results = report.get('Results') or []
    if not any(r.get('Packages') for r in results):
        raise ValueError('No package inventory')
    counts = Counter()
    for result in results:
        for item in result.get('Vulnerabilities') or []:
            counts[item['Severity']] += 1
    return counts


def inspect_image(tag, application):
    metadata = json.loads(subprocess.check_output(['docker','image','inspect',tag],timeout=45))[0]
    image = metadata['Id']
    print(tag, image[:19], flush=True)
    if application:
        config = metadata['Config']
        if config.get('User') not in ('node','1000','1000:1000') or not config.get('Healthcheck'):
            raise ValueError('Expected non-root user and healthcheck')
        if any(entry.partition('=')[0] in {'SQL_PASSWORD','MFA_ENCRYPTION_KEY','INITIAL_ADMIN_PASSWORD',
               'GMAIL_APP_PASSWORD','SQL_WEB_PASSWORD','RESEND_API_KEY','TENANT_RESET_SMTP'}
               for entry in config.get('Env',[])):
            raise ValueError('Unexpected credentials in image')
    return image


def scan(kind, target):
    options = ['--image-src','docker'] if kind == 'image' else ['--include-dev-deps']
    cmd = ['trivy',kind,'--scanners','vuln','--offline-scan','--skip-db-update','--skip-java-db-update',
           '--disable-telemetry','--list-all-pkgs','--no-progress','--format','json',*options,target]
    data = json.loads(subprocess.check_output(cmd,timeout=300))
    counts = summarize(data)
    print(' '.join(f'{s}={counts[s]}' for s in ['CRITICAL','HIGH','MEDIUM','LOW','UNKNOWN']),flush=True)
    return bool(counts['CRITICAL'] or counts['HIGH'])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--image',action='append',required=True)
    parser.add_argument('--postgres',required=True)
    parser.add_argument('--offline',action='store_true',help='Use the existing local Trivy database')
    args = parser.parse_args()
    if not args.offline:
        subprocess.run(['trivy','image','--download-db-only','--disable-telemetry','--no-progress'],
                       check=True,timeout=600)
    with tempfile.TemporaryDirectory() as folder:
        for filename in ('package.json','package-lock.json'):
            shutil.copyfile(ROOT/filename,Path(folder)/filename)
        print('npm lockfile (including dev)',flush=True)
        blocked = scan('fs',folder)
    scanned = set()
    for tag in [*args.image,args.postgres]:
        image = inspect_image(tag,tag!=args.postgres)
        if image not in scanned:
            blocked |= scan('image',image)
            scanned.add(image)
    if blocked:
        print('NO-GO: tinjau advisori HIGH atau CRITICAL sebelum rilis.')
    return int(blocked)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (OSError,subprocess.SubprocessError,ValueError,KeyError,IndexError,TypeError):
        sys.exit('NO-GO: periksa image lokal, isolasi runtime, paket dan database Trivy.')
