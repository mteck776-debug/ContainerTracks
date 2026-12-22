'use strict';
/*  Allotrac → Run Sheet helper (runs on the home server).
 *  - Watches Firestore doc  allotrac/request  (written by the Run Sheet's "☁ Fetch from Allotrac" button)
 *  - Logs in to Allotrac, opens the Reorganizer for the asked date, copies the page text
 *  - Writes it to  allotrac/result  (the Run Sheet fills itself from that text, same as a paste)
 *  - Every morning from AUTO_TIME (04:00) it does today's date by itself, but only if today has no run sheet yet
 *  - Writes allotrac/heartbeat every minute so the Run Sheet can tell the server is alive
 *  Run once to test:  node allotrac-fetch.js --once [YYYY-MM-DD]      Run for real:  node allotrac-fetch.js
 */
const fs = require('fs'), path = require('path');

/* ---- tiny .env reader (no extra package) ---- */
try {
  fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (e) { /* no .env: rely on real environment variables */ }

const E = process.env;
const URL_ = E.ALLOTRAC_URL || 'https://coex.allotrac.com.au/index.php?module=job&controller=item&task=organiser';
const HEADLESS = (E.HEADLESS || 'true') !== 'false';
const PROFILE = path.join(__dirname, 'browser-profile');      // keeps the Allotrac login between runs
const log = (...a) => console.log(new Date().toLocaleString('en-AU'), ...a);

const pad = n => String(n).padStart(2, '0');
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const dmy = iso => iso.split('-').reverse().join('-');         // 2026-12-07 → 07-12-2026 (Allotrac's format)

/* ---- read one day from Allotrac ---- */
async function readAllotrac(dateISO) {
  const { chromium } = require('playwright');
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    headless: HEADLESS, viewport: { width: 1900, height: 1000 },
    ...(E.CHROME_PATH ? { executablePath: E.CHROME_PATH } : {}), args: ['--no-sandbox']
  });
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    page.setDefaultTimeout(30000);
    await page.goto(URL_, { waitUntil: 'domcontentloaded' });

    /* log in if Allotrac shows its login form */
    await page.waitForTimeout(1500);
    if (await page.locator('input[type=password]:visible').count()) {
      if (!E.ALLOTRAC_USER || !E.ALLOTRAC_PASS) throw new Error('Allotrac asked for a login but ALLOTRAC_USER / ALLOTRAC_PASS are not set in .env');
      log('logging in to Allotrac');
      const user = page.locator('input[type=text]:visible, input[type=email]:visible, input:not([type]):visible').first();
      await user.fill(E.ALLOTRAC_USER);
      await page.locator('input[type=password]:visible').first().fill(E.ALLOTRAC_PASS);
      await page.keyboard.press('Enter');
      await page.waitForLoadState('domcontentloaded');
      await page.waitForTimeout(2500);
      if (await page.locator('input[type=password]:visible').count()) throw new Error('Allotrac login was refused (wrong user/password?)');
      await page.goto(URL_, { waitUntil: 'domcontentloaded' });
    }
    await page.waitForSelector('#jobsdate', { state: 'attached' });

    /* pick the date the way a person does: Search Filters → date box → calendar.
       The jobs must actually redraw for the new day, so each attempt is checked against what the page showed before. */
    const want = dmy(dateISO);
    const [Y, M, D] = dateISO.split('-').map(Number);
    const sig = () => page.evaluate(() => document.body.innerText.replace(/\d{1,2}:\d{2}\s*[AP]M/g, '').replace(/\s+/g, ' ').trim());
    const dayCell = () => page.locator('.Zebra_DatePicker:not(.dp_hidden) .dp_daypicker td:not(.dp_not_in_month):not(.dp_disabled)', { hasText: new RegExp('^' + D + '$') }).first();
    const openPicker = async () => {
      if (!(await page.locator('#jobsdate').isVisible())) await page.locator('a.link_filters').click();
      await page.locator('#jobsdate').locator('xpath=..').locator('.Zebra_DatePicker_Icon').click();
      for (let i = 0; i < 36; i++) {                               // walk the calendar to the right month
        const cap = (await page.locator('.Zebra_DatePicker:not(.dp_hidden) .dp_caption').first().innerText()).trim();
        const d0 = new Date(cap + ' 1'); const diff = (Y - d0.getFullYear()) * 12 + (M - 1 - d0.getMonth());
        if (!diff) break;
        await page.locator('.Zebra_DatePicker:not(.dp_hidden) ' + (diff < 0 ? '.dp_previous' : '.dp_next')).first().click();
      }
    };
    const settle = async () => { await page.waitForLoadState('domcontentloaded').catch(() => {}); await page.waitForLoadState('networkidle').catch(() => {}); await page.waitForTimeout(6000); };
    const jobsPageSig = await sig();
    if ((await page.inputValue('#jobsdate')) !== want) {
      const attempts = [
        ['click the day', async () => { await openPicker(); await dayCell().click(); }],
        ['double-click the day', async () => { await openPicker(); await dayCell().dblclick(); }],
        ['click the day, then fire change', async () => {
          await openPicker(); await dayCell().click(); await page.waitForTimeout(500);
          await page.evaluate(() => { const el = document.querySelector('#jobsdate'); if (window.jQuery) window.jQuery(el).trigger('change'); el.dispatchEvent(new Event('change', { bubbles: true })); });
        }],
        ['click the day, then reload the page', async () => { await openPicker(); await dayCell().click(); await page.waitForTimeout(1500); await page.reload({ waitUntil: 'domcontentloaded' }); }]
      ];
      let done = false;
      for (const [name, act] of attempts) {
        try {
          if (name !== attempts[0][0]) await page.waitForTimeout(1000);
          await act(); await settle();
          const now = await page.inputValue('#jobsdate').catch(() => '');
          const changed = (await sig()) !== jobsPageSig;
          log('date attempt:', name, '-> box shows', now, changed ? ', jobs changed' : ', jobs did NOT change');
          if (now === want && changed) { done = true; break; }
        } catch (e) { log('date attempt failed:', name, String(e.message || e).slice(0, 120)); }
      }
      if (!done) { try { await page.screenshot({ path: path.join(__dirname, 'last-fetch.png') }); } catch (e) {} throw new Error('Could not get Allotrac to show ' + want + ' (the jobs on the page did not change). See last-fetch.png'); }
    } else {
      await page.waitForLoadState('networkidle').catch(() => {});
      await page.waitForTimeout(1500);
    }
    /* jobs nobody is driving yet sit in the middle list; label them so the Run Sheet can note them as not confirmed */
    await page.evaluate(() => {
      const u = document.querySelector('#jobs_col_mid');
      if (u && u.querySelector('.jobitem')) { const d = document.createElement('div'); d.textContent = 'UNASSIGNED JOBS'; u.prepend(d); }
    });
    try { await page.screenshot({ path: path.join(__dirname, 'last-fetch.png'), fullPage: false }); } catch (e) {}
    /* put the date the page is really showing on the first line so the Run Sheet can warn if it differs from the sheet */
    const shown = await page.inputValue('#jobsdate').catch(() => '');
    const text = (/^\d{2}-\d{2}-\d{4}$/.test(shown) ? shown + '\n' : '') + await page.evaluate(() => document.body.innerText);
    if (!/Reorganizer/i.test(text)) throw new Error('That did not look like the Allotrac Reorganizer page');
    return text;
  } finally { await ctx.close(); }
}

