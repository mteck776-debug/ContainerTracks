/* ===========================================================================
   Sites: one dashboard per site (BB, PTS, GV, MRF, SF) from the naus archive on the Pi.
   - naus_site_stats.py (Pi) writes Firestore docs "sitestats/<SITE>-<YYYY-MM>" = { json: {cols,rows} }
     rows = [day, direction IN/OUT, category, product, tickets, tonnes, revenue ex tax].
   - Same email + password sign-in and allow-list as the Invoices tab (revenue is on it), see firestore.rules.
   =========================================================================== */
const SITES = { site: 'MRF', period: 'm0', dir: 'all', cache: {}, err: '', busy: 0, ok: null, rwf: (() => { try { return localStorage.getItem('mrf:sites-rwf') === '1'; } catch (e) { return false; } })() };      // RWF products are left out unless this is switched on
const stIsRwf = n => /rwf/i.test(String(n || ''));
function stRwf(on){ SITES.rwf = !!on; try { localStorage.setItem('mrf:sites-rwf', on ? '1' : '0'); } catch (e) {} stDraw(); }
const SITE_LIST = [['MRF', 'Materials Recovery Facility'], ['CA', 'Portsmith Transfer Station'], ['SF', 'Smithfield Transfer Station'], ['GV', 'Gordonvale Transfer Station'], ['BB', 'Babinda Transfer Station']];
const SITE_PERIODS = [['d0', 'Today'], ['d1', 'Yesterday'], ['w0', 'This week'], ['m0', 'This month'], ['m1', 'Last month'], ['q', 'Last 3 months'], ['fy', 'This financial year'], ['y12', 'Last 12 months']];
const SITE_IN = '#257de0', SITE_OUT = '#f47230';

const stMe = () => (CLOUD.pauth && CLOUD.pauth.currentUser) || { email: '', name: 'Not signed in', isAnonymous: true };
const stOpen = () => !(typeof STATION !== 'undefined' && STATION) && typeof AX !== 'undefined' && AX.perms && axLevel('sites') !== 'hidden';      // the Accounts tab lets a visitor who isn't signed in see the open sites
const stIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const stFromIso = s => new Date(s + 'T12:00');
function stAddMonths(iso, k){ const d = stFromIso(iso), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + k); const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); d.setDate(Math.min(day, last)); return stIso(d); }
function stRange(p){
  const t = new Date(), today = stIso(t), y = t.getFullYear(), m = t.getMonth(), first = (yy, mm) => stIso(new Date(yy, mm, 1, 12));
  const back = n => stIso(new Date(y, m, t.getDate() - n, 12));
  if (p === 'd0') return { a: today, b: today, days: 1 };                                  // compared with the day before
  if (p === 'd1') return { a: back(1), b: back(1), days: 1 };
  if (p === 'w0'){ const k = (t.getDay() + 6) % 7; return { a: back(k), b: today, days: 7 }; }       // Monday to today, compared with the same days last week
  if (p === 'm0') return { a: first(y, m), b: today, shift: 1 };
  if (p === 'm1') return { a: first(y, m - 1), b: stIso(new Date(y, m, 0, 12)), shift: 1 };
  if (p === 'q') return { a: first(y, m - 2), b: today, shift: 3 };
  if (p === 'fy') return { a: first(m >= 6 ? y : y - 1, 6), b: today, shift: 12 };
  return { a: first(y, m - 11), b: today, shift: 12 };
}
const stMonths = (a, b) => { const out = []; let c = a.slice(0, 7); while (c <= b.slice(0, 7)){ out.push(c); c = stAddMonths(c + '-01', 1).slice(0, 7); } return out; };
const stT = n => (+n || 0).toLocaleString('en-AU', { maximumFractionDigits: 1 }) + ' t';

