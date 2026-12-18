# Moving the helper to the Raspberry Pi 5

The helper (`allotrac-fetch.js`) runs the Allotrac run-sheet fetch plus the Cleanaway, MAMS and PTS trackers and visit counting. Nothing in the app changes - the website just keeps reading the same Firebase data.

## What you need
- Pi 5 (8 GB is plenty), the official 27 W power supply, a case with a fan or heatsink.
- Storage: a decent microSD (A2, 32 GB+) is fine; a USB SSD is more reliable for something that runs 24/7.
- Flash **Raspberry Pi OS (64-bit)** with Raspberry Pi Imager. In the Imager's settings set the hostname (e.g. `mrf-pi`), your user and password, Wi-Fi if needed, and **turn on SSH**.

## Steps
1. **Get the code onto the Pi** (SSH in, or use the desktop):
   ```
   sudo apt install -y git
   git clone https://github.com/mteck776-debug/ContainerTracks.git
   cd ContainerTracks/server/allotrac
   ```
   Later, to update: `git pull` in that folder, then `sudo systemctl restart mrf-helper`.
2. **Run the installer:** `bash pi-install.sh`  
   It sets the time zone to Brisbane, installs Node 22 and Chromium, installs the helper's packages, points `.env` at Chromium and installs the background service.
3. **Copy your two private files from the Windows PC** into `ContainerTracks/server/allotrac/` on the Pi (WinSCP, `scp`, or a USB stick):
   - `service-account.json`
   - `.env` (your Allotrac and Cleanaway logins and settings). If you copy it, keep the Pi's `CHROME_PATH=` line the installer wrote (not the Windows one).
   Do **not** copy the `*-profile` folders - saved browser sessions from Windows don't work on the Pi. The helper signs in again by itself using the logins in `.env`.
4. **Switch over - stop the Windows helper first.** Two helpers running at once would both write the same data and double-count visits. Close/stop it on the Windows PC (and disable its Task Scheduler entry), then on the Pi:
   ```
   sudo systemctl start mrf-helper
   journalctl -u mrf-helper -f
   ```
   You should see "Allotrac helper running", "Cleanaway: signing in" and "MAMS tracker: signing in", then no errors. Check the Tracker tab shows trucks "Updated just now".

## Day to day
| | |
|---|---|
| Watch the log | `journalctl -u mrf-helper -f` |
| Restart | `sudo systemctl restart mrf-helper` |
| Stop / start | `sudo systemctl stop mrf-helper` / `start` |
| Test one Allotrac fetch | `node allotrac-fetch.js --once` |
| Update | `git pull && sudo systemctl restart mrf-helper` |

It starts by itself after a power cut or reboot, and restarts itself if it crashes.

## Good to know
- **History is kept.** Visit counts and truck lists live in Firebase, not on the PC, so nothing is lost by moving.
- **Reaching the Pi from outside the house:** install Tailscale (`curl -fsSL https://tailscale.com/install.sh | sh`) or turn on Raspberry Pi Connect, so you can look at the logs from anywhere without opening router ports.
- **If a login needs to be done by eye** (a captcha, say): use the desktop version of Pi OS with a monitor or VNC, set `HEADLESS=false` in `.env`, run `node allotrac-fetch.js` by hand, sign in, then put `HEADLESS=true` back and start the service.
- **Back up** `.env` and `service-account.json` somewhere safe - they are the only two files that aren't in GitHub.