/* ---- Firebase ---- */
function initFirebase() {
  const admin = require('firebase-admin');
  const keyPath = path.resolve(__dirname, E.SERVICE_ACCOUNT || './service-account.json');
  admin.initializeApp({ credential: admin.credential.cert(require(keyPath)) });
  return admin.firestore();
}

async function runFetch(db, reqId, dateISO, auto) {
  log('fetching', dateISO, auto ? '(morning run)' : '(requested)');
  const out = { reqId, date: dateISO, at: Date.now(), auto: !!auto, ok: false, text: '', error: '' };
  try {
    out.text = (await readAllotrac(dateISO)).slice(0, 900000);
    out.ok = true; log('ok,', out.text.length, 'characters');
    try { fs.writeFileSync(path.join(__dirname, 'last-fetch.txt'), out.text); } catch (e) {}   // keep the latest page text to look at
  } catch (e) { out.error = String(e.message || e).slice(0, 300); log('FAILED:', out.error); }
  if (db) await db.collection('allotrac').doc('result').set(out);
  return out;
}

/* step-by-step test of the Firebase key, to see exactly where it fails */
async function checkFirebase() {
  const keyPath = path.resolve(__dirname, E.SERVICE_ACCOUNT || './service-account.json');
  let key; try { key = require(keyPath); } catch (e) { return log('1. cannot read', keyPath, '-', e.message); }
  log('1. key file read. project:', key.project_id, '| email:', key.client_email || '(MISSING client_email)', '| private_key:', key.private_key ? 'present' : '(MISSING)');
  const admin = require('firebase-admin');
  const cred = admin.credential.cert(key);
  let tok;
  try { tok = await cred.getAccessToken(); log('2. Google accepted the key (token ok, valid for', tok.expires_in, 's)'); }
  catch (e) { return log('2. Google REJECTED the key:', e.message, '\n   -> make a new key, or check the PC clock (UTC time must be right)'); }
  const base = `https://firestore.googleapis.com/v1/projects/${key.project_id}/databases/(default)/documents/allotrac/heartbeat`;
  try {
    const r = await fetch(base + '?updateMask.fieldPaths=at', { method: 'PATCH', headers: { Authorization: 'Bearer ' + tok.access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { at: { integerValue: String(Date.now()) } } }) });
    log('3. Firestore over the web (REST):', r.status, r.ok ? 'OK' : (await r.text()).slice(0, 300));
  } catch (e) { log('3. REST call failed:', e.message); }
  try {
    admin.initializeApp({ credential: cred });
    await admin.firestore().collection('allotrac').doc('heartbeat').set({ at: Date.now() });
    log('4. Firestore over gRPC (what the helper uses): OK');
  } catch (e) { log('4. gRPC failed:', e.message); }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--once') {                                      // test run: node allotrac-fetch.js --once [date]
    const d = args[1] || todayISO();
    const out = await runFetch(null, 'test', d, false);
    if (out.ok) { fs.writeFileSync(path.join(__dirname, 'last-fetch.txt'), out.text); log('saved last-fetch.txt'); }
    process.exit(out.ok ? 0 : 1);
  }
  if (args[0] === '--check') return checkFirebase();             // diagnose the Firebase key: node allotrac-fetch.js --check
  const db = require('./pidb').openDb(initFirebase);      // Pi data server for the collections in PI_ROUTES when PI_API is set, else Firestore
  let busy = Promise.resolve(), lastId = null, lastAuto = null;
  const queue = fn => (busy = busy.then(fn).catch(e => log('error', e)));

  db.collection('allotrac').doc('request').onSnapshot(snap => {
    const r = snap.data(); if (!r || r.id === lastId) return;
    if (lastId === null && Date.now() - (r.at || 0) > 5 * 60000) { lastId = r.id; return; }   // ignore an old request left from before we started
    lastId = r.id;
    queue(() => runFetch(db, r.id, r.date || todayISO(), false));
  }, e => log('listen error', e.message));

  const beat = () => db.collection('allotrac').doc('heartbeat').set({ at: Date.now() }).catch(e => log('heartbeat', e.message));
  beat(); setInterval(beat, 60000);

  /* does the shared Run Sheet already have something for this date? (open sheet or a saved past one) */
  const sheetExists = async iso => {
    try {
      const snap = await db.collection('settings').doc('runsheet').get();
      const st = snap.exists ? JSON.parse((snap.data() || {}).state || 'null') : null; if (!st) return false;
      const filled = d => d && ((d.cells && Object.keys(d.cells).length) || (d.over && Object.keys(d.over).length));
      if (st.date === iso && filled(st)) return true;
      return (st.past || []).some(e => e.date === iso && filled(e.data));
    } catch (e) { log('could not check the Run Sheet:', e.message); return false; }   // can't tell: fetch anyway
  };
  /* morning auto-fill: from AUTO_TIME (default 04:00) until AUTO_UNTIL (default 12:00), once per day, only if the day has no sheet yet.
     A failed attempt is retried every 15 minutes (up to 6 tries); starting the helper late in the morning still catches up. */
  let autoTries = 0, autoLast = 0;
  setInterval(() => {
    if (!E.AUTO_TIME) return;
    const n = new Date(), mins = n.getHours() * 60 + n.getMinutes();
    const hm = t => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? +m[1] * 60 + +m[2] : null; };
    const from = hm(E.AUTO_TIME), until = hm(E.AUTO_UNTIL || '12:00');
    const days = (E.AUTO_DAYS || '1,2,3,4,5,6').split(',').map(Number);
    if (from === null || mins < from || mins >= until || !days.includes(n.getDay())) return;
    const today = todayISO();
    if (lastAuto === today || Date.now() - autoLast < 15 * 60000) return;
    if (autoTries >= 6) return;
    autoLast = Date.now();
    queue(async () => {
      if (lastAuto === today) return;
      if (await sheetExists(today)) { lastAuto = today; log('morning run: today already has a run sheet, nothing to fetch'); return; }
      autoTries++;
      const out = await runFetch(db, 'auto-' + today, today, true);
      if (out.ok) { lastAuto = today; autoTries = 0; }
    });
  }, 20000);
  log('Allotrac helper running. Morning run:', E.AUTO_TIME || 'off');
  if (E.CLEANAWAY_USER) require('./cleanaway').start(db, E, log, HEADLESS);   // optional: Cleanaway truck tracker
  if (E.ALLOTRAC_USER && E.MAMS_TRACK !== 'off') require('./mams').start(db, E, log, HEADLESS);   // MAMS (Coex) truck tracker
}
main().catch(e => { log('fatal', e); process.exit(1); });
