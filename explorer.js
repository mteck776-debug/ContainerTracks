/* ===========================================================================
   Data: build your own reports from every naus ticket in the Pi archive (all fields, all five sites).
   Pick sites and dates, add filters on any field, group by up to three things (time, site or any field), choose the measures
   (total / average / count / distinct / weighted average of any number field), then see a table + chart, export CSV or save the set-up.
   Needs the Pi data server (/naus/meta and /naus/query) and an admin or site account (site accounts only get their own sites).
   =========================================================================== */
const EXD = { focus: (() => { try { return localStorage.getItem('mrf:data-focus') === '1'; } catch (e) { return false; } })(), meta: null, cfg: null, res: null, busy: false, err: '', saved: [], folders: {}, active: '', open: { cols: false }, sort: null, last: '' };
const EX_PRESETS = [['today', 'Today'], ['yday', 'Yesterday'], ['d7', 'Last 7 days'], ['m0', 'This month'], ['m1', 'Last month'], ['q', 'Last 3 months'], ['fy', 'This financial year'], ['lastfy', 'Last financial year'], ['y12', 'Last 12 months'], ['all', 'All time'], ['custom', 'Custom dates']];
const EX_DIMS = { all: 'Everything (one total)', site: 'Site', day: 'Date', week: 'Week (Mon)', month: 'Month', fy: 'Financial year', year: 'Year', hour: 'Hour of day', weekday: 'Weekday' };
const EX_FN = [['sum', 'Total'], ['avg', 'Average'], ['count', 'Number of tickets'], ['countd', 'Distinct count'], ['min', 'Smallest'], ['max', 'Largest'], ['wavg', 'Ratio (A per B)']];
const EX_LABEL = { TicketNumber: 'Ticket no.', DateIn: 'Date/time in', DateOut: 'Date/time out', ClientName: 'Customer', ClientAccountNumber: 'Customer account', CarrierName: 'Carrier', ClientOrderNumber: 'Order no.', LicensePlate: 'Rego',
  ProductName: 'Product', ProductCategory: 'Category', ProductGroup: 'Product group', Direction: 'In / Out', GrossWeight: 'Gross (t)', TareWeight: 'Tare (t)', NetWeight: 'Net (t)', SourceLocationName: 'Source location', DestinationLocationName: 'Destination location', VehicleConfiguration: 'Vehicle configuration', _site: 'Site ID', day: 'Date', time: 'Time in', blank: 'Blank', NettWeightTonnes: 'Net tonnes',
  TotalExTax: 'Total ex tax ($)', TotalPrice: 'Total inc tax ($)', PriceExTax: 'Price ex tax', Tax: 'Tax ($)', EPALevy: 'EPA levy ($)', DriverName: 'Driver', VehicleType: 'Vehicle type', UserName: 'Operator', Notes: 'Notes' };
const EX_DEF_COLS = ['TicketNumber', 'DateIn', 'Direction', 'ClientName', 'CarrierName', 'ProductName', 'LicensePlate', 'ClientOrderNumber', 'GrossWeight', 'TareWeight', 'NetWeight', 'NettWeightTonnes', 'TotalExTax'];
const EX_PALETTE = ['#257de0', '#f47230', '#2a9d6f', '#8e5bd1', '#d9a400', '#0aa3b8', '#c2457a', '#64748b'];
const exLabel = k => EX_DIMS[k] || EX_LABEL[k] || String(k).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
const exMeasureLabel = m => m.fn === 'count' && !m.col ? 'Tickets' : m.fn === 'wavg' ? exLabel(m.col) + ' per ' + exLabel(m.by) : (EX_FN.find(f => f[0] === m.fn) || [0, m.fn])[1] + ' ' + exLabel(m.col || '');
const exDefault = () => ({ sites: [], preset: 'q', from: '', to: '', filters: [], groupBy: ['month'], measures: [{ fn: 'sum', col: 'NettWeightTonnes' }, { fn: 'count' }], mode: 'list', cols: EX_DEF_COLS.slice(), chart: 'bar', dir: 'all' });      // a new report starts as a ticket list: you pick the columns
const exIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
function exRange(c){
  const t = new Date(), y = t.getFullYear(), m = t.getMonth(), f = (yy, mm) => exIso(new Date(yy, mm, 1, 12)), today = exIso(t);
  if (c.preset === 'custom') return [c.from || '', c.to || ''];
  if (c.preset === 'today') return [today, today];
  if (c.preset === 'yday'){ const d = exIso(new Date(y, m, t.getDate() - 1, 12)); return [d, d]; }
  if (c.preset === 'd7') return [exIso(new Date(y, m, t.getDate() - 6, 12)), today];
  if (c.preset === 'm0') return [f(y, m), today];
  if (c.preset === 'm1') return [f(y, m - 1), exIso(new Date(y, m, 0, 12))];
  if (c.preset === 'q') return [f(y, m - 2), today];
  if (c.preset === 'fy') return [f(m >= 6 ? y : y - 1, 6), today];
  if (c.preset === 'lastfy'){ const a = (m >= 6 ? y : y - 1) - 1; return [f(a, 6), exIso(new Date(a + 1, 6, 0, 12))]; }
  if (c.preset === 'y12') return [f(y, m - 11), today];
  return ['', ''];
}
/* type-to-search field picker: a text box with a list of every field; the stored value is the field's key */
function exPick(list, sel, fn, ph){
  const id = 'exdl' + (exPick.n = (exPick.n || 0) + 1), cur = (list.find(([v]) => v === sel) || [, ''])[1];
  window.__exL = window.__exL || {}; window.__exL[id] = list;
  return `<input list="${id}" value="${esc(cur)}" placeholder="${esc(ph || 'All — type to search…')}" style="min-width:210px" onfocus="this.select()" onchange="exPicked(this,'${id}',${fn})"><datalist id="${id}">${list.filter(([v]) => v).map(([, l]) => `<option value="${esc(l)}">`).join('')}</datalist>`;
}
function exPicked(el, id, fn){
  const t = el.value.trim().toLowerCase(), list = window.__exL[id];
  const hit = !t ? ['', ''] : list.find(([, l]) => l.toLowerCase() === t) || list.filter(([v]) => v).filter(([, l]) => l.toLowerCase().includes(t)).slice(0, 2).reduce((a, x, i, arr) => arr.length === 1 ? x : a, null);
  if (!hit) { el.style.outline = '2px solid #d92d20'; el.title = 'No field matches'; return; }
  fn(hit[0]);
}
const exOpts = (list, sel) => list.map(([v, l]) => `<option value="${esc(v)}" ${v === sel ? 'selected' : ''}>${esc(l)}</option>`).join('');
const exApi = (method, path, body) => window.PI && PI.api ? PI.api(method, path, body) : Promise.reject(new Error('The Pi data server is not turned on'));