function sitesAuth(u){ if (!(u && !u.isAnonymous)){ SITES.cache = {}; SITES.ok = null; } if (view === 'sites') renderSites(); }
function renderSites(){
  const el = $('#main');
  if (!CLOUD){ el.innerHTML = '<div class="panel"><h2>Sites</h2><p>This needs the shared Firebase database (firebase-config.js).</p></div>'; return; }
  invBind();
  const u = stMe();
  if ((!u || u.isAnonymous) && !stOpen()){ invLogin('', '🏭 Sites', 'Site dashboards (figures include revenue). Sign in with your invoices account to continue.'); return; }
  if (u && !u.isAnonymous) invIdle();
  el.innerHTML = '<div id="sites"></div>'; stDraw();
}
async function stLoad(site, ym){
  const key = site + '-' + ym; if (SITES.cache[key]) return SITES.cache[key];
  const snap = await CLOUD.F.getDoc(CLOUD.F.doc(CLOUD.db, 'sitestats', key));
  let rows = []; if (snap.exists()){ try { rows = JSON.parse(snap.data().json).rows || []; } catch (e){} }
  return (SITES.cache[key] = rows.map(r => ({ d: ym + '-' + r[0], dir: r[1], cat: r[2], prod: r[3], n: +r[4] || 0, t: +r[5] || 0, rev: +r[6] || 0 })));
}
async function stRows(site, a, b){ const ms = stMonths(a, b); const all = (await Promise.all(ms.map(ym => stLoad(site, ym)))).flat(); return all.filter(r => r.d >= a && r.d <= b); }
const stSum = rows => rows.reduce((s, r) => { if (r.dir === 'IN') s.tin += r.t; else if (r.dir === 'OUT') s.tout += r.t; s.n += r.n; s.rev += r.rev; return s; }, { tin: 0, tout: 0, n: 0, rev: 0 });
function stDelta(cur, prev, money){
  if (!prev) return '<span style="color:var(--muted)">no figures for the previous period</span>';
  const p = (cur - prev) / prev * 100, up = p >= 0;
  return `<span style="color:${Math.abs(p) < 0.5 ? 'var(--muted)' : up ? '#15803d' : '#b45309'}">${up ? '▲' : '▼'} ${Math.abs(p).toFixed(1)}%</span> <span style="color:var(--muted)">vs ${money ? invMoney(prev) : stT(prev)}</span>`;
}
async function stProbe(){      // which sites may this account read? (the rules decide; a denied read throws permission-denied)
  const ym = stIso(new Date()).slice(0, 7), ok = [];
  await Promise.all(SITE_LIST.map(async ([c]) => { try { await CLOUD.F.getDoc(CLOUD.F.doc(CLOUD.db, 'sitestats', c + '-' + ym)); ok.push(c); } catch (e){ if (!(e && e.code === 'permission-denied')) ok.push(c); } }));
  SITES.ok = SITE_LIST.map(x => x[0]).filter(c => ok.includes(c));
}
async function stDraw(){
  const root = document.getElementById('sites'); if (!root) return;
  if (!SITES.ok){ root.innerHTML = '<div class="panel">Loading…</div>'; await stProbe(); if (!document.getElementById('sites')) return; }
  if (!SITES.ok.length){ root.innerHTML = `<div class="panel"><h2 style="margin-top:0">🏭 Sites</h2><p><b>${esc(stMe().email)} isn't set up to see any site yet.</b></p><p style="color:var(--muted)">Ask the person who looks after MRF Life to add your email to that site's list (siteMRF, siteCA ...) in firestore.rules.</p>${stMe().isAnonymous ? '<button onclick="axGo(\'accounts\')">Sign in</button>' : '<button onclick="invSignOut()">Sign out</button>'}</div>`; return; }
  if (!SITES.ok.includes(SITES.site)) SITES.site = SITES.ok[0];
  const tok = ++SITES.busy, { site, period } = SITES, r = stRange(period), dayShift = (iso, n) => { const d = stFromIso(iso); d.setDate(d.getDate() - n); return stIso(d); }, pa = r.days ? dayShift(r.a, r.days) : stAddMonths(r.a, -r.shift), pb = r.days ? dayShift(r.b, r.days) : stAddMonths(r.b, -r.shift);
  if (r.days) delete SITES.cache[site + '-' + stIso(new Date()).slice(0, 7)];            // today's figures change through the day: always fetch them fresh
  const head = () => `<div class="panel" style="padding:12px"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><h2 style="margin:0">🏭 Sites <small style="font-weight:400;color:var(--muted)">figures from naus</small></h2><span style="flex:1"></span>
      ${window.accAvatarHTML ? accAvatarHTML(stMe(), 28) : ''}<small style="color:var(--muted)">${esc(stMe().name || stMe().email)}</small><button onclick="SITES.cache={};stDraw()">Refresh</button><button onclick="invSignOut()">Sign out</button></div>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">${SITE_LIST.filter(([c]) => SITES.ok.includes(c)).map(([c, n]) => `<button class="${c === site ? 'primary' : ''}" onclick="SITES.site='${c}';stDraw()" title="${esc(n)}">${siteName(c)}</button>`).join('')}
      <span style="flex:1"></span><label style="display:inline-flex;gap:6px;align-items:center;font-weight:400;cursor:pointer;margin-right:8px" title="Products with RWF in the name are left out of every figure on this page unless this is ticked"><input type="checkbox" ${SITES.rwf ? 'checked' : ''} onchange="stRwf(this.checked)"> Include RWF products</label><select onchange="stPeriod(this.value)">${SITE_PERIODS.map(([v, l]) => `<option value="${v}" ${v === period ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div style="margin-top:6px;color:var(--muted);font-size:13px">${esc(SITE_LIST.find(x => x[0] === site)[1])} · ${r.a === r.b ? invDateLabel(r.a) + ' ' + r.a.slice(0, 4) : invDateLabel(r.a) + ' to ' + invDateLabel(r.b) + ' ' + r.b.slice(0, 4)}</div></div>`;
  if (root.querySelector('.stg')){ root.style.opacity = '.5'; root.style.pointerEvents = 'none'; }      // keep what is on screen (dimmed) until the new figures arrive, no blank flash
  else root.innerHTML = head() + '<div class="panel">Loading…</div>';
  let rows, prev;
  try { [rows, prev] = (await Promise.all([stRows(site, r.a, r.b), stRows(site, pa, pb)])).map(l => SITES.rwf ? l : l.filter(x => !stIsRwf(x.prod))); }
  catch (e){
    if (tok !== SITES.busy) return;
    const perm = e && e.code === 'permission-denied';
    root.style.opacity = root.style.pointerEvents = ''; root.innerHTML = head() + `<div class="panel">${perm ? `<p><b>Signed in as ${esc(stMe().email)}, but Firebase won't let this account read the site figures.</b></p><p>Publish the latest <code>firestore.rules</code> (it adds <code>sitestats</code>) and make sure this email is on the <code>invoiceUsers</code> list.</p>` : `<p>${esc(e.message || e)}</p>`}</div>`; return; }
  if (tok !== SITES.busy) return;
  if (!rows.length && r.days){ root.style.opacity = root.style.pointerEvents = ''; root.innerHTML = head() + `<div class="panel"><p>No tickets for ${esc(siteName(site))} in this period yet.</p><p style="color:var(--muted)">Figures update every hour, so a ticket can take up to an hour to show here.</p></div>`; return; }
  if (!rows.length){ root.style.opacity = root.style.pointerEvents = ''; root.innerHTML = head() + `<div class="panel"><p>No figures for ${esc(siteName(site))} in this period yet.</p><p style="color:var(--muted)">They come from the Raspberry Pi: <code>.venv/bin/python naus_site_stats.py --months 14</code> fills them in, then it keeps them up to date every hour.</p></div>`; return; }
  const s = stSum(rows), p = stSum(prev), money = axRevenue(), prods = stGroup(rows, 'prod'), single = r.a === r.b;
  stStyle();
  const tile = (g, k) => `<div class="stg-tile" style="background:${STG_GRAD[k]}"><div class="stg-ico">${['\u2605', '\u25B2', '\u25CF', '\u25C6'][k]}</div><div><div class="stg-big">${g ? stT(g.t) : '\u2013'}</div><div class="stg-sub" title="${g ? esc(g.name) : ''}">${g ? esc(g.name) : 'No more products'}</div><div class="stg-sub2">${g ? g.n.toLocaleString('en-AU') + ' tickets' : ''}</div></div></div>`;
  const mini = (c, l, v) => `<div class="stg-mini"><span class="stg-dot" style="background:${c}"></span><div><div class="stg-sub">${l}</div><b>${v}</b></div></div>`;
  const tot = s.tin + s.tout, net = s.tin - s.tout;
  root.style.opacity = root.style.pointerEvents = ''; root.innerHTML = head() + `<div class="stg">
    <div class="stg-title" style="grid-column:1/-1">Top products <small>${esc(SITE_PERIODS.find(x => x[0] === period)[1].toLowerCase())}, by tonnes</small></div>
    ${[0, 1, 2, 3].map(k => `<div class="stg-c3">${tile(prods[k], k)}</div>`).join('')}
    <div class="stg-card stg-c8">
      <div class="stg-rev"><div class="stg-title">Revenue</div>
        ${money ? `<div class="stg-kpi">${invMoney(s.rev)}</div><div class="stg-sub">Revenue ex tax</div><div class="stg-delta">${stDelta(s.rev, p.rev, true)}</div>` : `<div class="stg-kpi">${stT(tot)}</div><div class="stg-sub">Tonnes in and out</div><div class="stg-delta">${stDelta(tot, p.tin + p.tout)}</div>`}
        <div class="stg-kpi" style="margin-top:14px">${s.n.toLocaleString('en-AU')}</div><div class="stg-sub">Tickets</div><div class="stg-delta">${stDelta(s.n, p.n).replace(/ t</g, '<')}</div>
        ${window.axGo && typeof axLevel === 'function' && axLevel('data') !== 'hidden' ? `<button class="primary" style="margin-top:14px;border-radius:999px" onclick="axGo('data')">Open in Reports</button>` : ''}</div>
      <div class="stg-chart">${single ? '<div class="stg-sub" style="padding:30px 0">One day selected, so there is no chart. Pick a longer period to see tonnes over time.</div>' : `<div class="stg-legend"><span><span style="color:${SITE_IN}">\u25CF</span> In</span><span><span style="color:${SITE_OUT}">\u25CF</span> Out</span><small>Tonnes ${(stFromIso(r.b) - stFromIso(r.a)) / 864e5 > 62 ? 'per month' : 'per day'}</small></div><div id="st-chart" style="position:relative">${stChart(rows, r)}</div>`}</div>
      <div class="stg-strip">${mini(SITE_IN, 'Tonnes in', stT(s.tin))}${mini(SITE_OUT, 'Tonnes out', stT(s.tout))}${mini('#7c5cf0', 'In minus out', stT(net))}${mini('#14b8a6', 'Average per ticket', s.n ? stT(tot / s.n) : '\u2013')}</div>
    </div>
    <div class="stg-card stg-c4"><div class="stg-title">Product mix</div>${stDonut(prods)}</div>
    <div class="stg-card ${site === 'MRF' ? '' : 'stg-c4'}" style="${site === 'MRF' ? 'grid-column:1/-1' : ''}"><div class="stg-title">Recent tickets</div><div id="st-recent"><div class="stg-sub">Loading\u2026</div></div></div>
    ${site === 'MRF' ? '' : `<div class="stg-c8"><div id="st-pts">${site === 'CA' ? '' : stPayHolder(site)}</div></div>`}
    <div style="grid-column:1/-1"><div id="st-tables"></div></div>
    <div id="st-tip" style="position:fixed;display:none;pointer-events:none;background:#101828;color:#fff;padding:6px 9px;border-radius:7px;font-size:12px;z-index:60"></div></div>`;
  stRecent(site, tok);
  stTables(rows); stTip();
  if (site === 'CA' && window.exPtsLoad && window.exPtsHTML){ if (EXD.ptsDocs) exPtsRedraw(); else exPtsLoad(); }
}

/* ---- dashboard layout (top products, revenue + chart, product mix, recent tickets, payment summary, breakdown) ---- */
const STG_GRAD = ['linear-gradient(135deg,#8b6ff0,#b3a0f2)', 'linear-gradient(135deg,#2f66d6,#3f8cf6)', 'linear-gradient(135deg,#f25c5c,#fa8585)', 'linear-gradient(135deg,#f58a3a,#fbae6c)'];
const STG_COL = ['#6c4ff0', '#fbbf24', '#f87171', '#2dd4bf', '#94a3b8'];
function stStyle(){
  if (document.getElementById('stg-style')) return;
  const st = document.createElement('style'); st.id = 'stg-style';
  st.textContent = `.stg{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:16px;margin-top:14px}
  .stg-c3{grid-column:span 3}.stg-c4{grid-column:span 4}.stg-c8{grid-column:span 8}
  @media(max-width:1100px){.stg-c3{grid-column:span 6}.stg-c4,.stg-c8{grid-column:1/-1}}@media(max-width:560px){.stg-c3{grid-column:1/-1}}
  .stg-title{font-weight:700;font-size:15px;margin-bottom:6px}.stg-title small{font-weight:400;color:var(--muted);margin-left:6px}
  .stg-tile{border-radius:16px;padding:18px;color:#fff;display:flex;gap:14px;align-items:center;box-shadow:0 10px 22px rgba(60,60,120,.18);min-height:92px}
  .stg-ico{width:44px;height:44px;border-radius:50%;background:rgba(255,255,255,.28);display:flex;align-items:center;justify-content:center;font-size:18px;flex:none}
  .stg-big{font-size:24px;font-weight:800;line-height:1.1}.stg-tile .stg-sub,.stg-tile .stg-sub2{color:rgba(255,255,255,.92);font-size:13px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:210px}.stg-tile .stg-sub2{opacity:.8;font-size:12px}
  .stg-card{background:#fff;border-radius:16px;box-shadow:0 8px 24px rgba(40,50,90,.08);padding:18px;min-width:0}
  .stg-card:has(.stg-rev){display:grid;grid-template-columns:minmax(170px,230px) 1fr;gap:6px 22px;padding-bottom:0}
  .stg-rev{padding-bottom:12px}.stg-kpi{font-size:30px;font-weight:800;letter-spacing:-.5px}.stg-sub{color:var(--muted);font-size:13px}.stg-delta{font-size:12px;margin-top:2px}
  .stg-chart{min-width:0}.stg-legend{display:flex;gap:14px;align-items:center;font-size:13px;justify-content:flex-end}.stg-legend small{color:var(--muted);margin-right:auto}
  .stg-strip{grid-column:1/-1;display:flex;flex-wrap:wrap;border-top:1px solid #eef0f4;margin:0 -18px;padding:14px 18px}.stg-mini{flex:1;min-width:150px;display:flex;gap:10px;align-items:center;padding:4px 0}.stg-dot{width:34px;height:34px;border-radius:50%;flex:none;opacity:.9}
  .stg-row{display:flex;gap:12px;align-items:center;padding:9px 0;border-bottom:1px solid #f0f2f6}.stg-row:last-child{border:0}.stg-when{width:62px;font-size:12px;color:var(--muted);flex:none}.stg-pip{width:32px;height:32px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;color:#fff;font-size:13px}
  .stg-legendv{display:flex;flex-wrap:wrap;gap:6px 16px;justify-content:center;margin-top:10px;font-size:13px}.stg-legendv i{display:inline-block;width:11px;height:11px;border-radius:4px;margin-right:6px}`;
  document.head.appendChild(st);
}
function stGroup(rows, k){ const m = new Map(); rows.forEach(x => { const g = m.get(x[k]) || { name: x[k] || '(none)', t: 0, n: 0, rev: 0 }; g.t += x.t; g.n += x.n; g.rev += x.rev; m.set(x[k], g); }); return [...m.values()].filter(g => g.t > 0 || g.n > 0).sort((a, b) => b.t - a.t); }
function stDonut(prods){
  const total = prods.reduce((a, g) => a + g.t, 0); if (!total) return '<div class="stg-sub">No tonnes in this period.</div>';
  const parts = prods.slice(0, 4).map(g => ({ name: g.name, t: g.t })), rest = prods.slice(4).reduce((a, g) => a + g.t, 0); if (rest > 0) parts.push({ name: 'Everything else', t: rest });
  const R = 78, C = 2 * Math.PI * R; let off = 0;
  const arcs = parts.map((g, i) => { const len = g.t / total * C, a = `<circle cx="100" cy="100" r="${R}" fill="none" stroke="${STG_COL[i]}" stroke-width="26" stroke-dasharray="${Math.max(0, len - 3)} ${C - Math.max(0, len - 3)}" stroke-dashoffset="${-off}" transform="rotate(-90 100 100)" stroke-linecap="butt"><title>${esc(g.name)}: ${stT(g.t)} (${(g.t / total * 100).toFixed(1)}%)</title></circle>`; off += len; return a; }).join('');
  const lead = parts[0];
  return `<svg viewBox="0 0 200 200" width="100%" style="max-width:230px;display:block;margin:6px auto" role="img" aria-label="Product mix"><circle cx="100" cy="100" r="${R}" fill="none" stroke="#f1f3f8" stroke-width="26"/>${arcs}
    <text x="100" y="98" text-anchor="middle" font-size="30" font-weight="800" fill="#1b1f3b">${Math.round(lead.t / total * 100)}%</text><text x="100" y="120" text-anchor="middle" font-size="12" fill="#667085">${esc(lead.name.length > 20 ? lead.name.slice(0, 19) + '\u2026' : lead.name)}</text></svg>
    <div class="stg-legendv">${parts.map((g, i) => `<span title="${esc(g.name)}: ${stT(g.t)}"><i style="background:${STG_COL[i]}"></i>${esc(g.name.length > 18 ? g.name.slice(0, 17) + '\u2026' : g.name)}</span>`).join('')}</div>`;
}
const stAgo = iso => { const t = new Date(String(iso).replace(' ', 'T')), m = Math.round((Date.now() - t) / 60000); if (isNaN(m)) return ''; if (m < 1) return 'just now'; if (m < 60) return m + ' min ago'; const h = Math.round(m / 60); if (h < 24) return h + ' h ago'; const d = Math.round(h / 24); return d === 1 ? 'yesterday' : d + ' days ago'; };
async function stRecent(site, tok){
  const el = () => tok === SITES.busy ? document.getElementById('st-recent') : null;
  try {
    const to = stIso(new Date()), from = stIso(new Date(Date.now() - 14 * 864e5));
    const r = await PI.api('POST', '/naus/query', { sites: [site], from, to, cols: ['DateIn', 'Direction', 'ProductName', 'NettWeightTonnes', 'TicketNumber'], limit: 30 });
    const ix = Object.fromEntries(r.keys.map((k, i) => [k, i])); if (!el()) return;
    r.rows = r.rows.filter(a => SITES.rwf || !stIsRwf(a[ix.ProductName])).slice(0, 6);
    el().innerHTML = r.rows.length ? r.rows.map(a => { const out = /out/i.test(a[ix.Direction] || ''), t = +a[ix.NettWeightTonnes] || 0;
      return `<div class="stg-row"><div class="stg-when">${esc(stAgo(a[ix.DateIn]))}</div><div class="stg-pip" style="background:${out ? SITE_OUT : SITE_IN}" title="${out ? 'Out' : 'In'}">${out ? '\u2191' : '\u2193'}</div><div style="min-width:0;flex:1"><div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(a[ix.ProductName] || '')}">${esc(a[ix.ProductName] || 'Ticket')}</div><div class="stg-sub">${stT(t)} \u00B7 ticket ${esc(a[ix.TicketNumber] || '')}</div></div></div>`; }).join('') : '<div class="stg-sub">No tickets in the last two weeks.</div>';
  } catch (e){ if (el()) el().innerHTML = '<div class="stg-sub">Recent tickets need the Reports screen on your login.</div>'; }
}
const stPayHolder = site => `<div class="stg-card"><div class="stg-title">Payment summary</div><div class="stg-sub">The ${esc(siteName(site))} payment summary will show here once it is set up.</div></div>`;
function stChart(rows, r){
  const monthly = (stFromIso(r.b) - stFromIso(r.a)) / 864e5 > 62, key = x => monthly ? x.d.slice(0, 7) : x.d, map = new Map();
  if (monthly) stMonths(r.a, r.b).forEach(k => map.set(k, { in: 0, out: 0 })); else for (let d = r.a; d <= r.b; d = stIso(new Date(stFromIso(d).getTime() + 864e5))) map.set(d, { in: 0, out: 0 });
  rows.forEach(x => { const b = map.get(key(x)); if (b){ if (x.dir === 'IN') b.in += x.t; else if (x.dir === 'OUT') b.out += x.t; } });
  const data = [...map.entries()], W = 1000, H = 260, L = 46, B = 26, T = 8, R = 6, n = data.length, slot = (W - L - R) / n;
  const raw = Math.max(1, ...data.map(([, v]) => Math.max(v.in, v.out))), mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => raw / s <= 5) || mag * 10, top = Math.ceil(raw / step) * step, y = v => T + (H - T - B) * (1 - v / top);
  let g = '', bars = '';
  for (let v = 0; v <= top + 1e-9; v += step) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e7eb" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#667085">${+v.toFixed(1)}</text>`;
  const every = Math.ceil(n / 16), bw = Math.max(2, Math.min(22, slot * 0.38));
  data.forEach(([k, v], i) => {
    const cx = L + slot * (i + 0.5), lab = monthly ? new Date(k + '-15T12:00').toLocaleDateString('en-AU', { month: 'short' }) : String(+k.slice(8));
    const tip = esc((monthly ? invMonthLabel(k) : invDateLabel(k)) + ' — in ' + stT(v.in) + ', out ' + stT(v.out));
    bars += `<g data-tip="${tip}"><rect x="${L + slot * i}" y="${T}" width="${slot}" height="${H - T - B}" fill="transparent"/>`
      + (v.in > 0 ? `<rect x="${cx - bw - 1}" y="${y(v.in)}" width="${bw}" height="${y(0) - y(v.in)}" rx="2" fill="${SITE_IN}"/>` : '') + (v.out > 0 ? `<rect x="${cx + 1}" y="${y(v.out)}" width="${bw}" height="${y(0) - y(v.out)}" rx="2" fill="${SITE_OUT}"/>` : '')
      + (i % every === 0 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#667085">${lab}</text>` : '') + '</g>';
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block;margin-top:6px" role="img" aria-label="Tonnes in and out">${g}${bars}</svg>`;
}
/* ---- Accruals (MRF): net weight per product in fixed groups, for the period picked at the top. No charts. ---- */
const ACC_GROUPS = [
  { g: 'Metals', lines: [['Outgoing Aluminum Cans', /outgoing\s+alumin(i)?um\s+cans/i], ['Outgoing Steel Cans', /outgoing\s+steel\s+cans/i]] },
  { g: 'Fibre', lines: [['Outgoing Cardboard Only OCC', /outgoing\s+cardboard\s+only\s+occ/i], ['Outgoing Mixed Paper', /outgoing\s+mixed\s+paper/i]] },
  { g: 'HDPE', lines: [['Outgoing HDPE Clear', /outgoing\s+hdpe\s+clear/i], ['Outgoing HDPE Colour', /outgoing\s+hdpe\s+colou?r/i]] },
  { g: 'PP, DrumMUSTER, Car Bumpers', lines: [['Outgoing PP', /outgoing\s+pp\b/i], ['Outgoing DrumMUSTER Plastic', /outgoing\s+drum\s*muster\s+plastic/i], ['Outgoing Bumper Bars', /outgoing\s+bumper/i]] },
  { g: 'PET', lines: [['Outgoing PET Clear', /outgoing\s+pet\s+clear/i], ['Outgoing PET Colour', /outgoing\s+pet\s+colou?r/i]] },
  { g: 'Commercial - Large', prod: /incoming\s+(commercial\s+)?recycling|incoming\s+cairns\s+airport/i, cust: [['JJ Richards & Sons Pty Ltd', 'jjrichardsandsons'], ['Cleanaway Pty Ltd', 'cleanaway']] },
  { g: 'Glass', lines: [['CRS Crushed Glass', /crs\s+crushed\s+glass/i], ['MRF Crushed Glass', /mrf\s+crushed\s+glass/i]] },
  { g: 'Commercial - Small', prod: /incoming\s+(commercial\s+)?recycling/i, cust: [['Cairns Recycling', 'cairnsrecycling'], ['North Qld Recycling Agents', 'northqldrecyclingagents']] },
  { g: 'Councils', byCustomer: true, products: ['Cassowary Coast Domestic Recycling', 'Cassowary Coast Recycling Rejection', 'Douglas Kerbside Commercial Recycling', 'Douglas Kerbside Domestic Recycling', 'Mareeba Recycling', 'Tablelands Kerbside Domestic Recycling', 'Transfer Cow Bay Recycling', 'Transfer Killaloe Recycling', 'Transfer Kuranda Recycling'] }
];
const accN = s => String(s || '').toLowerCase().replace(/aluminum/g, 'aluminium').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const accC = s => accN(s).replace(/\b(pty|ltd|limited)\b/g, '').replace(/\s+/g, '');
const accT = n => (+n || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
function accBuild(rows){      // rows: [product, customer, tonnes]
  const out = ACC_GROUPS.map(G => ({ g: G.g, items: G.lines ? G.lines.map(l => ({ name: l[0], t: 0 })) : G.cust ? G.cust.map(c => ({ name: c[0], t: 0 })) : [] })), loose = new Map();
  rows.forEach(([prod, cust, t]) => {
    let hit = false;
    ACC_GROUPS.forEach((G, gi) => {
      if (hit) return;
      if (G.lines){ const i = G.lines.findIndex(l => l[1].test(prod || '')); if (i >= 0){ out[gi].items[i].t += t; hit = true; } }
      else if (G.cust){ const i = G.cust.findIndex(c => accC(cust).startsWith(c[1])); if (i >= 0 && G.prod.test(prod || '')){ out[gi].items[i].t += t; hit = true; }
        else if (i >= 0){ const o = out[gi].other || (out[gi].other = new Map()), k = G.cust[i][0] + ' \u2013 ' + (prod || '(no product)'); o.set(k, (o.get(k) || 0) + t); } }     // this customer's other products: shown under the card so a name that doesn't match is easy to spot
      else if (G.byCustomer && G.products.some(x => accN(x) === accN(prod))){ const k = accC(cust), it = out[gi].items.find(x => x.k === k); if (it) it.t += t; else out[gi].items.push({ name: cust || '(no customer)', k, t }); hit = true; }
    });
    if (!hit && /outgoing/i.test(prod || '')) loose.set(prod, (loose.get(prod) || 0) + t);
  });
  out.forEach(o => { if (ACC_GROUPS.find(G => G.g === o.g).byCustomer) o.items.sort((a, b) => a.name.localeCompare(b.name)); });
  return { groups: out, loose: [...loose.entries()].map(([name, t]) => ({ name, t })).filter(x => x.t).sort((a, b) => b.t - a.t) };
}
function stAccExport(){
  const r = stRange(SITES.period), c = SITES.accCache; if (!c || c.key !== SITES.site + r.a + r.b){ toast('Wait for the Accruals to finish loading'); return; }
  const rows = [['MRF Accruals - net weight (t)', ''], [r.a === r.b ? r.a : r.a + ' to ' + r.b, '']], bold = [], title = [0];
  c.res.groups.forEach(G => { rows.push(['', '']); bold.push(rows.length); rows.push([G.g, 'Net weight (t)']); G.items.forEach(x => rows.push([x.name, Math.round(x.t * 100) / 100])); });
  downloadXlsx('MRF Accruals ' + r.a + (r.a === r.b ? '' : ' to ' + r.b) + '.xlsx', [{ name: 'Accruals', rows, widths: [40, 16], boldRows: bold, titleRows: title }]);
}
function stPeriod(v){      // picking a period: the Accruals tables update straight away, then the rest of the page catches up behind them
  SITES.period = v;
  const a = document.getElementById('st-acc');
  document.querySelectorAll('#sites select').forEach(e => { if (e.value !== v && [...e.options].some(o => o.value === v)) e.value = v; });
  if (SITES.dir === 'acc' && SITES.site === 'MRF' && a){ a.style.opacity = '.5'; stAccruals(); }
  stDraw();
}
async function stAccruals(){
  const el = () => document.getElementById('st-acc'); if (!el()) return;
  const r = stRange(SITES.period), tok = SITES.accTok = (SITES.accTok || 0) + 1, key = SITES.site + r.a + r.b;
  try {
    let res = SITES.accCache && SITES.accCache.key === key && Date.now() - SITES.accCache.at < 60000 ? SITES.accCache.res : null;
    if (!res){
      const q = await PI.api('POST', '/naus/query', { sites: [SITES.site], from: r.a, to: r.b, groupBy: ['ProductName', 'ClientName'], measures: [{ fn: 'sum', col: 'NettWeightTonnes' }], limit: 10000 });
      res = accBuild(q.rows.map(a => [a[0], a[1], +a[2] || 0])); SITES.accCache = { key, at: Date.now(), res };
    }
    if (tok !== SITES.accTok || !el()) return;
    el().style.opacity = '';
    const card = G => `<div class="panel" style="padding:0;min-width:300px;flex:1 1 300px;max-width:520px"><div style="padding:10px 12px;font-weight:700;background:#f1f5f9;border-radius:10px 10px 0 0">${esc(G.g)}</div>
      <table class="sheet" style="width:100%"><tbody>
      ${G.items.length ? G.items.map(x => `<tr><td>${esc(x.name)}</td><td style="text-align:right">${accT(x.t)}</td></tr>`).join('') : '<tr><td colspan="2" style="color:#94a3b8">Nothing in this period</td></tr>'}</tbody></table>
      ${G.g === 'Commercial - Small' && G.other && G.other.size ? `<div style="padding:8px 12px;font-size:12px;color:#64748b;border-top:1px solid #eef0f4"><b>Other products from these customers (not counted)</b>${[...G.other.entries()].sort((a, b) => b[1] - a[1]).map(([k, t]) => `<div style="display:flex;justify-content:space-between;gap:10px"><span>${esc(k)}</span><span>${accT(t)}</span></div>`).join('')}</div>` : ''}</div>`;
    el().innerHTML = `<div style="color:var(--muted);font-size:13px;margin-bottom:8px">Net weight in tonnes, ${r.a === r.b ? invDateLabel(r.a) : invDateLabel(r.a) + ' to ' + invDateLabel(r.b)} ${r.b.slice(0, 4)} (change the period at the top)</div>
      <div style="display:flex;flex-wrap:wrap;gap:12px;align-items:flex-start">${res.groups.map(card).join('')}</div>`;
  } catch (e){ if (el()){ el().style.opacity = ''; el().innerHTML = `<div class="stg-sub">Accruals need the Reports screen on your login (${esc(e && e.message ? e.message : 'no access')}).</div>`; } }
}
function stTables(rows){
  const el = document.getElementById('st-tables'); if (!el) return;
  const d = SITES.dir === 'acc' && SITES.site !== 'MRF' ? 'all' : SITES.dir, f = rows.filter(x => d === 'all' || x.dir === d.toUpperCase()), col = d === 'out' ? SITE_OUT : d === 'in' ? SITE_IN : '#667085';
  const group = k => { const m = new Map(); f.forEach(x => { const g = m.get(x[k]) || { name: x[k] || '(none)', t: 0, n: 0, rev: 0 }; g.t += x.t; g.n += x.n; g.rev += x.rev; m.set(x[k], g); }); return [...m.values()].sort((a, b) => b.t - a.t); };
  const tbl = (title, list, max) => { const top = list.slice(0, max), mx = Math.max(1e-9, ...top.map(g => g.t)), tot = list.reduce((s, g) => s + g.t, 0);
    return `<div class="panel" style="padding:0;overflow:auto;flex:1;min-width:360px"><div style="padding:10px 12px;font-weight:600">${title} <small style="font-weight:400;color:var(--muted)">${list.length > max ? 'top ' + max + ' of ' + list.length : list.length}</small></div>
      <table class="sheet" style="width:100%"><thead><tr><th>Name</th><th></th><th style="text-align:right">Tonnes</th><th style="text-align:right">Share</th><th style="text-align:right">Tickets</th>${axRevenue() ? '<th style="text-align:right">Revenue</th>' : ''}</tr></thead><tbody>
      ${top.map(g => `<tr><td style="max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(g.name)}">${esc(g.name)}</td><td style="width:90px"><div style="height:8px;border-radius:4px;background:${col};width:${Math.max(2, g.t / mx * 100)}%"></div></td>
        <td style="text-align:right">${stT(g.t)}</td><td style="text-align:right">${tot ? (g.t / tot * 100).toFixed(1) : 0}%</td><td style="text-align:right">${g.n.toLocaleString('en-AU')}</td>${axRevenue() ? `<td style="text-align:right">${g.rev ? invMoney(g.rev) : '<span style="color:#94a3b8">–</span>'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`; };
  el.innerHTML = `<div style="display:flex;gap:6px;margin:12px 0 8px;align-items:center"><b>Breakdown</b>${[['all', 'All'], ['in', 'In'], ['out', 'Out']].concat(SITES.site === 'MRF' ? [['acc', 'Accruals']] : []).map(([v, l]) => `<button class="${v === d ? 'primary' : ''}" onclick="SITES.dir='${v}';stTables(SITES.rows)">${l}</button>`).join('')}<span style="flex:1"></span>${d === 'acc' && SITES.site === 'MRF' ? '<button onclick="stAccExport()" title="Download these figures as an Excel file">Export to Excel</button>' : ''}<select onchange="stPeriod(this.value)" title="Same period as the one at the top">${SITE_PERIODS.map(([v, l]) => `<option value="${v}" ${v === SITES.period ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    ${d === 'acc' && SITES.site === 'MRF' ? '<div id="st-acc"><div class="stg-sub">Loading\u2026</div></div>' : `<div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start">${tbl('By category', group('cat'), 12)}${tbl('By product', group('prod'), 15)}</div>`}`;
  SITES.rows = rows; if (d === 'acc' && SITES.site === 'MRF') stAccruals();
}
function stTip(){
  const tip = document.getElementById('st-tip'), ch = document.getElementById('st-chart'); if (!tip || !ch) return;
  ch.onmousemove = e => { const g = e.target.closest && e.target.closest('[data-tip]'); if (!g){ tip.style.display = 'none'; return; } tip.textContent = g.dataset.tip; tip.style.display = 'block'; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; };
  ch.onmouseleave = () => { tip.style.display = 'none'; };
}
