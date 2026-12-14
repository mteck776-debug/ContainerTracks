/* Cleanaway tab: live map + list of the Cleanaway (ECHO) trucks.
   The home helper (server/allotrac) posts positions to Firestore  cleanaway/trucks  about once a minute;
   the office chooses which trucks to show (cleanaway/picks). Leaflet + OpenStreetMap draw the map. */
/* two sources share this tab: 'cleanaway' (ECHO) and 'mams' (Allotrac/Coex). Per-source data sits in SRCDATA; CLEAN.x reads the active one. */
const CL_PER = ['trucks', 'at', 'checked', 'ok', 'error', 'picks', 'sched', 'regos', 'visits', 'vDay'];
const CL_NEW = () => ({ trucks: [], at: 0, checked: 0, ok: true, error: '', picks: null, sched: {}, regos: {}, visits: {}, vDay: '' });
const SRCDATA = { cleanaway: CL_NEW(), mams: CL_NEW() };
let CL_SRC = 'cleanaway'; try { if (localStorage.getItem('trk-src') === 'mams') CL_SRC = 'mams'; } catch (e) {}
const CLEAN = new Proxy({ unsub: null, map: null, layer: null, markers: {}, fitted: false, panel: false, err: '', sel: null, yard: null, setYard: false, yardCircle: null }, {
  get: (t, k) => CL_PER.includes(k) ? SRCDATA[CL_SRC][k] : t[k],
  set: (t, k, v) => { if (CL_PER.includes(k)) SRCDATA[CL_SRC][k] = v; else t[k] = v; return true; }
});
const CL_LABEL = { cleanaway: 'Cleanaway', mams: 'MAMS' };
const clDocIds = () => CL_SRC === 'mams' ? { trucks: 'mams', picks: 'picks-mams', visits: 'visits-mams-' } : { trucks: 'trucks', picks: 'picks', visits: 'visits-' };

function cleanawayListen(){
  if (CLEAN.unsub || !CLOUD || !CLOUD.loaded) return;
  const { F, db } = CLOUD;
  CLEAN.unsub = true;      // set first: a snapshot can arrive before onSnapshot returns
  const un = F.onSnapshot(F.collection(db, 'cleanaway'), snap => {
    snap.forEach(d => {
      const x = d.data();
      if (d.id === 'settings') CLEAN.yard = x.yard && x.yard.lat != null ? x.yard : null;
      [['cleanaway', 'trucks', 'picks', 'visits-', 'regos'], ['mams', 'mams', 'picks-mams', 'visits-mams-', null]].forEach(([src, tid, pid, vp, rid]) => {
        const D = SRCDATA[src];
        if (d.id === tid){ D.trucks = x.trucks || D.trucks; D.at = x.at || D.at; D.checked = x.checked || 0; D.ok = x.ok !== false; D.error = x.error || ''; if (src === 'mams') D.regos = Object.fromEntries((D.trucks || []).filter(t => t.rego).map(t => [t.name, t.rego])); }
        if (d.id === pid){ D.picks = Array.isArray(x.names) ? x.names : null; D.sched = x.days && typeof x.days === 'object' ? x.days : {}; }
        if (rid && d.id === rid) D.regos = x.map || {};
        if (d.id.startsWith(vp) && !(src === 'cleanaway' && d.id.startsWith('visits-mams-'))) D.visits[d.id.slice(vp.length)] = x.visits || [];
      });
    });
    CLEAN.err = '';
    if (view === 'cleanaway') cleanawayRefresh();
  }, e => {
    CLEAN.unsub = null;
    CLEAN.err = e.code === 'permission-denied' ? 'Firebase refused access to the Cleanaway data. Publish the latest firestore.rules (Firestore Database → Rules) so it includes "cleanaway".' : (e.message || String(e));
    if (view === 'cleanaway') renderCleanaway();
  });
  if (CLEAN.unsub) CLEAN.unsub = un;
}
function cleanawayLoadLeaflet(){
  if (window.L) return Promise.resolve();
  if (CLEAN._ll) return CLEAN._ll;
  return CLEAN._ll = new Promise((ok, no) => {
    const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css'; document.head.appendChild(css);
    const js = document.createElement('script'); js.src = 'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js';
    js.onload = ok; js.onerror = () => { CLEAN._ll = null; no(new Error('Could not load the map library (are you online?)')); }; document.head.appendChild(js);
  });
}
/* which trucks show on a weekday (0 = Sunday): that day's own list if the office made one, else the default list, else all */
const CL_DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const cleanawayNamesFor = dow => { const d = CLEAN.sched && CLEAN.sched[dow]; if (Array.isArray(d) && d.length) return d; return CLEAN.picks && CLEAN.picks.length ? CLEAN.picks : null; };
const cleanawayShown = () => {
  const all = CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name)), names = cleanawayNamesFor(new Date().getDay());
  return names ? all.filter(t => names.includes(t.name)) : all;
};
function cleanawayState(t){
  const mins = t.seen ? Math.round((Date.now() - t.seen) / 60000) : 99999;
  if (mins > 60) return { k: 'stale', c: '#9ca3af', label: 'No signal ' + (mins < 1440 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d'), mins };
  if (t.speed > 2) return { k: 'move', c: '#16a34a', label: CL_SRC === 'mams' ? 'Moving' : 'Moving ' + Math.round(t.speed) + ' km/h', mins };
  return { k: 'stop', c: '#d97706', label: 'Stopped', mins };
}
const cleanawayToday = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const cleanawayHM = ms => ms ? new Date(ms).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }) : '';
let CL_LBL = 'fleet'; try { CL_LBL = localStorage.getItem('trk-lbl') || 'fleet'; } catch (e) {}
const cleanawayLabel = t => CL_LBL === 'rego' ? (cleanawayRego(t.name) || 'n/a') : CL_LBL === 'name' ? (t.driver || t.name) : t.name;
function cleanawayLbl(k){ CL_LBL = k; try { localStorage.setItem('trk-lbl', k); } catch (e) {} const b = document.getElementById('cl-lblbox'); if (b) b.innerHTML = cleanawayLblBtns(); cleanawayDrawMap(); }
const cleanawayLblBtns = () => '<small style="color:#64748b">Map labels</small> ' + [['fleet', 'Fleet no.'], ['name', 'Name'], ['rego', 'Rego']].map(([k, l]) => `<button onclick="cleanawayLbl('${k}')" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_LBL === k ? '#1d4ed8' : '#eef1f4'};color:${CL_LBL === k ? '#fff' : '#334155'}">${l}</button>`).join(' ');
const cleanawayRego = n => CLEAN.regos[n] || '';
const cleanawayAgo = m => m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';

