'use strict';
/*  Cleanaway (ECHO) truck tracker for MRF Life - part of the home helper.
 *  Keeps a browser signed in to https://muni.cleanaway.com.au/web, asks ECHO's own map call for every truck's position
 *  about once a minute and writes them to Firestore  cleanaway/trucks  (MRF Life's Cleanaway tab draws them).
 *  Read only. Needs in .env:  CLEANAWAY_USER, CLEANAWAY_PASS   (optional: CLEANAWAY_CONTRACT=105, CLEANAWAY_SECONDS=60,
 *  CLEANAWAY_FROM=4, CLEANAWAY_TO=19  = only poll between those hours, local time)
 */
const path = require('path');
const BASE = process.env.CLEANAWAY_BASE || 'https://muni.cleanaway.com.au/web';

function start(db, E, log, headless) {
  const contract = E.CLEANAWAY_CONTRACT || '105';
  const every = Math.max(20, +(E.CLEANAWAY_SECONDS || 60)) * 1000;
  const hFrom = +(E.CLEANAWAY_FROM || 4), hTo = +(E.CLEANAWAY_TO || 19);
  const doc = db.collection('cleanaway').doc('trucks');
  let ctx = null, page = null, busy = false, lastErr = '';
  const settingsDoc = db.collection('cleanaway').doc('settings');
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const metres = (a, b, c, d) => { const R = 6371000, r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b);
    const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  let vDay = '', vList = null, outCount = {};
  /* count each truck's visits to the yard spot (office sets it on the Cleanaway tab): in = first fix inside, out = two fixes in a row outside */
  async function countVisits(trucks) {
    const set = (await settingsDoc.get()).data(), y = set && set.yard;
    if (!y || y.lat == null) return;
    const key = dayKey(), ref = db.collection('cleanaway').doc('visits-' + key);
    if (vDay !== key) { vDay = key; vList = ((await ref.get()).data() || {}).visits || []; outCount = {}; }
    let changed = false; const now = Date.now();
    trucks.forEach(t => {
      if (!t.seen || now - t.seen > 15 * 60000) return;                      // no recent signal: leave things as they are
      const inside = metres(t.lat, t.lon, y.lat, y.lon) <= (y.r || 200), open = vList.find(v => v.n === t.name && !v.out);
      if (inside) { outCount[t.name] = 0; if (!open) { vList.push({ n: t.name, in: now, out: 0 }); changed = true; } }
      else if (open) { outCount[t.name] = (outCount[t.name] || 0) + 1; if (outCount[t.name] >= 2) { open.out = now; changed = true; } }
    });
    if (changed) await ref.set({ date: key, visits: vList, at: now });
  }

  const withinHours = () => { const h = new Date().getHours(); return h >= hFrom && h < hTo; };
  async function open() {
    if (ctx) return;
    const { chromium } = require('playwright');
    ctx = await chromium.launchPersistentContext(path.join(__dirname, 'cleanaway-profile'), {
      headless, viewport: { width: 1200, height: 800 }, ...(E.CHROME_PATH ? { executablePath: E.CHROME_PATH } : {}), args: ['--no-sandbox']
    });
    page = ctx.pages()[0] || await ctx.newPage(); page.setDefaultTimeout(30000);
  }
  async function close() { try { if (ctx) await ctx.close(); } catch (e) {} ctx = page = null; }

  async function login() {
    log('Cleanaway: signing in');
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000);
    const pw = page.locator('input[type=password]:visible');
    const un = page.locator('input[name*=user i]:visible, input[id*=user i]:visible, input[name*=email i]:visible, input[id*=email i]:visible, input[name*=login i]:visible, input[type=email]:visible');
    const shot = async () => { try { await page.screenshot({ path: path.join(__dirname, 'cleanaway-login.png') }); } catch (e) {} };
    if (!(await pw.count()) && !(await un.count())) { log('Cleanaway: no login form on', page.url()); await shot(); return; }   // looks signed in already
    if (!E.CLEANAWAY_USER || !E.CLEANAWAY_PASS) throw new Error('ECHO asked for a login but CLEANAWAY_USER / CLEANAWAY_PASS are not in .env');
    if (await un.count()) await un.first().fill(E.CLEANAWAY_USER);
    else if (await pw.count()) await page.locator('input[type=text]:visible, input:not([type]):visible').first().fill(E.CLEANAWAY_USER);
    if (!(await pw.count())) {                                       // two-step login: username first, password on the next screen
      await page.keyboard.press('Enter'); await page.waitForTimeout(2500);
      await pw.first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
    }
    if (!(await pw.count())) { await shot(); throw new Error('ECHO login: could not find the password box (see cleanaway-login.png)'); }
    await pw.first().fill(E.CLEANAWAY_PASS);
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000);
    if (await page.locator('input[type=password]:visible').count()) { await shot(); throw new Error('ECHO login was refused (wrong user/password, or it wants a code? see cleanaway-login.png)'); }
    log('Cleanaway: signed in, now at', page.url());
  }
  /* ECHO's own call: every truck on the contract */
  async function readOnce() {
    if (!page.url().startsWith(new URL(BASE).origin)) await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    const u = `${BASE}/map/resources?layerType=resources&contractId=${contract}&fixedLayer=true`;
    return page.evaluate(async url => {
      const res = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } });
      const ct = res.headers.get('content-type') || '';
      if (!res.ok || !/json/.test(ct) || res.redirected && /login|signin/i.test(res.url)) return { bad: res.status + ' ' + ct };
      return { j: await res.json() };
    }, u);
  }
  const seenMs = s => { if (!s) return 0; const t = /([zZ]|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : Date.parse(s + '+10:00'); return isNaN(t) ? 0 : t; };   // ECHO gives Brisbane time with no zone
  async function poll() {
    if (busy) return; busy = true;
    try {
      await open();
      let r = await readOnce();
      if (r.bad) { await login(); r = await readOnce(); }
      if (r.bad) throw new Error('ECHO did not return trucks (' + r.bad + ')');
      const trucks = (r.j.resources || []).filter(x => x.position && x.position.lat != null).map(x => ({
        id: x.id, name: String(x.name || ''), type: String(x.type || ''), lat: +x.position.lat, lon: +x.position.lon,
        speed: Math.round((+x.speed || 0) * 10) / 10, heading: x.heading == null ? '' : String(x.heading), street: String(x.positionDescription || ''),
        seen: seenMs(x.positionDate), done: x.roundCompletedTasks == null ? null : +x.roundCompletedTasks, total: x.roundTotalTasks == null ? null : +x.roundTotalTasks
      }));
      await doc.set({ at: Date.now(), checked: Date.now(), ok: true, error: '', trucks });
      await countVisits(trucks).catch(e => log('Cleanaway visits:', String(e.message || e).slice(0, 150)));
      if (lastErr) { log('Cleanaway: back to normal'); lastErr = ''; }
    } catch (e) {
      const msg = String(e.message || e).slice(0, 250);
      if (msg !== lastErr) log('Cleanaway:', msg); lastErr = msg;
      await doc.set({ checked: Date.now(), ok: false, error: msg }, { merge: true }).catch(() => {});
      await close();                                              // start fresh next time
    } finally { busy = false; }
  }
  setInterval(() => { if (withinHours()) poll(); else if (ctx) close(); }, every);
  if (withinHours()) poll();
  log(`Cleanaway tracker on: every ${every / 1000}s between ${hFrom}:00 and ${hTo}:00`);
}
module.exports = { start };