const exLoadsOk = () => !(typeof STATION !== 'undefined' && STATION) && !!(EXD.meta && EXD.meta.sites.some(s => s.site === 'MRF') && typeof renderHistory === 'function');
function exAutoOpen(){       // a login that has one site opens that site's default report, once
  if (EXD.autoDone) return; EXD.autoDone = true; const u = CLOUD.pauth.currentUser; if (!u || u.role !== 'site' || (u.sites || []).length !== 1) return;
  const d = EXD.saved.map(exNorm).find(r => !r.owner && r.defSites.includes(u.sites[0])); if (d && !EXD.active){ EXD.cfg = Object.assign(exDefault(), JSON.parse(JSON.stringify(d.cfg))); EXD.active = d.id; }
}
function exPage(p){ EXD.page = p; $('#main').innerHTML = ''; renderData(); }
/* the one banner across the top: title, the Ticket reports / MRF loads pills, and the account buttons on the right */
window.exBanner = (focusBtn) => {
  const u = CLOUD && CLOUD.pauth ? CLOUD.pauth.currentUser : null, loads = typeof exLoadsOk === 'function' && exLoadsOk();
  const fb = '';
  const nr = focusBtn ? `<button class="small" onclick="exReset()">New report</button>` : '';
  return `<div class="panel noprint" style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:10px 14px"><b style="font-size:17px">\u{1F4CA} Reports</b>
  ${loads ? `<button class="small ${EXD.page === 'loads' ? '' : 'primary'}" onclick="exPage('tickets')">Ticket reports <small>(all sites)</small></button>
  <button class="small ${EXD.page === 'loads' ? 'primary' : ''}" onclick="exPage('loads')" title="Yard loads matched with weighbridge tickets: MRF only">MRF loads <small>(MRF)</small></button>` : ''}
  <span style="flex:1"></span>${fb}${nr}<button class="small" onclick="invSignOut()">Sign out</button>${window.accAvatarHTML && u ? accAvatarHTML(u, 30) : ''}</div>`;
};
window.exSwitchHTML = () => exBanner(false);
function dataAuth(u){ if (!(u && !u.isAnonymous)){ EXD.meta = null; EXD.res = null; EXD.saved = []; EXD.folders = {}; EXD.active = ''; EXD.autoDone = false; } if (view === 'data') renderData(); }
function renderData(){
  const el = $('#main');
  if (!CLOUD || !(window.PI && PI.on && PI.routes.has('invoices'))){ el.innerHTML = '<div class="panel"><h2>📊 Reports</h2><p>This needs the Pi data server (pi-config.js).</p></div>'; return; }
  invBind();
  const u = CLOUD.pauth.currentUser;
  if (!u || u.isAnonymous){ invLogin('', '📊 Reports', 'Build reports from every naus ticket. Sign in with your invoices account to continue.'); return; }
  invIdle();
  if (!EXD.cfg){ try { EXD.cfg = Object.assign(exDefault(), JSON.parse(localStorage.getItem('mrf:data-cfg')) || {}); } catch (e) { EXD.cfg = exDefault(); } }
  if (!EXD.meta){ el.innerHTML = '<div class="panel">Loading…</div>'; exLoadMeta(); return; }
  if (EXD.page === 'loads' && exLoadsOk()){ renderHistory(); return; }      // the MRF loads report (yard + weighbridge), moved here from Reports
  if ($('#ex')) return;                  // the app redraws now and then: don't wipe a report (or what you're typing) while it's open
  el.innerHTML = '<div id="ex"></div>'; exDraw();
}
async function exLoadMeta(){
  try {
    EXD.meta = await exApi('GET', '/naus/meta'); EXD.err = '';
    Promise.all([exApi('GET', '/c/nausReports'), exApi('GET', '/c/nausFolders').catch(() => ({ docs: [] }))]).then(([r, f]) => { EXD.saved = (r.docs || []).map(d => ({ id: d.id, ...d.data })).sort((a, b) => (a.name || '').localeCompare(b.name || '')); EXD.folders = {}; EXD.shares = {}; (f.docs || []).forEach(d => { EXD.folders[d.id] = d.data.names || []; EXD.shares[d.id] = d.data.shares || {}; }); exAutoOpen(); if (view === 'data') exDraw(); }).catch(() => {});
    renderData(); exRun();
  } catch (e){ EXD.err = e.message || String(e); $('#main').innerHTML = `<div class="panel" style="max-width:640px"><h2>📊 Reports</h2><p><b>${esc(EXD.err)}</b></p><p class="muted">If this says the archive is not on this Pi, the hourly naus pull has not run yet.</p><button onclick="invSignOut()">Sign out</button> <button onclick="EXD.meta=null;renderData()">Try again</button></div>`; }
}
function exSave(){ try { localStorage.setItem('mrf:data-cfg', JSON.stringify(EXD.cfg)); } catch (e) {} }
function exFocus(on){ EXD.focus = on; try { localStorage.setItem('mrf:data-focus', on ? '1' : ''); } catch (e) {} exDraw(); window.scrollTo(0, 0); }
function exSet(patch, run){ Object.assign(EXD.cfg, patch); EXD.active = patch.__keep ? EXD.active : EXD.active; exSave(); if (run) exRun(); else exDraw(); }
const exNum = () => EXD.meta.fields.filter(f => f.numeric).map(f => [f.name, exLabel(f.name)]).sort((a, b) => a[1].localeCompare(b[1]));
const exAll = () => [['day', 'Date'], ['time', 'Time in'], ['blank', 'Blank (empty column)'], ...EXD.meta.fields.map(f => [f.name, exLabel(f.name)])].sort((a, b) => a[1].localeCompare(b[1]));

function exSpec(){
  const c = EXD.cfg, [from, to] = exRange(c), filters = c.filters.filter(f => f.col && (['empty', 'notempty'].includes(f.op) || String(f.val ?? '') !== '')).map(f => ({ col: f.col, op: f.op, val: f.val }));
  if (c.dir !== 'all') filters.unshift({ col: 'Direction', op: 'eq', val: c.dir });
  const s = { sites: c.sites, from, to, filters };
  if (c.mode === 'group'){ s.groupBy = c.groupBy.filter(Boolean); if (!s.groupBy.length) s.groupBy = ['all']; s.measures = c.measures.filter(m => m.fn === 'count' || m.col); s.orderBy = EXD.sort ? [EXD.sort] : []; s.limit = 10000; }
  else { s.cols = c.cols; s.limit = 2000; s.offset = 0; s.orderBy = EXD.sort ? [EXD.sort] : []; }
  return s;
}
async function exRun(){
  EXD.busy = true; EXD.err = ''; exDraw();
  try { EXD.res = await exApi('POST', '/naus/query', exSpec()); EXD.resCfg = JSON.stringify(EXD.cfg); }
  catch (e){ EXD.err = e.message || String(e); }
  EXD.busy = false; exDraw();
}

const exFmt = (v, k) => v == null || v === '' ? '' : (k === 'site' && v === 'CA') ? 'PTS' : (k === 'day' && /^\d{4}-\d\d-\d\d$/.test(v)) ? v.split('-').reverse().join('/') : typeof v === 'number' ? v.toLocaleString('en-AU', { maximumFractionDigits: 2 }) : (/^\d+(\.\d+)?$/.test(String(v)) && EXD.meta && (EXD.meta.fields.find(f => f.name === k) || {}).numeric ? (+v).toLocaleString('en-AU', { maximumFractionDigits: 2 }) : String(v));
function exHead(k, c){ const lab = EXD.cfg.mode === 'group' && c >= Math.max(1, EXD.cfg.groupBy.filter(Boolean).length) ? exMeasureLabel(EXD.cfg.measures.filter(m => m.fn === 'count' || m.col)[c - Math.max(1, EXD.cfg.groupBy.filter(Boolean).length)] || {}) : (k === '_site' ? 'Site' : exLabel(k)); return lab; }

