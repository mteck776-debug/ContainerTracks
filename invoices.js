/* ===========================================================================
   Invoices: MRF transport reconciliation (Contract 3081), behind a sign-in.
   - Tickets come from the Mandalay "Product Sales" export (or the reconciliation workbook).
   - The office types in each carrier invoice (invoice no., tonnes, cost, fuel levy); the page works out the expected
     cost from the rates below and flags tonnes / cost / fuel-levy differences. OK to pay = nothing flagged.
   - Stored in Firestore collection "invoices" (docs "rates" and "m-YYYY-MM"), readable only by signed-in email accounts
     that are on the allow-list in firestore.rules.  Anonymous sessions can't read it.
   =========================================================================== */
const INV = { rates: null, months: {}, ym: '', carrier: '', status: '', q: '', ratesOpen: false, err: '', unsub: null, loaded: false,
  dirty: {}, timers: {}, bound: false, pending: false, idle: null };

const INV_DEF_RATES = () => ({ tolT: 0.5, tolC: 1, carriers: {
  'Linfox': { kind: 'container', lt14: 1563.32, gt14: 1428.34, adj: [{ from: '2026-10-01', pct: 4.914955, note: 'Annual rise & fall, Request ID-1696' }], fuel: [{ month: '2026-07', pct: 9.9 }] },
  'Blacks Transport': { kind: 'tonne', rate: 85, adj: [], fuel: [] },
  'Main Freight': { kind: 'none', adj: [], fuel: [] },
  'Kriaris Recyclables Processing': { kind: 'tonne', rate: 100, adj: [], fuel: [{ month: '2026-11', pct: 35.86 }] } } });

