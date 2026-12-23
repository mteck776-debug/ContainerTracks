/* stocktake.js — the Monday-morning MRF yard count (replaces the "Stocktake - Physical" sheet).
   Walk the yard, count every bale, type the number against each product. Types sums too: 22+23+26.
   Stored on the Pi in the stocktakes collection:
     'w-YYYY-MM-DD'  { date:'YYYY-MM-DD' (the Sunday the week ends), counts:{ 'MRF|HDPE Clear': 24, … }, exprs:{ key:'22+2' }, note, by, at }
     'setup'         { groups:[ { name, lines:[…] } ] }   (the list of lines; editors can add and remove lines)
   Nothing is ever deleted from old weeks when a line is removed from the list. */
const STK = { weeks: new Map(), setup: null, date: '', err: '', ready: false, hist: false, bales: false, baler: new Map(), balerReady: false, zero: false, out: {}, timer: null, saved: '', bound: false };
const ST_DEFAULT = [
  { name: 'MRF', lines: ['HDPE Clear', 'HDPE Colour', 'PET Clear', 'PET Colour', 'Aluminium', 'Steel', 'PP', 'DrumMuster', 'Car Bumpers', 'Fert Bags'] },
  { name: 'CRS', lines: ['Aluminium', 'PET Clear', 'PET Colour', 'HDPE', 'LPB', 'Steel'] },
  { name: 'Odd bales', lines: ['Old PET mixed', 'Cooktown HDPE', 'Cooktown PET Colour', 'Cooktown PET Clear', 'Old bins'], odd: true }];
const stkApi = (m, p, b) => PI.api(m, p, b);
const stkMe = () => { const u = CLOUD && CLOUD.pauth && CLOUD.pauth.currentUser; return u && !u.isAnonymous ? u : null; };
const stkCanEdit = () => axLevel('stocktake') === 'edit';
const stkKey = (g, l) => g + '|' + l;
const stkIso = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const stkAdd = (iso, n) => { const d = new Date(iso + 'T12:00:00'); d.setDate(d.getDate() + n); return stkIso(d); };
const stkSunday = () => { const d = new Date(); d.setHours(12); d.setDate(d.getDate() - d.getDay()); return stkIso(d); };      // the Sunday that has just ended (today, if it is Sunday)
const stkNice = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const stkShort = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
const stkGroups = () => (STK.setup && STK.setup.groups && STK.setup.groups.length ? STK.setup.groups : ST_DEFAULT);
const stkDoc = iso => STK.weeks.get('w-' + iso);
const stkEval = t => { t = String(t == null ? '' : t).trim(); if (!t) return null; if (!/^[\d+\-*/().\s]+$/.test(t)) return NaN; try { const v = Function('"use strict";return (' + t + ')')(); return Number.isFinite(v) ? Math.round(v * 100) / 100 : NaN; } catch (e) { return NaN; } };
const stkPrev = iso => { let best = null; for (const [id, d] of STK.weeks) if (id.startsWith('w-') && d.date < iso && (!best || d.date > best.date)) best = d; return best; };
const stkVal = (doc, k) => doc && doc.counts && doc.counts[k] != null ? doc.counts[k] : null;
const stkTotal = (doc, g) => g.lines.reduce((a, l) => a + (stkVal(doc, stkKey(g.name, l)) || 0), 0);

async function stkLoad(){
  try {
    const r = await stkApi('GET', '/c/stocktakes'); STK.weeks.clear(); STK.setup = null;
    (r.docs || []).forEach(d => d.id === 'setup' ? (STK.setup = d.data) : STK.weeks.set(d.id, d.data));
    STK.err = ''; STK.ready = true;
  } catch (e){ STK.err = /forbidden|403/.test(e.message || '') ? 'Your login can\u2019t open the Stocktake.' : (e.message || String(e)); STK.ready = true; }
  if (view === 'stocktake') stkDraw();
}
function stkAuth(u){ if (!(u && !u.isAnonymous)){ STK.ready = false; STK.weeks.clear(); STK.setup = null; STK.date = ''; STK.baler.clear(); STK.balerReady = false; STK.balerSeen = false; } if (view === 'stocktake') renderStocktake(); }

function renderStocktake(){
  const el = $('#main');
  if (!(window.PI && PI.on)){ el.innerHTML = '<div class="panel"><h2>\u{1F4E6} Stocktake</h2><p>This needs the Pi data server (pi-config.js).</p></div>'; return; }
  invBind();
  if (!STK.bound){ STK.bound = true; CLOUD.PA.onAuthStateChanged(CLOUD.pauth, stkAuth); }
  if (!stkMe()){ invLogin('', '\u{1F4E6} Stocktake', 'The Monday MRF yard count. Sign in to continue.'); return; }
  invIdle(); if (!STK.date) STK.date = stkSunday();
  if (!STK.ready){ el.innerHTML = '<div class="panel"><h2>\u{1F4E6} Stocktake</h2><p class="muted">Loading\u2026</p></div>'; stkLoad(); return; }
  stkDraw();
}

function stkDraw(){
  const el = $('#main'); if (!el || view !== 'stocktake') return;
  if (STK.err){ el.innerHTML = '<div class="panel" style="max-width:640px"><h2>\u{1F4E6} Stocktake</h2><p><b>' + esc(STK.err) + '</b></p><button onclick="STK.ready=false;renderStocktake()">Try again</button></div>'; return; }
  const keep = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.k : null;
  el.innerHTML = STK.bales ? stkBalesHtml() : STK.hist ? stkHistHtml() : stkCountHtml();
  if (keep){ const i = el.querySelector('[data-k="' + CSS.escape(keep) + '"]'); if (i){ i.focus(); try { i.select(); } catch (e) {} } }
}

