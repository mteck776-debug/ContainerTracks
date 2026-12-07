/* Cleanaway tab: live map + list of the Cleanaway (ECHO) trucks.
   The home helper (server/allotrac) posts positions to Firestore  cleanaway/trucks  about once a minute;
   the office chooses which trucks to show (cleanaway/picks). Leaflet + OpenStreetMap draw the map. */
const CLEAN = { trucks: [], at: 0, checked: 0, ok: true, error: '', picks: null, unsub: null, map: null, layer: null, markers: {}, fitted: false, panel: false, err: '', sel: null };

function cleanawayListen(){
  if (CLEAN.unsub || !CLOUD || !CLOUD.loaded) return;
  const { F, db } = CLOUD;
  CLEAN.unsub = true;      // set first: a snapshot can arrive before onSnapshot returns
  const un = F.onSnapshot(F.collection(db, 'cleanaway'), snap => {
    snap.forEach(d => {
      const x = d.data();
      if (d.id === 'trucks'){ CLEAN.trucks = x.trucks || CLEAN.trucks; CLEAN.at = x.at || CLEAN.at; CLEAN.checked = x.checked || 0; CLEAN.ok = x.ok !== false; CLEAN.error = x.error || ''; }
      if (d.id === 'picks') CLEAN.picks = Array.isArray(x.names) ? x.names : null;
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
const cleanawayShown = () => {
  const all = CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name));
  return CLEAN.picks && CLEAN.picks.length ? all.filter(t => CLEAN.picks.includes(t.name)) : all;
};
function cleanawayState(t){
  const mins = t.seen ? Math.round((Date.now() - t.seen) / 60000) : 99999;
  if (mins > 60) return { k: 'stale', c: '#9ca3af', label: 'No signal ' + (mins < 1440 ? Math.round(mins / 60) + ' h' : Math.round(mins / 1440) + ' d'), mins };
  if (t.speed > 2) return { k: 'move', c: '#16a34a', label: 'Moving ' + Math.round(t.speed) + ' km/h', mins };
  return { k: 'stop', c: '#d97706', label: 'Stopped', mins };
}
const cleanawayAgo = m => m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' d ago';

function renderCleanaway(){
  if (!CLOUD){ $('#main').innerHTML = `<div class="panel"><h2>Cleanaway trucks</h2><p>This needs the shared Firebase database (firebase-config.js).</p></div>`; return; }
  cleanawayListen();
  CLEAN.map = null; CLEAN.markers = {}; CLEAN.fitted = false;
  $('#main').innerHTML = `<div class="panel" style="padding:10px">
    <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px">
      <h2 style="margin:0">Cleanaway trucks</h2><span id="cl-status"></span><span style="flex:1"></span>
      ${YARD ? '' : '<button id="cl-pick" onclick="CLEAN.panel=!CLEAN.panel;cleanawayDrawList()">Choose trucks</button>'}
    </div>
    <div id="cl-err" class="bad" style="color:#b91c1c;margin:4px 0"></div>
    <div id="cl-pickbox"></div>
    <div style="display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px">
      <div id="cl-map" style="height:72vh;min-height:420px;border-radius:8px;border:1px solid #cbd5e1;background:#e5e7eb"></div>
      <div id="cl-list" style="max-height:72vh;overflow:auto"></div>
    </div></div>`;
  cleanawayLoadLeaflet().then(() => {
    const el = document.getElementById('cl-map'); if (!el || view !== 'cleanaway') return;
    CLEAN.map = L.map(el).setView([-16.92, 145.77], 10);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' }).addTo(CLEAN.map);
    CLEAN.layer = L.layerGroup().addTo(CLEAN.map);
    cleanawayRefresh();
  }).catch(e => { const x = document.getElementById('cl-err'); if (x) x.textContent = e.message; cleanawayDrawList(); });
  cleanawayDrawList();
}
function cleanawayRefresh(){
  if (!document.getElementById('cl-map')) return renderCleanaway();
  cleanawayDrawList(); cleanawayDrawMap();
}
function cleanawayDrawMap(){
  if (!CLEAN.map || !CLEAN.layer) return;
  CLEAN.layer.clearLayers();
  const pts = [];
  cleanawayShown().forEach(t => {
    const st = cleanawayState(t), sel = CLEAN.sel === t.name;
    const icon = L.divIcon({ className: '', iconSize: [0, 0], html: `<div style="display:inline-block;transform:translate(-50%,-50%);white-space:nowrap;background:${st.c};color:#fff;font:700 12px/1 system-ui,sans-serif;padding:4px 7px;border-radius:12px;border:${sel ? '3px solid #1d4ed8' : '2px solid #fff'};box-shadow:0 1px 4px #0006">${esc(t.name)}</div>` });
    const m = L.marker([t.lat, t.lon], { icon, zIndexOffset: sel ? 1000 : 0 }).addTo(CLEAN.layer);
    m.bindTooltip(`<b>${esc(t.name)}</b> ${esc(t.type)}<br>${st.label}${t.street ? '<br>' + esc(t.street) : ''}<br>Seen ${cleanawayAgo(st.mins)}`);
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
    : !CLEAN.ok ? `<span class="pill warn" title="${esc(CLEAN.error)}">ECHO problem · last update ${cleanawayAgo(age)}</span>`
    : `<span class="pill" style="background:#e5f4ea;color:var(--good)">● Updated ${cleanawayAgo(age)}</span>`;
  const e = document.getElementById('cl-err'); if (e) e.textContent = CLEAN.err || (!CLEAN.ok && CLEAN.error ? 'ECHO: ' + CLEAN.error : '');
  /* office: choose which trucks show */
  const pb = document.getElementById('cl-pickbox');
  if (pb) pb.innerHTML = (CLEAN.panel && !YARD) ? `<div style="border:1px solid #cbd5e1;border-radius:8px;padding:8px;margin-bottom:8px">
      <div style="margin-bottom:6px"><b>Which trucks should the office and yard see?</b> <small>${CLEAN.picks && CLEAN.picks.length ? CLEAN.picks.length + ' chosen' : 'None chosen yet, so all are shown'}</small>
        <button style="margin-left:8px" onclick="cleanawayPickAll()">Show all</button></div>
      <div style="display:flex;flex-wrap:wrap;gap:4px 14px">${CLEAN.trucks.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t =>
        `<label style="white-space:nowrap"><input type="checkbox" ${CLEAN.picks && CLEAN.picks.includes(t.name) ? 'checked' : ''} onchange="cleanawayPick('${esc(t.name)}',this.checked)"> ${esc(t.name)} <small style="color:#64748b">${esc(t.type)}</small></label>`).join('') || '<small>No trucks received yet.</small>'}</div></div>` : '';
  const list = cleanawayShown();
  document.getElementById('cl-list').innerHTML = list.length ? list.map(t => {
    const st = cleanawayState(t), sel = CLEAN.sel === t.name;
    return `<div onclick="cleanawayFocus('${esc(t.name)}')" style="cursor:pointer;padding:8px;border:1px solid ${sel ? '#1d4ed8' : '#e2e8f0'};border-radius:8px;margin-bottom:6px;background:${sel ? '#eff6ff' : '#fff'};opacity:${st.k === 'stale' ? .6 : 1}">
      <div style="display:flex;align-items:center;gap:8px"><i style="width:12px;height:12px;border-radius:50%;background:${st.c};display:inline-block"></i><b>${esc(t.name)}</b><small style="color:#64748b">${esc(t.type)}</small><span style="flex:1"></span><small>${cleanawayAgo(st.mins)}</small></div>
      <div style="font-size:13px;margin-top:2px">${st.label}${t.street ? ' · ' + esc(t.street) : ''}</div>
      ${t.total ? `<div style="font-size:12px;color:#64748b">Round ${t.done ?? 0} / ${t.total} jobs</div>` : ''}</div>`;
  }).join('') : `<p style="color:#64748b">${CLEAN.at ? 'No trucks to show.' : 'No positions yet.'}</p>`;
}
function cleanawayFocus(name){
  CLEAN.sel = name; const t = CLEAN.trucks.find(x => x.name === name);
  if (t && CLEAN.map) CLEAN.map.setView([t.lat, t.lon], Math.max(CLEAN.map.getZoom(), 14));
  cleanawayRefresh();
}
function cleanawaySavePicks(names){
  CLEAN.picks = names;
  CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, 'cleanaway', 'picks'), { names }).catch(cloudErr);
  CLEAN.fitted = false; cleanawayRefresh();
}
function cleanawayPick(name, on){ const cur = (CLEAN.picks || []).filter(n => n !== name); if (on) cur.push(name); cleanawaySavePicks(cur); }
function cleanawayPickAll(){ cleanawaySavePicks([]); }
setInterval(() => { if (view === 'cleanaway' && document.getElementById('cl-status')) cleanawayDrawList(); }, 30000);   // keep the "x min ago" texts fresh
