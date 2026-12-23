/* ===========================================================================
   Sites: one dashboard per site (BB, PTS, GV, MRF, SF) from the naus archive on the Pi.
   - naus_site_stats.py (Pi) writes Firestore docs "sitestats/<SITE>-<YYYY-MM>" = { json: {cols,rows} }
     rows = [day, direction IN/OUT, category, product, tickets, tonnes, revenue ex tax].
   - Same email + password sign-in and allow-list as the Invoices tab (revenue is on it), see firestore.rules.
   =========================================================================== */
const SITES = { site: 'MRF', period: 'm0', dir: 'all', cache: {}, err: '', busy: 0, ok: null };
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
      <span style="flex:1"></span><select onchange="SITES.period=this.value;stDraw()">${SITE_PERIODS.map(([v, l]) => `<option value="${v}" ${v === period ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div style="margin-top:6px;color:var(--muted);font-size:13px">${esc(SITE_LIST.find(x => x[0] === site)[1])} · ${r.a === r.b ? invDateLabel(r.a) + ' ' + r.a.slice(0, 4) : invDateLabel(r.a) + ' to ' + invDateLabel(r.b) + ' ' + r.b.slice(0, 4)}</div></div>`;
  root.innerHTML = head() + '<div class="panel">Loading…</div>';
  let rows, prev;
  try { [rows, prev] = await Promise.all([stRows(site, r.a, r.b), stRows(site, pa, pb)]); }
  catch (e){
    if (tok !== SITES.busy) return;
    const perm = e && e.code === 'permission-denied';
    root.innerHTML = head() + `<div class="panel">${perm ? `<p><b>Signed in as ${esc(stMe().email)}, but Firebase won't let this account read the site figures.</b></p><p>Publish the latest <code>firestore.rules</code> (it adds <code>sitestats</code>) and make sure this email is on the <code>invoiceUsers</code> list.</p>` : `<p>${esc(e.message || e)}</p>`}</div>`; return; }
  if (tok !== SITES.busy) return;
  if (!rows.length && r.days){ root.innerHTML = head() + `<div class="panel"><p>No tickets for ${esc(siteName(site))} in this period yet.</p><p style="color:var(--muted)">Figures update every hour, so a ticket can take up to an hour to show here.</p></div>`; return; }
  if (!rows.length){ root.innerHTML = head() + `<div class="panel"><p>No figures for ${esc(siteName(site))} in this period yet.</p><p style="color:var(--muted)">They come from the Raspberry Pi: <code>.venv/bin/python naus_site_stats.py --months 14</code> fills them in, then it keeps them up to date every hour.</p></div>`; return; }
  const s = stSum(rows), p = stSum(prev), card = (l, v, d) => `<div style="flex:1;min-width:170px;background:#fff;border-radius:10px;padding:10px 14px;box-shadow:var(--shadow)"><div style="font-size:12px;color:var(--muted)">${l}</div><div style="font-size:24px;font-weight:700">${v}</div><div style="font-size:12px;margin-top:2px">${d}</div></div>`;
  root.innerHTML = head() + `<div style="display:flex;gap:8px;flex-wrap:wrap;margin:12px 0">
      ${card('<span style="color:' + SITE_IN + '">●</span> Tonnes in', stT(s.tin), stDelta(s.tin, p.tin))}${card('<span style="color:' + SITE_OUT + '">●</span> Tonnes out', stT(s.tout), stDelta(s.tout, p.tout))}
      ${card('Tickets', s.n.toLocaleString('en-AU'), stDelta(s.n, p.n).replace(/ t</g, '<'))}${axRevenue() ? card('Revenue ex tax', invMoney(s.rev), stDelta(s.rev, p.rev, true)) : ''}</div>
    ${r.a === r.b ? '' : `<div class="panel" style="padding:12px"><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap"><b>Tonnes ${(stFromIso(r.b) - stFromIso(r.a)) / 864e5 > 62 ? 'per month' : 'per day'}</b><span style="flex:1"></span>
      <span><span style="color:${SITE_IN}">●</span> In</span><span><span style="color:${SITE_OUT}">●</span> Out</span></div><div id="st-chart" style="position:relative">${stChart(rows, r)}</div></div>`}
    ${site === 'CA' ? '<div id="st-pts"></div>' : ''}<div id="st-tables"></div><div id="st-tip" style="position:fixed;display:none;pointer-events:none;background:#101828;color:#fff;padding:6px 9px;border-radius:7px;font-size:12px;z-index:60;white-space:nowrap"></div>`;
  stTables(rows); stTip();
  if (site === 'CA' && window.exPtsLoad && window.exPtsHTML){ if (EXD.ptsDocs) exPtsRedraw(); else exPtsLoad(); }
}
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
function stTables(rows){
  const el = document.getElementById('st-tables'); if (!el) return;
  const d = SITES.dir, f = rows.filter(x => d === 'all' || x.dir === d.toUpperCase()), col = d === 'out' ? SITE_OUT : d === 'in' ? SITE_IN : '#667085';
  const group = k => { const m = new Map(); f.forEach(x => { const g = m.get(x[k]) || { name: x[k] || '(none)', t: 0, n: 0, rev: 0 }; g.t += x.t; g.n += x.n; g.rev += x.rev; m.set(x[k], g); }); return [...m.values()].sort((a, b) => b.t - a.t); };
  const tbl = (title, list, max) => { const top = list.slice(0, max), mx = Math.max(1e-9, ...top.map(g => g.t)), tot = list.reduce((s, g) => s + g.t, 0);
    return `<div class="panel" style="padding:0;overflow:auto;flex:1;min-width:360px"><div style="padding:10px 12px;font-weight:600">${title} <small style="font-weight:400;color:var(--muted)">${list.length > max ? 'top ' + max + ' of ' + list.length : list.length}</small></div>
      <table class="sheet" style="width:100%"><thead><tr><th>Name</th><th></th><th style="text-align:right">Tonnes</th><th style="text-align:right">Share</th><th style="text-align:right">Tickets</th>${axRevenue() ? '<th style="text-align:right">Revenue</th>' : ''}</tr></thead><tbody>
      ${top.map(g => `<tr><td style="max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(g.name)}">${esc(g.name)}</td><td style="width:90px"><div style="height:8px;border-radius:4px;background:${col};width:${Math.max(2, g.t / mx * 100)}%"></div></td>
        <td style="text-align:right">${stT(g.t)}</td><td style="text-align:right">${tot ? (g.t / tot * 100).toFixed(1) : 0}%</td><td style="text-align:right">${g.n.toLocaleString('en-AU')}</td>${axRevenue() ? `<td style="text-align:right">${g.rev ? invMoney(g.rev) : '<span style="color:#94a3b8">–</span>'}</td>` : ''}</tr>`).join('')}</tbody></table></div>`; };
  el.innerHTML = `<div style="display:flex;gap:6px;margin:12px 0 8px;align-items:center"><b>Breakdown</b>${[['all', 'All'], ['in', 'In'], ['out', 'Out']].map(([v, l]) => `<button class="${v === d ? 'primary' : ''}" onclick="SITES.dir='${v}';stTables(SITES.rows)">${l}</button>`).join('')}</div>
    <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:flex-start">${tbl('By category', group('cat'), 12)}${tbl('By product', group('prod'), 15)}</div>`;
  SITES.rows = rows;
}
function stTip(){
  const tip = document.getElementById('st-tip'), ch = document.getElementById('st-chart'); if (!tip || !ch) return;
  ch.onmousemove = e => { const g = e.target.closest && e.target.closest('[data-tip]'); if (!g){ tip.style.display = 'none'; return; } tip.textContent = g.dataset.tip; tip.style.display = 'block'; tip.style.left = Math.min(innerWidth - tip.offsetWidth - 8, e.clientX + 12) + 'px'; tip.style.top = (e.clientY + 14) + 'px'; };
  ch.onmouseleave = () => { tip.style.display = 'none'; };
}
