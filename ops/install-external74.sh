#!/bin/bash
# Opt-in publishing of verified encrypted archives only. Never publish secrets.
set -euo pipefail
umask 077
test "$(id -u)" = 0
test "$(id -gn pipi)" = pipi
gid=$(id -g pipi)
test "$(getent passwd | awk -F: -v g="$gid" '$4==g {print $1}')" = pipi
test -z "$(getent group pipi |cut -d: -f4|tr ',' '\n'|grep -vx pipi || true)"
base=/opt/dev-app.surat/ops
install -m600 external74.py "$base/external74.py"
cat >/etc/systemd/system/nosurat-export.service <<'UNIT'
[Unit]
Description=Publish verified Office Letter System ciphertext for SSH retrieval
After=nosurat@scheduled-backup.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -B /opt/dev-app.surat/ops/external74.py publish
Environment=TZ=Asia/Jakarta
UMask=0077
PrivateTmp=true
NoNewPrivileges=true
ProtectHome=true
UNIT
cat >/etc/systemd/system/nosurat-export.timer <<'UNIT'
[Unit]
Description=Publish verified encrypted Office Letter System archives
[Timer]
OnCalendar=*-*-* 04:30:00 Asia/Jakarta
Persistent=true
[Install]
WantedBy=timers.target
UNIT
chmod 644 /etc/systemd/system/nosurat-export.{service,timer}
systemctl daemon-reload
systemctl start nosurat-export.service
systemctl enable --now nosurat-export.timer
systemctl show nosurat-export.service -p Result -p ExecMainStatus
