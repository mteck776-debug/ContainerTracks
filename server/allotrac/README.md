# Allotrac helper (home server)

Fetches the day's jobs from Allotrac for the MRF Life **Run Sheet** so nobody has to copy and paste.

```
Run Sheet button  →  Firebase (allotrac/request)  →  this script  →  Allotrac
Run Sheet fills   ←  Firebase (allotrac/result)   ←  page text
```
It also runs by itself each morning from AUTO_TIME (04:00) for today's date, but only if there is no run sheet for today yet (it retries every 15 minutes until AUTO_UNTIL if Allotrac fails). The Run Sheet then fills itself the next time MRF Life is open.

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

## Cleanaway truck tracker (optional, same helper)

Add to `.env`:

```
CLEANAWAY_USER=your ECHO username
CLEANAWAY_PASS=your ECHO password
```

Restart `node allotrac-fetch.js`. The helper then signs in to https://muni.cleanaway.com.au/web, reads every truck's position about
once a minute (04:00-19:00 by default) and writes it to Firestore `cleanaway/trucks`. MRF Life's **Cleanaway** tab shows the map.
Optional settings: `CLEANAWAY_CONTRACT=105` (Cairns), `CLEANAWAY_SECONDS=60`, `CLEANAWAY_FROM=4`, `CLEANAWAY_TO=19`.
The office picks which trucks to show with **Choose trucks** on the tab. Publish the updated `firestore.rules` (it adds `cleanaway`).

Recovery Way visits: on the Cleanaway tab press **Set Recovery Way spot** and click the yard on the map (the radius defaults to 200 m and can be changed
under Choose trucks & regos). The helper then counts each truck's visits every day (stored in Firestore `cleanaway/visits-YYYY-MM-DD`). Copy the new `cleanaway.js` and restart the helper.

## MAMS tracker (Tracker tab → MAMS)
If `ALLOTRAC_USER` / `ALLOTRAC_PASS` are set, the helper also reads the MAMS (Coex) Tracker page every 60s between 4:00 and 19:00 and writes `cleanaway/mams`.
Optional in `.env`: `MAMS_SECONDS=60`, `MAMS_FROM=4`, `MAMS_TO=19`, `MAMS_TRACK=off` (turn it off). Visits to Recovery Way are counted for both fleets by `visits.js`.

PTS (Portsmith Weighbridge) visits: on the PTS Dashboard Admin screen (`index.html?weighbridge-admin`) press **Set PTS spot** and click the weighbridge on the map. `cleanaway.js` then counts Cleanaway trucks at that spot into `cleanaway/visits-wb-DATE`, separate from the Recovery Way counts. Copy the updated `visits.js` and `cleanaway.js` to the home server and restart.
