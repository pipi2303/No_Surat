"""Read-only spot check. Report counts and flags only, never return log lines."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import subprocess
import sys

if __package__:
    from .operations import retention_cutoff, rotated_files
else:
    from operations import retention_cutoff, rotated_files

SERVICES = ('app', 'postgres', 'migrate', 'prepare-uploads')


def file_counts(directory, cutoff, external=False):
    names = ('reachability',) if external else ('monitor', 'backup', 'maintenance')
    counts = {}
    for name in names:
        log = directory / ('nosurat-' + name + '.log')
        paths = list(rotated_files(log))
        if log.is_symlink():
            raise ValueError('unexpected symlink')
        if log.is_file():
            paths.append(log)
        counts[name] = dict(files=len(paths), expired=sum(p.stat().st_mtime < cutoff for p in paths))
    return counts


def docker(*args):
    return subprocess.run(['docker', *args], check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, timeout=45, text=True).stdout.strip()


def expired_output(container, cutoff):
    # Until is applied by the daemon. Include stderr because pg and Node log there too.
    result = subprocess.run(['docker', 'logs', '--until', str(int(cutoff)), container],
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=45, check=True)
    return bool(result.stdout)


def inspect_project(project, cutoff):
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]*', project):
        raise ValueError('invalid project')
    listing = docker('ps', '-a', '--no-trunc', '--filter', 'label=com.docker.compose.project=' + project,
                     '--format', '{{.ID}} {{.Label "com.docker.compose.service"}}')
    services = {}
    audit = None
    for line in listing.splitlines():
        container, service = line.split()
        if service not in SERVICES:
            continue
        if not re.fullmatch(r'[0-9a-f]{64}', container):
            raise ValueError('invalid id')
        config = docker('inspect', '--format',
                        '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}',
                        container)
        if config != 'json-file 10m 3':
            raise ValueError('unbounded logs')
        group = services.setdefault(service, dict(containers=0, expired=0))
        group['containers'] += 1
        group['expired'] += int(expired_output(container, cutoff))
        if service == 'postgres':
            if audit is not None:
                raise ValueError('ambiguous database')
            query = """BEGIN READ ONLY;
SET LOCAL statement_timeout='20s';
SET LOCAL row_security=off;
SELECT count(*) FROM public.audit_logs
WHERE created_at < (CURRENT_TIMESTAMP - INTERVAL '3 months')::timestamp;
COMMIT;"""
            audit = int(docker('exec', container, 'sh', '-c',
                               'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "$1"',
                               'audit', query))
    if 'app' not in services or audit is None:
        raise ValueError('missing project services')
    return services, audit


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument('--project', help='Compose project name on the VPS')
    mode.add_argument('--external', action='store_true', help='Check only the external monitor host')
    args = parser.parse_args()
    cutoff = retention_cutoff(datetime.now()).timestamp()
    try:
        files = file_counts(Path('/var/log'), cutoff, args.external)
        report = dict(files=files)
        issues = any(not v['files'] or v['expired'] for v in files.values())
        if args.project:
            services, audit = inspect_project(args.project, cutoff)
            report.update(docker=services, expired_audit=audit)
            issues = issues or bool(audit) or any(v['expired'] for v in services.values())
    except (OSError, ValueError, subprocess.SubprocessError):
        print('Pemeriksaan tidak lengkap. Periksa akses, proyek, batas log dan database.', file=sys.stderr)
        return 2
    print(json.dumps(report))
    return int(issues)


if __name__ == '__main__':
    sys.exit(main())