function stkHead(){
  const hasDoc = !!stkDoc(STK.date), isNow = STK.date === stkSunday();
  return `<div class="row" style="align-items:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:10px">
    <h2 style="margin:0">\u{1F4E6} MRF Stocktake</h2><div class="spacer"></div>
    <button onclick="stkWeek(-7)" title="Previous week">\u25C0</button>
    <div><label>Week ending (Sunday)</label><input type="date" value="${STK.date}" onchange="stkSetDate(this.value)"></div>
    <button onclick="stkWeek(7)" title="Next week">\u25B6</button>
    ${isNow ? '' : '<button onclick="STK.date=stkSunday();stkDraw()">This week</button>'}
    <button onclick="stkShow('bales')">${STK.bales ? '\u2190 Back to count' : '\u{1F4E6} Bales made'}</button>
    <button onclick="stkShow('hist')">${STK.hist ? '\u2190 Back to count' : '\u{1F4C8} History'}</button>
    <button onclick="stkExportXlsx()" title="Download this week as an Excel file">\u2B07 Export</button>
  </div>`;
}
function stkSetDate(v){ if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return; const d = new Date(v + 'T12:00:00'); d.setDate(d.getDate() - d.getDay()); STK.date = stkIso(d); stkDraw(); }
function stkWeek(n){ STK.date = stkAdd(STK.date, n); stkDraw(); }

/* ---------- bales out: the week's weighbridge (naus) OUT tickets, matched to the stocktake lines ---------- */
const STK_OUT_RULES = [   // naus product name -> stocktake line (first match wins)
  [/^CRS\b.*(alumin|ally)/i, 'CRS|Aluminium'], [/^CRS\b.*PET.*clear/i, 'CRS|PET Clear'], [/^CRS\b.*PET.*colou?r/i, 'CRS|PET Colour'], [/^CRS\b.*HDPE/i, 'CRS|HDPE'], [/^CRS\b.*LPB/i, 'CRS|LPB'], [/^CRS\b.*steel/i, 'CRS|Steel'],
  [/hdpe.*clear/i, 'MRF|HDPE Clear'], [/hdpe.*colou?r/i, 'MRF|HDPE Colour'], [/pet.*clear/i, 'MRF|PET Clear'], [/pet.*colou?r/i, 'MRF|PET Colour'], [/alumin/i, 'MRF|Aluminium'], [/steel/i, 'MRF|Steel'],
  [/\bPP\b|polyprop/i, 'MRF|PP'], [/drum ?muster/i, 'MRF|DrumMuster'], [/bumper/i, 'MRF|Car Bumpers'], [/fert/i, 'MRF|Fert Bags']];