function exDraw(){
  const root = $('#ex'); if (!root || !EXD.meta) return;
  const c = EXD.cfg, u = CLOUD.pauth.currentUser, allowed = EXD.meta.sites.map(s => s.site), all = exAll(), num = exNum();
  const chips = (list, sel, fn) => list.map(([v, l]) => `<button class="small ${sel.includes(v) ? 'primary' : ''}" onclick="${fn}('${v}')">${esc(l)}</button>`).join(' ');
  const dimOpts = [['', '(none)'], ...Object.entries(EX_DIMS), ...all.filter(([k]) => !(k in EX_DIMS))];
  root.innerHTML = `
  ${exBanner(true)}
  <div ${EXD.focus ? 'hidden' : ''}>
  ${EXD.pts ? exPtsHTML() : ''}
  </div>
  ${exSavedPanel()}
  <div>
  <div class="panel noprint">
    <div style="margin-bottom:10px"><button class="small" onclick="exFocus(${!EXD.focus})" title="${EXD.focus ? 'Bring back the filters and settings' : 'Hide everything except Sites, In / Out, Dates and the saved report buttons'}">${EXD.focus ? '\u2699 Show settings' : '\u{1F441} Reports only'}</button></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px">
      <div><label>Sites</label><div style="display:flex;gap:6px;flex-wrap:wrap">${allowed.map(s => `<button class="small ${c.sites.length ? (c.sites.includes(s) ? 'primary' : '') : 'primary'}" onclick="exSite('${s}')">${siteName(s)}</button>`).join('')}</div>
        <small class="muted">${c.sites.length ? '' : 'All sites you can see'}</small>
        <label style="margin-top:8px">In / Out</label><div style="display:flex;gap:6px">${[['all', 'Both'], ['IN', 'In'], ['OUT', 'Out']].map(([v, l]) => `<button class="small ${c.dir === v ? 'primary' : ''}" onclick="exSet({dir:'${v}'},true)">${l}</button>`).join('')}</div></div>
      <div><label>Dates</label>
        <div style="display:flex;gap:6px;flex-wrap:wrap">${[['today', 'Today'], ['yday', 'Yesterday'], ['d7', 'Last 7 days'], ['m0', 'This month'], ['m1', 'Last month'], ['fy', 'This FY'], ['all', 'All time']].map(([v, l]) => `<button class="small ${c.preset === v ? 'primary' : ''}" onclick="exSet({preset:'${v}'},true)">${l}</button>`).join('')}</div>
        <div style="display:flex;gap:6px;margin-top:6px;align-items:center"><input type="date" value="${esc(exRange(c)[0])}" onchange="exDates(this.value,null)"><span class="muted">to</span><input type="date" value="${esc(exRange(c)[1])}" onchange="exDates(null,this.value)"></div>
        <small class="muted">${exRange(c).filter(Boolean).length === 2 ? '' : 'Everything in the archive. '}Pick a button, or type any dates.</small></div>
      <div ${EXD.focus ? 'hidden' : ''}><label>Show</label><div style="display:flex;gap:6px"><button class="small ${c.mode === 'group' ? 'primary' : ''}" onclick="exSet({mode:'group'},true)">Summary (group &amp; total)</button><button class="small ${c.mode === 'list' ? 'primary' : ''}" onclick="exSet({mode:'list'},true)">Ticket list</button></div></div>
    </div>
    <div ${EXD.focus ? 'hidden' : ''}>
    <hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <div><b>Filters</b> <button class="small" onclick="exAddFilter()">+ Add filter</button>
      ${c.filters.map((f, i) => `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
        ${exPick(all, f.col, `v=>exFilter(${i},{col:v})`, 'All — type to pick a field…')}
        <select onchange="exFilter(${i},{op:this.value})">${exOpts([['eq', 'is'], ['ne', 'is not'], ['in', 'is one of (a, b, c)'], ['nin', 'is none of'], ['contains', 'contains'], ['starts', 'starts with'], ['gt', 'more than'], ['ge', 'at least'], ['lt', 'less than'], ['le', 'at most'], ['empty', 'is blank'], ['notempty', 'is not blank']], f.op)}</select>
        ${['empty', 'notempty'].includes(f.op) ? '' : `<input value="${esc(f.val ?? '')}" placeholder="value" onchange="exFilter(${i},{val:this.value})" style="min-width:160px">`}
        <button class="small" onclick="exDelFilter(${i})" title="Remove">✕</button></div>`).join('')}</div>
    ${c.mode === 'group' ? `<hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <p class="muted" style="margin:0 0 8px">Summary tables are built from <b>Group by</b> and <b>Measures</b>. To choose and order every column yourself, switch <b>Show</b> to <button class="small" onclick="exSet({mode:'list'},true)">Ticket list</button>.</p>
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px">
      <div><b>Group by</b> <small class="muted">(up to 3)</small>${[0, 1, 2].map(i => `<div style="margin-top:6px">${exPick(dimOpts, c.groupBy[i] || '', `v=>exGroup(${i},v)`, i ? '(none)' : 'Everything (one total) — type to pick…')}</div>`).join('')}</div>
      <div><b>Measures</b> <button class="small" onclick="exAddMeasure()">+ Add</button>
        ${c.measures.map((m, i) => `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">
          <select onchange="exMeasure(${i},{fn:this.value})">${exOpts(EX_FN, m.fn)}</select>
          ${m.fn === 'count' ? '' : `${exPick(m.fn === 'countd' ? all : num, m.col || '', `v=>exMeasure(${i},{col:v})`, 'field — type to search…')}`}
          ${m.fn === 'wavg' ? `<span class="muted">per</span>${exPick(num, m.by || '', `v=>exMeasure(${i},{by:v})`, 'field…')}` : ''}
          <button class="small" onclick="exDelMeasure(${i})" title="Remove">✕</button></div>`).join('')}
        <small class="muted">Leave Group by empty for one grand total. Ratio: e.g. Total ex tax per Net tonnes = average $ per tonne.</small></div>
    </div>` : `<hr style="border:0;border-top:1px solid var(--line);margin:12px 0">
    <div><b>Table columns</b> <small class="muted">in this order. Drag a row, or use ▲ ▼. The first column is always the site.</small>
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 4px;align-items:center">${exPick(all.filter(([k]) => !c.cols.includes(k)), '', 'v=>exColAdd(v)', '+ Add a column — type to search…')}<button class="small" onclick="exColsDefault()">Reset</button></div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:4px 10px">${c.cols.map((k, i) => `<div draggable="true" ondragstart="event.dataTransfer.setData('text/plain','${i}')" ondragover="event.preventDefault()" ondrop="event.preventDefault();exColMove(+event.dataTransfer.getData('text/plain'),${i})" style="display:flex;align-items:center;gap:4px;border:1px solid var(--line);border-radius:8px;padding:3px 6px;background:#fff;cursor:grab"><span class="muted" style="width:20px;text-align:right">${i + 1}</span><span style="flex:1">${esc(exLabel(k))}</span><button class="small" ${i ? '' : 'disabled'} onclick="exColMove(${i},${i - 1})">▲</button><button class="small" ${i < c.cols.length - 1 ? '' : 'disabled'} onclick="exColMove(${i},${i + 1})">▼</button><button class="small" onclick="exColDel(${i})" title="Remove">✕</button></div>`).join('')}</div></div>`}
    <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button class="primary" onclick="exRun()" ${EXD.busy ? 'disabled' : ''}>${EXD.busy ? 'Running…' : 'Run report'}</button>
      ${axLevel('data') === 'edit' ? `<button onclick="exSaveReport()">Save this report…</button>${EXD.active && exCanEdit(exNorm(EXD.saved.find(r => r.id === EXD.active) || {})) ? '<button onclick="exMove()">Move to folder…</button><button onclick="exDelReport()">Delete saved report</button>' : ''}` : ''}</div>
    </div>
  </div>
  </div>
  <div id="ex-out">${exOut()}</div>`;
}
function exOut(){
  if (EXD.err) return `<div class="panel" style="color:#b91c1c"><b>${esc(EXD.err)}</b></div>`;
  const r = EXD.res; if (!r) return '<div class="panel muted">Running…</div>';
  const c = EXD.cfg, grp = c.mode === 'group', nk = grp ? Math.max(1, c.groupBy.filter(Boolean).length) : 0, stale = EXD.resCfg !== JSON.stringify(EXD.cfg) ? '<small style="color:#b45309">Settings changed since this ran: press Run report.</small>' : '';
  const heads = r.keys.map((k, i) => `<th style="cursor:pointer;white-space:nowrap${grp && i >= nk ? ';text-align:right' : ''}" onclick="exSort('${esc(k)}')">${esc(exHead(k, i))}${EXD.sort && EXD.sort.key === k ? (EXD.sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}</th>`).join('');
  const numCol = i => grp ? i >= nk : (EXD.meta.fields.find(f => f.name === r.keys[i]) || {}).numeric;
  const body = r.rows.map(row => `<tr>${row.map((v, i) => `<td style="white-space:nowrap${numCol(i) ? ';text-align:right' : ''}">${esc(grp && i >= nk ? exFmt(v) : exFmt(v, r.keys[i]))}</td>`).join('')}</tr>`).join('');
  const tot = grp && r.totals ? `<tr style="font-weight:700;border-top:2px solid var(--line)">${r.keys.map((k, i) => i === 0 ? '<td>Total</td>' : i < nk ? '<td></td>' : `<td style="text-align:right">${esc(exFmt(r.totals[i - nk]))}</td>`).join('')}</tr>` : '';
  return `${grp ? exChart(r, nk) : ''}
  <div class="panel"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap" class="noprint"><b>${grp ? r.rows.length.toLocaleString('en-AU') + ' rows' : (r.total || 0).toLocaleString('en-AU') + ' tickets' + (r.truncated ? ' (first ' + r.rows.length.toLocaleString('en-AU') + ' shown, narrow the filters or export)' : '')}</b><small class="muted">${r.ms} ms</small>${stale}<span style="flex:1"></span>
    ${axExport() ? '<button class="small" onclick="exCsv()">Export CSV</button><button class="small" onclick="window.print()">Print</button>' : ''}</div>
    ${r.truncated && grp ? '<p style="color:#b45309">Too many rows: only the first ' + r.rows.length + ' are shown. Group by something broader.</p>' : ''}
    <div class="tbl-wrap" style="overflow:auto;max-height:70vh"><table class="rpt"><thead><tr>${heads}</tr></thead><tbody>${body || '<tr><td class="muted">Nothing matches.</td></tr>'}${tot}</tbody></table></div></div>`;
}
function exChart(r, nk){
  if (!r.rows.length || !nk || c_none() || (r.keys[0] === "all")) return "";
  const blank = v => (v == null || v === '') ? '(blank)' : v; r.rows.forEach(x => { x[0] = blank(x[0]); if (nk > 1) x[1] = blank(x[1]); });
  const first = r.rows.map(x => x[0]), cats = [...new Set(first)], second = nk > 1 ? [...new Set(r.rows.map(x => x[1]))] : [null], mi = nk;   // chart the first measure
  const series = second.length <= 8 ? second : [null], by = new Map(); r.rows.forEach(x => { const k = x[0] + '\u0001' + (series[0] === null ? '' : x[1]); by.set(k, (by.get(k) || 0) + (+x[mi] || 0)); });
  const timeLike = ['day', 'week', 'month', 'fy', 'year'].includes(EXD.cfg.groupBy[0]); let C = cats; if (timeLike) C = [...cats].sort(); else { const tot = new Map(cats.map(k => [k, series.reduce((s, sv) => s + (by.get(k + '\u0001' + (sv === null ? '' : sv)) || 0), 0)])); C = [...cats].sort((a, b) => tot.get(b) - tot.get(a)).slice(0, 40); }
  const vals = C.map(k => series.map(sv => by.get(k + '\u0001' + (sv === null ? '' : sv)) || 0)), tots = vals.map(v => v.reduce((a, b) => a + b, 0));
  const W = 1000, H = 280, L = 56, B = 54, T = 10, Rr = 8, slot = (W - L - Rr) / C.length, raw = Math.max(1e-9, ...tots), mag = Math.pow(10, Math.floor(Math.log10(raw))), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => raw / s <= 5) || mag * 10, top = Math.ceil(raw / step) * step, y = v => T + (H - T - B) * (1 - v / top);
  let g = '', bars = '', xl = '';
  for (let v = 0; v <= top + 1e-9; v += step) g += `<line x1="${L}" x2="${W - Rr}" y1="${y(v)}" y2="${y(v)}" stroke="#e5e7eb"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#64748b">${v.toLocaleString('en-AU', { maximumFractionDigits: 1 })}</text>`;
  C.forEach((k, i) => { let acc = 0; series.forEach((sv, si) => { const v = vals[i][si]; if (!v) return; const h = y(acc) - y(acc + v), bw = Math.max(2, slot * 0.7);
      bars += `<rect x="${L + slot * i + (slot - bw) / 2}" y="${y(acc + v)}" width="${bw}" height="${Math.max(0, h - (series.length > 1 ? 1 : 0))}" fill="${EX_PALETTE[si % 8]}" rx="2"><title>${esc(String(k))}${sv === null ? '' : ' · ' + esc(String(sv))}: ${v.toLocaleString('en-AU', { maximumFractionDigits: 2 })}</title></rect>`; acc += v; });
    if (C.length <= 14 || i % Math.ceil(C.length / 14) === 0) xl += `<text x="${L + slot * i + slot / 2}" y="${H - B + 14}" text-anchor="end" font-size="11" fill="#64748b" transform="rotate(-30 ${L + slot * i + slot / 2} ${H - B + 14})">${esc(String(k).slice(0, 22))}</text>`; });
  const legend = series[0] === null ? '' : `<div style="display:flex;gap:12px;flex-wrap:wrap;margin:6px 0">${series.map((sv, si) => `<span style="font-size:13px"><span style="display:inline-block;width:10px;height:10px;border-radius:2px;background:${EX_PALETTE[si % 8]};margin-right:5px"></span>${esc(String(sv))}</span>`).join('')}</div>`;
  const m1 = EXD.cfg.measures.filter(m => m.fn === 'count' || m.col)[0] || {};
  return `<div class="panel"><b>${esc(exMeasureLabel(m1))}</b> <small class="muted">by ${esc(exLabel(EXD.cfg.groupBy[0]))}${second[0] === null ? '' : ' and ' + esc(exLabel(EXD.cfg.groupBy[1]))}${!timeLike && cats.length > 40 ? ' (top 40)' : ''}</small>${legend}<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">${g}${bars}${xl}</svg></div>`;
}
const c_none = () => EXD.cfg.chart === 'none';

