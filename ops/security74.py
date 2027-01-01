"""Read-only checks scoped to Office Letter System. Never print inspect data or customer files."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

APP = 'dev-app.surat'
DB = APP + '-db'
STATUS = Path('/var/backups/dev-app.surat/.security.json')


def inspect(name):
    raw = subprocess.check_output(['docker', 'inspect', '--type', 'container', name], timeout=20)
    data = json.loads(raw)[0]
    if data['Config']['Labels'].get('com.docker.compose.project') != 'dev-app-surat':
        raise ValueError('Wrong project')
    return data


def checks(app, db):
    host = app['HostConfig']
    ports = host.get('PortBindings') or {}
    attached = list(db['NetworkSettings']['Networks'])
    results = {
        'non_root': app['Config']['User'] in ('1000:1000', 'node', '1000'),
        'read_only': host['ReadonlyRootfs'],
        'drop_all': 'ALL' in (host.get('CapDrop') or []),
        'no_new_privileges': any(x in ('no-new-privileges', 'no-new-privileges:true')
                                 for x in host.get('SecurityOpt') or []),
        'loopback': ports == {'3000/tcp': [{'HostIp': '127.0.0.1', 'HostPort': '3174'}]},
        'db_private': not db['HostConfig'].get('PortBindings') and attached == ['dev-app-surat_internal'],
        'app_pid_limit': 0 < (host.get('PidsLimit') or 0) <= 192,
    }
    for name, data in (('app', app), ('postgres', db)):
        host = data['HostConfig']
        results[name + '_health'] = data['State'].get('Health', {}).get('Status') == 'healthy'
        results[name + '_isolation'] = not host['Privileged'] and host['NetworkMode'] != 'host' and \
            host['PidMode'] != 'host' and not host.get('Devices') and all(
                m['Type'] in ('volume', 'tmpfs') for m in data['Mounts'])
        results[name + '_logs'] = host['LogConfig']['Type'] == 'json-file' and \
            host['LogConfig']['Config'].get('max-size') == '10m' and host['LogConfig']['Config'].get('max-file') == '3'
    return results


def scan():
    # Use a tar stream from the non-root app. The scanner cannot open the Docker socket.
    cmd = ['setpriv', '--reuid=clamav', '--regid=clamav', '--clear-groups', '--no-new-privs',
           'clamscan', '--infected', '--max-filesize=512M', '--max-scansize=1024M',
           '--max-files=100000', '--alert-exceeds-max=yes', '-']
    with subprocess.Popen(['docker','exec','--user','1000:1000',APP,'tar','-cf','-',
                           'server.ts','src','dist','uploads'], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL) as producer:
        try:
            result = subprocess.run(cmd, stdin=producer.stdout, capture_output=True, timeout=1500)
        finally:
            producer.stdout.close()
            if producer.poll() is None:
                producer.terminate()
        if result.returncode == 1:
            return 'alert'
        if producer.wait() != 0 or result.returncode != 0 or b'Scanned files: 0' in result.stdout:
            return 'incomplete'
    return 'clean'


def summary(path=STATUS):
    try:
        data = json.loads(path.read_text())
        if not 0 <= time.time() - data['time'] < 26*3600:
            return 'Pemeriksaan keamanan belum diperbarui.'
        label = {'alert': 'ada peringatan, perlu ditinjau', 'clean': 'tidak ada deteksi',
                 'incomplete': 'pemeriksaan tidak lengkap'}[data['scan']]
        return 'ClamAV aplikasi dan lampiran: ' + label + '\nKontrol container gagal: ' + (
            ', '.join(data['failed']) or 'tidak ada')
    except (OSError, ValueError, TypeError, KeyError):
        return 'Hasil pemeriksaan keamanan belum tersedia.'


def main():
    os.umask(0o077)
    report = {'time': time.time(), 'scan':'incomplete', 'failed':['audit']}
    try:
        app, db = inspect(APP), inspect(DB)
        results = checks(app, db)
        report['failed'] = [name for name, ok in results.items() if not ok]
        print('Controls:',len(results),'Failed:',report['failed'],flush=True)
        if results['non_root'] and results['app_isolation']:
            report['scan'] = scan()
    finally:
        with tempfile.NamedTemporaryFile('w', dir=STATUS.parent, delete=False) as out:
            json.dump(report, out)
        os.replace(out.name, STATUS)
        print(summary())
    return int(report['scan'] != 'clean' or bool(report['failed']))


if __name__ == '__main__':
    sys.exit(main())
