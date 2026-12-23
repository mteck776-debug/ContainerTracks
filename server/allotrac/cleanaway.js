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
  let lastDrvErr = '', ctx = null, page = null, busy = false, lastErr = '';
  const countVisits = require('./visits').makeCounter(db, 'visits-');
  const countPts = require('./visits').makeCounter(db, 'visits-wb-', 'ptsYard');      // Portsmith Weighbridge spot (set on the PTS admin screen)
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

  async function login(attempt) {
    attempt = attempt || 1;
    log('Cleanaway: signing in' + (attempt > 1 ? ' (try ' + attempt + ')' : ''));
    await page.goto(BASE + '/', { waitUntil: 'domcontentloaded' }).catch(e => log('Cleanaway: page load:', String(e.message || e).slice(0, 100)));
    const pw = page.locator('input[type=password]:visible');
    const un = page.locator('input[name*=user i]:visible:not([readonly]):not([disabled]), input[id*=user i]:visible:not([readonly]):not([disabled]), input[name*=email i]:visible:not([readonly]):not([disabled]), input[id*=email i]:visible:not([readonly]):not([disabled]), input[name*=login i]:visible:not([readonly]):not([disabled]), input[type=email]:visible:not([readonly]):not([disabled])');
    const shot = async () => { try { await page.screenshot({ path: path.join(__dirname, 'cleanaway-login.png') }); } catch (e) {} };
    const onAuth = () => /\/auth\//i.test(page.url());
    // give the sign-in page time to appear (slow after a network drop); a button such as "Sign in" / "Continue" may need a click first
    for (let i = 0; i < 12 && !(await pw.count()) && !(await un.count()); i++) {
      await page.waitForTimeout(1500);
      if (i === 5 && onAuth()) { const b = page.locator('a:visible, button:visible').filter({ hasText: /sign in|log ?in|continue|retry|try again/i }).first(); if (await b.count()) { log('Cleanaway: clicking', JSON.stringify((await b.innerText().catch(() => '')).slice(0, 30))); await b.click().catch(() => {}); } }
    }
    if (!(await pw.count()) && !(await un.count())) {
      if (!onAuth()) { log('Cleanaway: already signed in at', page.url()); return; }
      const txt = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
      log('Cleanaway: sign-in page has no form. Page says:', JSON.stringify(txt));
      await shot();
      if (attempt < 3) { log('Cleanaway: clearing the saved session and trying again'); await ctx.clearCookies().catch(() => {}); await page.waitForTimeout(2000); return login(attempt + 1); }
      throw new Error('ECHO sign-in page never showed a login form (see cleanaway-login.png)');
    }
    if (!E.CLEANAWAY_USER || !E.CLEANAWAY_PASS) throw new Error('ECHO asked for a login but CLEANAWAY_USER / CLEANAWAY_PASS are not in .env');
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});       // the form can still be redirecting / re-rendering
    /* type into a box; if Playwright says it is not editable, click it and type with the keyboard instead */
    const fillBox = async (loc, val) => {
      try { await loc.first().fill(val, { timeout: 8000 }); return true; } catch (e) { log('Cleanaway: fill failed:', String(e.message || e).split('\n')[0].slice(0, 120)); }
      try { await loc.first().click({ timeout: 4000, force: true }); await page.keyboard.press('Control+A'); await page.keyboard.type(val, { delay: 25 }); return true; } catch (e) {}
      return false;
    };
    /* what the sign-in page actually contains - written to the log and cleanaway-login.png so a failure can be diagnosed */
    const describe = async () => {
      const info = await page.evaluate(() => [...document.querySelectorAll('input,button')].slice(0, 14).map(e => [e.tagName[0], e.type, e.name, e.id, e.readOnly ? 'ro' : '', e.disabled ? 'dis' : '', e.offsetParent ? 'vis' : 'hid', (e.placeholder || e.innerText || '').slice(0, 20)].join(':'))).catch(() => []);
      log('Cleanaway: page', page.url().slice(0, 100), '| fields:', JSON.stringify(info).slice(0, 500));
      await shot();
    };
    let typed = false;
    if (await un.count()) typed = await fillBox(un, E.CLEANAWAY_USER);
    else if (await pw.count()) typed = await fillBox(page.locator('input[type=text]:visible, input:not([type]):visible'), E.CLEANAWAY_USER);
    if (!typed && (await un.count() || !(await pw.count()))) {
      await describe();
      if (attempt < 3) { log('Cleanaway: could not type the username - clearing the saved session and trying again'); await ctx.clearCookies().catch(() => {}); await page.waitForTimeout(2000); return login(attempt + 1); }
      throw new Error('ECHO login: could not type into the username box (see cleanaway-login.png and the "fields:" line above)');
    }
    if (!(await pw.count())) {                                       // two-step login: username first, password on the next screen
      await page.keyboard.press('Enter'); await page.waitForTimeout(2500);
      await pw.first().waitFor({ state: 'visible', timeout: 12000 }).catch(() => {});
    }
    if (!(await pw.count())) { await describe(); throw new Error('ECHO login: could not find the password box (see cleanaway-login.png)'); }
    if (!(await fillBox(pw, E.CLEANAWAY_PASS))) { await describe(); throw new Error('ECHO login: could not type the password (see cleanaway-login.png)'); }
    await page.keyboard.press('Enter');
    await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForTimeout(4000);
    if (await page.locator('input[type=password]:visible').count()) { await describe(); throw new Error('ECHO login was refused (wrong user/password, or it wants a code? see cleanaway-login.png)'); }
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
  /* Who is driving what today: each round's Resources tab pairs a Driver with the truck. Cached 15 minutes (one request per round). */
  let assign = { day: '', at: 0, map: {} };
  const pad2 = n => String(n).padStart(2, '0');
  async function drivers() {
    const d = new Date(), day = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    if (assign.day === day && Date.now() - assign.at < 15 * 60000) return assign.map;
    const out = await page.evaluate(async ([base, contract, day]) => {
      const h = { credentials: 'include', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } };
      const get = async u => { const r = await fetch(u, h); if (!r.ok) throw new Error(r.status + ''); return r.json(); };
      const rounds = await get(base + '/map/round-instances/basic-data?layerType=resources&contractId=' + contract + '&fromDate=' + day + 'T00%3A00%3A00&toDate=' + day + 'T23%3A59%3A00&fixedLayer=true');
      const map = {};
      for (const r of rounds) {
        let res; try { res = await get(base + '/map/round-instances/' + r.roundInstanceId + '/resources?scheduledDate=' + day); } catch (e) { continue; }
        const ds = res.filter(x => /driver/i.test(x.resourceType || '')).map(x => x.resource);
        for (const v of res.filter(x => !/driver|loader|offsider|crew|operator/i.test(x.resourceType || ''))) {
          const a = map[v.id] = map[v.id] || { drivers: [], rounds: [] };
          ds.forEach(n => { if (n && !a.drivers.includes(n)) a.drivers.push(n); });
          const rn = ((r.roundGroup || '') + ' ' + (r.round || '')).trim(); if (rn && !a.rounds.includes(rn)) a.rounds.push(rn);
        }
      }
      return map;
    }, [BASE, contract, day]);
    assign = { day, at: Date.now(), map: out };
    return out;
  }
  const seenMs = s => { if (!s) return 0; const t = /([zZ]|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : Date.parse(s + '+10:00'); return isNaN(t) ? 0 : t; };   // ECHO gives Brisbane time with no zone
  let rawLogged = false;
  async function poll() {
    if (busy) return; busy = true;
    try {
      await open();
      let r = await readOnce();
      if (r.bad) { await login(); r = await readOnce(); }
      if (r.bad) throw new Error('ECHO did not return trucks (' + r.bad + ')');
      let asg = assign.map; try { asg = await drivers(); } catch (e) { if (String(e.message || e) !== lastDrvErr) log('Cleanaway drivers:', String(e.message || e).slice(0, 120)); lastDrvErr = String(e.message || e); }
      const trucks = (r.j.resources || []).filter(x => x.position && x.position.lat != null).map(x => ({
        id: x.id, name: String(x.name || ''), type: String(x.type || ''), lat: +x.position.lat, lon: +x.position.lon,
        speed: Math.round((+x.speed || 0) * 10) / 10, heading: x.heading == null ? '' : String(x.heading), street: String(x.positionDescription || ''),
        seen: seenMs(x.positionDate), done: x.roundCompletedTasks == null ? null : +x.roundCompletedTasks, total: x.roundTotalTasks == null ? null : +x.roundTotalTasks,
        driver: ((asg[x.id] || {}).drivers || []).join(', '), round: ((asg[x.id] || {}).rounds || []).join(', ')
      }));
      if (!rawLogged) { const q = (r.j.resources || []).find(x => /side/i.test(x.type || '') && x.position && Date.now() - seenMs(x.positionDate) < 15 * 60000); if (q) { rawLogged = true;
        const d0 = new Date(), ds = d0.getFullYear() + '-' + pad2(d0.getMonth() + 1) + '-' + pad2(d0.getDate());
        const got = await page.evaluate(async ([base, id, day]) => {
          const get = async u => { try { const x = await fetch(base + u, { credentials: 'include', headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' } }); const t = await x.text(); return { st: x.status, t }; } catch (e) { return { st: 0, t: String(e) }; } };
          const out = {}, h = await get('/map/resources/' + id + '/history?fromDate=' + day + 'T00:00:00&toDate=' + day + 'T23:59:00&positionQuality=30');
          out.hist = h.st; try { const j = JSON.parse(h.t), ev = {}; j.forEach(p => { const k = p.event || '(none)'; ev[k] = (ev[k] || 0) + 1; }); out.points = j.length; out.events = ev; out.sample = j.filter(p => p.event).slice(0, 2); out.roundInstance = (j[j.length - 1] || {}).roundInstance; out.rid = (j[j.length - 1] || {}).roundInstanceId; } catch (e) { out.histErr = h.t.slice(0, 200); }
          if (out.rid) for (const u of ['/map/round-instances/' + out.rid, '/map/round-instances/' + out.rid + '/tasks', '/map/round-instances/' + out.rid + '/summary', '/map/round-instances/' + out.rid + '/progress']) { const x = await get(u); out[u.split('/').slice(3).join('/')] = x.st + ' ' + x.t.slice(0, 300); }
          return out; }, [BASE, q.id, ds]).catch(e => ({ err: String(e) }));
        log('Cleanaway: Sidelift probe (' + q.name + '):', JSON.stringify(got).slice(0, 2500)); } }   // one-off look at what ECHO sends for recycling trucks
      await doc.set({ at: Date.now(), checked: Date.now(), ok: true, error: '', trucks });
      await countVisits(trucks).catch(e => log('Cleanaway visits:', String(e.message || e).slice(0, 150)));
      await countPts(trucks).catch(e => log('PTS visits:', String(e.message || e).slice(0, 150)));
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