/* ---- controls ---- */
function exSite(s){ const c = EXD.cfg, all = EXD.meta.sites.map(x => x.site); let cur = c.sites.length ? c.sites.slice() : all.slice(); cur = cur.includes(s) ? cur.filter(x => x !== s) : [...cur, s]; if (!cur.length) cur = all; exSet({ sites: cur.length === all.length ? [] : cur }, true); }
function exAddFilter(){ EXD.cfg.filters.push({ col: '', op: 'eq', val: '' }); exSave(); exDraw(); }
function exFilter(i, p){ Object.assign(EXD.cfg.filters[i], p); exSave(); exDraw(); if (EXD.cfg.filters[i].col && (['empty', 'notempty'].includes(EXD.cfg.filters[i].op) || String(EXD.cfg.filters[i].val ?? '') !== '') && (p.op || p.val !== undefined || p.col)) exRun(); }
function exDelFilter(i){ EXD.cfg.filters.splice(i, 1); exSave(); exRun(); }
function exGroup(i, v){ const g = EXD.cfg.groupBy.slice(); g[i] = v; EXD.cfg.groupBy = g.filter((x, j) => x || j < i).filter(Boolean); exSave(); EXD.sort = null; exRun(); }
function exAddMeasure(){ EXD.cfg.measures.push({ fn: 'sum', col: '' }); exSave(); exDraw(); }
function exMeasure(i, p){ Object.assign(EXD.cfg.measures[i], p); if (p.fn === 'count') delete EXD.cfg.measures[i].col; exSave(); exDraw(); const m = EXD.cfg.measures[i]; if (m.fn === 'count' || (m.col && (m.fn !== 'wavg' || m.by))) exRun(); }
function exDelMeasure(i){ EXD.cfg.measures.splice(i, 1); exSave(); exRun(); }
function exDates(a, b){ const r = exRange(EXD.cfg); exSet({ preset: 'custom', from: a != null ? a : r[0], to: b != null ? b : r[1] }, true); }
function exColAdd(k){ if (k && !EXD.cfg.cols.includes(k)) EXD.cfg.cols.push(k); exSave(); EXD.stale = 1; exRun(); }
function exColDel(i){ EXD.cfg.cols.splice(i, 1); exSave(); exRun(); }
function exColMove(a, b){ const c = EXD.cfg.cols; if (isNaN(a) || b < 0 || b >= c.length || a === b) return; c.splice(b, 0, c.splice(a, 1)[0]); exSave(); exRun(); }
function exColsDefault(){ EXD.cfg.cols = EX_DEF_COLS.slice(); exSave(); exRun(); }
function exCol(k, on){ const c = EXD.cfg; c.cols = on ? [...c.cols, k] : c.cols.filter(x => x !== k); exSave(); EXD.stale = 1; exDraw(); }
function exSort(k){ const s = EXD.sort; EXD.sort = s && s.key === k ? (s.dir === 'desc' ? { key: k, dir: 'asc' } : null) : { key: k, dir: 'desc' }; exRun(); }
const EX_CRS_PRODUCTS = CRS_PRODUCTS;      // one list, kept in invoices.js
function exTemplate(n){
  if (n !== 'crs') return;
  EXD.cfg = Object.assign(exDefault(), { preset: 'd7', dir: 'all', mode: 'list', sites: [], filters: [{ col: 'ProductName', op: 'in', val: EX_CRS_PRODUCTS }, { col: 'DateOut', op: 'notempty', val: '' }],
    cols: ['TicketNumber', 'ClientOrderNumber', 'blank', 'day', 'time', 'LicensePlate', 'VehicleConfiguration', 'SourceLocationName', 'ProductName', 'DestinationLocationName', 'ClientName', 'GrossWeight', 'TareWeight', 'NetWeight'] });
  EXD.active = ''; EXD.sort = { key: 'day', dir: 'desc' }; exSave(); exRun();
}
/* PTS Payment Summary: the Pi saves the converted week-so-far every hour (collection ptsSnapshots) */
function exPtsToggle(){ EXD.pts = !EXD.pts; if (EXD.pts && !EXD.ptsDocs) exPtsLoad(); exDraw(); }
async function exPtsLoad(){
  try { const r = await exApi('GET', '/c/ptsSnapshots'); EXD.ptsDocs = r.docs.map(d => ({ id: d.id, ...d.data })); EXD.ptsErr = ''; }
  catch (e){ EXD.ptsErr = e.message || String(e); EXD.ptsDocs = []; }
  if (!EXD.ptsSel) EXD.ptsSel = 'latest';
  exPtsRedraw();
}
function exPtsRedraw(){ const el = document.getElementById('st-pts'); if (el && typeof view !== 'undefined' && view === 'sites') el.innerHTML = exPtsHTML(); else exDraw(); }
function exPtsPick(id){ if (!id) return; EXD.ptsSel = id; exPtsRedraw(); }
const exPtsStamps = () => (EXD.ptsDocs || []).filter(d => /^\d{4}-\d\d-\d\dT\d\d$/.test(d.id)).sort((a, b) => b.id.localeCompare(a.id));
function exPtsCsv(){
  const d = (EXD.ptsDocs || []).find(x => x.id === (EXD.ptsSel || 'latest')); if (!d) return;
  const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const t = [['Site Name', 'Payment Type', 'Tickets (#)', 'Payment Amount ($)'], ...d.lines.map(l => [l.site, l.type, l.tickets, l.amount])].map(r => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + t], { type: 'text/csv' })); a.download = `PTS Payment Summary ${d.from} to ${d.to} (${d.stamp || d.id}).csv`; a.click();
}
function exPtsHTML(){
  if (!EXD.ptsDocs) return '<div class="panel">Loading the PTS Payment Summary…</div>';
  const st = (EXD.ptsDocs.find(d => d.id === 'status') || {}), stamps = exPtsStamps(), d = EXD.ptsDocs.find(x => x.id === (EXD.ptsSel || 'latest'));
  const sel = EXD.ptsSel || 'latest', byId = p => EXD.ptsDocs.filter(x => x.id.startsWith(p) && x.lines).sort((a, b) => b.id.localeCompare(a.id));
  const days = byId('day-'), weeks = byId('week-'), hasDay = EXD.ptsDocs.some(x => x.id === 'latestDay');
  const when = t => t ? new Date(t).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
  const dd = iso => iso ? iso.split('-').reverse().join('/') : '';
  if (EXD.ptsErr) return `<div class="panel" style="color:#b91c1c"><b>${esc(EXD.ptsErr)}</b></div>`;
  if (!d) return '<div class="panel"><h2 style="margin-top:0">PTS Payment Summary</h2><p class="muted">Nothing saved yet. The Pi saves it every hour once the hourly PTS timer is switched on.</p></div>';
  return `<div class="panel noprint"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><h2 style="margin:0">PTS Payment Summary</h2>
      <small class="muted"><b>${d.from === d.to ? 'Day' : 'Week'}</b> ${d.from === d.to ? dd(d.from) : dd(d.from) + ' to ' + dd(d.to)} · saved ${when(d.at)}</small>
      ${st.ok === false ? `<span style="background:#fee2e2;border-radius:999px;padding:2px 10px;font-size:12px" title="${esc(st.error || '')}">Last hourly run failed ${when(st.at)}</span>` : ''}
      <span style="flex:1"></span>${hasDay ? `<button class="small ${sel === 'latestDay' ? 'primary' : ''}" onclick="exPtsPick('latestDay')">Today</button>` : ''}<button class="small ${sel === 'latest' ? 'primary' : ''}" onclick="exPtsPick('latest')">This week</button>
      <select onchange="exPtsPick(this.value)"><option value="" ${['latest', 'latestDay'].includes(sel) ? 'selected' : ''}>Earlier…</option>
        ${days.length ? `<optgroup label="Days">${days.map(x => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${dd(x.from)} (${x.tickets.toLocaleString('en-AU')} tickets)</option>`).join('')}</optgroup>` : ''}
        ${weeks.length ? `<optgroup label="Weeks">${weeks.map(x => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${dd(x.from)} to ${dd(x.to)} (${x.tickets.toLocaleString('en-AU')} tickets)</option>`).join('')}</optgroup>` : ''}
        <optgroup label="Hourly saves">${stamps.map(x => `<option value="${x.id}" ${sel === x.id ? 'selected' : ''}>${when(x.at)} (${x.tickets.toLocaleString('en-AU')} tickets)</option>`).join('')}</optgroup></select>
      <button class="small" onclick="exPtsLoad()">Refresh</button>${axExport() ? '<button class="small" onclick="exPtsCsv()">Export CSV</button>' : ''}</div>
    <table class="rpt" style="margin-top:10px;max-width:640px"><thead><tr><th>Site</th><th>Payment type</th><th class="n">Tickets</th><th class="n">Amount</th></tr></thead><tbody>${d.lines.map(l => `<tr ${l.site === 'Grand Total' || l.type === 'Site Sub-Total' ? 'style="font-weight:700"' : ''}><td>${esc(l.site)}</td><td>${esc(l.type)}</td><td class="n">${(l.tickets || 0).toLocaleString('en-AU')}</td><td class="n">$${Number(l.amount || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</td></tr>`).join('')}</tbody></table>
    ${(d.notes || []).map(n => `<p class="muted" style="font-size:12px;margin:6px 0 0">${esc(n)}</p>`).join('')}</div>`;
}
function exReset(){ EXD.cfg = exDefault(); EXD.active = ''; EXD.sort = null; exSave(); exRun(); }
function exCsv(){
  const r = EXD.res; if (!r) return; const grp = EXD.cfg.mode === 'group', nk = grp ? Math.max(1, EXD.cfg.groupBy.filter(Boolean).length) : 0;
  const q = v => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const lines = [r.keys.map((k, i) => q(exHead(k, i))).join(',')].concat(r.rows.map(row => row.map((v, i) => q(r.keys[i] === 'day' || r.keys[i] === 'site' ? exFmt(v, r.keys[i]) : v)).join(',')));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' })); a.download = 'naus-report-' + exIso(new Date()) + '.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
/* ---- saved reports: default (shared) reports set up by an admin, and personal reports that stay with the login; both can sit in folders ---- */
const exMe = () => CLOUD.pauth.currentUser;
const exKey = em => 'u-' + String(em || '').toLowerCase().replace(/[^a-z0-9._-]/g, c => c === '@' ? '~at~' : '~' + c.charCodeAt(0).toString(16) + '~');      // same rule as the server
const exNorm = r => Object.assign({}, r, { sites: Array.isArray(r.sites) && r.sites.length ? r.sites : r.site ? [r.site] : [], defSites: Array.isArray(r.defSites) ? r.defSites : (r.def && r.site ? [r.site] : []), folder: r.folder || '' });
const exMine = r => r.owner && r.owner === exMe().email;
const exCanEdit = r => exMine(r) || (!r.owner && exMe().role === 'admin');
const exFolderDoc = shared => shared ? 'shared' : exKey(exMe().email);
const exFolderNames = shared => { const d = ((EXD.folders || {})[exFolderDoc(shared)] || []).filter(Boolean), used = EXD.saved.map(exNorm).filter(r => shared ? !r.owner : exMine(r)).map(r => r.folder).filter(Boolean); return [...new Set([...d, ...used])].sort((x, y) => x.localeCompare(y)); };
const exShares = () => ((EXD.shares = EXD.shares || {})[exFolderDoc(false)] ||= {});          // my folder -> emails it is shared with
async function exFolderSave(shared, names){ const doc = exFolderDoc(shared), data = shared ? { names } : { names, shares: Object.fromEntries(Object.entries(exShares()).filter(([f, l]) => names.includes(f) && l.length)) };
  await exApi('PUT', '/d/nausFolders/' + encodeURIComponent(doc), { data }); (EXD.folders = EXD.folders || {})[doc] = names; if (!shared) EXD.shares[doc] = data.shares; }
const exPutReport = async (r, patch) => { const d = { ...r, ...patch }; delete d.id; await exApi('PUT', '/d/nausReports/' + encodeURIComponent(r.id), { data: d }); Object.assign(r, patch); };
function exSavedPanel(){
  const me = exMe(), sel = EXD.cfg.sites.length ? EXD.cfg.sites : null, all = EXD.saved.map(exNorm);
  const shared = all.filter(r => !r.owner && (!sel || !r.sites.length || r.sites.some(x => sel.includes(x)) || EXD.active === r.id)), mine = all.filter(exMine), theirs = all.filter(r => r.owner && !exMine(r));
  const chip = r => `<button class="small ${EXD.active === r.id ? 'primary' : ''}" onclick="exLoad('${esc(r.id)}')" title="${r.owner && !exMine(r) ? 'Shared with you by ' + esc(r.owner) + ' (view only)' : r.owner ? ((r.sharedWith || []).length ? 'Shared with ' + esc(r.sharedWith.join(', ')) : 'Only you can see this report') : r.sites.length ? 'Default report for ' + esc(r.sites.map(siteName).join(', ')) : 'Default report for every site'}">${esc(r.name || r.id)}${!r.owner && r.sites.length ? ' <small style="opacity:.7">' + esc(r.sites.map(siteName).join(' ')) + '</small>' : ''}${r.defSites.length ? ' \u2605' : ''}</button>`;
  const section = (title, list, isShared, canMake) => {
    const folders = exFolderNames(isShared), loose = list.filter(r => !r.folder), editFolder = isShared ? me.role === 'admin' : true;
    const inF = f => list.filter(r => r.folder === f);
    if (!list.length && !folders.length && !canMake) return '';
    return `<div style="margin-top:8px"><div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><b>${title}</b>${canMake ? `<button class="small" onclick="exFolderNew(${isShared})">+ New folder</button>` : ''}</div>
      ${folders.map(f => `<details open style="margin:6px 0 0 4px"><summary style="cursor:pointer">\u{1F4C1} ${esc(f)} <small class="muted">${inF(f).length}</small>${editFolder ? `${isShared ? '' : ` <button class="small" onclick="event.preventDefault();exFolderShare('${esc(f).replace(/'/g, "\\'")}')" title="Choose who else can see this folder">\u{1F465} ${(exShares()[f] || []).length ? 'Shared with ' + exShares()[f].length : 'Share'}</button>`} <button class="small" onclick="event.preventDefault();exFolderRename(${isShared},'${esc(f).replace(/'/g, "\\'")}')" title="Rename folder">\u270E</button><button class="small" onclick="event.preventDefault();exFolderDel(${isShared},'${esc(f).replace(/'/g, "\\'")}')" title="Delete folder (its reports move out)">\u2715</button>` : ''}</summary><div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 0 18px">${inF(f).map(chip).join(' ') || '<small class="muted">Empty</small>'}</div></details>`).join('')}
      ${loose.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 0 4px">${loose.map(chip).join(' ')}</div>` : ''}</div>`;
  };
  const owners = [...new Set(theirs.map(r => r.owner))].sort();
  const withMe = owners.map(o => { const l = theirs.filter(r => r.owner === o), fs = [...new Set(l.map(r => r.folder).filter(Boolean))].sort(), loose = l.filter(r => !r.folder);
    return `<div style="margin-top:8px"><b>Shared with me</b> <small class="muted">from ${esc(o)}</small>
      ${fs.map(f => `<details open style="margin:6px 0 0 4px"><summary style="cursor:pointer">\u{1F4C1} ${esc(f)} <small class="muted">${l.filter(r => r.folder === f).length}</small></summary><div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 0 18px">${l.filter(r => r.folder === f).map(chip).join(' ')}</div></details>`).join('')}
      ${loose.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 0 4px">${loose.map(chip).join(' ')}</div>` : ''}</div>`; }).join('');
  const body = section('Default reports', shared, true, me.role === 'admin') + section('My reports', mine, false, axLevel('data') === 'edit') + withMe;
  return `<div class="panel noprint"><b style="font-size:15px">Saved reports</b>${body}</div>`;
}
function exAsk(title, label, value, ok){ openDlg(title, `<label>${label}</label><input id="rp-ask" style="width:100%" value="${esc(value || '')}" maxlength="40">`, `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="(async()=>{const v=document.getElementById('rp-ask').value.trim(); if(!v) return; closeDlg(); await (${ok.name})(v);})()">OK</button>`); setTimeout(() => { const n = document.getElementById('rp-ask'); n && n.focus(); }, 50); }
function exFolderNew(shared){ window.__exShared = shared; exAsk('New folder', 'Folder name', '', exFolderMake); }
async function exFolderMake(name){ const sh = window.__exShared; const names = exFolderNames(sh); if (!names.includes(name)) names.push(name); try { await exFolderSave(sh, names); exDraw(); } catch (e){ toast('Could not make the folder: ' + e.message); } }
function exFolderRename(shared, old){ window.__exShared = shared; window.__exOld = old; exAsk('Rename folder', 'Folder name', old, exFolderRenamed); }
async function exFolderRenamed(name){
  const sh = window.__exShared, old = window.__exOld; if (name === old) return;
  try { const names = exFolderNames(sh).map(x => x === old ? name : x); await exFolderSave(sh, [...new Set(names)]);
    if (!sh && exShares()[old]){ exShares()[name] = exShares()[old]; delete exShares()[old]; await exFolderSave(false, [...new Set(names)]); }
    for (const r of EXD.saved.filter(x => (sh ? !x.owner : exMine(x)) && (x.folder || '') === old)){ const d = { ...r }; delete d.id; d.folder = name; await exApi('PUT', '/d/nausReports/' + encodeURIComponent(r.id), { data: d }); r.folder = name; }
    exDraw(); } catch (e){ toast('Could not rename: ' + e.message); }
}
async function exFolderDel(shared, name){
  if (!confirm(`Delete the folder "${name}"? Its reports stay, they just move out of the folder.`)) return;
  try { if (!shared) delete exShares()[name]; await exFolderSave(shared, exFolderNames(shared).filter(x => x !== name));
    for (const r of EXD.saved.filter(x => (shared ? !x.owner : exMine(x)) && (x.folder || '') === name)){ const d = { ...r }; delete d.id; d.folder = ''; if (!shared) d.sharedWith = []; await exApi('PUT', '/d/nausReports/' + encodeURIComponent(r.id), { data: d }); r.folder = ''; }
    exDraw(); } catch (e){ toast('Could not delete the folder: ' + e.message); }
}
async function exFolderShare(f){
  let people = [];
  try { people = (await exApi('GET', '/auth/people')).people || []; } catch (e){ return toast('Could not get the list of logins: ' + e.message); }
  window.__exShareF = f; const cur = exShares()[f] || [];
  openDlg('Share \u201C' + esc(f) + '\u201D', `<p class="muted" style="margin:0 0 8px">Everyone ticked can open the reports in this folder, but only you can change them. Reports you add later are shared too.</p>
    ${people.length ? people.map(p => `<label style="display:flex;gap:8px;align-items:center;font-weight:400;margin:4px 0"><input type="checkbox" class="rp-share" value="${esc(p.email)}" ${cur.includes(p.email) ? 'checked' : ''}> ${esc(p.name || p.email)} <small class="muted">${p.name ? esc(p.email) : ''}</small></label>`).join('') : '<p class="muted">There are no other logins yet.</p>'}`,
    `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="exFolderShareSave()">Save</button>`);
}
async function exFolderShareSave(){
  const f = window.__exShareF, list = [...document.querySelectorAll('.rp-share:checked')].map(x => x.value);
  try { exShares()[f] = list; await exFolderSave(false, exFolderNames(false));
    for (const r of EXD.saved.filter(x => exMine(x) && (x.folder || '') === f)) await exPutReport(r, { sharedWith: list });
    closeDlg(); toast(list.length ? 'Folder shared with ' + list.length : 'Folder is private again'); exDraw(); } catch (e){ toast('Could not share: ' + e.message); }
}
function exSaveReport(){
  const me = exMe(), admin = me.role === 'admin', cur = EXD.saved.map(exNorm).find(r => r.id === EXD.active) || null, allowed = EXD.meta.sites.map(s => s.site);
  const asShared = admin && (!cur || !cur.owner) && !!cur, offer = cur && !cur.owner ? cur.sites : (EXD.cfg.sites.length === 1 ? EXD.cfg.sites : []);
  window.__exSaveCur = cur;
  const fold = (isShared, sel) => `<select id="rp-folder" style="width:100%"><option value="">No folder</option>${exFolderNames(isShared).map(f => `<option value="${esc(f)}" ${sel === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}<option value="__new">+ New folder…</option></select><input id="rp-newfolder" style="width:100%;margin-top:4px;display:none" placeholder="Folder name" maxlength="40">`;
  openDlg('Save report', `<label>Name</label><input id="rp-name" style="width:100%" value="${esc(cur && exCanEdit(cur) ? cur.name : '')}" placeholder="e.g. Daily payments">
    ${admin ? `<label>Save as</label><select id="rp-kind" style="width:100%" onchange="exSaveKind()"><option value="mine" ${asShared ? '' : 'selected'}>My report: only I can see it</option><option value="shared" ${asShared ? 'selected' : ''}>Default report: offered to the sites below</option></select>` : '<p class="muted" style="margin:6px 0">Saved as your own report: only you can see it.</p>'}
    <div id="rp-folderbox"><label>Folder</label>${fold(asShared, cur ? cur.folder : '')}</div>
    <div id="rp-sharedbox" style="display:${asShared ? 'block' : 'none'}"><label>Default for these sites <small class="muted">(none ticked = every site)</small></label>
      <table class="rpt" style="width:100%"><thead><tr><th>Site</th><th style="text-align:center">Offer</th><th style="text-align:center" title="Logins that have only this site open this report first">Opens first</th></tr></thead><tbody>${allowed.map(x => `<tr><td>${esc(siteName(x))}</td><td style="text-align:center"><input type="checkbox" class="rp-offer" value="${esc(x)}" ${offer.includes(x) ? 'checked' : ''}></td><td style="text-align:center"><input type="checkbox" class="rp-first" value="${esc(x)}" ${cur && cur.defSites.includes(x) ? 'checked' : ''}></td></tr>`).join('')}</tbody></table></div>`,
    `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="exDoSave()">Save</button>`);
  document.getElementById('rp-folder').onchange = e => { document.getElementById('rp-newfolder').style.display = e.target.value === '__new' ? 'block' : 'none'; };
  setTimeout(() => { const n = document.getElementById('rp-name'); n && n.focus(); }, 50);
}
function exSaveKind(){
  const shared = document.getElementById('rp-kind').value === 'shared', cur = window.__exSaveCur;
  document.getElementById('rp-sharedbox').style.display = shared ? 'block' : 'none';
  document.getElementById('rp-folderbox').innerHTML = `<label>Folder</label><select id="rp-folder" style="width:100%"><option value="">No folder</option>${exFolderNames(shared).map(f => `<option value="${esc(f)}">${esc(f)}</option>`).join('')}<option value="__new">+ New folder…</option></select><input id="rp-newfolder" style="width:100%;margin-top:4px;display:none" placeholder="Folder name" maxlength="40">`;
  document.getElementById('rp-folder').onchange = e => { document.getElementById('rp-newfolder').style.display = e.target.value === '__new' ? 'block' : 'none'; };
}
async function exDoSave(){
  const me = exMe(), kindEl = document.getElementById('rp-kind'), shared = !!kindEl && kindEl.value === 'shared';
  const name = (document.getElementById('rp-name').value || '').trim(); if (!name) return;
  let folder = document.getElementById('rp-folder').value; if (folder === '__new') folder = (document.getElementById('rp-newfolder').value || '').trim();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'report', cfg = JSON.parse(JSON.stringify(EXD.cfg));
  const offer = [...document.querySelectorAll('.rp-offer:checked')].map(x => x.value), first = [...document.querySelectorAll('.rp-first:checked')].map(x => x.value);
  const sites = shared ? offer : [], defSites = shared ? first.filter(x => !sites.length || sites.includes(x)) : [];
  if (shared && sites.length === 1) cfg.sites = [sites[0]];
  const id = shared ? slug : exKey(me.email) + '--' + slug, rec = shared ? { name, cfg, sites, defSites, folder, by: me.email, at: Date.now() } : { name, cfg, owner: me.email, folder, sharedWith: folder ? (exShares()[folder] || []) : [], by: me.email, at: Date.now() };
  try {
    if (folder && !exFolderNames(shared).includes(folder)) await exFolderSave(shared, [...exFolderNames(shared), folder]);
    if (shared) for (const o of EXD.saved.map(exNorm).filter(r => !r.owner && r.id !== id && r.defSites.some(x => defSites.includes(x)))){ const d = { ...o }; delete d.id; delete d.def; delete d.site; d.sites = o.sites; d.defSites = o.defSites.filter(x => !defSites.includes(x)); await exApi('PUT', '/d/nausReports/' + encodeURIComponent(o.id), { data: d }); delete o.site; delete o.def; o.defSites = d.defSites; }
    await exApi('PUT', '/d/nausReports/' + encodeURIComponent(id), { data: rec });
    const i = EXD.saved.findIndex(r => r.id === id); if (i >= 0) EXD.saved[i] = { id, ...rec }; else EXD.saved.push({ id, ...rec }); EXD.saved.sort((x, y) => (x.name || '').localeCompare(y.name || '')); EXD.active = id;
    closeDlg(); toast('Saved'); exDraw();
  } catch (e){ toast('Could not save: ' + e.message); }
}
function exMove(){
  const r = EXD.saved.map(exNorm).find(x => x.id === EXD.active); if (!r || !exCanEdit(r)) return; const shared = !r.owner;
  openDlg('Move to a folder', `<select id="rp-folder" style="width:100%"><option value="">No folder</option>${exFolderNames(shared).map(f => `<option value="${esc(f)}" ${r.folder === f ? 'selected' : ''}>${esc(f)}</option>`).join('')}<option value="__new">+ New folder…</option></select><input id="rp-newfolder" style="width:100%;margin-top:4px;display:none" placeholder="Folder name" maxlength="40">`, `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="exDoMove()">Move</button>`);
  document.getElementById('rp-folder').onchange = e => { document.getElementById('rp-newfolder').style.display = e.target.value === '__new' ? 'block' : 'none'; };
}
async function exDoMove(){
  const r = EXD.saved.find(x => x.id === EXD.active); if (!r) return; const shared = !r.owner; let f = document.getElementById('rp-folder').value; if (f === '__new') f = (document.getElementById('rp-newfolder').value || '').trim();
  try { if (f && !exFolderNames(shared).includes(f)) await exFolderSave(shared, [...exFolderNames(shared), f]); const d = { ...r }; delete d.id; d.folder = f; if (!shared) d.sharedWith = f ? (exShares()[f] || []) : []; await exApi('PUT', '/d/nausReports/' + encodeURIComponent(r.id), { data: d }); r.folder = f; if (!shared) r.sharedWith = d.sharedWith; closeDlg(); exDraw(); } catch (e){ toast('Could not move: ' + e.message); }
}
function exLoad(id){ const r = EXD.saved.find(x => x.id === id); if (!r) return; EXD.cfg = Object.assign(exDefault(), JSON.parse(JSON.stringify(r.cfg))); EXD.active = id; EXD.sort = null; exSave(); exRun(); }
async function exDelReport(){ const r = EXD.saved.find(x => x.id === EXD.active); if (!r || !exCanEdit(exNorm(r)) || !confirm(r.owner ? 'Delete the saved report "' + r.name + '"?' : '"' + r.name + '" is a DEFAULT report.\n\nDeleting it removes it for EVERYONE (' + (exNorm(r).sites.length ? 'every login on ' + exNorm(r).sites.map(siteName).join(', ') : 'every site') + '). This can\'t be undone.\n\nDelete it anyway?')) return; try { await exApi('DELETE', '/d/nausReports/' + encodeURIComponent(r.id)); EXD.saved = EXD.saved.filter(x => x.id !== r.id); EXD.active = ''; exDraw(); } catch (e){ toast('Could not delete: ' + e.message); } }
