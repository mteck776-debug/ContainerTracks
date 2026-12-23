#!/bin/bash
# Installs the MRF Life data server on the Pi.   cd ~/ContainerTracks/server/api && bash install.sh
set -e
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Installing Node.js..."; curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs; }
sudo apt-get install -y sqlite3 build-essential python3 >/dev/null
npm install --omit=dev
mkdir -p ~/mrf-data && chmod 700 ~/mrf-data
chmod +x backup.sh
U="$(id -un)"
sudo cp mrf-api.service "/etc/systemd/system/mrf-api@.service"
sudo cp mrf-backup.service "/etc/systemd/system/mrf-backup@.service"
sudo cp mrf-backup.timer "/etc/systemd/system/mrf-backup@.timer"
sudo cp mrf-backup-hourly.service "/etc/systemd/system/mrf-backup-hourly@.service"
sudo cp mrf-backup-hourly.timer "/etc/systemd/system/mrf-backup-hourly@.timer"
sudo systemctl daemon-reload
sudo systemctl enable --now "mrf-api@$U.service" "mrf-backup@$U.timer" "mrf-backup-hourly@$U.timer"
sleep 2
curl -s http://127.0.0.1:8787/health && echo "  <- the data server is running"
echo
echo "Next: create your admin account:   node admin.js add you@example.com admin"
echo "Then see README.md for the Cloudflare Tunnel step."
