# MRF Life data server (replaces Firestore)

A small Node server on the Raspberry Pi that stores MRF Life's data in one SQLite file (`~/mrf-data/mrf.db`) and sends live updates to every open screen.
Nothing about the amount of data is limited except the Pi's disk. Set up in stages: Firebase keeps running for anything not yet moved.

## What protects it
- Only the Cloudflare Tunnel is public; the server listens on `127.0.0.1` only (no open router ports).
- **Invoices** and **site figures** need a login. Passwords are scrypt-hashed, 5 wrong tries locks that email+device for 15 minutes, sessions end after 30 min idle (12 h max).
- Yard data stays open like before (no login), but only the known collections, only from the MRF Life site (Origin/CORS check), with request limits (300/min per device) and size limits.
- Site people see only their own sites; only the Pi's own scripts (machine key, accepted only from the Pi itself) can write site figures.
- Invoice logins/edits/deletes are written to an audit log: `node admin.js audit`.
- Nightly backup to `~/mrf-data/backups` (14 days kept) and an hourly one to `~/mrf-data/backups/hourly` (gzipped, 7 days kept). `~/mrf-data` is private to your user.

## 1. Install (on the Pi)
```
cd ~/ContainerTracks      # clone it first if it isn't there: git clone https://github.com/mteck776-debug/ContainerTracks
git pull
cd server/api && bash install.sh
node admin.js add you@example.com admin        # asks for a password (10+ characters)
node admin.js add someone@example.com site CA,SF   # a person who may only see sites CA and SF
node admin.js list
```
Other commands: `passwd <email>`, `disable <email>`, `enable <email>`, `remove <email>`, `audit [n]`. "Forgot password" = you reset it with `passwd`.
Check it: `curl http://127.0.0.1:8787/health`  ->  `{"ok":true}`.   Logs: `journalctl -u mrf-api@$USER -f`.

## 2. Domain + Cloudflare Tunnel
1. Buy a domain (e.g. mrflife.com) and add it to a free Cloudflare account (change the domain's nameservers to the two Cloudflare gives you).
2. On the Pi:
```
curl -L https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null
echo "deb [signed-by=/usr/share/keyrings/cloudflare-main.gpg] https://pkg.cloudflare.com/cloudflared any main" | sudo tee /etc/apt/sources.list.d/cloudflared.list
sudo apt update && sudo apt install cloudflared
cloudflared tunnel login
cloudflared tunnel create mrf
cloudflared tunnel route dns mrf api.mrflife.com
```
3. `sudo mkdir -p /etc/cloudflared`, then create `/etc/cloudflared/config.yml` (use the tunnel id printed by `create`):
```
tunnel: <TUNNEL-ID>
credentials-file: /home/<you>/.cloudflared/<TUNNEL-ID>.json
ingress:
  - hostname: api.mrflife.com
    service: http://127.0.0.1:8787
  - service: http_status:404
```
4. `sudo cloudflared --config /etc/cloudflared/config.yml service install` then `curl https://api.mrflife.com/health`.
5. In the Cloudflare dashboard for the domain: SSL/TLS = Full, and add a rate-limit/WAF rule if you like (free tier has basic ones).

## 3. Point the app at it
Edit `pi-config.js` in the repo:
```
window.PI_CONFIG = { url: 'https://api.mrflife.com', routes: ['invoices', 'sitestats'] };
```
Phase 1 moves just Invoices and Sites. Sign in with the accounts made by `admin.js` (Firebase email accounts are no longer used for those tabs).
Later phases add more collection names to `routes` (trackers, cleanaway, allotrac, then the yard data). Removing a name sends it back to Firebase.

## 4. Point the Pi scripts at it
`naus_invoices_sync.py` and `naus_site_stats.py` (naus-reports) use the server when `PI_API` is set. Add to the archive service environment (or `~/.profile`):
```
PI_API=http://127.0.0.1:8787
```
They read the machine key from `~/mrf-data/machine.key` automatically. Test: `PI_API=http://127.0.0.1:8787 python3 naus_site_stats.py --months 14`.

## Tests
`cd server/api && node test.js`  (runs the server on a temporary folder and checks sign-in, permissions, live updates, limits).

## Phase 2: helpers and trackers
The Pi helpers (Allotrac run sheet, Cleanaway and MAMS trackers, naus listener) talk to this server with the machine key instead of Firestore:
`mrf-helper.service` sets `PI_API` and `PI_ROUTES=allotrac,cleanaway`; `naus-listener.service` sets `PI_API`.
Order matters: move the helpers first, then add the same collection names to `routes` in `pi-config.js` (so the app reads what the helpers now write).
Copy the existing documents once with `mrf_migrate.py allotrac cleanaway nausButtons nausSites nausRequests` (naus-reports folder).

## naus reports (query service)
`naus.js` reads the naus archive (`~/naus-reports/naus.db`, written by the hourly pull) read-only and answers report-builder queries: `GET /naus/meta`, `POST /naus/query` (sign-in needed; site accounts only see their own sites) and `GET /naus/tickets` (MRF tickets without prices, used to match the yard's loads).
If the archive is somewhere else, add `NAUS_DB=/path/to/naus.db` to `~/mrf-data/api.env` and restart the service.
