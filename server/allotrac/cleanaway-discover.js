/* Cleanaway tracker: step 1 - find where the portal gets its truck positions from.
 *
 * Run:   node cleanaway-discover.js
 * It opens a Chrome window, goes to the Cleanaway portal, logs in with the details in .env
 * (or lets you log in yourself if it asks for something else), then listens for about 90 seconds
 * while you open Maps -> Resources. It saves every data response it sees into the folder
 * cleanaway-capture/ and prints a short list of what looks like truck positions.
 * Send that list (and, if it asks, the matching file) back so the real helper can be written.
 *
 * .env needs:  CLEANAWAY_URL=https://...   CLEANAWAY_USER=...   CLEANAWAY_PASS=...
 */
const fs = require('fs'), path = require('path');
const E = {};
try { fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/).forEach(l => { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !l.trim().startsWith('#')) E[m[1]] = m[2].replace(/^["']|["']$/g, ''); }); } catch (e) {}
const log = (...a) => console.log(new Date().toLocaleTimeString(), ...a);
(async () => {
  if (!E.CLEANAWAY_URL) { console.log('Add CLEANAWAY_URL=... (the address of the Cleanaway tracker page) to .env first.'); process.exit(1); }
  const { chromium } = require('playwright');
  const OUT = path.join(__dirname, 'cleanaway-capture'); fs.mkdirSync(OUT, { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, 'cleanaway-profile'), {
    headless: false, viewport: { width: 1500, height: 900 }, ...(E.CHROME_PATH ? { executablePath: E.CHROME_PATH } : {}), args: ['--no-sandbox']
  });
  const seen = [];
  ctx.on('response', async r => {
    try {
      const ct = (r.headers()['content-type'] || '');
      if (!/json|text\/plain|javascript/.test(ct) && !/\/(api|rest|ajax|map|resource|track)/i.test(r.url())) return;
      if (/\.(js|css|png|jpg|woff2?|svg)(\?|$)/i.test(r.url())) return;
      const body = await r.text(); if (!body || body.length < 2) return;
      const n = seen.length; const file = String(n).padStart(3, '0') + '.txt';
      fs.writeFileSync(path.join(OUT, file), r.request().method() + ' ' + r.url() + '\nstatus ' + r.status() + '\n\n' + body.slice(0, 300000));
      const gps = /"(lat|latitude|lng|lon|longitude)"\s*:/i.test(body) || /-?1[67]\.\d{3,}.{0,20}14[5-6]\.\d{3,}/.test(body);
      seen.push({ file, url: r.url().slice(0, 140), bytes: body.length, gps });
    } catch (e) {}
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  await page.goto(E.CLEANAWAY_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  if (E.CLEANAWAY_USER && E.CLEANAWAY_PASS && await page.locator('input[type=password]:visible').count()) {
    log('logging in');
    await page.locator('input[type=text]:visible, input[type=email]:visible, input:not([type]):visible').first().fill(E.CLEANAWAY_USER);
    await page.locator('input[type=password]:visible').first().fill(E.CLEANAWAY_PASS);
    await page.keyboard.press('Enter');
  } else log('If a login page shows, log in yourself in the window.');
  log('Now open  Maps  and wait for the trucks to show. Listening for 90 seconds…');
  await page.waitForTimeout(90000);
  console.log('\nResponses that look like truck positions (gps = true):');
  seen.filter(s => s.gps).forEach(s => console.log(' ', s.file, s.bytes + ' bytes', s.url));
  console.log('\nAll data responses:', seen.length, '(saved in', OUT + ')');
  fs.writeFileSync(path.join(OUT, '_summary.txt'), seen.map(s => [s.file, s.gps ? 'GPS' : '', s.bytes, s.url].join('\t')).join('\n'));
  await ctx.close();
})();