function renderCleanaway(){
  (function(){ if (document.getElementById('cl-css')) return; const st = document.createElement('style'); st.id = 'cl-css'; st.textContent =
'.cl-grid{display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px}.cl-mapbox{height:72vh;min-height:420px;position:relative;z-index:0;isolation:isolate}.cl-listbox{max-height:72vh;overflow:auto}' +
'@media(max-width:800px){.cl-grid{grid-template-columns:1fr}.cl-mapbox{height:62vh;min-height:340px}.cl-listbox{max-height:none;overflow:visible}' +
'.cl-mapbox .leaflet-control-zoom a{width:40px;height:40px;line-height:40px;font-size:22px}.cl-mapbox div[style*="border-radius:12px"]{font-size:15px!important;padding:6px 10px!important}' +
'#main .panel{padding:8px!important}#cl-lblbox button,#main .cl-grid~div button,#main select{min-height:36px}}'; document.head.appendChild(st); })();

  if (!CLOUD){ $('#main').innerHTML = `<div class="panel"><h2>Cleanaway trucks</h2><p>This needs the shared Firebase database (firebase-config.js).</p></div>`; return; }
  cleanawayListen();
  CLEAN.map = null; CLEAN.markers = {}; CLEAN.fitted = false;
  $('#main').innerHTML = `<div class="panel" style="padding:10px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <h2 style="margin:0">Trackers</h2>
      <span style="display:inline-flex;gap:4px;background:#eef1f4;border-radius:10px;padding:3px">${['cleanaway', 'mams'].map(k => `<button onclick="cleanawaySrc('${k}')" style="border:0;border-radius:8px;padding:6px 16px;font-weight:700;cursor:pointer;background:${CL_SRC === k ? '#1d4ed8' : 'transparent'};color:${CL_SRC === k ? '#fff' : '#334155'}">${CL_LABEL[k]}</button>`).join('')}</span>
      <span id="cl-status"></span><span id="cl-lblbox" style="display:inline-flex;gap:4px;align-items:center">${cleanawayLblBtns()}</span><span style="flex:1"></span>
      ${YARD ? '' : '<button id="cl-yardbtn" onclick="cleanawayYardMode()">Set Recovery Way spot</button><button id="cl-pick" onclick="CLEAN.panel=!CLEAN.panel;cleanawayDrawList()">Choose trucks' + (CL_SRC === 'mams' ? '' : ' &amp; regos') + '</button>'}
    </div>
    <div id="cl-err" class="bad" style="color:#b91c1c;margin:4px 0"></div>
    <div id="cl-pickbox"></div>
    <div class="cl-grid">
      <div id="cl-map" class="cl-mapbox" style="border-radius:8px;border:1px solid #cbd5e1;background:#e5e7eb"></div>
      <div id="cl-list" class="cl-listbox"></div>
    </div>
    <div id="cl-visits" style="margin-top:12px"></div></div>`;
  cleanawayLoadLeaflet().then(() => {
    const el = document.getElementById('cl-map'); if (!el || view !== 'cleanaway') return;
    CLEAN.map = L.map(el).setView([-16.92, 145.77], 10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(CLEAN.map);
    CLEAN.layer = L.layerGroup().addTo(CLEAN.map);
    CLEAN.map.on('click', e => { if (!CLEAN.setYard) return; CLEAN.setYard = false; cleanawaySaveYard({ lat: +e.latlng.lat.toFixed(6), lon: +e.latlng.lng.toFixed(6), r: CLEAN.yard ? CLEAN.yard.r : 200 }); });
    cleanawayRefresh();
  }).catch(e => { const x = document.getElementById('cl-err'); if (x) x.textContent = e.message; cleanawayDrawList(); });
  cleanawayDrawList(); cleanawayDrawVisits();
}
function cleanawaySrc(k){ if (k === CL_SRC) return; CL_SRC = k; try { localStorage.setItem('trk-src', k); } catch (e) {} CLEAN.sel = null; CLEAN.panel = false; renderCleanaway(); }
function cleanawayRefresh(){
  if (!document.getElementById('cl-map')) return renderCleanaway();
  cleanawayDrawList(); cleanawayDrawMap(); cleanawayDrawVisits();
}
function cleanawayDrawMap(){
  if (!CLEAN.map || !CLEAN.layer) return;
  CLEAN.layer.clearLayers();
  if (CLEAN.yard){
    L.circle([CLEAN.yard.lat, CLEAN.yard.lon], { radius: CLEAN.yard.r || 200, color: '#1d4ed8', weight: 2, fillOpacity: .08, interactive: false }).addTo(CLEAN.layer);
    L.marker([CLEAN.yard.lat, CLEAN.yard.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div style="display:inline-block;transform:translate(-50%,-130%);background:#1d4ed8;color:#fff;font:700 11px system-ui,sans-serif;padding:3px 6px;border-radius:6px;white-space:nowrap">Recovery Way</div>' }) }).addTo(CLEAN.layer);
  }
  const pts = [];
  cleanawayShown().forEach(t => {
    const st = cleanawayState(t), sel = CLEAN.sel === t.name;
    const icon = L.divIcon({ className: '', iconSize: [0, 0], html: `<div style="display:inline-block;transform:translate(-50%,-50%);white-space:nowrap;background:${st.c};color:#fff;font:700 12px/1 system-ui,sans-serif;padding:4px 7px;border-radius:12px;border:${sel ? '3px solid #1d4ed8' : '2px solid #fff'};box-shadow:0 1px 4px #0006">${esc(cleanawayLabel(t))}</div>` });
    const m = L.marker([t.lat, t.lon], { icon, zIndexOffset: sel ? 1000 : 0 }).addTo(CLEAN.layer);
    m.bindTooltip(`<b>${esc(t.name)}</b> ${esc(t.type)}${cleanawayRego(t.name) ? '<br>Rego ' + esc(cleanawayRego(t.name)) : ''}<br>${st.label}${t.street ? '<br>' + esc(t.street) : ''}<br>Seen ${cleanawayAgo(st.mins)}`);
    m.on('click', () => { CLEAN.sel = t.name; cleanawayRefresh(); });
    pts.push([t.lat, t.lon]);
  });
  if (!CLEAN.fitted && pts.length){ CLEAN.fitted = true; CLEAN.map.fitBounds(pts, { padding: [40, 40], maxZoom: 13 }); }
}
function cleanawayDrawList(){
  const s = document.getElementById('cl-status'); if (!s) return;
  const age = CLEAN.at ? Math.round((Date.now() - CLEAN.at) / 60000) : null, chk = CLEAN.checked ? Math.round((Date.now() - CLEAN.checked) / 60000) : null;
  s.innerHTML = !CLEAN.at ? '<span class="pill warn">Waiting for the first update from the home server</span>'
    : (chk != null && chk > 5) ? `<span class="pill warn" title="Positions below are from the last successful update">Home server not checking · last update ${cleanawayAgo(age)}</span>`
    : !CLEAN.ok ? `<span class="pill warn" title="${esc(CLEAN.error)}">${CL_SRC === 'mams' ? 'Allotrac' : 'ECHO'} problem · last update ${cleanawayAgo(age)}</span>`
    : `<span class="pill" style="background:#e5f4ea;color:var(--good)">● Updated ${cleanawayAgo(age)}</span>`;
  const e = document.getElementById('cl-err'); if (e) e.textContent = CLEAN.err || (!CLEAN.ok && CLEAN.error ? (CL_SRC === 'mams' ? 'Allotrac: ' : 'ECHO: ') + CLEAN.error : '');
  /* office: choose which trucks show */
  const pb = document.getElementById('cl-pickbox');
  if (pb) pb.innerHTML = (CLEAN.panel && !YARD) ? `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:8px;margin-bottom:8px">
      <div style="margin-bottom:6px"><b>Which trucks should the office and yard see?</b>${CL_SRC === 'mams' ? '' : ` <small>(type each truck's rego in its box)</small>`} <small>${cleanawayEdList().length ? cleanawayEdList().length + ' chosen' : (CL_ED === 'all' ? 'None chosen yet, so all are shown' : 'None chosen, so this day uses the default list')}</small>
        <button style="margin-left:8px" onclick="cleanawayPickAll()">${CL_ED === 'all' ? 'Show all' : 'Use default list'}</button>
        ${CLEAN.yard ? `<span style="margin-left:16px">Recovery Way radius <input type="number" min="50" max="1000" step="50" value="${CLEAN.yard.r || 200}" onchange="cleanawayRadius(this.value)" style="width:80px"> m</span>` : ''}</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><small style="color:#64748b">Edit the list for</small>${[['all', 'Default (every day)']].concat([1, 2, 3, 4, 5, 6, 0].map(d => [String(d), CL_DOW[d] + ((CLEAN.sched[d] || []).length ? ' (' + CLEAN.sched[d].length + ')' : '')])).map(([k, l]) => `<button onclick="cleanawayEdDay('${k}')" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_ED === k ? '#1d4ed8' : '#eef1f4'};color:${CL_ED === k ? '#fff' : '#334155'}">${l}</button>`).join(' ')}<small style="color:#64748b">A day with trucks ticked shows only those; other days use the default list.</small></div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 14px">${CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t =>
        `<span style="white-space:nowrap"><label><input type="checkbox" ${cleanawayEdList().includes(t.name) ? 'checked' : ''} onchange="cleanawayPick('${esc(t.name)}',this.checked)"> ${esc(t.name)} <small style="color:#64748b">${esc(t.type)}</small></label> ${CL_SRC === 'mams' ? '' : `<input value="${esc(cleanawayRego(t.name))}" placeholder="rego" onchange="cleanawayRegoSet('${esc(t.name)}',this.value)" style="width:90px;text-transform:uppercase">`}</span>`).join('') || '<small>No trucks received yet.</small>'}</div></div>` : '';
  const list = cleanawayShown();
  document.getElementById('cl-list').innerHTML = list.length ? list.map(t => {
    const st = cleanawayState(t), sel = CLEAN.sel === t.name;
    return `<div onclick="cleanawayFocus('${esc(t.name)}')" style="cursor:pointer;padding:8px;border:1px solid ${sel ? '#1d4ed8' : '#e2e8f0'};border-radius:8px;margin-bottom:6px;background:${sel ? '#eff6ff' : '#fff'};opacity:${st.k === 'stale' ? .6 : 1}">
      <div style="display:flex;align-items:center;gap:8px"><i style="width:12px;height:12px;border-radius:50%;background:${st.c};display:inline-block"></i><b>${esc(t.name)}</b>${cleanawayRego(t.name) ? `<span style="font-weight:600;background:#f1f5f9;border-radius:5px;padding:1px 6px">${esc(cleanawayRego(t.name))}</span>` : ''}<small style="color:#64748b">${esc(t.type)}</small><span style="flex:1"></span><small>${cleanawayAgo(st.mins)}</small></div>
      <div style="font-size:13px;margin-top:2px">${st.label}${t.street ? ' · ' + esc(t.street) : ''}</div>
      ${t.driver ? `<div style="font-size:12px;color:#334155">${esc(t.driver)}${CL_SRC !== 'mams' || t.loggedOn === undefined ? '' : ` <span style="color:${t.loggedOn ? '#16a34a' : '#9ca3af'}">${t.loggedOn ? '● logged on' : '○ logged off'}</span>`}${t.round ? ` <span style="color:#64748b">· ${esc(t.round)}</span>` : ''}</div>` : ''}
      ${t.job ? `<div style="font-size:12px;color:#64748b">${esc(t.job)}</div>` : ''}
      ${t.total ? `<div style="font-size:12px;color:#64748b">Round ${t.done ?? 0} / ${t.total} jobs</div>` : ''}</div>`;
  }).join('') : `<p style="color:#64748b">${CLEAN.at ? 'No trucks to show.' : 'No positions yet.'}</p>`;
}
let CL_VT = 'all';
const CL_CLASSES = [['all', 'All', null], ['front', 'Front lifts', /front/i], ['side', 'Side lifts', /side/i], ['back', 'Back lifts', /back|rear/i]];
const cleanawayVType = v => { const t = (CLEAN.trucks || []).find(x => x.name === v.n); return v.ty || (t && t.type) || ''; };
const cleanawayVDriver = v => v.d || (new Date(v.in).toDateString() === new Date().toDateString() ? ((CLEAN.trucks || []).find(x => x.name === v.n) || {}).driver || '' : '');
function cleanawayVT(k){ CL_VT = k; cleanawayDrawVisits(); }
function cleanawayDrawVisits(){
  const box = document.getElementById('cl-visits'); if (!box) return;
  if (!CLEAN.yard){ box.innerHTML = YARD ? '' : '<div style="padding:10px;border:1px dashed #cbd5e1;border-radius:8px;color:#64748b">To count trips to Recovery Way, press <b>Set Recovery Way spot</b> and click the yard on the map. The home server then counts each truck\'s visits every day.</div>'; return; }
  const today = cleanawayToday();
  const days = Object.keys(CLEAN.visits).concat(CLEAN.visits[today] ? [] : [today]).sort().reverse().slice(0, 30);
  const day = days.includes(CLEAN.vDay) ? CLEAN.vDay : today;
  const shownFor = d => { const nm = cleanawayNamesFor(new Date(d + 'T12:00').getDay()); return { has: n => !nm || nm.includes(n) }; };
  const shown = shownFor(day);
  const cls = (CL_CLASSES.find(c => c[0] === CL_VT) || CL_CLASSES[0])[2];
  const ok = v => shown.has(v.n) && (!cls || cls.test(cleanawayVType(v)));
  const list = (CLEAN.visits[day] || []).filter(ok).sort((a, b) => a.in - b.in);
  const per = {}; list.forEach(v => per[v.n] = (per[v.n] || 0) + 1);
  const sum = d => { const sh = shownFor(d); return (CLEAN.visits[d] || []).filter(v => sh.has(v.n) && (!cls || cls.test(cleanawayVType(v)))).length; };
  const dayAll = (CLEAN.visits[day] || []).filter(v => shown.has(v.n));
  const tabs = CL_CLASSES.map(([k, l, re]) => `<button onclick="cleanawayVT('${k}')" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_VT === k ? '#1d4ed8' : '#eef1f4'};color:${CL_VT === k ? '#fff' : '#334155'}">${l} (${re ? dayAll.filter(v => re.test(cleanawayVType(v))).length : dayAll.length})</button>`).join(' ');
  box.innerHTML = `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:10px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><b style="font-size:16px">Recovery Way visits</b>
      <select onchange="CLEAN.vDay=this.value;cleanawayDrawVisits()">${days.map(d => `<option value="${d}" ${d === day ? 'selected' : ''}>${d === today ? 'Today' : new Date(d + 'T12:00').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} (${sum(d)})</option>`).join('')}</select>
      <span style="font-size:20px;font-weight:700">${list.length} visit${list.length === 1 ? '' : 's'}</span><small style="color:#64748b">${Object.keys(per).length} truck${Object.keys(per).length === 1 ? '' : 's'} · within ${CLEAN.yard.r || 200} m of the spot</small></div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:8px">${tabs}</div>
    ${list.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:6px;margin-top:8px">${list.map(v => `<div style="padding:6px 8px;background:#f8fafc;border-radius:6px;font-size:13px"><b>${esc(v.n)}</b> ${esc(cleanawayRego(v.n) || 'n/a')}${cleanawayVDriver(v) ? ' <span style="color:#334155">(' + esc(cleanawayVDriver(v)) + ')</span>' : ''}<br><small style="color:#64748b">${esc(cleanawayVType(v) || 'Unknown type')}</small><br>In ${cleanawayHM(v.in)} · Out ${v.out ? cleanawayHM(v.out) : '<span style="color:#16a34a">on site</span>'}</div>`).join('')}</div>` : '<p style="color:#64748b;margin:8px 0 0">No visits recorded for this day.</p>'}</div>`;
}
function cleanawayYardMode(){ if (YARD) return; CLEAN.setYard = true; const b = document.getElementById('cl-err'); if (b) { b.style.color = '#1d4ed8'; b.textContent = 'Click the yard on the map to set the Recovery Way spot.'; } if (CLEAN.map) CLEAN.map.getContainer().style.cursor = 'crosshair'; }
function cleanawaySaveYard(y){ if (YARD) return;
  if (CLEAN.map) CLEAN.map.getContainer().style.cursor = '';
  CLEAN.yard = y; CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, 'cleanaway', 'settings'), { yard: y }, { merge: true }).catch(cloudErr);
  const b = document.getElementById('cl-err'); if (b) b.textContent = '';
  cleanawayRefresh();
}
function cleanawayRadius(v){ if (YARD) return; const r = Math.max(50, Math.min(1000, +v || 200)); if (CLEAN.yard) cleanawaySaveYard({ ...CLEAN.yard, r }); }
function cleanawayRegoSet(name, v){ if (YARD) return;
  const map = { ...CLEAN.regos }; v = String(v).toUpperCase().replace(/\s+/g, ''); if (v) map[name] = v; else delete map[name];
  CLEAN.regos = map; CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, 'cleanaway', 'regos'), { map }).catch(cloudErr); cleanawayRefresh();
}
function cleanawayFocus(name){
  CLEAN.sel = name; const t = CLEAN.trucks.find(x => x.name === name);
  if (t && CLEAN.map) CLEAN.map.setView([t.lat, t.lon], Math.max(CLEAN.map.getZoom(), 14));
  cleanawayRefresh();
}
let CL_ED = 'all';    // which list the office is editing: 'all' = the default list, or a weekday number
const cleanawayEdList = () => CL_ED === 'all' ? (CLEAN.picks || []) : ((CLEAN.sched || {})[CL_ED] || []);
function cleanawayEdDay(k){ CL_ED = k; cleanawayDrawList(); }
function cleanawaySavePicks(names){ if (YARD) return;
  const ref = CLOUD.F.doc(CLOUD.db, 'cleanaway', clDocIds().picks);
  if (CL_ED === 'all'){ CLEAN.picks = names; CLOUD.F.setDoc(ref, { names }, { merge: true }).catch(cloudErr); }
  else { const days = Object.assign({}, CLEAN.sched || {}); if (names.length) days[CL_ED] = names; else delete days[CL_ED]; CLEAN.sched = days; CLOUD.F.setDoc(ref, { days }, { merge: true }).catch(cloudErr); }
  CLEAN.fitted = false; cleanawayRefresh();
}
function cleanawayPick(name, on){ if (YARD) return; const cur = cleanawayEdList().filter(n => n !== name); if (on) cur.push(name); cleanawaySavePicks(cur); }
function cleanawayPickAll(){ cleanawaySavePicks([]); }
setInterval(() => { if (view === 'cleanaway' && document.getElementById('cl-status')) cleanawayDrawList(); }, 30000);   // keep the "x min ago" texts fresh
