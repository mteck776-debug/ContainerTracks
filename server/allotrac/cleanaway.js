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
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2000);
    if (!(await page.locator('input[type=password]:visible').count())) return;      // already signed in
    if (!E.CLEANAWAY_USER || !E.CLEANAWAY_PASS) throw new Error('ECHO asked for a login but CLEANAWAY_USER / CLEANAWAY_PASS are not in .env');
    await page.locator('input[type=text]:visible, input[type=email]:visible, input:not([type]):visible').first().fill(E.CLEANAWAY_USER);
    await page.locator('input[type=password]:visible').first().fill(E.CLEANAWAY_PASS);
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded'); await page.waitForTimeout(3000);
    if (await page.locator('input[type=password]:visible').count()) throw new Error('ECHO login was refused (wrong user/password, or it wants a code?)');
  }
  /* ECHO's own call: every truck on the contract */
  async function readOnce() {
    if (!page.url().startsWith(new URL(BASE).origin)) await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' });
    const u = `${BASE}/map/resources?layerType=resources&contractId=${contract}&fixedLayer=true`;
    return page.evaluate(async url => {
      const res = await fetch(url, { credentials: 'include', headers: { Accept: 'application/json' } });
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