const invMoney = n => n == null || n === '' || isNaN(n) ? '' : (n < 0 ? '-' : '') + '$' + Math.abs(+n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const invNum = v => { if (v == null || v === '') return null; const n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; };
const invMonthOf = d => (d || '').slice(0, 7);
const invMonthLabel = ym => ym ? new Date(ym + '-15T12:00').toLocaleDateString('en-AU', { month: 'long', year: 'numeric' }) : '';
const invDateLabel = d => d ? new Date(d + 'T12:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '';
const invCarrierKey = name => Object.keys(INV.rates.carriers).find(k => k.toLowerCase() === String(name || '').trim().toLowerCase()) || null;
/* CRS (container deposit scheme) tickets never show on the Invoices screen. They stay in the stored month, only hidden here. */
const CRS_PRODUCTS = 'CRS Aluminium, CRS Glass, CRS Glass Cullet, CRS HDPE, CRS LPB, CRS PET - Clear, CRS PET - Colour, CRS Steel, Outgoing Aluminium Cans, Outgoing Aluminum Cans, Outgoing drumMUSTER Plastic, Outgoing HDPE, Outgoing HDPE Clear, Outgoing HDPE Colour, Outgoing PET Clear, Outgoing PET Colour, Outgoing PP, MRF Crushed Glass 4.75mm minus, Outgoing Bumper Bars, Incoming Glass, CRS Crushed Glass 4.75mm Minus';
const INV_CRS_SET = new Set(CRS_PRODUCTS.split(',').map(x => x.trim().toLowerCase()));
const invIsCrs = t => INV_CRS_SET.has(String(t.product || '').trim().toLowerCase()) || /\bcrs\b/i.test([t.product, t.order, t.client, t.dest].join(' '));
const invMonthRows = ym => (INV.months[ym] || []).filter(t => !invIsCrs(t));
const invAllTickets = () => Object.keys(INV.months).flatMap(invMonthRows);

/* ---------- the maths ---------- */
function invCompute(t){
  const R = INV.rates, key = invCarrierKey(t.carrier), c = key ? R.carriers[key] : null, out = { exp: null, expLevy: null, flags: [], status: 'waiting', label: 'Waiting for invoice', note: '' };
  const hasInv = !!(t.inv || t.cost != null || t.invT != null);
  const tonnes = t.invT != null ? t.invT : t.tonnes;
  if (c && c.kind !== 'none' && t.date){
    let base = null;
    if (c.kind === 'container') base = tonnes >= 14 ? c.gt14 : c.lt14;
    else if (c.kind === 'tonne') base = c.rate == null || tonnes == null ? null : c.rate * tonnes;
    if (base != null){
      (c.adj || []).filter(a => a.from && a.from <= t.date).forEach(a => { base = base * (1 + (+a.pct || 0) / 100); });
      out.exp = Math.round(base * 100) / 100;
      const f = (c.fuel || []).filter(x => x.month && x.month <= invMonthOf(t.date)).sort((a, b) => a.month.localeCompare(b.month)).pop();
      if (f) out.expLevy = Math.round(base * (+f.pct || 0)) / 100;
    }
  }
  if (!hasInv){ if (t.ok === 'N'){ out.status = 'hold'; out.label = 'On hold'; } return out; }
  if (t.invT != null && Math.abs(t.invT - t.tonnes) > R.tolT) out.flags.push('Tonnes ' + (t.invT > t.tonnes ? '+' : '') + (t.invT - t.tonnes).toFixed(2));
  if (t.cost != null && out.exp != null && Math.abs(t.cost - out.exp) > R.tolC) out.flags.push('Cost ' + (t.cost > out.exp ? '+' : '-') + invMoney(Math.abs(t.cost - out.exp)));
  if (t.levy != null && out.expLevy != null && Math.abs(t.levy - out.expLevy) > R.tolC) out.flags.push('Fuel levy ' + (t.levy > out.expLevy ? '+' : '-') + invMoney(Math.abs(t.levy - out.expLevy)));
  if (!t.inv) out.flags.push('No invoice no.');
  if (!c || c.kind === 'none') out.note = 'no rate set, cost not checked';
  out.status = out.flags.length ? 'check' : 'ok'; out.label = out.flags.length ? 'Check' : 'OK to pay';
  if (t.ok === 'Y'){ out.status = 'approved'; out.label = 'Approved'; }
  if (t.ok === 'N'){ out.status = 'hold'; out.label = 'On hold'; }
  return out;
}
const INV_COL = { waiting: '#64748b', ok: '#15803d', approved: '#15803d', check: '#b45309', hold: '#b91c1c' };
const INV_BG = { waiting: '#f1f5f9', ok: '#e5f4ea', approved: '#e5f4ea', check: '#fef3c7', hold: '#fee2e2' };

/* ---------- sign-in gate ---------- */
function invBind(){
  if (INV.bound || !CLOUD) return; INV.bound = true;
  CLOUD.PA.onAuthStateChanged(CLOUD.pauth, u => {
    if (!(u && !u.isAnonymous)) invStop();
    if (view === 'invoices') renderInvoices();
    if (typeof sitesAuth === 'function') sitesAuth(u);
    if (typeof dataAuth === 'function') dataAuth(u);
    if (typeof accAuth === 'function') accAuth(u);
  });
  ['click', 'keydown', 'input'].forEach(ev => document.addEventListener(ev, invIdle, true));
  document.addEventListener('focusout', () => { if (INV.pending) setTimeout(() => { if (INV.pending && !document.activeElement.closest('#inv')) { INV.pending = false; if (view === 'invoices') invRefresh(); } }, 50); });
}
/* sign out after 30 minutes of no use, so an unattended screen doesn't stay open */
function invIdle(){
  const u = CLOUD && CLOUD.pauth.currentUser; if (!u || u.isAnonymous || (view !== 'invoices' && view !== 'stocktake' && view !== 'sites' && view !== 'data' && view !== 'accounts' && view !== 'sitesheet')) return;
  clearTimeout(INV.idle); INV.idle = setTimeout(() => { const x = CLOUD.pauth.currentUser; if (x && !x.isAnonymous) { CLOUD.PA.signOut(CLOUD.pauth); toast('Invoices signed out after 30 minutes idle'); } }, 30 * 60000);
}
function invStop(){
  if (typeof INV.unsub === 'function') INV.unsub(); INV.unsub = null; INV.loaded = false; INV.rates = null; INV.months = {}; INV.err = ''; INV.ym = ''; clearTimeout(INV.idle);
}
function renderInvoices(){
  const el = $('#main');
  if (!CLOUD){ el.innerHTML = '<div class="panel"><h2>Invoices</h2><p>This needs the shared Firebase database (firebase-config.js).</p></div>'; return; }
  invBind();
  const u = CLOUD.pauth.currentUser;
  if (!u || u.isAnonymous){ invLogin(); return; }
  invIdle(); invListen();
  if (INV.err) return invFail();
  if (!INV.loaded){ el.innerHTML = '<div class="panel">Loading invoices…</div>'; return; }
  invMain();
}
function invLogin(msg, title, blurb){
  if (typeof STATION !== 'undefined' && STATION){ title = '\u{1F3ED} Transfer station'; blurb = 'Sign in with your site login to continue.'; }
  $('#main').innerHTML = `<div class="panel" style="max-width:430px;margin:28px auto"><h2 style="margin-top:0">${title || '🧾 Invoices'}</h2>
    <p style="color:var(--muted)">${blurb || 'Transport reconciliation. Sign in with your invoices account to continue.'}</p>
    <form onsubmit="invSignIn(event)" style="display:grid;gap:10px">
      <label>Email<input id="iv-email" type="email" autocomplete="username" required style="width:100%"></label>
      <label>Password<input id="iv-pass" type="password" autocomplete="current-password" required style="width:100%"></label>
      <div id="iv-err" style="color:#b91c1c;min-height:18px">${esc(msg || '')}</div>
      <div style="display:flex;gap:10px;align-items:center"><button id="iv-btn" class="primary" type="submit">Sign in</button><a href="#" onclick="invReset();return false" style="font-size:13px">Forgot password</a></div>
    </form></div>`;
  setTimeout(invTentacles, 0);
}
/* just for fun: little tentacles grow out of the Sign in button and reach for the mouse when it comes near (button colour, not black) */
let INV_TENT = null;
function invTentacles(){
  if (INV_TENT || !document.getElementById('iv-btn')) return;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || matchMedia('(pointer: coarse)').matches) return;
  const cv = document.createElement('canvas'); cv.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;pointer-events:none;z-index:40';
  document.body.appendChild(cv); const g = cv.getContext('2d'), N = 20, mouse = { x: -999, y: -999 };
  const size = () => { const d = devicePixelRatio || 1; cv.width = innerWidth * d; cv.height = innerHeight * d; g.setTransform(d, 0, 0, d, 0, 0); };
  const mm = e => { mouse.x = e.clientX; mouse.y = e.clientY; }; size(); addEventListener('resize', size); addEventListener('mousemove', mm);
  const st = Array.from({ length: N }, (_, i) => ({ a: i / N * Math.PI * 2 + 0.1, ph: Math.random() * 6.28, len: 12 + Math.random() * 12, max: 90 + Math.random() * 90, off: (Math.random() - 0.5) * 2, x: 0, y: 0, vx: 0, vy: 0, init: false }));
  INV_TENT = { cv };
  const stop = () => { removeEventListener('resize', size); removeEventListener('mousemove', mm); cv.remove(); INV_TENT = null; };
  const frame = t => {
    const btn = document.getElementById('iv-btn'); if (!btn || !document.body.contains(cv)) return stop();
    const r = btn.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2, hw = r.width / 2 - 8, hh = r.height / 2 - 2, col = getComputedStyle(btn).backgroundColor || '#e2701a';
    g.clearRect(0, 0, innerWidth, innerHeight); g.save(); g.beginPath(); g.rect(0, 0, innerWidth, innerHeight); g.roundRect(r.left, r.top, r.width, r.height, 10); g.clip('evenodd');      // keeps them off the button's own label
    g.strokeStyle = col; g.lineCap = 'round';
    const sec = t / 1000;
    for (const s of st){
      const ca = Math.cos(s.a), sa = Math.sin(s.a), bx = cx + hw * ca, by = cy + hh * sa;           // where it grows from, on the button's edge
      let nx = ca / Math.max(1, hw) , ny = sa / Math.max(1, hh); const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
      const dx = mouse.x - bx, dy = mouse.y - by, dist = Math.hypot(dx, dy), near = dist < 230 && dist > 4;
      let tx, ty;
      if (near){ const facing = (nx * dx + ny * dy) / dist, reach = Math.min(s.max, Math.max(14, dist - 10)) * (0.35 + 0.65 * Math.max(0, facing)), k = 1 - dist / 230, L = s.len + (reach - s.len) * Math.min(1, k * 1.8), sp = s.off * 22 * Math.min(1, k * 2); tx = bx + dx / dist * L - dy / dist * sp; ty = by + dy / dist * L + dx / dist * sp; }
      else { const L = s.len + Math.sin(sec * 1.7 + s.ph) * 3; tx = bx + nx * L + Math.cos(sec * 2.1 + s.ph) * 2; ty = by + ny * L + Math.sin(sec * 1.9 + s.ph) * 2; }
      if (!s.init){ s.x = bx; s.y = by; s.init = true; }
      s.vx = (s.vx + (tx - s.x) * 0.14) * 0.74; s.vy = (s.vy + (ty - s.y) * 0.14) * 0.74; s.x += s.vx; s.y += s.vy;
      const len = Math.hypot(s.x - bx, s.y - by), px = -(s.y - by) / (len || 1), py = (s.x - bx) / (len || 1), sway = Math.sin(sec * 3 + s.ph) * len * (near ? 0.18 : 0.3);
      const qx = (bx + s.x) / 2 + px * sway, qy = (by + s.y) / 2 + py * sway;
      let ox = bx, oy = by;                                                                       // drawn in short pieces so the strand tapers to a point
      for (let i = 1; i <= 12; i++){ const u = i / 12, ix = (1 - u) * (1 - u) * bx + 2 * (1 - u) * u * qx + u * u * s.x, iy = (1 - u) * (1 - u) * by + 2 * (1 - u) * u * qy + u * u * s.y;
        g.lineWidth = Math.max(0.6, 3.6 * (1 - u)); g.beginPath(); g.moveTo(ox, oy); g.lineTo(ix, iy); g.stroke(); ox = ix; oy = iy; }
    }
    g.restore(); requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
async function invSignIn(ev){
  ev.preventDefault(); const b = $('#iv-btn'); b.disabled = true; $('#iv-err').textContent = '';
  try { await CLOUD.PA.signInWithEmailAndPassword(CLOUD.pauth, $('#iv-email').value.trim(), $('#iv-pass').value); }
  catch (e){ $('#iv-err').textContent = /invalid|wrong|not-found|credential/.test(e.code || '') ? 'Wrong email or password.' : /too-many/.test(e.code || '') ? 'Too many tries. Wait a few minutes.' : (e.message || 'Sign-in failed'); b.disabled = false; }
}
async function invReset(){
  const email = $('#iv-email').value.trim(); if (!email) return $('#iv-err').textContent = 'Type your email first, then click Forgot password.';
  try { await CLOUD.PA.sendPasswordResetEmail(CLOUD.pauth, email); $('#iv-err').style.color = '#15803d'; $('#iv-err').textContent = 'Password reset email sent.'; } catch (e){ $('#iv-err').textContent = e.message; }
}
function invSignOut(){ CLOUD.PA.signOut(CLOUD.pauth); }
function invFail(){
  const perm = INV.err === 'PERM', u = CLOUD.pauth.currentUser;
  $('#main').innerHTML = `<div class="panel" style="max-width:640px"><h2 style="margin-top:0">🧾 Invoices</h2>
    ${perm && window.PI && PI.on && PI.routes.has('invoices') ? `<p><b>Signed in as ${esc(u.email)}, but the MRF server says this account can't read the invoices.</b></p>
      <p><small>The server sees this connection as: <b>${esc(INV.why || 'unknown')}</b> (it should say admin).</small></p><p>Only <b>admin</b> accounts can open Invoices. On the Pi, run <code>node admin.js list</code> in <code>~/ContainerTracks/server/api</code> to see each account's role, and <code>node admin.js remove ${esc(u.email)}</code> then <code>node admin.js add ${esc(u.email)} admin</code> to fix it.</p>`
    : perm ? `<p><b>Signed in as ${esc(u.email)}, but Firebase won't let this account read the invoices.</b></p>
      <p>Either the latest <code>firestore.rules</code> hasn't been published yet, or this email isn't on the allow-list in it. In the file, add the email to the <code>invoiceUsers</code> list, then paste it into Firebase console → Firestore Database → Rules and Publish.</p>`
      : `<p>${esc(INV.err)}</p>`}
    <button onclick="invSignOut()">Sign out</button> <button onclick="INV.err='';invStop();renderInvoices()">Try again</button></div>`;
}
function invListen(){
  if (INV.unsub || INV.err || !CLOUD) return;     // after an error wait for 'Try again' instead of retrying every redraw
  const { F, db } = CLOUD; INV.unsub = true;
  const __ref = F.collection(db, 'invoices'); window.__invWhere = __ref && __ref.__pi ? 'Pi' : 'Firebase';
  const un = F.onSnapshot(__ref, snap => {
    snap.forEach(d => {
      const x = d.data(); let v; try { v = JSON.parse(x.json); } catch (e) { return; }
      if (d.id === 'rates'){ if (!INV.dirty.rates) INV.rates = v; }
      else if (d.id.startsWith('m-')){ if (!INV.dirty[d.id]) INV.months[d.id.slice(2)] = v; }
    });
    if (!INV.rates) INV.rates = INV_DEF_RATES();
    { const k = Object.keys(INV.rates.carriers).find(n => /kriaris/i.test(n)), c = k && INV.rates.carriers[k];   // one-off: Kriaris was 'no rate' until the Dec 2026 invoice showed $100/t + L/Haul fuel
      if (c && c.kind === 'none' && !(c.adj || []).length && !(c.fuel || []).length && !c.seeded){ Object.assign(c, { kind: 'tonne', rate: 100, fuel: [{ month: '2026-11', pct: 35.86 }], seeded: 1 }); invSave('rates'); } }
    INV.loaded = true; INV.err = '';
    if (view === 'invoices'){ if (document.activeElement && document.activeElement.closest && document.activeElement.closest('#inv')) INV.pending = true; else invRefresh(); }
  }, e => { INV.unsub = null; INV.why = e.as || ('code=' + (e.code || '?') + ', message=' + (e.message || '?') + ', Pi on=' + !!(window.PI && PI.on) + ', routes=' + (window.PI ? [...PI.routes].join('+') : 'none') + ', listener=' + (window.__invWhere || '?')); INV.err = e.code === 'permission-denied' ? 'PERM' : (e.message || String(e)); if (view === 'invoices') renderInvoices(); });
  if (INV.unsub) INV.unsub = un;
}
function invSave(what){      // what: 'rates' or a 'YYYY-MM'
  const id = what === 'rates' ? 'rates' : 'm-' + what; INV.dirty[id] = 1; clearTimeout(INV.timers[id]);
  INV.timers[id] = setTimeout(async () => {
    const { F, db } = CLOUD, u = CLOUD.pauth.currentUser; if (!u || u.isAnonymous) return;
    const data = what === 'rates' ? INV.rates : INV.months[what] || [], json = JSON.stringify(data);
    if (json.length > 900000) toast('This month is getting too big to store. Split it.');
    try { await F.setDoc(F.doc(db, 'invoices', id), { json, at: Date.now(), by: u.email || '' }); delete INV.dirty[id]; }
    catch (e){ toast('Could not save: ' + (e.code === 'permission-denied' ? 'not allowed' : e.message)); }
  }, 600);
}

/* ---------- main screen ---------- */
function invMonths(){
  const ms = Object.keys(INV.months).filter(m => invMonthRows(m).length);
  const now = new Date().toISOString().slice(0, 7); if (!ms.includes(now)) ms.push(now);
  return ms.sort().reverse();
}
function invRows(){
  let rows = invMonthRows(INV.ym);
  if (INV.carrier) rows = rows.filter(t => (t.carrier || '').toLowerCase() === INV.carrier.toLowerCase());
  const q = INV.q.trim().toLowerCase();
  if (q) rows = rows.filter(t => [t.id, t.carrier, t.client, t.product, t.order, t.inv, t.note].join(' ').toLowerCase().includes(q));
  rows = rows.map(t => ({ t, c: invCompute(t) }));
  if (INV.status) rows = rows.filter(r => r.c.status === INV.status || (INV.status === 'ok' && r.c.status === 'approved'));
  return rows.sort((a, b) => (a.t.date + (a.t.time || '')).localeCompare(b.t.date + (b.t.time || '')));
}
function invCss(){
  if (document.getElementById('iv-css')) return; const st = document.createElement('style'); st.id = 'iv-css';
  st.textContent = '#inv table.sheet td,#inv table.sheet th{padding:4px 5px;font-size:13px;white-space:nowrap;vertical-align:middle}#inv td.cl{max-width:195px;overflow:hidden;text-overflow:ellipsis}#inv td input,#inv td select{font-size:13px}#inv .c-st small{white-space:normal;display:inline-block;max-width:190px}';
  document.head.appendChild(st);
}
function invMain(){
  invCss();
  const ms = invMonths(); if (!ms.includes(INV.ym)) INV.ym = ms.find(m => invMonthRows(m).length) || ms[0];
  const carriers = [...new Set(invAllTickets().map(t => t.carrier).filter(Boolean))].sort();
  const u = CLOUD.pauth.currentUser;
  $('#main').innerHTML = `<div id="inv"><div class="panel" style="padding:12px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <h2 style="margin:0">🧾 Invoices <small style="font-weight:400;color:var(--muted)">MRF transport reconciliation</small></h2><span style="flex:1"></span>
      <small style="color:var(--muted)">${esc(u.email)}</small>
      <label class="btn" style="margin:0;display:inline-block">Import…<input id="iv-file" type="file" accept=".xlsx,.xls,.csv" multiple class="hidden" onchange="invImportFiles(this.files);this.value=''"></label>
      <label class="btn" style="margin:0;display:inline-block">Upload invoices…<input type="file" accept=".pdf,application/pdf" multiple class="hidden" onchange="invUploadPdfs(this.files);this.value=''"></label>
      <button onclick="invExport()">Export Excel</button><button onclick="INV.ratesOpen=!INV.ratesOpen;invMain()">${INV.ratesOpen ? 'Hide' : 'Rates &amp; checks'}</button><button onclick="invSignOut()">Sign out</button></div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center">
      <select onchange="INV.ym=this.value;invMain()">${ms.map(m => `<option value="${m}" ${m === INV.ym ? 'selected' : ''}>${invMonthLabel(m)}</option>`).join('')}</select>
      <select onchange="INV.carrier=this.value;invTable()"><option value="">All carriers</option>${carriers.map(c => `<option ${c === INV.carrier ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
      <select onchange="INV.status=this.value;invTable()">${[['', 'All'], ['waiting', 'Waiting for invoice'], ['check', 'Check'], ['ok', 'OK to pay / approved'], ['hold', 'On hold']].map(([v, l]) => `<option value="${v}" ${v === INV.status ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <input placeholder="Search ticket, client, invoice…" value="${esc(INV.q)}" oninput="INV.q=this.value;invTable(true)" style="width:230px">
      <button onclick="invAddTicket()">+ Add ticket</button></div>
    <div id="iv-msg" style="margin-top:6px;font-size:13px;color:var(--muted)"></div></div>
    ${INV.ratesOpen ? invRatesPanel() : ''}
    <div id="iv-sum"></div><div class="panel" style="padding:0;overflow:auto"><table class="sheet" id="iv-table" style="min-width:1000px"></table></div></div>`;
  invTable();
}
function invRefresh(){ if (view !== 'invoices') return; if (document.getElementById('inv')) invMain(); else renderInvoices(); }
function invTable(keepFocus){
  const tb = document.getElementById('iv-table'); if (!tb) return;
  const rows = invRows();
  tb.innerHTML = `<thead><tr><th>Date</th><th>Ticket</th><th>Carrier</th><th>Client · product · order</th><th style="text-align:right">Tonnes</th>
    <th>Invoice no.</th><th style="text-align:right">Inv. t</th><th style="text-align:right">Invoice cost</th><th style="text-align:right">Fuel levy</th><th>Note</th>
    <th style="text-align:right">Expected</th><th>Result</th><th></th></tr></thead><tbody>${rows.map(({ t, c }) => invRow(t, c)).join('') || '<tr><td colspan="13" style="padding:18px;color:var(--muted)">No tickets for this month. Use Import… to load the Mandalay Product Sales export, or the reconciliation workbook.</td></tr>'}</tbody>`;
  invSummary(rows);
}
function invRow(t, c){
  const inp = (f, v, w, cls) => `<input data-f="${f}" value="${v == null ? '' : esc(v)}" onchange="invSet(this)" style="width:${w}px;${cls || ''}padding:3px 6px !important">`;
  return `<tr data-id="${esc(t.id)}"><td style="white-space:nowrap">${invDateLabel(t.date)} <small style="color:var(--muted)">${esc(t.time || '')}</small></td><td>${esc(t.id)}</td><td class="cl" style="max-width:105px" title="${esc(t.carrier)}">${esc(t.carrier)}</td>
    <td class="cl" title="${esc(t.client + ' · ' + t.product)}">${esc(t.client)}<br><small style="color:var(--muted)">${esc(t.product)} · ${esc(t.order)}</small></td><td style="text-align:right">${(+t.tonnes || 0).toFixed(2)}</td>
    <td>${inp('inv', t.inv, 84)}</td><td>${inp('invT', t.invT, 58, 'text-align:right;')}</td><td>${inp('cost', t.cost, 78, 'text-align:right;')}</td><td>${inp('levy', t.levy, 66, 'text-align:right;')}</td><td>${inp('note', t.note, 76)}</td>
    ${invResultCells(t, c)}<td><button title="Remove this ticket" onclick="invDel(this)" style="padding:2px 7px">×</button></td></tr>`;
}
function invResultCells(t, c){
  const tip = c.exp != null ? `Expected ${invMoney(c.exp)}${c.expLevy != null ? ' + fuel levy ' + invMoney(c.expLevy) : ''}` : 'No rate for this carrier';
  return `<td class="c-exp" style="text-align:right;white-space:nowrap" title="${esc(tip)}">${c.exp != null ? invMoney(c.exp) : '<span style="color:#94a3b8">–</span>'}${c.expLevy != null ? '<br><small style="color:var(--muted)">+ ' + invMoney(c.expLevy) + ' fuel</small>' : ''}</td>
    <td class="c-st"><span style="display:inline-block;padding:2px 8px;border-radius:10px;font-weight:600;font-size:12px;background:${INV_BG[c.status]};color:${INV_COL[c.status]}">${c.label}</span>${c.flags.length ? '<br><small style="color:#b45309">' + esc(c.flags.join(' · ')) + '</small>' : ''}${c.note ? '<br><small style="color:var(--muted)">' + esc(c.note) + '</small>' : ''}
    <br><select data-f="ok" onchange="invSet(this)" style="font-size:11px;padding:1px 3px;margin-top:2px"><option value="">Auto</option><option value="Y" ${t.ok === 'Y' ? 'selected' : ''}>Approve</option><option value="N" ${t.ok === 'N' ? 'selected' : ''}>Hold</option></select></td>`;
}
function invSummary(rows){
  const n = s => rows.filter(r => r.c.status === s || (s === 'ok' && r.c.status === 'approved')).length;
  const inv = rows.filter(r => r.t.cost != null), sum = (a, f) => a.reduce((s, r) => s + (f(r) || 0), 0);
  const invoiced = sum(inv, r => r.t.cost), expected = sum(inv.filter(r => r.c.exp != null), r => r.c.exp), paying = sum(rows.filter(r => r.c.status === 'ok' || r.c.status === 'approved'), r => r.t.cost);
  const card = (l, v, col) => `<div style="flex:1;min-width:130px;background:#fff;border-radius:10px;padding:8px 12px;box-shadow:var(--shadow)"><div style="font-size:12px;color:var(--muted)">${l}</div><div style="font-size:20px;font-weight:700;color:${col || 'inherit'}">${v}</div></div>`;
  const el = document.getElementById('iv-sum'); if (!el) return;
  el.innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">${card('Tickets shown', rows.length)}${card('Waiting for invoice', n('waiting'), INV_COL.waiting)}${card('Check', n('check'), INV_COL.check)}${card('OK to pay', n('ok'), INV_COL.ok)}${card('On hold', n('hold'), INV_COL.hold)}
    ${card('Invoiced', invMoney(invoiced))}${card('Expected for those', invMoney(expected))}${card('Difference', invMoney(invoiced - expected), Math.abs(invoiced - expected) > 1 ? INV_COL.check : INV_COL.ok)}${card('OK to pay total', invMoney(paying), INV_COL.ok)}</div>`;
}
function invFind(id){ for (const ym in INV.months){ const t = INV.months[ym].find(x => x.id === id); if (t) return { t, ym }; } return null; }
function invSet(el){
  const tr = el.closest('tr'), f = el.dataset.f, found = invFind(tr.dataset.id); if (!found) return;
  const { t, ym } = found, v = el.value.trim();
  if (f === 'inv' || f === 'note') t[f] = v; else if (f === 'ok') t.ok = v; else { t[f] = invNum(v); el.value = t[f] == null ? '' : t[f]; }
  invSave(ym);
  const c = invCompute(t), tds = tr.querySelectorAll('td'), n = tds.length;
  const tmp = document.createElement('tbody'); tmp.innerHTML = `<tr>${invResultCells(t, c)}</tr>`;
  tds[n - 3].replaceWith(tmp.rows[0].cells[0]); tds[n - 2].replaceWith(tmp.rows[0].cells[0]);
  invSummary(invRows());
}
function invDel(b){ const id = b.closest('tr').dataset.id, f = invFind(id); if (!f || !confirm('Remove ticket ' + id + '?')) return; f.t.__gone = 1; INV.months[f.ym] = INV.months[f.ym].filter(x => x !== f.t); invSave(f.ym); invTable(); }
function invAddTicket(){
  const id = prompt('Ticket number?'); if (!id) return; const hit = invFind(id.trim());
  if (hit){ const mon = new Date(hit.ym + '-01T00:00').toLocaleString('en-AU', { month:'long', year:'numeric' });
    if (invIsCrs(hit.t)) return toast('Ticket ' + id.trim() + ' is already saved in ' + mon + ' but it is a CRS ticket, so it is kept off this page');
    INV.ym = hit.ym; INV.carrier = ''; INV.status = ''; INV.q = id.trim(); invMain(); return toast('That ticket is already here, in ' + mon + ' (opened that month)'); }
  const d = prompt('Ticket date (YYYY-MM-DD)?', INV.ym + '-01'); if (!/^\d{4}-\d{2}-\d{2}$/.test(d || '')) return;
  const ym = invMonthOf(d); (INV.months[ym] = INV.months[ym] || []).push(invTicket({ id: id.trim(), date: d })); INV.ym = ym; invSave(ym); invMain();
}
const invTicket = o => Object.assign({ id: '', date: '', time: '', carrier: '', tonnes: 0, client: '', product: '', dest: '', order: '', inv: '', invDate: '', invT: null, cost: null, levy: null, note: '', ok: '' }, o);

/* ---------- rates & checks ---------- */
const invEnc = s => encodeURIComponent(s).replace(/'/g, '%27');
function invRatesPanel(){
  const R = INV.rates, num = (v, w) => `style="width:${w || 90}px;text-align:right" value="${v == null ? '' : v}"`;
  return `<div class="panel" style="padding:12px"><b>Rates &amp; checks</b> <small style="color:var(--muted)">Changing these re-checks every ticket straight away. Rate changes are multiplied on in date order (e.g. the annual rise &amp; fall).</small>
    <div style="margin:8px 0">Tonnes may differ by <input type="number" step="0.1" ${num(R.tolT, 70)} onchange="INV.rates.tolT=+this.value||0;invSave('rates');invTable()"> t · cost may differ by $<input type="number" step="0.5" ${num(R.tolC, 70)} onchange="INV.rates.tolC=+this.value||0;invSave('rates');invTable()"></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(360px,1fr));gap:10px">${Object.keys(R.carriers).map(name => {
      const c = R.carriers[name], e = invEnc(name);
      return `<div style="border:1px solid var(--line);border-radius:10px;padding:8px 10px"><div style="display:flex;gap:8px;align-items:center"><b style="flex:1">${esc(name)}</b>
        <select onchange="invRC('${e}','kind',this.value,true)"><option value="container" ${c.kind === 'container' ? 'selected' : ''}>Per container</option><option value="tonne" ${c.kind === 'tonne' ? 'selected' : ''}>Per tonne</option><option value="none" ${c.kind === 'none' ? 'selected' : ''}>No rate (tonnes only)</option></select>
        <button title="Remove carrier" onclick="invRCdel('${e}')" style="padding:2px 7px">×</button></div>
      ${c.kind === 'container' ? `<div style="margin-top:6px">Container under 14 t $<input type="number" step="0.01" ${num(c.lt14)} onchange="invRC('${e}','lt14',+this.value)"><br>Container 14 t and over $<input type="number" step="0.01" ${num(c.gt14)} onchange="invRC('${e}','gt14',+this.value)"></div>` : ''}
      ${c.kind === 'tonne' ? `<div style="margin-top:6px">Rate per tonne $<input type="number" step="0.01" ${num(c.rate)} onchange="invRC('${e}','rate',+this.value)"></div>` : ''}
      ${c.kind !== 'none' ? `<div style="margin-top:6px"><small style="color:var(--muted)">Rate changes (from date, %)</small>${(c.adj || []).map((a, i) => `<div><input type="date" value="${esc(a.from)}" onchange="invRL('${e}','adj',${i},'from',this.value)"> <input type="number" step="0.001" ${num(a.pct, 80)} onchange="invRL('${e}','adj',${i},'pct',+this.value)">% <input value="${esc(a.note || '')}" placeholder="note" onchange="invRL('${e}','adj',${i},'note',this.value)" style="width:120px"> <button onclick="invRLdel('${e}','adj',${i})" style="padding:1px 6px">×</button></div>`).join('')}<button onclick="invRLadd('${e}','adj')" style="padding:2px 8px;margin-top:3px">+ Rate change</button></div>` : ''}
      ${c.kind === 'container' ? `<div style="margin-top:6px"><small style="color:var(--muted)">Fuel levy % (from month)</small>${(c.fuel || []).map((a, i) => `<div><input type="month" value="${esc(a.month)}" onchange="invRL('${e}','fuel',${i},'month',this.value)"> <input type="number" step="0.1" ${num(a.pct, 80)} onchange="invRL('${e}','fuel',${i},'pct',+this.value)">% <button onclick="invRLdel('${e}','fuel',${i})" style="padding:1px 6px">×</button></div>`).join('')}<button onclick="invRLadd('${e}','fuel')" style="padding:2px 8px;margin-top:3px">+ Fuel %</button></div>` : ''}</div>`;
    }).join('')}</div><div style="margin-top:8px"><button onclick="invRCadd()">+ Add carrier</button></div></div>`;
}
const invName = e => decodeURIComponent(e);
function invRC(e, f, v, redraw){ INV.rates.carriers[invName(e)][f] = v; invSave('rates'); if (redraw) invMain(); else invTable(); }
function invRL(e, list, i, f, v){ INV.rates.carriers[invName(e)][list][i][f] = v; invSave('rates'); invTable(); }
function invRLdel(e, list, i){ INV.rates.carriers[invName(e)][list].splice(i, 1); invSave('rates'); invMain(); }
function invRLadd(e, list){ const l = INV.rates.carriers[invName(e)][list] = INV.rates.carriers[invName(e)][list] || []; l.push(list === 'adj' ? { from: new Date().toISOString().slice(0, 10), pct: 0, note: '' } : { month: new Date().toISOString().slice(0, 7), pct: 0 }); invSave('rates'); invMain(); }
function invRCdel(e){ const n = invName(e); if (!confirm('Remove ' + n + ' from the rates?')) return; delete INV.rates.carriers[n]; invSave('rates'); invMain(); }
function invRCadd(){ const n = (prompt('Carrier name, exactly as it appears on the tickets') || '').trim(); if (!n || invCarrierKey(n)) return; INV.rates.carriers[n] = { kind: 'none', adj: [], fuel: [] }; invSave('rates'); invMain(); }

/* ---------- import ---------- */
const INV_ALIAS = { ticket: ['ticketnumber'], date: ['datein', 'ticketdate'], time: ['tickettime'], carrier: ['carriername', 'carrier'], tonnes: ['netweight', 'nettweighttonnes'], client: ['clientname'], product: ['productname'],
  dest: ['destinationlocationname'], order: ['clientordernumber'], inv: ['invoicenumber'], invT: ['invoicetonnes'], cost: ['invoicecost'], levy: ['fuellevy'], ok: ['oktopayyn'] };
function invColMap(hdr){
  const norm = hdr.map(h => String(h == null ? '' : h).toLowerCase().replace(/[^a-z0-9]/g, '')), map = {};
  Object.keys(INV_ALIAS).forEach(k => { for (const a of INV_ALIAS[k]){ const i = norm.indexOf(a); if (i >= 0){ map[k] = i; break; } } });
  return map;
}
function invParseDate(v){      // -> { d:'YYYY-MM-DD', t:'HH:MM' }
  if (v == null || v === '') return { d: '', t: '' };
  const p = n => String(n).padStart(2, '0');
  if (typeof v === 'number'){ const ms = Math.round((v - 25569) * 86400000), x = new Date(ms); return { d: x.getUTCFullYear() + '-' + p(x.getUTCMonth() + 1) + '-' + p(x.getUTCDate()), t: v % 1 ? p(x.getUTCHours()) + ':' + p(x.getUTCMinutes()) : '' }; }
  if (v instanceof Date) return { d: v.getFullYear() + '-' + p(v.getMonth() + 1) + '-' + p(v.getDate()), t: '' };
  const s = String(v).trim(); let m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) return { d: m[3] + '-' + p(m[2]) + '-' + p(m[1]), t: m[4] ? p(m[4]) + ':' + m[5] : '' };
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/); if (m) return { d: m[1] + '-' + m[2] + '-' + m[3], t: m[4] ? p(m[4]) + ':' + m[5] : '' };
  return { d: '', t: '' };
}
function invParseTime(v){
  if (v == null || v === '') return ''; const p = n => String(n).padStart(2, '0');
  if (typeof v === 'number'){ const mins = Math.round((v % 1) * 1440); return p(Math.floor(mins / 60) % 24) + ':' + p(mins % 60); }
  const m = String(v).match(/(\d{1,2}):(\d{2})/); return m ? p(m[1]) + ':' + m[2] : '';
}
const invLoadXlsx = () => window.XLSX ? Promise.resolve() : (INV._x = INV._x || new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/xlsx-0.18.5.full.min.js'; s.onload = ok; s.onerror = () => { INV._x = null; no(new Error('Could not load the Excel reader')); }; document.head.appendChild(s); }));
async function invCsvRows(file, onRow){      // streaming CSV: the Mandalay exports are tens of MB
  const dec = new TextDecoder('utf-8'), rd = file.stream().getReader(); let field = '', row = [], q = false, first = true, prevQ = false;
  const endField = () => { row.push(field); field = ''; }, endRow = () => { endField(); if (row.length > 1 || row[0] !== '') onRow(row); row = []; };
  for (;;){
    const { value, done } = await rd.read(); let s = done ? '' : dec.decode(value, { stream: true }); if (first && s.charCodeAt(0) === 0xFEFF){ s = s.slice(1); } if (s) first = false;
    for (let i = 0; i < s.length; i++){
      const ch = s[i];
      if (q){ if (ch === '"'){ if (prevQ){ field += '"'; prevQ = false; } else prevQ = true; } else { if (prevQ){ q = false; prevQ = false; i--; continue; } field += ch; } }
      else if (ch === '"' && field === '') q = true;
      else if (ch === ',') endField();
      else if (ch === '\n') endRow();
      else if (ch !== '\r') field += ch;
    }
    if (done){ if (q && prevQ) q = false; if (field !== '' || row.length) endRow(); break; }
  }
}
async function invImportFiles(files){
  files = Array.from(files); const msg = document.getElementById('iv-msg'); let added = 0, updated = 0, skipped = 0, filled = 0; const touched = new Set();
  for (const file of files){
    try {
      msg.textContent = 'Reading ' + file.name + '…'; await new Promise(r => setTimeout(r, 30));
      let hdr = null, map = null; const rows = [];
      const take = r => {
        if (!hdr){ hdr = r; map = invColMap(r); if (map.ticket == null || map.carrier == null) throw new Error('This file has no Ticket Number / Carrier Name columns.'); return; }
        const g = k => map[k] == null ? null : r[map[k]];
        const carrier = String(g('carrier') || '').trim(), id = String(g('ticket') == null ? '' : g('ticket')).trim();
        if (!id){ return; } if (!invCarrierKey(carrier)){ skipped++; return; }
        const dt = invParseDate(g('date')); if (!dt.d) return;
        rows.push({ id, date: dt.d, time: map.time != null && g('time') ? invParseTime(g('time')) : dt.t, carrier, tonnes: invNum(g('tonnes')) || 0, client: String(g('client') || '').trim(), product: String(g('product') || '').trim(), dest: String(g('dest') || '').trim(), order: String(g('order') || '').trim(),
          inv: map.inv != null && g('inv') != null ? String(g('inv')).trim() : '', invT: invNum(g('invT')), cost: invNum(g('cost')), levy: invNum(g('levy')) });
      };
      if (/\.csv$/i.test(file.name)) await invCsvRows(file, take);
      else { await invLoadXlsx(); const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' }); const ws = wb.Sheets['Reconciliation'] || wb.Sheets[wb.SheetNames[0]]; XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null }).forEach(take); }
      rows.forEach(n => {
        const ym = invMonthOf(n.date), f = invFind(n.id);
        if (f){ const t = f.t; ['date', 'time', 'carrier', 'tonnes', 'client', 'product', 'dest', 'order'].forEach(k => { if (n[k] !== '' && n[k] != null) t[k] = n[k]; });
          ['inv', 'invT', 'cost', 'levy'].forEach(k => { if ((t[k] == null || t[k] === '') && n[k] != null && n[k] !== ''){ t[k] = n[k]; filled++; } });
          updated++; touched.add(f.ym); if (invMonthOf(t.date) !== f.ym){ INV.months[f.ym] = INV.months[f.ym].filter(x => x !== t); (INV.months[invMonthOf(t.date)] = INV.months[invMonthOf(t.date)] || []).push(t); touched.add(invMonthOf(t.date)); } }
        else { (INV.months[ym] = INV.months[ym] || []).push(invTicket(n)); added++; touched.add(ym); }
      });
    } catch (e){ msg.innerHTML = '<span style="color:#b91c1c">' + esc(file.name + ': ' + (e.message || e)) + '</span>'; return; }
  }
  touched.forEach(ym => invSave(ym));
  const last = [...touched].sort().pop(); if (last && !(INV.months[INV.ym] || []).length) INV.ym = last;
  invMain(); document.getElementById('iv-msg').textContent = `Import done: ${added} new tickets, ${updated} already there${filled ? ' (' + filled + ' invoice fields filled in)' : ''}${skipped ? '. ' + skipped.toLocaleString() + ' other tickets ignored (their carrier is not in Rates)' : ''}.`;
}

/* ---------- invoice upload (PDF) : the PDF is read in the browser and thrown away, only the figures are kept ---------- */
const invLoadPdf = () => window.pdfjsLib ? Promise.resolve() : (INV._p = INV._p || new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'vendor/pdf-3.11.174.min.js'; s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf-3.11.174.worker.min.js'; ok(); }; s.onerror = () => { INV._p = null; no(new Error('Could not load the PDF reader')); }; document.head.appendChild(s); }));
async function invPdfLines(file){
  await invLoadPdf();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise, out = [];
  for (let p = 1; p <= pdf.numPages; p++){
    const items = (await (await pdf.getPage(p)).getTextContent()).items.filter(i => i.str && i.str.trim()).map(i => ({ s: i.str, x: i.transform[4], y: i.transform[5], w: i.width || 0 })).sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = []; items.forEach(i => { const l = lines.find(l => Math.abs(l.y - i.y) < 3); if (l) l.it.push(i); else lines.push({ y: i.y, it: [i] }); });
    lines.sort((a, b) => b.y - a.y).forEach(l => { l.it.sort((a, b) => a.x - b.x); let s = '', px = null; l.it.forEach(i => { if (px != null){ const g = i.x - px; s += g < 1.5 ? '' : g < 5 ? ' ' : '   '; } s += i.s; px = i.x + i.w; }); out.push(s.trim()); });
    out.push('');
  }
  return out;
}
const invAmt = s => invNum(s);
const invDmy = s => { const m = /(\d\d)[\/.](\d\d)[\/.](\d{2,4})/.exec(s || ''); return m ? (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + m[2] + '-' + m[1] : ''; };
function invParsePdf(lines){
  const text = lines.join('\n'), up = text.toUpperCase();
  if (up.includes('BLACKS TRANSPORT') || up.includes('BLACKSTRANSPORT')){
    const inv = { carrier: 'Blacks Transport', no: (/Tax Invoice\s+(\d{4,})/i.exec(text) || [])[1] || '', date: invDmy((/Invoice Date\s+(\d\d\/\d\d\/\d{4})/i.exec(text) || [])[1]), lines: [], warn: [] };
    const cons = (/Consignment\s+([A-Z0-9]+)/i.exec(text) || [])[1] || '', cl = lines.find(l => /\bDate\s+\d\d\/\d\d\/\d{4}/.test(l) && !/Invoice/i.test(l)), w = /Weight\s+(\d+)\s?kg\s+[\d.]+\s?m3\s+\$([\d,]+\.\d\d)/i.exec(text), mn = /Minimum\s+\d+\s?kg\s+[\d.]+\s?m3\s+\$([\d,]+\.\d\d)/i.exec(text);
    const base = /Total Base Price\s+\$([\d,]+\.\d\d)/i.exec(text), fu = /Fuel Levy\s+([\d.]+)\s?%\s+\$([\d,]+\.\d\d)/i.exec(text), sub = /Sub Total\s+\$([\d,]+\.\d\d)/i.exec(text);
    if ((text.match(/Consignment\s+[A-Z0-9]+/gi) || []).length > 1) inv.warn.push('More than one consignment on this invoice. Only the first was read, check the rest by hand.');
    inv.total = sub ? invAmt(sub[1]) : null;
    if (w && base) inv.lines.push({ label: 'Consignment ' + cons + (mn ? ' (incl. minimum charge ' + invMoney(invAmt(mn[1])) + ')' : ''), date: invDmy(cl), invT: invAmt(w[1]) / 1000, cost: invAmt(base[1]), levy: fu ? invAmt(fu[2]) : null, pct: fu ? +fu[1] : null, note: mn ? 'Incl. min charge ' + invMoney(invAmt(mn[1])) : '', match: 'weight' });
    return inv;
  }
  if (up.includes('LINFOX AUSTRALIA')){
    const inv = { carrier: 'Linfox', no: (/Invoice No\s*:\s*(\d{6,})/i.exec(text) || [])[1] || '', date: invDmy((/Invoice Date\s*:\s*(\d\d\.\d\d\.\d{4})/i.exec(text) || [])[1]), lines: [], warn: [] };
    let cur = null; const done = () => { if (cur && cur.sub != null && cur.freight != null) inv.lines.push({ label: 'Job ' + cur.job + ' · ' + cur.connote, connote: cur.connote, date: invDmy(cur.date), invT: cur.t, cost: cur.freight, levy: Math.round((cur.sub - cur.freight) * 100) / 100, note: '', match: 'order' }); cur = null; };
    lines.forEach(l => {
      const j = /^\s*\d+\s+(\d{6,9})\s+(\S+)/.exec(l);
      if (j && !/Invoice/i.test(l)){ done(); cur = { job: j[1], connote: j[2] }; }
      if (!cur) return;
      let m; if ((m = /([\d.]+)\s+TON\b/i.exec(l))) cur.t = +m[1]; if ((m = /Freight Charge\s+[\d.]+\s+([\d,]+\.\d\d)/i.exec(l))) cur.freight = invAmt(m[1]);
      if ((m = /Sub Total\s*:\s*([\d,]+\.\d\d)/i.exec(l))){ cur.sub = invAmt(m[1]); done(); }
      if (cur && !cur.date && (m = /\b(\d\d\.\d\d\.\d\d)\b/.exec(l))) cur.date = m[1];
    });
    done(); const g = /Grand Total\s*:\s*([\d,]+\.\d\d)/i.exec(text), ex = /GST Exclusive value of services\s+\$?\s*([\d,]+\.\d\d)/i.exec(text);
    inv.total = g ? invAmt(g[1]) : ex ? invAmt(ex[1]) : null; return inv;
  }
  if (up.includes('KRIARIS')){
    const inv = { carrier: Object.keys(INV.rates.carriers).find(k => /kriaris/i.test(k)) || 'Kriaris Recyclables Processing', no: (/Invoice\s*#\s*:?\s*(\d{5,})/i.exec(text) || /QLD\s+4520\s+(\d{6,})/.exec(text) || /^\D*(\d{8})\s*$/m.exec(text) || [])[1] || '', date: invDmy((/Net\s*\d+\s+(\d\d\/\d\d\/\d{4})/i.exec(text) || [])[1]), lines: [], warn: [] };
    let cur = null;
    lines.forEach(l => {
      let m;
      if ((m = /^\s*([\d,]+\.\d+)\s+FREIGHT/i.exec(l))){ cur = { t: invAmt(m[1]), freight: (/\$([\d,]+\.\d\d)\s*$/.exec(l) || [])[1] }; cur.freight = cur.freight ? invAmt(cur.freight) : null; return; }
      if (!cur) return;
      if ((m = /TICKET\s*#\s*(\d+)/i.exec(l))) cur.ticket = m[1];
      if (!cur.date && /^\s*\d\d\/\d\d\/\d{4}\s*$/.test(l)) cur.date = invDmy(l);
      if ((m = /L\/HAUL.*?=\s*([\d.]+)\s?%\s+\$[\d.]+\s+\$([\d,]+\.\d\d)/i.exec(l)) || (m = /L\/HAUL.*?=\s*([\d.]+)\s?%.*?\$([\d,]+\.\d\d)\s*$/i.exec(l))){
        inv.lines.push({ label: 'Ticket ' + (cur.ticket || '?'), ticket: cur.ticket, date: cur.date || '', invT: cur.t, cost: cur.freight, levy: invAmt(m[2]), pct: +m[1], note: '', match: 'ticket' }); cur = null; }
    });
    const s = /SALE AMT\.\s*\$([\d,]+\.\d\d)/i.exec(text); inv.total = s ? invAmt(s[1]) : null; return inv;
  }
  return null;
}
function invUpMatch(inv){
  const key = invCarrierKey(inv.carrier), pool = key ? invAllTickets().filter(t => invCarrierKey(t.carrier) === key) : [];
  inv.pool = pool; const used = new Set();
  inv.lines.forEach(l => {
    l.on = true; l.tid = '';
    let t = null; const nz = x => String(x || '').toUpperCase().replace(/O/g, '0').replace(/[^A-Z0-9]/g, '');   // Mandalay order numbers sometimes have the letter O where Linfox prints a zero
    if (l.match === 'ticket') t = pool.find(x => x.id === l.ticket);
    else if (l.match === 'order') t = pool.find(x => x.order && l.connote && nz(x.order) === nz(l.connote));
    if (!t && l.match !== 'ticket'){ const d0 = new Date(l.date + 'T12:00').getTime(), dd = x => (new Date(x.date + 'T12:00').getTime() - d0) / 864e5, c = pool.filter(x => !used.has(x.id) && l.date && l.invT != null && Math.abs(x.tonnes - l.invT) <= INV.rates.tolT && dd(x) >= -3 && dd(x) <= 5 && (!x.inv || x.inv === inv.no));
      c.sort((a, b) => Math.abs(a.tonnes - l.invT) - Math.abs(b.tonnes - l.invT)); t = c[0]; if (c.length > 1) l.warnTxt = c.length + ' tickets fit, check the right one is picked'; else if (t && l.match === 'order') l.warnTxt = 'Matched by weight and date (order number differs)'; }
    if (t){ l.tid = t.id; used.add(t.id); if (t.inv && t.inv !== inv.no){ l.on = false; l.warnTxt = 'Ticket already has invoice ' + t.inv; } }
    else { l.on = false; l.warnTxt = l.match === 'ticket' ? 'Ticket ' + l.ticket + ' is not in the tickets (import it first)' : l.match === 'order' ? 'No ticket with order number ' + l.connote : 'No ticket fits this weight and date'; }
  });
  const sum = inv.lines.reduce((s, l) => s + (l.cost || 0) + (l.levy || 0), 0); inv.sum = Math.round(sum * 100) / 100;
  inv.totalOk = inv.total != null && Math.abs(inv.total - inv.sum) <= 0.05;
}
async function invUploadPdfs(files){
  files = Array.from(files); const msg = document.getElementById('iv-msg'); INV.up = [];
  for (const f of files){
    try { msg.textContent = 'Reading ' + f.name + '…'; const lines = await invPdfLines(f); const inv = invParsePdf(lines);
      if (!inv) INV.up.push({ file: f.name, err: 'Not recognised as a Linfox, Blacks Transport or Kriaris invoice.' });
      else if (!inv.lines.length) INV.up.push({ file: f.name, err: 'Recognised as ' + inv.carrier + ' invoice ' + inv.no + ' but no charge lines could be read.' });
      else { inv.file = f.name; invUpMatch(inv); INV.up.push(inv); }
    } catch (e){ INV.up.push({ file: f.name, err: String(e.message || e) }); }
  }
  msg.textContent = ''; invUpShow();
}
function invUpShow(){
  let m = document.getElementById('iv-up'); if (!m){ m = document.createElement('div'); m.id = 'iv-up'; m.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:flex-start;justify-content:center;padding:30px 12px;overflow:auto'; document.body.appendChild(m); }
  const opt = (inv, l) => `<option value="">— no ticket —</option>` + inv.pool.filter(t => t.id === l.tid || !t.inv || t.inv === inv.no).sort((a, b) => a.date.localeCompare(b.date)).map(t => `<option value="${esc(t.id)}" ${t.id === l.tid ? 'selected' : ''}>${esc(t.id)} · ${invDateLabel(t.date)} · ${(+t.tonnes).toFixed(2)} t${t.order ? ' · ' + esc(t.order) : ''}</option>`).join('');
  const body = INV.up.map((inv, i) => inv.err ? `<div style="background:#fee2e2;color:#b91c1c;padding:8px 12px;border-radius:8px;margin-bottom:10px"><b>${esc(inv.file)}</b>: ${esc(inv.err)}</div>` : `
    <div style="border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;margin-bottom:12px">
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:baseline"><b style="font-size:15px">${esc(inv.carrier)} · invoice ${esc(inv.no)}</b><span style="color:var(--muted)">${invDateLabel(inv.date)} · ${esc(inv.file)}</span><span style="flex:1"></span>
        <span style="font-weight:600;color:${inv.totalOk ? INV_COL.ok : INV_COL.check}">${inv.total != null ? 'Invoice ' + invMoney(inv.total) + ' ex GST · lines add to ' + invMoney(inv.sum) + (inv.totalOk ? ' ✓' : ' ⚠') : 'Invoice total not read, lines add to ' + invMoney(inv.sum)}</span></div>
      ${inv.warn.map(w => `<div style="color:#b45309;font-size:13px;margin-top:4px">⚠ ${esc(w)}</div>`).join('')}
      <table class="sheet" style="margin-top:8px;width:100%"><thead><tr><th></th><th>Line</th><th>Ticket</th><th style="text-align:right">Tonnes</th><th style="text-align:right">Cost</th><th style="text-align:right">Fuel levy</th></tr></thead><tbody>
      ${inv.lines.map((l, j) => `<tr><td><input type="checkbox" ${l.on ? 'checked' : ''} ${l.tid ? '' : 'disabled'} onchange="INV.up[${i}].lines[${j}].on=this.checked"></td>
        <td style="white-space:normal">${esc(l.label)}${l.date ? '<br><small style="color:var(--muted)">' + invDateLabel(l.date) + '</small>' : ''}${l.warnTxt ? '<br><small style="color:#b45309">' + esc(l.warnTxt) + '</small>' : ''}</td>
        <td><select onchange="invUpSel(${i},${j},this.value)" style="max-width:260px">${opt(inv, l)}</select></td>
        <td style="text-align:right">${l.invT != null ? (+l.invT).toFixed(2) : ''}</td><td style="text-align:right">${invMoney(l.cost)}</td><td style="text-align:right">${invMoney(l.levy)}${l.pct != null ? '<br><small style="color:var(--muted)">' + l.pct + '%</small>' : l.cost ? '<br><small style="color:var(--muted)">' + (l.levy / l.cost * 100).toFixed(1) + '%</small>' : ''}</td></tr>`).join('')}</tbody></table></div>`).join('');
  m.innerHTML = `<div style="background:#fff;border-radius:14px;max-width:900px;width:100%;padding:16px 18px;box-shadow:0 10px 40px rgba(0,0,0,.3)"><div style="display:flex;align-items:center;gap:10px"><h3 style="margin:0">Invoices read from the PDFs</h3><span style="flex:1"></span><button onclick="invUpClose()">Cancel</button></div>
    <p style="color:var(--muted);font-size:13px;margin:6px 0 12px">Only the figures are kept, the PDFs are not stored. Tick the lines you want filled into the tickets.</p>${body}
    <div style="text-align:right"><button class="primary" onclick="invUpApply()">Fill in the ticked lines</button></div></div>`;
}
function invUpClose(){ INV.up = null; const m = document.getElementById('iv-up'); if (m) m.remove(); }
function invUpSel(i, j, v){ const inv = INV.up[i], l = inv.lines[j]; l.tid = v; const t = v && inv.pool.find(x => x.id === v); l.warnTxt = t && t.inv && t.inv !== inv.no ? 'Ticket already has invoice ' + t.inv : ''; l.on = !!t && !l.warnTxt; invUpShow(); }
function invUpApply(){
  let n = 0; const touched = new Set();
  (INV.up || []).forEach(inv => { if (inv.err) return; inv.lines.forEach(l => { if (!l.on || !l.tid) return; const f = invFind(l.tid); if (!f) return; const t = f.t;
    t.inv = inv.no; t.invDate = inv.date; if (l.invT != null) t.invT = l.invT; if (l.cost != null) t.cost = l.cost; if (l.levy != null) t.levy = l.levy; if (l.note && !t.note) t.note = l.note; touched.add(f.ym); n++; }); });
  touched.forEach(ym => invSave(ym)); const first = [...touched].sort()[0]; if (first && !touched.has(INV.ym)) INV.ym = first;
  invUpClose(); invMain(); document.getElementById('iv-msg').textContent = n ? n + ' ticket' + (n > 1 ? 's' : '') + ' filled in from the invoices. Check the Result column.' : 'Nothing was ticked, no tickets changed.';
}

/* ---------- export ---------- */
function invExport(){
  const rows = invRows(); if (!rows.length) return toast('Nothing to export');
  const head = ['Ticket Number', 'Ticket Date', 'Ticket Time', 'Carrier Name', 'Net Weight', 'Client Name', 'Product Name', 'Destination Location Name', 'Client Order Number', 'Invoice Number', 'Invoice tonnes', 'Tonnes match Y/N', 'Invoice cost', 'Fuel Levy', 'Expected cost', 'Expected fuel levy', 'Difference', 'Result', 'OK to Pay Y/N', 'Note'];
  const body = rows.map(({ t, c }) => [t.id, t.date ? { date: t.date } : '', t.time || '', t.carrier, t.tonnes, t.client, t.product, t.dest, t.order, t.inv || '', t.invT, t.invT == null ? '' : (Math.abs(t.invT - t.tonnes) <= INV.rates.tolT ? 'Y' : 'N'), t.cost, t.levy, c.exp, c.expLevy, t.cost != null && c.exp != null ? Math.round((t.cost - c.exp) * 100) / 100 : '', c.label + (c.flags.length ? ': ' + c.flags.join(', ') : ''), c.status === 'ok' || c.status === 'approved' ? 'Y' : c.status === 'hold' ? 'N' : '', t.note || '']);
  downloadXlsx('MRF Transport Reconciliation ' + INV.ym + '.xlsx', [{ name: 'Reconciliation', rows: [head].concat(body), widths: [14, 12, 8, 18, 10, 30, 28, 16, 20, 14, 12, 10, 12, 10, 12, 12, 12, 34, 10, 24], boldRows: [0] }]);
}
