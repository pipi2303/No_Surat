#!/bin/bash
set -euo pipefail
umask 077
base=/opt/dev-app.surat/ops
test "$(id -u)" = 0
test -f "$base/surat74.py"
id clamav >/dev/null
command -v setpriv >/dev/null
command -v clamscan >/dev/null
install -m600 security74.py "$base/security74.py"
cp -p "$base/surat74.py" previous-surat74.py
install -m600 surat74.py "$base/surat74.py"
if ! "$base/job" preview >/dev/null; then
 cp -p previous-surat74.py "$base/surat74.py"
 exit 1
fi
cat > /etc/systemd/system/nosurat-security.service <<'UNIT'
[Unit]
Description=Office Letter System - daily container audit and ClamAV
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -B /opt/dev-app.surat/ops/security74.py
PrivateTmp=true
NoNewPrivileges=yes
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/backups/dev-app.surat
RestrictAddressFamilies=AF_UNIX
UMask=0077
Nice=15
CPUQuota=75%
MemoryMax=3G
TimeoutStartSec=30min
UNIT
cat > /etc/systemd/system/nosurat-security.timer <<'UNIT'
[Unit]
Description=Office Letter System - daily security checks (WIB)
[Timer]
OnCalendar=*-*-* 05:30:00 Asia/Jakarta
AccuracySec=1min
Persistent=true
[Install]
WantedBy=timers.target
UNIT
chmod 644 /etc/systemd/system/nosurat-security.{timer,service}
systemctl daemon-reload
systemctl enable --now nosurat-security.timer
scan_status=0
systemctl start nosurat-security.service || scan_status=$?
"$base/job" preview
systemctl show nosurat-security.service -p Result -p ExecMainStatus
systemctl list-timers nosurat-security.timer --no-pager
exit "$scan_status"
