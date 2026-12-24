'use strict';
/*  MAMS (Coex / Allotrac) truck tracker for MRF Life - part of the home helper.
 *  Signs in to Allotrac, asks the Tracker page's own calls for every truck's position, driver, logged-on status and current job
 *  about once a minute, and writes them to Firestore  cleanaway/mams  (MRF Life's Tracker tab -> MAMS draws them).
 *  MAMS_PROBE=1 logs the raw field names once per truck (to see what Allotrac sends).
 *  Read only. Uses ALLOTRAC_USER / ALLOTRAC_PASS from .env. Optional: MAMS_SECONDS=60, MAMS_FROM=4, MAMS_TO=19, MAMS_TRACK=off
 */
const path = require('path');
const ORIGIN = process.env.MAMS_ORIGIN || 'https://coex.allotrac.com.au';
const PAGE = ORIGIN + '/index.php?module=tracker';
const AJAX = '/index.php?module=tracker&controller=ajax&tmpl=ajax&task=';

function start(db, E, log, headless) {
  const every = Math.max(20, +(E.MAMS_SECONDS || 60)) * 1000;
  const hFrom = +(E.MAMS_FROM || E.CLEANAWAY_FROM || 4), hTo = +(E.MAMS_TO || E.CLEANAWAY_TO || 19);
  const doc = db.collection('cleanaway').doc('mams');
  const countVisits = require('./visits').makeCounter(db, 'visits-mams-');
  let ctx = null, page = null, busy = false, lastErr = ''; const probed = {}, jobMem = {};
  const withinHours = () => { const h = new Date().getHours(); return h >= hFrom && h < hTo; };

  async function open() {
    if (ctx) return;
    const { chromium } = require('playwright');
    ctx = await chromium.launchPersistentContext(path.join(__dirname, 'mams-profile'), {
      headless, viewport: { width: 1200, height: 800 }, ...(E.CHROME_PATH ? { executablePath: E.CHROME_PATH } : {}), args: ['--no-sandbox']
    });
    page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(30000);
  }
  async function close() { try { if (ctx) await ctx.close(); } catch (e) {} ctx = page = null; }

  async function login() {
    log('MAMS tracker: signing in to Allotrac');
    await page.goto(PAGE, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500);
    const pw = page.locator('input[type=password]:visible');
    if (!(await pw.count())) return;                                           // already signed in
    if (!E.ALLOTRAC_USER || !E.ALLOTRAC_PASS) throw new Error('Allotrac asked for a login but ALLOTRAC_USER / ALLOTRAC_PASS are not in .env');
    await page.locator('input[type=text]:visible, input[type=email]:visible, input:not([type]):visible').first().fill(E.ALLOTRAC_USER);
    await pw.first().fill(E.ALLOTRAC_PASS);
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(3000);
    if (await page.locator('input[type=password]:visible').count()) throw new Error('Allotrac login was refused (wrong user/password?)');
  }
  /* the Tracker page's own ajax calls; answers are JSON (even though labelled text/html) and HTML when signed out */
  const ask = (task, params) => page.evaluate(async ([base, task, params]) => {
    const res = await fetch(base + task + (params ? '&' + params : ''), { credentials: 'include', headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' } });
    const text = await res.text();
    try { return { j: JSON.parse(text) }; } catch (e) { return { bad: res.status + ' not JSON' }; }
  }, [AJAX.replace(/task=$/, 'task='), task, params]);
  const pad = n => String(n).padStart(2, '0');
  const dmy = d => pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear();
  const strip = s => String(s || '').replace(/<br\s*\/?\s*>/gi, ', ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
  const seenMs = s => { if (!s) return 0; const t = Date.parse(String(s).replace(' ', 'T') + '+10:00'); return isNaN(t) ? 0 : t; };   // Brisbane time, no zone given

  async function readTrucks() {
    if (!page.url().startsWith(ORIGIN)) await page.goto(PAGE, { waitUntil: 'domcontentloaded' });
    const d = dmy(new Date());
    return ask('loadTrucksLocation', `tracker_historydate=${d}&tracker_historydate2=${d}&tracker_historytime=00:00&tracker_historytime2=23:59`);
  }
  async function poll() {
    if (busy) return; busy = true;
    try {
      await open();
      let r = await readTrucks();
      if (r.bad || !Array.isArray(r.j)) { await login(); r = await readTrucks(); }
      if (r.bad || !Array.isArray(r.j)) throw new Error('Allotrac did not return trucks (' + (r.bad || 'unexpected answer') + ')');
      const raw = r.j.filter(x => x.history_gps && /^-?\d/.test(String(x.history_gps)));
      if (E.MAMS_PROBE && !probed.loc && raw[0]) { probed.loc = 1; log('MAMS probe location keys: ' + JSON.stringify(Object.fromEntries(Object.entries(raw[0]).map(([k, v]) => [k, /token|device|phone|mobile|pass|key|secret/i.test(k) ? '[hidden]' : String(v).slice(0, 60)]))).slice(0, 1500)); }
      /* who is logged on, and what each logged-on truck is doing now */
      const on = {};
      try { const o = await ask('loadTruckOnlineStatus', 'truckIDs=' + raw.map(x => x.TruckID).join(',')); (o.j || []).forEach(x => { on[x.truck_id] = !x.logout_time; }); } catch (e) {}
      const trucks = [];
      for (const x of raw) {
        const [lat, lon] = String(x.history_gps).split(',').map(Number);
        if (!isFinite(lat) || !isFinite(lon)) continue;
        const t = {
          id: x.TruckID, name: String(x.identifier || x.FleetName || x.LicencePlate || x.TruckID), rego: String(x.LicencePlate || ''), type: String(x.FleetName || ''),
          lat, lon, speed: Math.round((+x.Speed || 0) * 10) / 10, heading: x.Heading == null ? '' : String(x.Heading), street: '', seen: seenMs(x.lastrecorded),
          driver: [x.FirstNames, x.LastName].filter(Boolean).join(' '), loggedOn: !!on[x.TruckID], job: ''
        };
        if (t.loggedOn) {
          try {
            const j = (await ask('loadTruckCurrentJob', `tracker_historydate=${dmy(new Date())}&truck_id=${x.TruckID}`)).j;
            if (E.MAMS_PROBE && !probed[x.TruckID] && j) { probed[x.TruckID] = 1; const red = o => JSON.stringify(o, (k, v) => /token|device|phone|mobile|pass|key|secret/i.test(k) ? '[hidden]' : (typeof v === 'string' ? v.slice(0, 160) : v)); log('MAMS probe job ' + t.name + ': ' + red(j).slice(0, 1800)); }
            if (j && (j.origin || j.status)) {
              const place = String(j.origin || '').split(/<br/i)[0].replace(/<[^>]+>/g, '').trim(), town = (place.split(/\s+-\s+/).pop() || place).trim();
              const im = /BIN-\s*(.+?)\s+x\s*\d/i.exec(String(j.items || '')), raw = (im ? im[1] : String(j.items || '').replace(/^\s*\d+\s*m3\s*/i, '')).trim();
              const item = raw.replace(/GLASSMIXED/i, 'Glass Mixed').replace(/\w\S*/g, w => w[0].toUpperCase() + w.slice(1).toLowerCase());
              t.cur = { id: String(j.idJobCustomer || ''), item, from: town, st: strip(j.status) };
            }
            if (j && (j.status || j.origin)) t.job = [strip(j.status), strip(j.origin) && 'from ' + strip(j.origin), strip(j.destination) && 'to ' + strip(j.destination)].filter(Boolean).join(' · ').slice(0, 220);
          } catch (e) {}
        }
        trucks.push(t);                                                          // phone tokens and device ids from the raw answer are never kept
      }
      /* last job completed: when a truck's job changes (or ends), the time it was first seen at the delivery site for the old one, else now */
      trucks.forEach(t => {
        const m = jobMem[t.id] || (jobMem[t.id] = {}), c = t.cur;
        if (c && c.id !== m.id){ if (m.id) m.done = { at: m.deliv || Date.now(), from: m.from, item: m.item }; m.id = c.id; m.deliv = 0; }
        else if (!c && m.id){ m.done = { at: m.deliv || Date.now(), from: m.from, item: m.item }; m.id = ''; m.deliv = 0; }
        if (c){ m.from = c.from; m.item = c.item; if (!m.deliv && /atDelivery|unloading/i.test(c.st)) m.deliv = Date.now(); }
        if (m.done){ t.lastDone = m.done.at; t.lastDoneFrom = m.done.from; t.lastDoneItem = m.done.item; }
      });
      await doc.set({ at: Date.now(), checked: Date.now(), ok: true, error: '', trucks });
      await countVisits(trucks).catch(e => log('MAMS visits:', String(e.message || e).slice(0, 150)));
      if (lastErr) { log('MAMS tracker: back to normal'); lastErr = ''; }
    } catch (e) {
      const msg = String(e.message || e).slice(0, 250);
      if (msg !== lastErr) log('MAMS tracker:', msg); lastErr = msg;
      await doc.set({ checked: Date.now(), ok: false, error: msg }, { merge: true }).catch(() => {});
      await close();
    } finally { busy = false; }
  }
  setInterval(() => { if (withinHours()) poll(); else if (ctx) close(); }, every);
  if (withinHours()) poll();
  log(`MAMS tracker on: every ${every / 1000}s between ${hFrom}:00 and ${hTo}:00`);
}
module.exports = { start };
