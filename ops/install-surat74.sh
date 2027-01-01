#!/bin/bash
set -euo pipefail
umask 077
test "$(id -u)" = 0
test "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' dev-app.surat)" = dev-app-surat
test "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' dev-app.surat-db)" = dev-app-surat
command -v gpg >/dev/null
root=/var/backups/dev-app.surat
base=/opt/dev-app.surat/ops
conf=/etc/nosurat
install -d -m700 "$root" "$base" "$conf"
test -e "$conf/backup.key" || ( set -C; openssl rand -hex 32 > "$conf/backup.key" )
install -m600 operations.py sealed.py recovery.py audit-prune.sql log_age.py security74.py surat74.py "$base/"
cat > "$conf/ops.env" <<'ENV'
APP_CONTAINER=dev-app.surat
DB_CONTAINER=dev-app.surat-db
APP_PORT=3174
BACKUP_ROOT=/var/backups/dev-app.surat
BACKUP_KEY_FILE=/etc/nosurat/backup.key
VPS_URL=https://surat.raksadigital.com
TZ=Asia/Jakarta
ENV
cat > "$base/job" <<'JOB'
#!/bin/bash
set -eu
umask 077
set -a
. /etc/nosurat/ops.env
set +a
cd /opt/dev-app.surat/ops
case "$1" in
 monitor) log=monitor ;;
 maintain) log=maintenance ;;
 scheduled-backup|rehearse) log=backup ;;
 report|preview|drill) exec python3 -B surat74.py "$1" ;;
 *) exit 2 ;;
esac
exec >>"/var/log/nosurat-$log.log" 2>&1
if [ "$1" = monitor ]; then
 python3 -B surat74.py proxy >> /var/log/nosurat-reachability.log
fi
exec python3 -B surat74.py "$1"
JOB
chmod 700 "$base/job"
cat > /etc/systemd/system/nosurat@.service <<'UNIT'
[Unit]
Description=Office Letter System %i
After=docker.service network-online.target
[Service]
Type=oneshot
UMask=0077
ExecStart=/opt/dev-app.surat/ops/job %i
TimeoutStartSec=3h
PrivateTmp=true
UNIT
timer() {
 cat > "/etc/systemd/system/nosurat-$1.timer" <<UNIT
[Unit]
Description=Office Letter System $1 (WIB)
[Timer]
Unit=nosurat@$1.service
OnCalendar=$2 Asia/Jakarta
AccuracySec=1s
Persistent=$3
[Install]
WantedBy=timers.target
UNIT
}
timer scheduled-backup '*-*-01 02:15:00' true
timer rehearse '*-*-08,15,22,28 03:15:00' false
timer monitor '*-*-* *:00,30:00' false
timer report '*-*-* 07:15:00' false
timer maintain '*-*-* 07:20:00' true
chmod 644 /etc/systemd/system/nosurat@.service /etc/systemd/system/nosurat-{scheduled-backup,rehearse,monitor,report,maintain}.timer
systemctl daemon-reload
systemctl start nosurat@monitor.service
"$base/job" preview
systemctl enable --now nosurat-{scheduled-backup,rehearse,monitor,report,maintain}.timer
systemctl list-timers 'nosurat-*' --no-pager
