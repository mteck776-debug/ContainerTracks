# Allotrac helper (home server)

Fetches the day's jobs from Allotrac for the MRF Life **Run Sheet** so nobody has to copy and paste.

```
Run Sheet button  →  Firebase (allotrac/request)  →  this script  →  Allotrac
Run Sheet fills   ←  Firebase (allotrac/result)   ←  page text
```
It also runs by itself each morning (AUTO_TIME) and fills the sheet if it is still empty for that day.

## Set up (Windows now, same steps on the Pi later)
1. Install Node.js (LTS). On the Pi: `sudo apt install nodejs npm`.
2. In this folder: `npm install` then `npx playwright install chromium`
   (on the Pi, `sudo apt install chromium` and set `CHROME_PATH=/usr/bin/chromium` in `.env` instead).
3. Firebase console → Project settings → Service accounts → **Generate new private key**.
   Save the file here as `service-account.json`. Keep it private (it is git-ignored).
4. Copy `.env.example` to `.env`, fill in `ALLOTRAC_USER` and `ALLOTRAC_PASS` (a dedicated Allotrac login is best).
5. Publish the updated `firestore.rules` from the repo root in Firebase (adds the `allotrac` collection).
6. Test: `node allotrac-fetch.js --once` (set `HEADLESS=false` in `.env` to watch). It writes `last-fetch.txt`.
7. Run it for real: `node allotrac-fetch.js`. Keep it running with Task Scheduler (Windows, "at log on") or a systemd service (Pi).

The Allotrac password only ever lives in `.env` on the server.
