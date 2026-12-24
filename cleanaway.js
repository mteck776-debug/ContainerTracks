/* Cleanaway tab: live map + list of the Cleanaway (ECHO) trucks.
   The home helper (server/allotrac) posts positions to Firestore  cleanaway/trucks  about once a minute;
   the office chooses which trucks to show (cleanaway/picks). Leaflet + OpenStreetMap draw the map. */
/* two sources share this tab: 'cleanaway' (ECHO) and 'mams' (Allotrac/Coex). Per-source data sits in SRCDATA; CLEAN.x reads the active one. */
const CL_PER = ['trucks', 'at', 'checked', 'ok', 'error', 'picks', 'sched', 'regos', 'visits', 'vDay', 'yard', 'bins'];
const CL_NEW = () => ({ trucks: [], at: 0, checked: 0, ok: true, error: '', picks: null, sched: {}, regos: {}, visits: {}, vDay: '', yard: null, bins: {} });
const SRCDATA = { cleanaway: CL_NEW(), mams: CL_NEW(), wb: CL_NEW() };
/* Portsmith Weighbridge screens: index.html?weighbridge (view only) and ?weighbridge-admin (picks its own trucks). Same ECHO feed, its own truck list (cleanaway/picks-wb). */
const WB_ADMIN = new URLSearchParams(location.search).has('weighbridge-admin');
const WB = WB_ADMIN || new URLSearchParams(location.search).has('weighbridge');
const CL_YARD = new URLSearchParams(location.search).has('yard');
const CL_RO = CL_YARD || (WB && !WB_ADMIN);   // read-only screens: no editing
const CL_NOSPOT = CL_YARD || (WB && !WB_ADMIN);   // only the office (and weighbridge admin) can set the spot
const CL_WBV = WB && !WB_ADMIN;   // PTS view screen: map, trucks and labels only (no visits, history or spot)
const CL_SPOT = WB ? 'PTS' : 'Recovery Way';        // the weighbridge screens count visits to their own PTS spot (settings.ptsYard, visits-wb-DATE)
let CL_SRC = 'cleanaway'; try { if (localStorage.getItem('trk-src') === 'mams') CL_SRC = 'mams'; } catch (e) {}
if (WB) CL_SRC = 'wb';
const CLEAN = new Proxy({ unsub: null, map: null, layer: null, markers: {}, fitted: false, panel: false, err: '', sel: null, yard: null, setYard: false, yardCircle: null }, {
  get: (t, k) => CL_PER.includes(k) ? SRCDATA[CL_SRC][k] : t[k],
  set: (t, k, v) => { if (CL_PER.includes(k)) SRCDATA[CL_SRC][k] = v; else t[k] = v; return true; }
});
const CL_LABEL = { cleanaway: 'Cleanaway', mams: 'MAMS' };
const clDocIds = () => CL_SRC === 'wb' ? { trucks: 'trucks', picks: 'picks-wb', visits: 'visits-wb-' } : CL_SRC === 'mams' ? { trucks: 'mams', picks: 'picks-mams', visits: 'visits-mams-' } : { trucks: 'trucks', picks: 'picks', visits: 'visits-' };