const STK_IGNORE = /\b(OCC|MXP)\b|cardboard|mixed paper|paper|glass|cullet|blend|commercial/i;      // paper has its own Bales made view; glass is not baled
const stkPaperOf = p => /\bmixed paper\b|\bMXP\b/i.test(p) ? 'Paper|Mixed Paper' : /\bOCC\b|cardboard/i.test(p) ? 'Paper|OCC' : null;      // paper isn't counted in the stocktake, but its bales out and bales made go in the Excel export
const stkLineOf = p => { for (const [re, k] of STK_OUT_RULES) if (re.test(p)) return k; return null; };
const stkBaleUnit = u => /bale|^ea$|^each$|^no\.?$|^unit/i.test(String(u || '').trim());
async function stkLoadOut(date){
  if (STK.out[date]) return; STK.out[date] = { loading: true };
  try {
    const from = stkAdd(date, -6), r = await stkApi('GET', '/naus/tickets?from=' + from + '&to=' + date), ix = Object.fromEntries(r.keys.map((k, i) => [k, i])), by = {}, other = {};
    r.rows.forEach(a => { const g = k => ix[k] == null ? null : a[ix[k]]; if (!/out/i.test(g('Direction') || '')) return; const day = g('_day'); if (!day || day < from || day > date) return;
      const p = String(g('ProductName') || ''), net = Number(g('NetWeight')) || 0, q = Number(g('Quantity')), unit = g('StockUnitSymbol');
      const key = stkLineOf(p) || stkPaperOf(p); if (!key){ if (!STK_IGNORE.test(p) && p){ other[p] = (other[p] || 0) + net; } return; }
      const o = by[key] = by[key] || { t: 0, bales: 0, n: 0, tickets: 0 }; o.t += net; o.tickets++; if (stkBaleUnit(unit) && q > 0){ o.bales += q; o.n++; } });
    STK.out[date] = { ok: true, by, other, from, to: date };
  } catch (e){ STK.out[date] = { err: e.message || String(e) }; }
  if (view === 'stocktake') stkDraw();
}
/* bales for one line: the ticket quantities when naus counts in bales, else the weight over this line's average kg per bale (set by clicking the figure) */
const stkNorm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
function stkMat(key){      // the saved average bale weight (Setup -> Materials) for a stocktake line, matched by exact name or code
  const list = (typeof S !== 'undefined' && S && S.materials) || [], line = stkNorm(key.split('|')[1]); if (!line) return null;
  const ok = m => m.baleKg > 0, ex = list.filter(m => ok(m) && (stkNorm(m.name) === line || stkNorm(m.code) === line));
  if (ex.length) return ex[0];
  return null;      // only an exact name or code counts, so HDPE Clear is never given HDPE Colour's weight
}
function stkOutCell(key){
  const o = STK.out[STK.date]; if (!o || o.loading) return { txt: '\u2026', n: null }; if (o.err) return { txt: '', n: null, err: o.err };
  const b = o.by[key]; if (!b) return { txt: '<span class="muted">0</span>', n: 0, t: null };
  const own = ((STK.setup && STK.setup.kgBale) || {})[key], mat = own ? null : stkMat(key), kg = own || (mat && mat.baleKg), tonnes = Math.round(b.t * 10) / 10;
  if (b.n === b.tickets && b.bales > 0) return { txt: '<b>' + Math.round(b.bales) + '</b>', n: Math.round(b.bales), t: tonnes, tip: b.tickets + ' tickets, ' + tonnes + ' t' };
  if (kg > 0){ const n = Math.round(b.t * 1000 / kg); return { txt: '<b>~' + n + '</b>', n, t: tonnes, est: true, tip: tonnes + ' t \u00f7 ' + kg + ' kg per bale' + (mat ? ' (the saved ' + mat.name + ' average from Setup \u2192 Materials; click to use a different figure for this line)' : ' (click to change)') }; }
  return { txt: tonnes + ' t', n: null, t: null, tip: 'naus gives no bale count for this line and there is no saved average for it in Setup \u2192 Materials. Click to say how many kg an average bale is.' };
}
const stkKg = key => { const own = ((STK.setup && STK.setup.kgBale) || {})[key]; if (own > 0) return own; const m = stkMat(key); return m ? m.baleKg : 0; };      // kg per bale for a line: its own figure, else the saved Materials average
const stkTon = (n, key) => { const kg = stkKg(key); return n == null || !(kg > 0) ? null : Math.round(n * kg / 100) / 10; };      // bales -> tonnes, to 0.1
const stkTxt = t => t == null ? '' : ' <span class="muted" style="font-size:12px;white-space:nowrap">(' + t.toLocaleString('en-AU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 't)</span>';
const stkTonSum = (doc, g) => { let t = 0, any = false; g.lines.forEach(l => { const x = stkTon(stkVal(doc, stkKey(g.name, l)), stkKey(g.name, l)); if (x != null){ t += x; any = true; } }); return any ? Math.round(t * 10) / 10 : null; };
const stkTxS = t => t == null ? '' : ' <span class="muted" style="font-size:12px;white-space:nowrap">(' + (t > 0 ? '+' : t < 0 ? '\u2212' : '') + Math.abs(t).toLocaleString('en-AU', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 't)</span>';
const stkChgTon = (v, p, k) => v == null || p == null ? null : stkTon(v - p, k);
const stkSumT = a => { const x = a.filter(t => t != null); return x.length ? Math.round(x.reduce((s, t) => s + t, 0) * 10) / 10 : null; };
function stkSetKg(key){
  if (!stkCanEdit()) return; const cur = ((STK.setup && STK.setup.kgBale) || {})[key] || '';
  const v = prompt('Average weight of one ' + key.split('|')[1] + ' bale, in kg?\n(naus has no bale count for it, so bales are worked out from the weight sent out. Leave blank to show tonnes.)', cur); if (v === null) return;
  const n = v.trim() === '' ? 0 : Number(v); if (!(n >= 0) || Number.isNaN(n)) return toast('Numbers only, please');
  const setup = JSON.parse(JSON.stringify(STK.setup || { groups: stkGroups() })); setup.groups = setup.groups && setup.groups.length ? setup.groups : stkGroups(); setup.kgBale = setup.kgBale || {}; if (n) setup.kgBale[key] = n; else delete setup.kgBale[key];
  STK.setup = setup; stkApi('PUT', '/d/stocktakes/setup', { data: setup }).catch(e => toast('Could not save: ' + e.message)); stkDraw();
}
/* ---------- SCADA: the baler's own count for the week (from the daily Paper Baler Totals email), by stocktake line ---------- */
const STK_MODE = { 1: 'MRF|Aluminium', 2: 'MRF|PET Clear', 3: 'MRF|PP', 4: 'MRF|HDPE Colour', 5: 'MRF|Steel', 6: 'MRF|HDPE Clear', 7: 'MRF|DrumMuster', 9: 'MRF|PET Colour', 10: 'CRS|Aluminium', 11: 'CRS|PET Clear', 12: 'CRS|PET Colour', 13: 'CRS|HDPE', 14: 'CRS|LPB', 15: 'CRS|Steel' };
const stkScadaLine = name => { const m = /Mode (\d+)/i.exec(name); return m ? STK_MODE[+m[1]] || null : null; };
function stkScadaCell(key){
  if (!STK.balerReady) return { txt: '\u2026', n: null }; if (STK.balerErr) return { txt: '', n: null };
  const days = Array.from({ length: 7 }, (_, i) => stkAdd(STK.date, i - 6)).map(d => STK.baler.get(d)).filter(Boolean); if (!days.length) return { txt: '<span class="muted">\u2013</span>', n: null };
  let n = 0, has = false; days.forEach(d => Object.entries(d.products).forEach(([p, v]) => { if (stkScadaLine(p) === key){ n += v; has = true; } }));
  return has ? { txt: '<b>' + n + '</b>', n, tip: n + ' bales on ' + days.length + ' of 7 days of baler reports' } : { txt: '<span class="muted">\u2013</span>', n: null };
}
function stkCountHtml(){
  const doc = stkDoc(STK.date) || {}, prev = stkPrev(STK.date), edit = stkCanEdit(), cnt = doc.counts || {}, ex = doc.exprs || {};
  const grand = stkGroups().filter(g => !g.odd).reduce((a, g) => a + stkTotal(doc, g), 0), grandP = prev ? stkGroups().filter(g => !g.odd).reduce((a, g) => a + stkTotal(prev, g), 0) : null;
  const chg = (n, p) => p == null || n == null ? '' : (n - p === 0 ? '<span class="muted">0</span>' : `<b style="color:${n - p > 0 ? '#16803c' : '#b42318'}">${n - p > 0 ? '+' : ''}${Math.round((n - p) * 100) / 100}</b>`);
  const sect = (g, gi) => `<div class="panel" style="padding:12px">
    <div class="row" style="align-items:center;margin-bottom:6px"><h3 style="margin:0">${esc(g.name)}${g.odd ? ' <span class="muted" style="font-weight:400;font-size:13px">\u2014 random bales lying around, noted so they aren\u2019t forgotten</span>' : ''}</h3><div class="spacer"></div>
      ${edit ? `<button class="small" onclick="stkAddLine(${gi})">+ Add line</button>` : ''}</div>
    <table class="sheet" style="width:100%"><thead><tr><th style="text-align:left">Product</th><th class="n" style="width:90px">${prev ? 'Last (' + stkShort(prev.date) + ')' : 'Last'}</th><th style="width:260px;text-align:center">Count</th><th class="n" style="width:110px">Change</th><th class="n" style="width:120px" title="Went out on naus tickets in the week">Bales out</th><th class="n" style="width:110px" title="Bales the baler counted in the week (SCADA)">SCADA</th></tr></thead><tbody>
    ${g.lines.map((l, li) => { const k = stkKey(g.name, l), v = stkVal(doc, k), p = prev ? stkVal(prev, k) : null, shown = ex[k] != null ? ex[k] : v == null ? '' : v;
      return `<tr><td>${esc(l)}</td><td class="n muted" style="white-space:nowrap">${p == null ? '\u2013' : p}${stkTxt(stkTon(p, k))}</td>
        <td style="text-align:center;white-space:nowrap">${edit ? `<button class="small" onclick="stkStep('${esc(k).replace(/'/g, "\\'")}',-1)" tabindex="-1">\u2212</button> ` : ''}<input data-k="${esc(k)}" value="${esc(shown)}" ${edit ? '' : 'disabled'} inputmode="tel" autocomplete="off" placeholder="\u2013" style="width:80px;text-align:center;font-size:17px;font-weight:600" onchange="stkSet(this)" onfocus="this.select()">${edit ? ` <button class="small" onclick="stkStep('${esc(k).replace(/'/g, "\\'")}',1)" tabindex="-1">+</button>` : ''}<span style="display:inline-block;min-width:64px;text-align:left">${stkTxt(stkTon(v, k))}</span></td>
        <td class="n" style="white-space:nowrap">${chg(v, p)}${stkTxS(stkChgTon(v, p, k))}</td>${(() => { if (g.odd) return '<td></td>'; const oc = stkOutCell(k); return `<td class="n" style="white-space:nowrap${oc.tip && stkCanEdit() ? ';cursor:pointer' : ''}" ${oc.tip ? 'title="' + esc(oc.tip) + '"' : ''} ${oc.tip && stkCanEdit() ? 'onclick="stkSetKg(\'' + esc(k).replace(/'/g, "\\'") + '\')"' : ''}>${oc.txt}${oc.t != null && oc.n != null ? stkTxt(oc.t) : ''}</td>`; })()}${(() => { if (g.odd) return '<td></td>'; const sc = stkScadaCell(k); return `<td class="n" style="white-space:nowrap" ${sc.tip ? 'title="' + esc(sc.tip) + '"' : ''}>${sc.txt}${sc.n != null ? stkTxt(stkTon(sc.n, k)) : ''}</td>`; })()}</tr>`; }).join('')}
    </tbody><tfoot><tr class="tot"><td><b>Total</b></td><td class="n muted" style="white-space:nowrap">${prev ? stkTotal(prev, g) : '\u2013'}${prev ? stkTxt(stkTonSum(prev, g)) : ''}</td><td style="text-align:center"><b>${stkTotal(doc, g)}</b>${stkTxt(stkTonSum(doc, g))}</td><td class="n" style="white-space:nowrap">${chg(stkTotal(doc, g), prev ? stkTotal(prev, g) : null)}${g.odd ? '' : stkTxS(stkSumT(g.lines.map(l => stkChgTon(stkVal(doc, stkKey(g.name, l)), prev ? stkVal(prev, stkKey(g.name, l)) : null, stkKey(g.name, l)))))}</td><td class="n" style="white-space:nowrap"><b>${g.odd ? '' : (() => { const ns = g.lines.map(l => stkOutCell(stkKey(g.name, l)).n); return ns.some(x => x != null) ? ns.reduce((a, x) => a + (x || 0), 0) : ''; })()}</b>${g.odd ? '' : stkTxt(stkSumT(g.lines.map(l => stkOutCell(stkKey(g.name, l)).t)))}</td><td class="n" style="white-space:nowrap"><b>${g.odd ? '' : (() => { const ns = g.lines.map(l => stkScadaCell(stkKey(g.name, l)).n); return ns.some(x => x != null) ? ns.reduce((a, x) => a + (x || 0), 0) : ''; })()}</b>${g.odd ? '' : stkTxt(stkSumT(g.lines.map(l => { const n = stkScadaCell(stkKey(g.name, l)).n; return n == null ? null : stkTon(n, stkKey(g.name, l)); })))}</td></tr></tfoot></table>
    ${edit && g.lines.length ? `<div class="muted" style="margin-top:6px;font-size:12px">Remove a line: ${g.lines.map((l, li) => `<a href="#" onclick="stkDelLine(${gi},${li});return false" style="margin-right:8px;color:inherit;opacity:.65">\u2715 ${esc(l)}</a>`).join('')}</div>` : ''}
  </div>`;
  stkLoadOut(STK.date); if (!STK.balerReady && !STK.balerLoading){ STK.balerLoading = true; stkLoadBaler().finally(() => { STK.balerLoading = false; }); }
  const oo = STK.out[STK.date] || {}, otherOut = oo.other ? Object.entries(oo.other).filter(([, t]) => t > 0).sort((x, y) => y[1] - x[1]) : [];
  const outNote = oo.err ? `<div class="panel" style="padding:8px 12px"><b>Bales out unavailable:</b> ${esc(oo.err)} <button class="small" onclick="STK.out={};stkDraw()">Try again</button></div>` : oo.ok ? `<div class="muted" style="font-size:12.5px;margin:2px 4px 10px"><b>Bales out</b> = what left MRF on naus OUT tickets, ${stkNice(oo.from)} to ${stkNice(oo.to)}. A figure with ~ is worked out from the weight using the average bale weight saved in Setup \u2192 Materials. A figure in tonnes means no average is saved for that line \u2014 click it to set one just for the stocktake. <b>SCADA</b> = bales the baler counted that week, from the daily baler email (\u2013 means no report or no baler count for that line).${otherOut.length ? ' <b>Not matched to a line:</b> ' + otherOut.map(([p, t]) => esc(p) + ' (' + (Math.round(t * 10) / 10) + ' t)').join(', ') + '.' : ''}</div>` : '';
  return `${stkHead()}
    ${!edit ? '<div class="panel" style="padding:8px 12px"><span class="muted">View only \u2014 your login can see the stocktake but not change it.</span></div>' : ''}
    <div class="ch-grid2" style="align-items:start">${stkGroups().map(sect).join('')}</div><div class="muted" style="font-size:12.5px;margin:2px 4px 6px">The (tonnes) beside a count is the bales times that line\u2019s average bale weight (Setup \u2192 Materials, or the figure set by clicking a Bales out cell). Lines with no average show no tonnes.</div>${outNote}
    <div class="panel" style="padding:12px"><div class="row" style="align-items:center;gap:14px;flex-wrap:wrap">
      <div><label>Notes for this week</label><input id="stk-note" value="${esc(doc.note || '')}" ${edit ? '' : 'disabled'} style="min-width:min(520px,80vw)" onchange="stkNote(this.value)" placeholder="Anything worth remembering about this count"></div>
      <div class="spacer"></div>
      <div><b>MRF + CRS total: ${grand}</b> ${grandP == null ? '' : '<span class="muted">(last ' + grandP + ')</span> ' + chg(grand, grandP)}</div>
      <div id="stk-status" class="muted" style="min-width:150px;text-align:right">${doc.at ? 'Saved ' + new Date(doc.at).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) + (doc.by ? ' by ' + esc(doc.by) : '') : (stkDoc(STK.date) ? '' : 'Not counted yet')}</div>
    </div></div>`;
}

function stkSet(inp){
  const k = inp.dataset.k, t = inp.value.trim(), v = stkEval(t);
  if (Number.isNaN(v)){ toast('Numbers only (you can add them: 22+23)'); stkDraw(); return; }
  const doc = STK.weeks.get('w-' + STK.date) || { date: STK.date, counts: {}, exprs: {} }; doc.counts = doc.counts || {}; doc.exprs = doc.exprs || {};
  if (v == null){ delete doc.counts[k]; delete doc.exprs[k]; } else { doc.counts[k] = v; if (/^\d+(\.\d+)?$/.test(t)) delete doc.exprs[k]; else doc.exprs[k] = t; }
  STK.weeks.set('w-' + STK.date, doc); stkQueue();
  stkDraw();                    // redraw totals, then carry on down the list
  if (document.activeElement === document.body || !document.activeElement.dataset.k){ const all = [...document.querySelectorAll('#main input[data-k]')], i = all.findIndex(x => x.dataset.k === k); if (all[i + 1] && !stkTouch) all[i + 1].focus(); }
}
const stkTouch = typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches;
function stkStep(k, d){ const doc = STK.weeks.get('w-' + STK.date) || { date: STK.date, counts: {}, exprs: {} }; doc.counts = doc.counts || {}; doc.exprs = doc.exprs || {};
  doc.counts[k] = Math.max(0, (doc.counts[k] || 0) + d); delete doc.exprs[k]; STK.weeks.set('w-' + STK.date, doc); stkQueue(); stkDraw(); }
function stkNote(v){ const doc = STK.weeks.get('w-' + STK.date) || { date: STK.date, counts: {}, exprs: {} }; doc.note = v.trim(); STK.weeks.set('w-' + STK.date, doc); stkQueue(); }
function stkQueue(){ const s = $('#stk-status'); if (s) s.textContent = 'Saving\u2026'; clearTimeout(STK.timer); const date = STK.date; STK.timer = setTimeout(() => stkSave(date), 500); }
async function stkSave(date){
  const doc = STK.weeks.get('w-' + date); if (!doc) return; const u = stkMe();
  doc.by = u ? (u.name || u.email || '') : ''; doc.at = Date.now();
  try { await stkApi('PUT', '/d/stocktakes/' + encodeURIComponent('w-' + date), { data: doc }); const s = $('#stk-status'); if (s && STK.date === date) s.textContent = 'Saved \u2713'; }
  catch (e){ toast('Could not save the stocktake: ' + (e.message || e)); const s = $('#stk-status'); if (s) s.textContent = 'NOT saved'; }
}

async function stkPutSetup(groups){ STK.setup = { groups }; await stkApi('PUT', '/d/stocktakes/setup', { data: STK.setup }); stkDraw(); }
async function stkAddLine(gi){
  const n = (prompt('Name of the new line?') || '').trim(); if (!n) return;
  const g = JSON.parse(JSON.stringify(stkGroups())); if (g[gi].lines.some(l => l.toLowerCase() === n.toLowerCase())) return toast('That line is already there');
  g[gi].lines.push(n); try { await stkPutSetup(g); } catch (e){ toast('Could not save: ' + e.message); }
}
async function stkDelLine(gi, li){
  const g = JSON.parse(JSON.stringify(stkGroups())), n = g[gi].lines[li];
  if (!confirm('Remove "' + n + '" from the stocktake list?\n\nPast weeks keep their counts. It just stops showing on the count sheet.')) return;
  g[gi].lines.splice(li, 1); try { await stkPutSetup(g); } catch (e){ toast('Could not save: ' + e.message); }
}

/* ---------- history: the last weeks side by side, with a small trend for each line ---------- */
function stkHistHtml(){
  const N = STK.histN || 12, weeks = [...STK.weeks.values()].filter(d => d.date).sort((a, b) => b.date.localeCompare(a.date)).slice(0, N).reverse();
  if (!weeks.length) return stkHead() + '<div class="panel"><p>No weeks saved yet.' + (AX.role === 'admin' ? ' You can bring the old spreadsheet\u2019s history in with the button below.' : '') + '</p>' + stkImportBtn() + '</div>';
  const spark = vals => { const v = vals.map(x => x == null ? null : x), n = v.filter(x => x != null); if (n.length < 2) return ''; const mx = Math.max(...n), mn = Math.min(...n), W = 90, H = 20, step = W / (v.length - 1);
    const pts = v.map((x, i) => x == null ? null : [i * step, H - 2 - (mx === mn ? 8 : (x - mn) / (mx - mn) * (H - 4))]).filter(Boolean);
    return `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline fill="none" stroke="#6d5bd0" stroke-width="1.6" points="${pts.map(p => p.map(z => z.toFixed(1)).join(',')).join(' ')}"/></svg>`; };
  const rows = stkGroups().map(g => `<tr class="grp"><td colspan="${weeks.length + 2}" style="background:#f3f0ff;font-weight:700">${esc(g.name)}</td></tr>` + g.lines.concat([]).map(l => { const k = stkKey(g.name, l), vals = weeks.map(d => stkVal(d, k));
    return `<tr><td>${esc(l)}</td>${vals.map(v => `<td class="n">${v == null ? '<span class="muted">\u2013</span>' : v}</td>`).join('')}<td>${spark(vals)}</td></tr>`; }).join('') + `<tr class="tot"><td><b>${esc(g.name)} total</b></td>${weeks.map(d => `<td class="n"><b>${stkTotal(d, g)}</b></td>`).join('')}<td>${spark(weeks.map(d => stkTotal(d, g)))}</td></tr>`).join('');
  return `${stkHead()}<div class="panel"><div class="row" style="align-items:center;margin-bottom:8px"><h3 style="margin:0">Last ${weeks.length} weeks</h3><div class="spacer"></div>
      <select onchange="STK.histN=+this.value;stkDraw()">${[8, 12, 26, 52, 104].map(n => `<option value="${n}" ${n === N ? 'selected' : ''}>${n} weeks</option>`).join('')}</select>
      <button onclick="stkExport()">\u2B07 Export (opens in Excel)</button>${stkImportBtn()}</div>
    <div class="tbl-wrap"><table class="sheet" style="white-space:nowrap"><thead><tr><th style="text-align:left">Week ending</th>${weeks.map(d => `<th class="n">${stkShort(d.date)}<small class="muted" style="display:block;font-weight:400">${d.date.slice(0, 4)}</small></th>`).join('')}<th>Trend</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
const stkImportBtn = () => AX.role === 'admin' ? ' <label class="btn small" style="cursor:pointer">Import history\u2026<input type="file" accept=".json" hidden onchange="stkImport(this.files[0]);this.value=\'\'"></label>' : '';

/* a box in the middle of the screen that says what the import is doing, so it never looks like nothing happened */
function stkBox(html){ let b = document.getElementById('stk-box'); if (!b){ b = document.createElement('div'); b.id = 'stk-box'; b.style.cssText = 'position:fixed;inset:0;background:rgba(15,20,30,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px'; document.body.appendChild(b); }
  b.innerHTML = '<div style="background:#fff;border-radius:14px;padding:22px 24px;width:min(440px,100%);box-shadow:0 12px 40px rgba(0,0,0,.3)">' + html + '</div>'; }
const stkBoxClose = () => { const b = document.getElementById('stk-box'); if (b) b.remove(); };
const stkMsg = (title, body) => stkBox('<h3 style="margin:0 0 8px">' + title + '</h3><p style="margin:0 0 14px">' + body + '</p><div style="text-align:right"><button class="primary" onclick="stkBoxClose()">OK</button></div>');
let STK_PENDING = [];
async function stkImport(f){
  if (!f) return; stkBox('<h3 style="margin:0 0 8px">Reading the file\u2026</h3><p class="muted" style="margin:0">' + esc(f.name) + '</p>');
  let j; try { j = JSON.parse(await f.text()); } catch (e){ return stkMsg('That file didn\u2019t work', 'It isn\u2019t a stocktake history file.'); }
  const good = ((j && j.weeks) || []).filter(w => w.date && w.counts), fresh = good.filter(w => !STK.weeks.has('w-' + w.date));
  if (!good.length) return stkMsg('Nothing to import', 'No weeks were found in that file.');
  if (!fresh.length) return stkMsg('Already imported', 'All ' + good.length + ' weeks in that file are already saved, so nothing was changed.');
  STK_PENDING = fresh; const ds = fresh.map(w => w.date).sort();
  stkBox('<h3 style="margin:0 0 8px">Import ' + fresh.length + ' past weeks?</h3><p style="margin:0 0 6px">From ' + stkNice(ds[0]) + ' to ' + stkNice(ds[ds.length - 1]) + '.</p><p class="muted" style="margin:0 0 14px">' + (good.length - fresh.length ? (good.length - fresh.length) + ' weeks already here will be left alone. ' : '') + 'It takes a minute or so \u2014 keep this page open.</p><div style="display:flex;gap:8px;justify-content:flex-end"><button onclick="stkBoxClose()">Cancel</button><button class="primary" onclick="stkImportRun()">Import</button></div>');
}
async function stkImportRun(){
  const list = STK_PENDING.slice(), total = list.length; let done = 0, failed = 0, last = '', next = 0;
  const paint = () => stkBox('<h3 style="margin:0 0 10px">Importing past weeks\u2026</h3><div style="height:12px;background:#e8e6f5;border-radius:8px;overflow:hidden"><div style="height:100%;width:' + Math.round((done + failed) / total * 100) + '%;background:#6d5bd0;transition:width .2s"></div></div><p style="margin:10px 0 0"><b>' + (done + failed) + '</b> of ' + total + (last ? ' <span class="muted">\u2014 week ending ' + stkNice(last) + '</span>' : '') + '</p>' + (failed ? '<p style="color:#b42318;margin:6px 0 0">' + failed + ' failed so far</p>' : '') + '<p class="muted" style="margin:8px 0 0">Keep this page open.</p>');
  paint();
  const one = async w => { for (let t = 0; t < 3; t++){ try { await stkApi('PUT', '/d/stocktakes/' + encodeURIComponent('w-' + w.date), { data: { date: w.date, counts: w.counts, exprs: {}, note: '', by: 'imported from the old spreadsheet', at: Date.now() } }); done++; last = w.date; return; } catch (e){ if (t === 2){ failed++; STK.lastErr = e.message || String(e); } else await new Promise(r => setTimeout(r, 1200 * (t + 1))); } } };
  const worker = async () => { while (next < list.length){ await one(list[next++]); paint(); } };
  await Promise.all([worker(), worker(), worker(), worker()]);
  STK.ready = false; await stkLoad();
  stkBox('<h3 style="margin:0 0 8px">' + (failed ? 'Import finished with problems' : 'Import finished \u2713') + '</h3><p style="margin:0 0 14px"><b>' + done + '</b> of ' + total + ' weeks imported' + (failed ? ', <b style="color:#b42318">' + failed + ' failed</b> (' + esc(STK.lastErr || '') + '). Run the import again to retry the missing ones \u2014 weeks already saved are skipped.' : '. The History view now goes back to ' + stkNice(([...STK.weeks.values()].map(d => d.date).filter(Boolean).sort())[0]) + '.') + '</p><div style="text-align:right"><button class="primary" onclick="stkBoxClose()">OK</button></div>');
}

/* ---------- bales made: the daily Paper Baler Totals email, added up for the week and set against last week ---------- */
function stkShow(w){ const on = !STK[w]; STK.hist = false; STK.bales = false; STK[w] = on; if (on && w === 'bales'){ STK.balerSeen = false; stkLoadBaler(); } stkDraw(); }      // opening Bales made always fetches the newest reports
async function stkLoadBaler(){
  try { const r = await stkApi('GET', '/c/balerTotals'); STK.baler.clear(); (r.docs || []).forEach(d => STK.baler.set(d.id, d.data)); STK.balerReady = true; STK.balerErr = ''; }
  catch (e){ STK.balerErr = e.message || String(e); STK.balerReady = true; }
  if (view === 'stocktake') stkDraw();
}
const stkModeNo = k => { const m = /Mode (\d+)/i.exec(k); return m ? +m[1] : 999; };
const stkProdName = k => k.replace(/\s*-\s*Mode \d+\s*$/i, '').replace(/^Paper Baler /i, '').replace(/^TIE QUANTITY$/i, 'Ties used');
function stkBalesHtml(){
  if (!STK.balerReady) return stkHead() + '<div class="panel"><p class="muted">Loading the baler totals\u2026</p></div>';
  if (STK.balerErr) return stkHead() + '<div class="panel"><p><b>' + esc(STK.balerErr) + '</b></p><button onclick="STK.balerReady=false;stkLoadBaler();stkDraw()">Try again</button></div>';
  const days = n => Array.from({ length: 7 }, (_, i) => stkAdd(STK.date, i - 6 - n)), thisW = days(0), lastW = days(7), D = d => STK.baler.get(d);
  const sum = (ds, k) => ds.reduce((a, d) => a + ((D(d) && D(d).products[k]) || 0), 0), have = ds => ds.filter(d => D(d)).length;
  const idx = thisW.map((d, i) => D(d) ? i : -1).filter(i => i >= 0), cmpW = idx.length ? idx.map(i => lastW[i]) : lastW, partial = idx.length > 0 && idx.length < 7;      // a week still in progress is set against the same days of last week
  const all = new Set(); [...thisW, ...lastW].forEach(d => D(d) && Object.keys(D(d).products).forEach(k => all.add(k)));
  const PAPER = ['Paper Baler Blend', 'Paper Baler Commercial', 'Paper Baler Mixed Paper', 'Paper Baler OCC'], TOT = 'Paper Baler All Products';
  const others = [...all].filter(k => !PAPER.includes(k) && k !== TOT && !/^TIE/i.test(k)).sort((a, b) => stkModeNo(a) - stkModeNo(b));
  const show = k => STK.zero || sum(thisW, k) || sum(cmpW, k);
  const dayDow = d => new Date(d + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'short' });
  const chg = (n, p) => n === p ? '<span class="muted">0</span>' : `<b style="color:${n > p ? '#16803c' : '#b42318'}">${n > p ? '+' : ''}${n - p}</b>`;
  const row = (k, bold) => { const t = sum(thisW, k), p = sum(cmpW, k); return `<tr ${bold ? 'class="tot"' : ''}><td>${bold ? '<b>' : ''}${esc(k === TOT ? 'All paper' : stkProdName(k))}${bold ? '</b>' : ''}</td>${thisW.map(d => `<td class="n">${D(d) ? (D(d).products[k] == null ? '\u2013' : D(d).products[k]) : '<span class="muted">\u00b7</span>'}</td>`).join('')}<td class="n"><b>${t}</b></td><td class="n muted">${p}</td><td class="n">${chg(t, p)}</td></tr>`; };
  const sect = t => `<tr><td colspan="11" style="background:#f3f0ff;font-weight:700">${t}</td></tr>`;
  const missing = thisW.filter(d => !D(d) && d < stkIso(new Date())), latest = [...STK.baler.keys()].sort().pop(), edit = stkCanEdit();
  const paperRows = [...PAPER, TOT].filter(k => all.has(k) && (k === TOT || show(k))).map(k => row(k, k === TOT)).join(''), otherRows = others.filter(show).map(k => row(k)).join(''), ties = [...all].filter(k => /^TIE/i.test(k)).map(k => row(k)).join('');
  return `${stkHead()}<div class="panel"><div class="row" style="align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:6px"><h3 style="margin:0">Bales made \u2014 ${stkShort(thisW[0])} to ${stkShort(thisW[6])}</h3><div class="spacer"></div>
      <label style="display:inline-flex;gap:5px;align-items:center"><input type="checkbox" ${STK.zero ? 'checked' : ''} onchange="STK.zero=this.checked;stkDraw()"> Show lines with no bales</label>
      ${edit ? `<label class="btn small" style="cursor:pointer">Add a day\u2019s PDF\u2026<input type="file" accept="application/pdf" multiple hidden onchange="stkBalerUpload(this.files);this.value=''"></label>` : ''}</div>
    <p class="muted" style="margin:0 0 8px">From the 8:21am Paper Baler Totals email. Each column is the day the bales were made. ${have(thisW)} of 7 days received this week, ${have(lastW)} of 7 last week${partial ? ' (last week is shown for the same days of the week, so the two are fair to compare)' : ''}${latest ? '; latest report is for ' + stkNice(latest) : ''}.</p>
    ${missing.length ? `<div style="background:#fff7e6;border:1px solid #f3d9a0;border-radius:8px;padding:8px 12px;margin-bottom:8px;font-size:13px"><b>No report yet for:</b> ${missing.map(d => stkNice(d)).join(' \u00b7 ')}. The week total only counts the days that came in.</div>` : ''}
    ${!STK.baler.size ? '<p>No baler reports have come in yet. Once the email is forwarded to the Pi they appear here by themselves, or add a PDF by hand with the button above.</p>' : `<div class="tbl-wrap"><table class="sheet" style="white-space:nowrap"><thead><tr><th style="text-align:left">Product</th>${thisW.map(d => `<th class="n">${dayDow(d)}<small class="muted" style="display:block;font-weight:400">${stkShort(d)}</small></th>`).join('')}<th class="n">This week</th><th class="n">${partial ? 'Last week<small class="muted" style="display:block;font-weight:400">same days</small>' : 'Last week'}</th><th class="n">Change</th></tr></thead><tbody>
      ${paperRows ? sect('Paper balers') + paperRows : ''}${otherRows ? sect('Other products') + otherRows : ''}${ties ? sect('Ties') + ties : ''}</tbody></table></div>`}</div>`;
}
async function stkBalerUpload(files){
  const list = [...files]; if (!list.length) return; let ok = 0, bad = 0, last = '';
  for (let i = 0; i < list.length; i++){
    stkBox('<h3 style="margin:0 0 8px">Adding baler reports\u2026</h3><p style="margin:0">' + (i + 1) + ' of ' + list.length + ' \u2014 ' + esc(list[i].name) + '</p>');
    try { const buf = new Uint8Array(await list[i].arrayBuffer()); let s = ''; for (let k = 0; k < buf.length; k += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(k, k + 0x8000));
      const r = await stkApi('POST', '/ingest/baler', { pdf: btoa(s) }); ok++; last = r.date; } catch (e){ bad++; STK.lastErr = e.message || String(e); }
  }
  await stkLoadBaler();
  stkMsg(bad ? 'Done, with problems' : 'Added \u2713', ok + ' report' + (ok === 1 ? '' : 's') + ' added' + (last ? ' (latest for ' + stkNice(last) + ')' : '') + '.' + (bad ? ' ' + bad + ' failed: ' + esc(STK.lastErr || '') : ''));
}
/* Excel export of the week on screen: every column with its bales and its estimated tonnes, plus Mixed Paper and OCC (bales made from the baler email, bales out from naus) */
function stkExportXlsx(){
  const o = STK.out[STK.date]; if (!STK.balerReady || !o || o.loading){ toast('Still loading the Bales out / SCADA figures, try again in a moment'); return; }
  const doc = stkDoc(STK.date) || {}, prev = stkPrev(STK.date), num = v => v == null || v === '' ? '' : v, rows = [], bold = [];
  rows.push(['MRF Stocktake', '']); rows.push(['Week ending', { date: STK.date }]);
  if (doc.note) rows.push(['Notes', doc.note]);
  const head = ['Product', prev ? 'Last ' + prev.date + ' (bales)' : 'Last (bales)', 'Last (t)', 'Count (bales)', 'Count (t)', 'Change (bales)', 'Change (t)', 'Bales out', 'Bales out (t)', 'SCADA (bales)', 'SCADA (t)'];
  const block = (title, items, odd) => {
    rows.push([]); bold.push(rows.length); rows.push([title]); bold.push(rows.length); rows.push(head);
    const T = { p: 0, v: 0, c: 0, o: 0, s: 0, pt: [], vt: [], ct: [], ot: [], st: [] }, has = { p: 0, c: 0, o: 0, s: 0 };
    items.forEach(it => {
      rows.push([it.name, num(it.p), num(it.pt), num(it.v), num(it.vt), num(it.ch), num(it.cht), num(it.o), num(it.ot), num(it.s), num(it.st)]);
      [['p', it.p], ['v', it.v], ['c', it.ch], ['o', it.o], ['s', it.s]].forEach(([k, x]) => { if (x != null && x !== ''){ T[k] += x; if (has[k] !== undefined) has[k] = 1; } });
      T.pt.push(it.pt); T.vt.push(it.vt); T.ct.push(it.cht); T.ot.push(it.ot); T.st.push(it.st);
    });
    if (items.length > 1){ bold.push(rows.length); rows.push(['Total', has.p ? T.p : '', num(stkSumT(T.pt)), T.v || items.some(i => i.v != null) ? T.v : '', num(stkSumT(T.vt)), has.c ? T.c : '', num(stkSumT(T.ct)), has.o ? T.o : '', num(stkSumT(T.ot)), has.s ? T.s : '', num(stkSumT(T.st))]); }
  };
  stkGroups().forEach(g => {
    block(g.name + (g.odd ? ' (random bales lying around)' : ''), g.lines.map(l => {
      const k = stkKey(g.name, l), v = stkVal(doc, k), p = prev ? stkVal(prev, k) : null, oc = g.odd ? { n: null, t: null } : stkOutCell(k), sc = g.odd ? { n: null } : stkScadaCell(k);
      return { name: l, p, pt: stkTon(p, k), v, vt: stkTon(v, k), ch: v != null && p != null ? v - p : null, cht: stkChgTon(v, p, k), o: oc.n, ot: oc.t, s: sc.n, st: sc.n == null ? null : stkTon(sc.n, k) };
    }), g.odd);
  });
  const scadaPaper = prod => { const days = Array.from({ length: 7 }, (_, i) => stkAdd(STK.date, i - 6)).map(d => STK.baler.get(d)).filter(Boolean); if (!days.length) return null; let n = 0, has = false; days.forEach(d => { if (d.products && d.products[prod] != null){ n += d.products[prod]; has = true; } }); return has ? n : null; };
  block('Paper (not counted in the stocktake: bales made from the baler email, bales out from naus)', [['Mixed Paper', 'Paper Baler Mixed Paper'], ['OCC', 'Paper Baler OCC']].map(([l, bp]) => {
    const k = 'Paper|' + l, oc = stkOutCell(k), n = scadaPaper(bp);
    return { name: l, p: null, v: null, ch: null, o: oc.n, ot: oc.n != null && oc.t != null ? oc.t : (oc.txt && /t$/.test(String(oc.txt)) ? parseFloat(oc.txt) : null), s: n, st: n == null ? null : stkTon(n, k) };
  }), false);
  rows.push([]); rows.push(['Tonnes in brackets on screen and the (t) columns are bales times the average bale weight from Setup \u2192 Materials (or the figure set by clicking a Bales out cell); lines with no saved average have no tonnes. Bales out shown with a ~ on screen are worked out from the weight sent out. Bales out (t) is the naus weight.']);
  downloadXlsx('MRF Stocktake week ending ' + STK.date + '.xlsx', [{ name: 'Stocktake', rows, widths: [34, 16, 10, 14, 10, 14, 11, 11, 13, 13, 11], boldRows: bold, titleRows: [0] }]);
}
function stkExport(){
  const weeks = [...STK.weeks.values()].filter(d => d.date).sort((a, b) => a.date.localeCompare(b.date)), q = s => '"' + String(s).replace(/"/g, '""') + '"';
  const lines = [['Group', 'Product', ...weeks.map(d => d.date)].map(q).join(',')];
  const seen = new Set(); stkGroups().forEach(g => { const all = new Set(g.lines); weeks.forEach(d => Object.keys(d.counts || {}).forEach(k => { if (k.startsWith(g.name + '|')) all.add(k.slice(g.name.length + 1)); })); all.forEach(l => lines.push([g.name, l, ...weeks.map(d => { const v = stkVal(d, stkKey(g.name, l)); return v == null ? '' : v; })].map(q).join(','))); });
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' })); a.download = 'MRF-stocktake.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
