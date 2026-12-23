/* stocktake.js — the Monday-morning MRF yard count (replaces the "Stocktake - Physical" sheet).
   Walk the yard, count every bale, type the number against each product. Types sums too: 22+23+26.
   Stored on the Pi in the stocktakes collection:
     'w-YYYY-MM-DD'  { date:'YYYY-MM-DD' (the Sunday the week ends), counts:{ 'MRF|HDPE Clear': 24, … }, exprs:{ key:'22+2' }, note, by, at }
     'setup'         { groups:[ { name, lines:[…] } ] }   (the list of lines; editors can add and remove lines)
   Nothing is ever deleted from old weeks when a line is removed from the list. */
const STK = { weeks: new Map(), setup: null, date: '', err: '', ready: false, hist: false, timer: null, saved: '', bound: false };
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
function stkAuth(u){ if (!(u && !u.isAnonymous)){ STK.ready = false; STK.weeks.clear(); STK.setup = null; STK.date = ''; } if (view === 'stocktake') renderStocktake(); }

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
  el.innerHTML = STK.hist ? stkHistHtml() : stkCountHtml();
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
    <button onclick="STK.hist=${!STK.hist};stkDraw()">${STK.hist ? '\u2190 Back to count' : '\u{1F4C8} History'}</button>
  </div>`;
}
function stkSetDate(v){ if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return; const d = new Date(v + 'T12:00:00'); d.setDate(d.getDate() - d.getDay()); STK.date = stkIso(d); stkDraw(); }
function stkWeek(n){ STK.date = stkAdd(STK.date, n); stkDraw(); }

function stkCountHtml(){
  const doc = stkDoc(STK.date) || {}, prev = stkPrev(STK.date), edit = stkCanEdit(), cnt = doc.counts || {}, ex = doc.exprs || {};
  const grand = stkGroups().filter(g => !g.odd).reduce((a, g) => a + stkTotal(doc, g), 0), grandP = prev ? stkGroups().filter(g => !g.odd).reduce((a, g) => a + stkTotal(prev, g), 0) : null;
  const chg = (n, p) => p == null || n == null ? '' : (n - p === 0 ? '<span class="muted">0</span>' : `<b style="color:${n - p > 0 ? '#16803c' : '#b42318'}">${n - p > 0 ? '+' : ''}${Math.round((n - p) * 100) / 100}</b>`);
  const sect = (g, gi) => `<div class="panel" style="padding:12px">
    <div class="row" style="align-items:center;margin-bottom:6px"><h3 style="margin:0">${esc(g.name)}${g.odd ? ' <span class="muted" style="font-weight:400;font-size:13px">\u2014 random bales lying around, noted so they aren\u2019t forgotten</span>' : ''}</h3><div class="spacer"></div>
      ${edit ? `<button class="small" onclick="stkAddLine(${gi})">+ Add line</button>` : ''}</div>
    <table class="sheet" style="width:100%"><thead><tr><th style="text-align:left">Product</th><th class="n" style="width:90px">${prev ? 'Last (' + stkShort(prev.date) + ')' : 'Last'}</th><th style="width:210px;text-align:center">Count</th><th class="n" style="width:70px">Change</th></tr></thead><tbody>
    ${g.lines.map((l, li) => { const k = stkKey(g.name, l), v = stkVal(doc, k), p = prev ? stkVal(prev, k) : null, shown = ex[k] != null ? ex[k] : v == null ? '' : v;
      return `<tr><td>${esc(l)}</td><td class="n muted">${p == null ? '\u2013' : p}</td>
        <td style="text-align:center;white-space:nowrap">${edit ? `<button class="small" onclick="stkStep('${esc(k).replace(/'/g, "\\'")}',-1)" tabindex="-1">\u2212</button> ` : ''}<input data-k="${esc(k)}" value="${esc(shown)}" ${edit ? '' : 'disabled'} inputmode="tel" autocomplete="off" placeholder="\u2013" style="width:80px;text-align:center;font-size:17px;font-weight:600" onchange="stkSet(this)" onfocus="this.select()">${edit ? ` <button class="small" onclick="stkStep('${esc(k).replace(/'/g, "\\'")}',1)" tabindex="-1">+</button>` : ''}</td>
        <td class="n">${chg(v, p)}</td></tr>`; }).join('')}
    </tbody><tfoot><tr class="tot"><td><b>Total</b></td><td class="n muted">${prev ? stkTotal(prev, g) : '\u2013'}</td><td style="text-align:center"><b>${stkTotal(doc, g)}</b></td><td class="n">${chg(stkTotal(doc, g), prev ? stkTotal(prev, g) : null)}</td></tr></tfoot></table>
    ${edit && g.lines.length ? `<div class="muted" style="margin-top:6px;font-size:12px">Remove a line: ${g.lines.map((l, li) => `<a href="#" onclick="stkDelLine(${gi},${li});return false" style="margin-right:8px;color:inherit;opacity:.65">\u2715 ${esc(l)}</a>`).join('')}</div>` : ''}
  </div>`;
  return `${stkHead()}
    ${!edit ? '<div class="panel" style="padding:8px 12px"><span class="muted">View only \u2014 your login can see the stocktake but not change it.</span></div>' : ''}
    <div class="ch-grid2" style="align-items:start">${stkGroups().map(sect).join('')}</div>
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

async function stkImport(f){
  if (!f) return; let j; try { j = JSON.parse(await f.text()); } catch (e){ return toast('That isn\u2019t a stocktake history file'); }
  const weeks = (j && j.weeks) || []; if (!weeks.length) return toast('No weeks found in that file');
  const fresh = weeks.filter(w => w.date && w.counts && !STK.weeks.has('w-' + w.date));
  if (!confirm('Bring in ' + fresh.length + ' past weeks (' + (weeks.length - fresh.length) + ' already here are left alone)?')) return;
  let n = 0; toast('Importing\u2026');
  for (const w of fresh){ try { await stkApi('PUT', '/d/stocktakes/' + encodeURIComponent('w-' + w.date), { data: { date: w.date, counts: w.counts, exprs: {}, note: '', by: 'imported from the old spreadsheet', at: Date.now() } }); n++; } catch (e){ toast('Stopped after ' + n + ': ' + e.message); break; } }
  STK.ready = false; await stkLoad(); toast('Imported ' + n + ' weeks');
}
function stkExport(){
  const weeks = [...STK.weeks.values()].filter(d => d.date).sort((a, b) => a.date.localeCompare(b.date)), q = s => '"' + String(s).replace(/"/g, '""') + '"';
  const lines = [['Group', 'Product', ...weeks.map(d => d.date)].map(q).join(',')];
  const seen = new Set(); stkGroups().forEach(g => { const all = new Set(g.lines); weeks.forEach(d => Object.keys(d.counts || {}).forEach(k => { if (k.startsWith(g.name + '|')) all.add(k.slice(g.name.length + 1)); })); all.forEach(l => lines.push([g.name, l, ...weeks.map(d => { const v = stkVal(d, stkKey(g.name, l)); return v == null ? '' : v; })].map(q).join(','))); });
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv' })); a.download = 'MRF-stocktake.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