function cleanawayListen(){
  if (CLEAN.unsub || !CLOUD || !CLOUD.loaded) return;
  const { F, db } = CLOUD;
  CLEAN.unsub = true;      // set first: a snapshot can arrive before onSnapshot returns
  const un = F.onSnapshot(F.collection(db, 'cleanaway'), snap => {
    snap.forEach(d => {
      const x = d.data();
      if (d.id === 'settings'){ const ok = y => y && y.lat != null ? y : null; SRCDATA.cleanaway.yard = SRCDATA.mams.yard = ok(x.yard); SRCDATA.wb.yard = ok(x.ptsYard); }
      [['cleanaway', 'trucks', 'picks', 'visits-', 'regos'], ['mams', 'mams', 'picks-mams', 'visits-mams-', null], ['wb', 'trucks', 'picks-wb', 'visits-wb-', 'regos']].forEach(([src, tid, pid, vp, rid]) => {
        const D = SRCDATA[src];
        if (d.id === tid){ D.trucks = x.trucks || D.trucks; D.at = x.at || D.at; D.checked = x.checked || 0; D.ok = x.ok !== false; D.error = x.error || ''; if (src === 'mams') D.regos = Object.fromEntries((D.trucks || []).filter(t => t.rego).map(t => [t.name, t.rego])); }
        if (d.id === pid){ D.picks = Array.isArray(x.names) ? x.names : null; D.sched = x.days && typeof x.days === 'object' ? x.days : {}; }
        if (rid && d.id === rid) D.regos = x.map || {};
        if (src === 'cleanaway' && d.id.startsWith('bins-')) D.bins[d.id.slice(5)] = x.trucks || {};
        if (d.id.startsWith(vp) && !(src === 'cleanaway' && (d.id.startsWith('visits-mams-') || d.id.startsWith('visits-wb-')))) D.visits[d.id.slice(vp.length)] = x.visits || [];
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
/* "Track recycling": ignore the chosen-trucks list, show every truck, but only the ones whose round/job is tagged Recycling */
let CL_RECY = true; try { const v = localStorage.getItem('trk-recy'); if (v !== null) CL_RECY = v === '1'; } catch (e) {}   // on by default; remembered per device
if (WB) CL_RECY = false;      // the Portsmith screens never use it (they share this browser's saved setting, so ignore it there)
const cleanawayRecyOn = () => CL_RECY && CL_SRC === 'cleanaway';      // Cleanaway tab only: MAMS and PTS are never affected
const cleanawayIsRefuse = t => /refuse/i.test([t.round, t.job, t.type].filter(Boolean).join(' '));
const cleanawayIsRecy = t => /recycl/i.test([t.round, t.job, t.type].filter(Boolean).join(' '));
const cleanawayRecyBtn = () => `<button id="cl-recy" onclick="cleanawayRecy()" title="Show every truck on a recycling round, whatever trucks are chosen" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_RECY ? '#16a34a' : '#eef1f4'};color:${CL_RECY ? '#fff' : '#334155'}">♻ Track recycling${CL_RECY ? ' (' + CLEAN.trucks.filter(cleanawayIsRecy).length + ')' : ''}</button>`;
function cleanawayRecy(){
  CL_RECY = !CL_RECY; try { localStorage.setItem('trk-recy', CL_RECY ? '1' : '0'); } catch (e) {}
  CLEAN.sel = null; CLEAN.fitted = false;
  const b = document.getElementById('cl-recybox'); if (b) b.innerHTML = cleanawayRecyBtn();
  cleanawayDrawList(); cleanawayDrawMap();
}
const cleanawayShown = () => {
  const all = CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name)), names = cleanawayNamesFor(new Date().getDay());
  if (cleanawayRecyOn()) return all.filter(cleanawayIsRecy);
  const chosen = names ? all.filter(t => names.includes(t.name)) : all;
  return WB ? chosen.filter(cleanawayIsRefuse) : chosen;      // Portsmith screens: only trucks on a Refuse round
};
/* MAMS drivers' job status (first part of the job line, e.g. "onRouteToDelivery") -> the same names and colours as Allotrac's own tracker key */
const CL_MST = [[/break/i, 'On Break', '#dc2626'], [/idle/i, 'Idle', '#111827'], [/route.*pick|toPick/i, 'On Route To Pickup', '#84cc16'], [/route.*deliv|toDeliv/i, 'On Route To Delivery', '#15803d'],
  [/unloading/i, 'At Delivery Site', '#ea580c'], [/at.*pick|loading|pickup/i, 'At Pickup Site', '#fbbf24'], [/at.*deliv|delivery/i, 'At Delivery Site', '#ea580c']];
function cleanawayMams(t){
  if (CL_SRC !== 'mams' || !t.loggedOn || !t.job) return null;
  const raw = String(t.job).split(' \u00b7 ')[0].trim(); if (!raw || /^from /i.test(raw)) return null;
  const m = CL_MST.find(x => x[0].test(raw));
  return m ? { label: m[1], c: m[2] } : { label: raw.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()), c: '#6b7280' };
}
const cleanawayJobRest = t => CL_SRC === 'mams' && cleanawayMams(t) ? String(t.job).split(' \u00b7 ').slice(1).join(' \u00b7 ') : t.job;
function cleanawayState(t){
  const mins = t.seen ? Math.round((Date.now() - t.seen) / 60000) : 99999;
  if (mins > 60 && CL_SRC === 'mams' && t.loggedOn && t.cur){      // logged on with a job but no GPS: stay active, say how long since the last signal
    const ms = cleanawayMams(t), ago = mins < 1440 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d';
    return { k: 'stop', c: ms ? ms.c : '#d97706', label: (ms ? ms.label : 'Logged on') + ' \u00b7 no signal ' + ago, mins, nosig: true };
  }
  if (mins > 60) return { k: 'stale', c: '#9ca3af', label: 'No signal ' + (mins < 1440 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d'), mins };
  const ms = cleanawayMams(t);
  if (ms) return { k: t.speed > 2 ? 'move' : 'stop', c: ms.c, label: ms.label, mins };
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
      <h2 style="margin:0">${WB ? 'Portsmith Weighbridge · Cleanaway' : 'Trackers'}</h2>
      <span style="display:${WB ? 'none' : 'inline-flex'};gap:4px;background:#eef1f4;border-radius:10px;padding:3px">${['cleanaway', 'mams'].map(k => `<button onclick="cleanawaySrc('${k}')" style="border:0;border-radius:8px;padding:6px 16px;font-weight:700;cursor:pointer;background:${CL_SRC === k ? '#1d4ed8' : 'transparent'};color:${CL_SRC === k ? '#fff' : '#334155'}">${CL_LABEL[k]}</button>`).join('')}</span>
      <span id="cl-status"></span><span id="cl-lblbox" style="display:inline-flex;gap:4px;align-items:center">${cleanawayLblBtns()}</span>${WB || CL_SRC !== 'cleanaway' ? '' : '<span id="cl-recybox">' + cleanawayRecyBtn() + '</span>'}<span style="flex:1"></span>
      ${CL_RO ? '' : (CL_NOSPOT ? '' : '<button id="cl-yardbtn" onclick="cleanawayYardMode()">Set '+CL_SPOT+' spot</button>') + '<button id="cl-pick" onclick="CLEAN.panel=!CLEAN.panel;cleanawayDrawList()">Choose trucks' + (CL_SRC === 'mams' ? '' : ' &amp; regos') + '</button>'}
    </div>
    <div id="cl-err" class="bad" style="color:#b91c1c;margin:4px 0"></div>
    <div id="cl-pickbox"></div>
    <div class="cl-grid">
      <div id="cl-map" class="cl-mapbox" style="border-radius:8px;border:1px solid #cbd5e1;background:#e5e7eb"></div>
      <div id="cl-list" class="cl-listbox"></div>
    </div>
    <div id="cl-visits" style="margin-top:12px"></div><div id="cl-stats"></div></div>`;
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
  if (CLEAN.yard && !CL_WBV){
    L.circle([CLEAN.yard.lat, CLEAN.yard.lon], { radius: CLEAN.yard.r || 200, color: '#1d4ed8', weight: 2, fillOpacity: .08, interactive: false }).addTo(CLEAN.layer);
    L.marker([CLEAN.yard.lat, CLEAN.yard.lon], { interactive: false, icon: L.divIcon({ className: '', iconSize: [0, 0], html: '<div style="display:inline-block;transform:translate(-50%,-130%);background:#1d4ed8;color:#fff;font:700 11px system-ui,sans-serif;padding:3px 6px;border-radius:6px;white-space:nowrap">'+CL_SPOT+'</div>' }) }).addTo(CLEAN.layer);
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
  if (pb) pb.innerHTML = (CLEAN.panel && !CL_RO) ? `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:8px;margin-bottom:8px">
      <div style="margin-bottom:6px"><b>${WB ? 'Which trucks should the weighbridge see?' : 'Which trucks should the office and yard see?'}</b>${CL_SRC === 'mams' ? '' : ` <small>(type each truck's rego in its box)</small>`} <small>${cleanawayEdList().length ? cleanawayEdList().length + ' chosen' : (CL_ED === 'all' ? 'None chosen yet, so all are shown' : 'None chosen, so this day uses the default list')}</small>
        <button style="margin-left:8px" onclick="cleanawayPickAll()">${CL_ED === 'all' ? 'Show all' : 'Use default list'}</button>
        ${CLEAN.yard ? `<span style="margin-left:16px">${CL_SPOT} radius <input type="number" min="50" max="1000" step="50" value="${CLEAN.yard.r || 200}" onchange="cleanawayRadius(this.value)" style="width:80px"> m</span>` : ''}</div>
      <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;margin-bottom:8px"><small style="color:#64748b">Edit the list for</small>${[['all', 'Default (every day)']].concat([1, 2, 3, 4, 5, 6, 0].map(d => [String(d), CL_DOW[d] + ((CLEAN.sched[d] || []).length ? ' (' + CLEAN.sched[d].length + ')' : '')])).map(([k, l]) => `<button onclick="cleanawayEdDay('${k}')" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_ED === k ? '#1d4ed8' : '#eef1f4'};color:${CL_ED === k ? '#fff' : '#334155'}">${l}</button>`).join(' ')}<small style="color:#64748b">A day with trucks ticked shows only those; other days use the default list.</small></div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 14px">${CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t =>
        `<span style="white-space:nowrap"><label><input type="checkbox" ${cleanawayEdList().includes(t.name) ? 'checked' : ''} onchange="cleanawayPick('${esc(t.name)}',this.checked)"> ${esc(t.name)} <small style="color:#64748b">${esc(t.type)}</small></label> ${CL_SRC === 'mams' ? '' : `<input value="${esc(cleanawayRego(t.name))}" placeholder="rego" onchange="cleanawayRegoSet('${esc(t.name)}',this.value)" style="width:90px;text-transform:uppercase">`}</span>`).join('') || '<small>No trucks received yet.</small>'}</div></div>` : '';
  const list = cleanawayShown();
  const FM = clFcOn() ? cleanawayModel() : null;
  document.getElementById('cl-list').innerHTML = list.length ? list.map(t => {
    const st = cleanawayState(t), sel = CLEAN.sel === t.name;
    return `<div onclick="cleanawayFocus('${esc(t.name)}')" style="cursor:pointer;padding:8px;border:1px solid ${sel ? '#1d4ed8' : '#e2e8f0'};border-radius:8px;margin-bottom:6px;background:${sel ? '#eff6ff' : '#fff'};opacity:${st.k === 'stale' ? .6 : 1}">
      <div style="display:flex;align-items:center;gap:8px"><i style="width:12px;height:12px;border-radius:50%;background:${st.c};display:inline-block"></i><b>${esc(t.name)}</b>${cleanawayRego(t.name) ? `<span style="font-weight:600;background:#f1f5f9;border-radius:5px;padding:1px 6px">${esc(cleanawayRego(t.name))}</span>` : ''}<small style="color:#64748b">${esc(t.type)}</small><span style="flex:1"></span><small>${cleanawayAgo(st.mins)}</small></div>
      <div style="font-size:13px;margin-top:2px">${st.label}${t.street ? ' · ' + esc(t.street) : ''}</div>
      ${t.driver ? `<div style="font-size:12px;color:#334155">${esc(t.driver)}${CL_SRC !== 'mams' || t.loggedOn === undefined ? '' : ` <span style="color:${t.loggedOn ? '#16a34a' : '#9ca3af'}">${t.loggedOn ? '● logged on' : '○ logged off'}</span>`}${t.round ? ` <span style="color:#64748b">· ${esc(t.round)}</span>` : ''}</div>` : ''}
      ${CL_SRC === 'mams' && (t.cur || t.lastDone) ? `<div style="font-size:12px;color:#334155;margin-top:2px">${t.cur ? '<b>Current job:</b> ' + esc([t.cur.item, t.cur.from].filter(Boolean).join(' \u00b7 ') || '\u2013') : '<span style="color:#94a3b8">No current job</span>'}</div>${t.lastDone ? `<div style="font-size:12px;color:#64748b"><b>Last job completed:</b> ${cleanawayHM(t.lastDone)}${t.lastDoneFrom ? ' \u00b7 ' + esc([t.lastDoneItem, t.lastDoneFrom].filter(Boolean).join(' \u00b7 ')) : ''}</div>` : ''}` : cleanawayJobRest(t) ? `<div style="font-size:12px;color:#64748b">${esc(cleanawayJobRest(t))}</div>` : ''}
      ${t.total ? `<div style="font-size:12px;color:#64748b">Round ${t.done ?? 0} / ${t.total} jobs</div>` : ''}${FM && st.k !== 'stale' ? cleanawayFcHtml(cleanawayForecast(t, FM), t) : ''}</div>`;
  }).join('') : `<p style="color:#64748b">${CLEAN.at ? (cleanawayRecyOn() ? 'No trucks are on a recycling round right now.' : WB ? 'No trucks are on a Refuse round right now.' : 'No trucks to show.') : 'No positions yet.'}</p>`;
  const rb = document.getElementById('cl-recybox'); if (rb && cleanawayRecyOn()) rb.innerHTML = cleanawayRecyBtn();
}
let CL_VT = 'all';
const CL_CLASSES = [['all', 'All', null], ['front', 'Front lifts', /front/i], ['side', 'Side lifts', /side/i], ['back', 'Back lifts', /back|rear/i]];
const cleanawayVType = v => { const t = (CLEAN.trucks || []).find(x => x.name === v.n); return v.ty || (t && t.type) || ''; };
const cleanawayVDriver = v => v.d || (new Date(v.in).toDateString() === new Date().toDateString() ? ((CLEAN.trucks || []).find(x => x.name === v.n) || {}).driver || '' : '');
/* ---- Runs-left forecast (Cleanaway only). Learns jobs-per-run and minutes-per-job from past MRF visits (each visit stores jobs done on arrival, dn/tt). ---- */
const clFcOn = () => CL_SRC === 'cleanaway' && !WB;
const clMed = a => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function cleanawayModel(){
  const n0 = new Date(), today = n0.getFullYear() + '-' + String(n0.getMonth() + 1).padStart(2, '0') + '-' + String(n0.getDate()).padStart(2, '0'), days = Object.keys(CLEAN.visits || {}).sort().slice(-35), by = {}, ty = {};
  days.forEach(d => {
    const per = {}; (CLEAN.visits[d] || []).filter(v => v.dn != null).sort((a, b) => a.in - b.in).forEach(v => (per[v.n] = per[v.n] || []).push(v));
    Object.keys(per).forEach(n => per[n].forEach((v, i) => {
      const p = per[n][i - 1], full = !(v.tt && v.dn >= v.tt);                       // arriving with the round finished = a partial last load
      let tasks = 0, mins = 0;
      if (p && p.tt === v.tt) { tasks = v.dn - p.dn; mins = (v.in - p.in) / 60000; }
      else if (!p) { tasks = v.dn; }
      if (tasks < 5 || !full) return;
      const o = { t: tasks, r: mins > 0 ? mins / tasks : 0 };
      (by[n] = by[n] || []).push(o); (ty[v.ty || ''] = ty[v.ty || ''] || []).push(o);
    }));
  });
  const mk = a => a.length ? { cap: clMed(a.map(x => x.t)), mpt: clMed(a.filter(x => x.r).map(x => x.r)) || 0, n: a.length } : null;
  return { truck: n => (by[n] && by[n].length >= 3 ? mk(by[n]) : null), type: k => (ty[k] && ty[k].length >= 5 ? mk(ty[k]) : null), today };
}
/* Recycling (Sidelift) trucks: ECHO gives no job total, so use the day's "Bin Lift Count" and "Unload" events saved by the helper (cleanaway/bins-DATE). */
function cleanawayBinModel(today){
  const days = Object.keys(CLEAN.bins || {}).filter(d => d < today).sort().slice(-40), by = {}, all = [], tot = {}, ttl = {};
  days.forEach(d => Object.keys(CLEAN.bins[d] || {}).forEach(n => {
    const s = CLEAN.bins[d][n], u = s.unl || []; if ((s.bins || 0) < 100) return;
    (tot[n] = tot[n] || []).push(s.bins); if (s.round) (ttl[s.round] = ttl[s.round] || []).push(s.bins);
    for (let i = 0; i < u.length - 1; i++){                                 // the last tip of the day is a part load: leave it out
      const sz = u[i].b - (i ? u[i - 1].b : 0), mpb = i ? (u[i].t - u[i - 1].t) / 60000 / sz : 0;
      if (sz < 30) continue; const o = { t: sz, r: mpb > 0 ? mpb : 0 }; (by[n] = by[n] || []).push(o); all.push(o);
    }
  }));
  const mk = a => a.length ? { cap: clMed(a.map(x => x.t)), mpt: clMed(a.filter(x => x.r).map(x => x.r)) || 0, n: a.length } : null;
  return { run: n => (by[n] && by[n].length >= 3 ? mk(by[n]) : null) || (all.length >= 5 ? mk(all) : null),
    day: (n, round) => { const a = (round && ttl[round] && ttl[round].length >= 2 ? ttl[round] : tot[n]) || []; return a.length >= 2 ? Math.round(clMed(a.slice(-4))) : 0; } };
}
function cleanawayBinForecast(t, M){
  const s = ((CLEAN.bins || {})[M.today] || {})[t.name]; if (!s) return null;
  if (!M.bm) M.bm = cleanawayBinModel(M.today);
  const u = s.unl || [], lastB = u.length ? u[u.length - 1].b : 0, since = Math.max(0, s.bins - lastB), tips = u.length, now = Date.now();
  const base = { bins: true, done: s.bins, since, tips, runNo: tips + 1, unit: 'bins' };
  const run = M.bm.run(t.name), est = M.bm.day(t.name, s.round);
  if (!run || !run.cap || !run.mpt) return { ...base, learning: true };
  let drive = 0; if (CLEAN.yard && t.lat != null){ const R = 6371000, r = x => x * Math.PI / 180, dl = r(CLEAN.yard.lat - t.lat), dg = r(CLEAN.yard.lon - t.lon), h = Math.sin(dl / 2) ** 2 + Math.cos(r(t.lat)) * Math.cos(r(CLEAN.yard.lat)) * Math.sin(dg / 2) ** 2; drive = 2 * R * Math.asin(Math.sqrt(h)) * 1.4 / 1000 / 30 * 60; }
  const toFill = Math.max(0, Math.round(run.cap - since)), cap = Math.round(run.cap);
  if (!est) return { ...base, cap, n: run.n, noTotal: true, next: now + Math.max(toFill * run.mpt, drive) * 60000 };
  const remaining = Math.max(0, est - s.bins);
  if (remaining < 20) return { ...base, total: est, cap, n: run.n, runTot: tips + 1, next: now + drive * 60000, end: now + drive * 60000, est: true };
  const next = Math.min(remaining, toFill), rest = remaining - next, runs = 1 + Math.ceil(rest / run.cap);
  return { ...base, total: est, cap, n: run.n, est: true, runTot: tips + runs, next: now + Math.max(next * run.mpt, drive) * 60000, end: now + (remaining * run.mpt + drive) * 60000 };
}
function cleanawayForecast(t, M){
  if (!clFcOn()) return null;
  if (!(t.total > 0) || t.done == null) return cleanawayBinForecast(t, M) || { none: true };
  const remaining = Math.max(0, t.total - t.done);
  if (!remaining) return { fin: true };
  const m = M.truck(t.name) || M.type(t.type || ''); if (!m || !m.cap || !m.mpt) return { learning: true, remaining };
  const vs = ((CLEAN.visits || {})[M.today] || []).filter(v => v.n === t.name && v.dn != null && v.tt === t.total).sort((a, b) => b.in - a.in), open = vs.find(v => !v.out), last = vs[0];
  const base = open ? t.done : last ? last.dn : 0, since = Math.max(0, t.done - base), toFill = Math.max(0, Math.round(m.cap - since));
  const next = Math.min(remaining, toFill), rest = remaining - next, now = Date.now();
  let drive = 0; if (CLEAN.yard && t.lat != null){ const R = 6371000, r = x => x * Math.PI / 180, dl = r(CLEAN.yard.lat - t.lat), dg = r(CLEAN.yard.lon - t.lon), h = Math.sin(dl / 2) ** 2 + Math.cos(r(t.lat)) * Math.cos(r(CLEAN.yard.lat)) * Math.sin(dg / 2) ** 2; drive = 2 * R * Math.asin(Math.sqrt(h)) * 1.4 / 1000 / 30 * 60; }   // road ≈ 1.4 × straight line at ~30 km/h
  const runs = open ? Math.ceil(remaining / m.cap) : 1 + Math.ceil(rest / m.cap);
  const tips = ((CLEAN.visits || {})[M.today] || []).filter(v => v.n === t.name).length, runNo = open ? Math.max(1, tips) : tips + 1;
  return { runNo, runTot: Math.max(runNo, tips + runs), runs, next: open ? null : now + Math.max(next * m.mpt, drive) * 60000, fin: false, end: now + (remaining * m.mpt + (open ? 0 : drive)) * 60000, since, cap: Math.round(m.cap), n: m.n, remaining, inYard: !!open };
}
const clHM = ms => new Date(ms).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit', hour12: true }).replace(' ', '').toLowerCase();
function cleanawayFcHtml(f, t){
  if (!f) return '';
  const box = inner => `<div style="margin-top:6px;padding:6px 8px;background:#f1f5f9;border-radius:6px;font-size:12px">${inner}</div>`;
  if (f.none) return box(`<span style="color:#64748b">No round job count from ECHO for this truck, so no prediction</span>`);
  const done = f.bins ? f.done : t.done, total = f.bins ? f.total : t.total, un = f.bins ? 'bins' : 'jobs', pre = f.bins && f.est ? '~' : '';
  const pct = total ? Math.max(0, Math.min(100, Math.round(100 * done / total))) : 0, bar = c => `<div style="height:8px;background:#e2e8f0;border-radius:4px;overflow:hidden;margin:4px 0"><div style="width:${pct}%;height:100%;background:${c}"></div></div>`;
  const cnt = total ? `${pct}% · ${done} / ${pre}${total} ${un}` : `${done} ${un} lifted`;
  if (f.fin) return box(`<b style="color:#16a34a">Round finished</b>${bar('#16a34a')}<span style="color:#64748b">${done} / ${total} jobs</span>`);
  if (f.learning) return box(`<span style="color:#64748b" title="Needs a few days of recorded runs">Run ${f.runNo || ''}: still learning this truck's pattern</span>${total ? bar('#94a3b8') : ''}<div style="color:#64748b">${cnt}</div>`);
  const tip = `Typical load about ${f.cap} ${un} (from ${f.n} past runs); ${f.since} ${un} since the last tip.${f.est ? ' Round size is the usual for this round, so it is an estimate.' : ''}`;
  const head = `<div style="display:flex;justify-content:space-between;gap:8px" title="${tip}"><b style="color:#1d4ed8">Run ${f.runNo}${f.runTot ? ' / ' + f.runTot : ''}</b><span>${f.next ? 'MRF ~<b>' + clHM(f.next) + '</b>' : '<b>At MRF now</b>'}</span></div>`;
  if (f.noTotal) return box(head + `<div style="color:#64748b;margin-top:2px">${cnt} · no usual size for this round yet</div>`);
  return box(head + bar('#1d4ed8') + `<div style="display:flex;justify-content:space-between;gap:8px;color:#475569"><span>${cnt}</span><span>Done ~<b>${clHM(f.end)}</b></span></div>`);
}
function cleanawayVT(k){ CL_VT = k; cleanawayDrawVisits(); }
function cleanawayDrawVisits(){
  const box = document.getElementById('cl-visits'); if (!box) return;
  if (CL_WBV){ box.innerHTML = ''; return; }
  if (!CLEAN.yard){ box.innerHTML = CL_NOSPOT ? '' : '<div style="padding:10px;border:1px dashed #cbd5e1;border-radius:8px;color:#64748b">To count trips to '+CL_SPOT+', press <b>Set '+CL_SPOT+' spot</b> and click the yard on the map. The home server then counts each truck\'s visits every day.</div>'; return; }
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
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><b style="font-size:16px">${CL_SPOT} visits</b>
      <select onchange="CLEAN.vDay=this.value;cleanawayDrawVisits()">${days.map(d => `<option value="${d}" ${d === day ? 'selected' : ''}>${d === today ? 'Today' : new Date(d + 'T12:00').toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' })} (${sum(d)})</option>`).join('')}</select>
      <span style="font-size:20px;font-weight:700">${list.length} visit${list.length === 1 ? '' : 's'}</span><small style="color:#64748b">${Object.keys(per).length} truck${Object.keys(per).length === 1 ? '' : 's'} · within ${CLEAN.yard.r || 200} m of the spot</small></div>
    <div style="display:flex;gap:4px;flex-wrap:wrap;margin-top:8px">${tabs}</div>
    ${list.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:6px;margin-top:8px">${list.map(v => `<div style="padding:6px 8px;background:#f8fafc;border-radius:6px;font-size:13px"><b>${esc(v.n)}</b> ${esc(cleanawayRego(v.n) || 'n/a')}${cleanawayVDriver(v) ? ' <span style="color:#334155">(' + esc(cleanawayVDriver(v)) + ')</span>' : ''}<br><small style="color:#64748b">${esc(cleanawayVType(v) || 'Unknown type')}</small><br>In ${cleanawayHM(v.in)} · Out ${v.out ? cleanawayHM(v.out) : '<span style="color:#16a34a">on site</span>'}</div>`).join('')}</div>` : '<p style="color:#64748b;margin:8px 0 0">No visits recorded for this day.</p>'}</div>`;
  cleanawayDrawStats();
}
/* ---- Visit history: how often drivers / trucks come to Recovery Way, by weekday and by day of the month ---- */
let CL_ST = { open: false, range: 90, month: '', by: 'driver' };
function cleanawayStat(k, v){ CL_ST[k] = v; cleanawayDrawStats(); }
function cleanawayDrawStats(){
  const box = document.getElementById('cl-stats'); if (!box) return;
  if (CL_WBV || !CLEAN.yard){ box.innerHTML = ''; return; }
  const head = `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:10px;margin-top:12px"><div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap"><b style="font-size:16px">Visit history &amp; forecast</b><button onclick="cleanawayStat('open',${!CL_ST.open})" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:#eef1f4;color:#334155">${CL_ST.open ? 'Hide' : 'Show'}</button>`;
  if (!CL_ST.open){ box.innerHTML = head + '</div></div>'; return; }
  const cls = (CL_CLASSES.find(c => c[0] === CL_VT) || CL_CLASSES[0])[2], today = cleanawayToday();
  const all = Object.keys(CLEAN.visits).sort(), cut = CL_ST.range ? new Date(Date.now() - CL_ST.range * 864e5).toISOString().slice(0, 10) : '';
  const days = all.filter(d => d >= cut && d <= today);
  const vis = d => (CLEAN.visits[d] || []).filter(v => !cls || cls.test(cleanawayVType(v)));
  const dow = d => new Date(d + 'T12:00').getDay();
  // per weekday
  const wd = CL_DOW.map(() => ({ n: 0, tot: 0, min: 1e9, max: 0 }));
  days.forEach(d => { const c = vis(d).length, w = wd[dow(d)]; if (d === today && !c) return; w.n++; w.tot += c; w.min = Math.min(w.min, c); w.max = Math.max(w.max, c); });
  const top = Math.max(1, ...wd.map(w => w.n ? w.tot / w.n : 0));
  const avg = w => w.n ? w.tot / w.n : 0, f1 = x => (Math.round(x * 10) / 10).toString();
  const tw = wd[new Date().getDay()], tmw = wd[(new Date().getDay() + 1) % 7];
  const wdHtml = `<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px;margin-top:8px">${CL_DOW.map((n, i) => { const w = wd[i], a = avg(w); return `<div style="text-align:center;padding:6px 2px;border-radius:8px;background:${i === new Date().getDay() ? '#dbeafe' : '#f8fafc'}"><b>${n}</b><div style="height:60px;display:flex;align-items:flex-end;justify-content:center"><div style="width:60%;background:#2563eb;border-radius:4px 4px 0 0;height:${Math.round(a / top * 100)}%;min-height:${a ? 3 : 0}px"></div></div><div style="font-size:18px;font-weight:700">${w.n ? f1(a) : '–'}</div><small style="color:#64748b">${w.n ? w.min + '–' + w.max + ' · ' + w.n + ' day' + (w.n === 1 ? '' : 's') : 'no data'}</small></div>`; }).join('')}</div>`;
  // per driver (falls back to truck name when no driver was recorded)
  const dr = {}, wdDays = CL_DOW.map(() => days.filter(() => false));
  days.forEach(d => wdDays[dow(d)].push(d));
  days.forEach(d => vis(d).forEach(v => { const dn = v.d || cleanawayVDriver(v), k = CL_ST.by === 'fleet' ? v.n : (dn || v.n), o = dr[k] || (dr[k] = { k, trucks: new Set(), visits: 0, seen: CL_DOW.map(() => new Set()), all: new Set() }); o.trucks.add(CL_ST.by === 'fleet' ? (dn || '') : v.n); o.trucks.delete(''); o.nodrv = o.nodrv || (CL_ST.by !== 'fleet' && !dn); o.visits++; o.seen[dow(d)].add(d); o.all.add(d); }));
  const rows = Object.values(dr).sort((a, b) => b.visits - a.visits);
  const drHtml = `<div style="display:flex;gap:4px;margin-top:10px;align-items:center"><b>Show by</b>${[['driver', 'Driver name'], ['fleet', 'Fleet no.']].map(([k, l]) => `<button onclick="cleanawayStat('by','${k}')" style="border:0;border-radius:6px;padding:4px 10px;font-weight:600;cursor:pointer;background:${CL_ST.by === k ? '#1d4ed8' : '#eef1f4'};color:${CL_ST.by === k ? '#fff' : '#334155'}">${l}</button>`).join('')}</div>` + (rows.length ? `<div style="overflow-x:auto;margin-top:8px"><table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="text-align:left;color:#64748b"><th style="padding:4px 6px">${CL_ST.by === 'fleet' ? 'Fleet no.' : 'Driver'}</th><th>Days</th><th>Visits</th><th>Per day</th>${CL_DOW.map(n => `<th style="text-align:center">${n}</th>`).join('')}</tr></thead><tbody>${rows.map(o => `<tr style="border-top:1px solid #e2e8f0"><td style="padding:4px 6px"><b>${esc(o.k)}</b>${o.trucks.size && !(CL_ST.by !== 'fleet' && o.nodrv && o.trucks.size === 1 && [...o.trucks][0] === o.k) ? `<br><small style="color:#64748b">${esc([...o.trucks].join(', '))}</small>` : (o.nodrv ? '<br><small style="color:#94a3b8">no driver recorded</small>' : '')}</td><td>${o.all.size}</td><td>${o.visits}</td><td>${f1(o.visits / o.all.size)}</td>${CL_DOW.map((n, i) => { const t = wdDays[i].length, p = t ? o.seen[i].size / t : 0; return `<td style="text-align:center;background:rgba(37,99,235,${(p * .55).toFixed(2)});color:${p > .6 ? '#fff' : '#0f172a'}" title="${n}: came on ${o.seen[i].size} of ${t} days">${t ? Math.round(p * 100) + '%' : ''}</td>`; }).join('')}</tr>`).join('')}</tbody></table></div><small style="color:#64748b">Weekday columns = how often they came on that weekday (% of recorded days).</small>` : '<p style="color:#64748b">No visits recorded in this range.</p>');
  // month calendar
  const months = [...new Set(all.map(d => d.slice(0, 7)).concat(today.slice(0, 7)))].sort(), mo = months.includes(CL_ST.month) ? CL_ST.month : today.slice(0, 7);
  const [my, mm] = mo.split('-').map(Number), first = new Date(my, mm - 1, 1).getDay(), dim = new Date(my, mm, 0).getDate();
  const cnt = d => vis(d).length, mx = Math.max(1, ...Array.from({ length: dim }, (_, i) => cnt(mo + '-' + String(i + 1).padStart(2, '0'))));
  let cells = ''; for (let i = 0; i < first; i++) cells += '<div></div>';
  for (let i = 1; i <= dim; i++) { const d = mo + '-' + String(i).padStart(2, '0'), has = CLEAN.visits[d], c = has ? cnt(d) : null, fut = d > today;
    cells += `<div style="border-radius:6px;padding:3px 2px;text-align:center;min-height:40px;border:${d === today ? '2px solid #1d4ed8' : '1px solid #e2e8f0'};background:${c == null ? (fut ? '#fff' : '#f8fafc') : `rgba(37,99,235,${(.08 + .6 * c / mx).toFixed(2)})`};color:${c != null && c / mx > .6 ? '#fff' : '#0f172a'}"><small style="opacity:.7">${i}</small><div style="font-weight:700">${c == null ? '' : c}</div></div>`; }
  const calHtml = `<div style="display:flex;align-items:center;gap:8px;margin-top:12px"><b>By day of the month</b><select onchange="cleanawayStat('month',this.value)">${months.map(m => `<option value="${m}" ${m === mo ? 'selected' : ''}>${new Date(m + '-01T12:00').toLocaleDateString('en-AU', { month: 'long', year: 'numeric' })}</option>`).join('')}</select></div><div style="display:grid;grid-template-columns:repeat(7,1fr);gap:4px;margin-top:6px;max-width:560px">${CL_DOW.map(n => `<div style="text-align:center;font-size:11px;color:#64748b">${n}</div>`).join('')}${cells}</div>`;
  box.innerHTML = head + `<select onchange="cleanawayStat('range',+this.value)">${[[30, 'Last 30 days'], [90, 'Last 90 days'], [365, 'Last year'], [0, 'All recorded']].map(([v, l]) => `<option value="${v}" ${CL_ST.range === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div style="margin-top:8px;font-size:15px">${tw.n ? `A typical <b>${CL_DOW[new Date().getDay()]}</b> sees about <b>${f1(avg(tw))}</b> visits (range ${tw.min}–${tw.max}).` : 'Not enough days recorded yet to forecast today.'}${tmw.n ? ` Tomorrow (${CL_DOW[(new Date().getDay() + 1) % 7]}) usually about <b>${f1(avg(tmw))}</b>.` : ''}</div>
    <small style="color:#64748b">Average visits per day by weekday, from ${days.length} recorded day${days.length === 1 ? '' : 's'} (follows the truck-type filter above). Days start counting from when the home server began recording.</small>${wdHtml}${drHtml}${calHtml}</div>`;
}
function cleanawayYardMode(){ if (CL_NOSPOT) return; CLEAN.setYard = true; const b = document.getElementById('cl-err'); if (b) { b.style.color = '#1d4ed8'; b.textContent = 'Click the yard on the map to set the '+CL_SPOT+' spot.'; } if (CLEAN.map) CLEAN.map.getContainer().style.cursor = 'crosshair'; }
function cleanawaySaveYard(y){ if (CL_NOSPOT) return;
  if (CLEAN.map) CLEAN.map.getContainer().style.cursor = '';
  CLEAN.yard = y; CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, 'cleanaway', 'settings'), { [WB ? 'ptsYard' : 'yard']: y }, { merge: true }).catch(cloudErr);
  const b = document.getElementById('cl-err'); if (b) b.textContent = '';
  cleanawayRefresh();
}
function cleanawayRadius(v){ if (CL_NOSPOT) return; const r = Math.max(50, Math.min(1000, +v || 200)); if (CLEAN.yard) cleanawaySaveYard({ ...CLEAN.yard, r }); }
function cleanawayRegoSet(name, v){ if (CL_RO) return;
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
function cleanawaySavePicks(names){ if (CL_RO) return;
  const ref = CLOUD.F.doc(CLOUD.db, 'cleanaway', clDocIds().picks);
  if (CL_ED === 'all'){ CLEAN.picks = names; CLOUD.F.setDoc(ref, { names }, { merge: true }).catch(cloudErr); }
  else { const days = Object.assign({}, CLEAN.sched || {}); if (names.length) days[CL_ED] = names; else delete days[CL_ED]; CLEAN.sched = days; CLOUD.F.setDoc(ref, { days }, { merge: true }).catch(cloudErr); }
  CLEAN.fitted = false; cleanawayRefresh();
}
function cleanawayPick(name, on){ if (CL_RO) return; const cur = cleanawayEdList().filter(n => n !== name); if (on) cur.push(name); cleanawaySavePicks(cur); }
function cleanawayPickAll(){ cleanawaySavePicks([]); }
setInterval(() => { if (view === 'cleanaway' && document.getElementById('cl-status')) cleanawayDrawList(); }, 30000);   // keep the "x min ago" texts fresh
