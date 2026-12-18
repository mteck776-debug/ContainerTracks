#!/usr/bin/env bash
# One-shot setup of the MRF Life helper on a Raspberry Pi (Raspberry Pi OS 64-bit, Bookworm).
# Run from this folder:   bash pi-install.sh
set -e
cd "$(dirname "$0")"
DIR="$(pwd)"; ME="$(id -un)"

echo "== 1/5  Time zone (the 05:30 morning run and the 4:00-19:00 tracker window use the Pi's clock)"
sudo timedatectl set-timezone Australia/Brisbane

echo "== 2/5  Node.js 22 and Chromium"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
sudo apt-get install -y chromium || sudo apt-get install -y chromium-browser

echo "== 3/5  Helper packages (skipping Playwright's own browser - the Pi uses the system Chromium)"
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install --omit=dev

echo "== 4/5  .env"
[ -f .env ] || cp .env.example .env
CH="$(command -v chromium || command -v chromium-browser)"
if grep -q '^CHROME_PATH=' .env; then sed -i "s|^CHROME_PATH=.*|CHROME_PATH=$CH|" .env; else echo "CHROME_PATH=$CH" >> .env; fi
grep -q '^HEADLESS=' .env || echo 'HEADLESS=true' >> .env

echo "== 5/5  Background service (starts at boot, restarts if it stops)"
sed -e "s|@USER@|$ME|g" -e "s|@DIR@|$DIR|g" mrf-helper.service | sudo tee /etc/systemd/system/mrf-helper.service >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable mrf-helper

cat <<MSG

Done. Still to do (once):
  1. Put service-account.json in $DIR   (Firebase console -> Project settings -> Service accounts)
  2. Fill in the logins in $DIR/.env   (nano .env)
  3. STOP the helper on the Windows PC, then:  sudo systemctl start mrf-helper
  4. Watch it:  journalctl -u mrf-helper -f
MSG
