/* =========================================================
   naus — press a button to have a naus report generated and emailed.

   How it works: this page only writes a request to Firestore. The report PC
   (naus-reports repo, naus_listener.py) checks for new requests every ~30 s,
   runs the report and emails it, then marks the request done / failed here.

   Firestore (not part of the yard data, not touched by cloudPush):
     nausButtons/<id>   { id, label, report, dates, email, color, order, sites:[siteId…] }   (no sites = every site)
     nausSites/<id>     { id, name, order }                       — set up in Setup → naus sites
     nausRequests/<id>  { id, label, report, start, end, email, site?, status, message, createdAt, updatedAt }
     nausRequests/_heartbeat  { status:'heartbeat', updatedAt }  — written by the report PC
   ========================================================= */

/* reports the report PC knows (value = name passed to naus_reports.py --report) */
const NAUS_REPORTS = [
  { v: 'PTS',             name: 'PTS Payment Summary (converted)' },
  { v: 'CRS',             name: 'CRS Report' },
  { v: 'MRF Weekly',      name: 'MRF Weekly Production Report' },
  { v: 'Monthly Claim',   name: 'MRF Monthly Claim' },
  { v: 'Quarterly Claim', name: 'MRF Quarterly Claim' },
  { v: 'Invoices',        name: 'MRF Invoices (Excel + CSV)' },
  { v: 'Weighbridge',     name: 'MRF Weighbridge Data (per client)' },
];
const NAUS_DATES = [
  { v: 'ask',          name: 'Ask when pressed' },
  { v: 'today',        name: 'Today' },
  { v: 'yesterday',    name: 'Yesterday' },
  { v: 'this_week',    name: 'This week (Mon – today)' },
  { v: 'last_week',    name: 'Last week (Mon – Sun)' },
  { v: 'this_month',   name: 'This month (1st – today)' },
  { v: 'last_month',   name: 'Last month' },
  { v: 'this_quarter', name: 'This quarter (to today)' },
  { v: 'last_quarter', name: 'Last quarter' },
];
/* emails are only sent to these domains (the report PC checks this too) */
const NAUS_EMAIL_DOMAINS = ['cairns.qld.gov.au'];
const NAUS_DEFAULT_BUTTONS = [
  { label: 'PTS Payment Summary – last week', report: 'PTS',             dates: 'last_week',    color: '#2563eb' },
  { label: 'PTS Payment Summary – pick dates', report: 'PTS',            dates: 'ask',          color: '#2563eb' },
  { label: 'CRS Report – yesterday',          report: 'CRS',             dates: 'yesterday',    color: '#1f8a4c' },
  { label: 'CRS Report – today so far',       report: 'CRS',             dates: 'today',        color: '#1f8a4c' },
  { label: 'MRF Weekly Production – last week', report: 'MRF Weekly',   dates: 'last_week',    color: '#e2701a' },
  { label: 'MRF Monthly Claim – last month',  report: 'Monthly Claim',   dates: 'last_month',   color: '#7c3aed' },
  { label: 'MRF Quarterly Claim – last quarter', report: 'Quarterly Claim', dates: 'last_quarter', color: '#7c3aed' },
  { label: 'MRF Invoices – last month',       report: 'Invoices',        dates: 'last_month',   color: '#b7791f' },
  { label: 'Weighbridge data per client – last month', report: 'Weighbridge', dates: 'last_month', color: '#0f766e' },
];

const NAUS = { buttons: new Map(), requests: new Map(), sites: new Map(), heartbeat: null, unsubs: null, edit: false, site: null };
/* naus.html (index.html?naus): the naus page on its own. It asks which site first, shows only that site's
   reports and their recent requests, and has no editing. */
const NAUS_ONLY = new URLSearchParams(location.search).has('naus');
const NAUS_EMAIL_KEY = 'containertracks:naus-email';

/* ---------- dates ---------- */
const nDay = d => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
function nausRange(mode){
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const mon = add(t, -((t.getDay() + 6) % 7));
  const q0 = Math.floor(t.getMonth() / 3) * 3;
  switch (mode){
    case 'today':        return [t, t];
    case 'yesterday':    return [add(t, -1), add(t, -1)];
    case 'this_week':    return [mon, t];
    case 'last_week':    return [add(mon, -7), add(mon, -1)];
    case 'this_month':   return [new Date(t.getFullYear(), t.getMonth(), 1), t];
    case 'last_month':   return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)];
    case 'this_quarter': return [new Date(t.getFullYear(), q0, 1), t];
    case 'last_quarter': return [new Date(t.getFullYear(), q0 - 3, 1), new Date(t.getFullYear(), q0, 0)];
  }
  return null;
}
const isoOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

/* ---------- Firestore ---------- */
function nausListen(){
  if (NAUS.unsubs || !CLOUD || !CLOUD.loaded) return;
  const { F, db } = CLOUD;
  const sub = (col, map, onDoc) => F.onSnapshot(F.collection(db, col), snap => {
    map.clear(); if (col === 'nausSites') NAUS.sitesLoaded = true;
    snap.forEach(d => onDoc ? onDoc(d) : map.set(d.id, d.data()));
    if (view === 'naus') nausScheduleRender(); else if (view === 'setup') nausSitesRefresh();
  }, err => {
    console.error(col, err);
    NAUS.error = err.code === 'permission-denied'
      ? 'Firebase refused access to the naus collections — paste the latest firestore.rules into Firebase (Firestore Database → Rules) and Publish.'
      : (err.message || String(err));
    if (view === 'naus') renderNaus();
  });
  NAUS.unsubs = [
    sub('nausButtons', NAUS.buttons),
    sub('nausSites', NAUS.sites),
    sub('nausRequests', NAUS.requests, d => {
      if (d.id === '_heartbeat') NAUS.heartbeat = d.data();
      else NAUS.requests.set(d.id, d.data());
    }),
  ];
}
function nausScheduleRender(){
  const a = document.activeElement;
  if (a && $('#main').contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return;   // don't redraw under someone typing
  renderNaus();
}
const nausSet = (col, id, data) => CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, col, id), data).catch(cloudErr);
const nausDel = (col, id) => CLOUD.F.deleteDoc(CLOUD.F.doc(CLOUD.db, col, id)).catch(cloudErr);

/* ---------- render ---------- */
function nausPcStatus(){
  const hb = NAUS.heartbeat && Date.parse(NAUS.heartbeat.updatedAt);
  if (!hb) return `<span class="pill warn">Report PC not seen yet</span>`;
  const mins = Math.round((Date.now() - hb) / 60000);
  const hb_ = NAUS.heartbeat || {};
  const where = hb_.folder ? ` title="${esc(hb_.pc || '')} · ${esc(hb_.folder)} · pid ${esc(hb_.pid)}"` : ' title="Old listener version - update it"';
  return mins <= 5
    ? `<span class="pill" style="background:#e5f4ea;color:var(--good)"${where}>● Report PC online${hb_.folder ? '' : ' (old version)'}</span>`
    : `<span class="pill warn" title="Requests wait until it's back">Report PC offline · last seen ${mins < 120 ? mins + ' min' : Math.round(mins / 60) + ' h'} ago</span>`;
}
const nausReportName = v => (NAUS_REPORTS.find(r => r.v === v) || { name: v }).name;
const nausDateName = v => (NAUS_DATES.find(d => d.v === v) || { name: v }).name;

function renderNaus(){
  if (!CLOUD){
    $('#main').innerHTML = `<div class="panel"><h2>naus reports</h2><p>This needs the shared Firebase database (firebase-config.js).</p></div>`;
    return;
  }
  nausListen();
  if (NAUS_ONLY && !NAUS.site) return nausPickSiteHtml();
  const site = NAUS_ONLY ? NAUS.sites.get(NAUS.site) : null;
  if (NAUS_ONLY && !site){ NAUS.site = null; return nausPickSiteHtml(); }
  let btns = [...NAUS.buttons.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.label).localeCompare(b.label));
  if (NAUS_ONLY) btns = btns.filter(b => nausOnSite(b, site.id));
  let reqs = [...NAUS.requests.values()].sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  /* the naus-only view lists just the requests for the reports this site has */
  if (NAUS_ONLY) reqs = reqs.filter(r => r.site ? r.site === site.id : btns.some(b => b.label === r.label && b.report === r.report));
  reqs = reqs.slice(0, 25);
  const st = r => ({
    pending: `<span class="pill warn">Waiting</span>`,
    running: `<span class="pill" style="background:#e0ecff;color:#1d4ed8">Running…</span>`,
    done:    `<span class="pill" style="background:#e5f4ea;color:var(--good)">Sent ✓</span>`,
    failed:  `<span class="pill" style="background:#fde8e6;color:var(--bad)">Failed</span>`,
    cancel:  `<span class="pill warn">Stopping…</span>`,
    cancelled: `<span class="pill">Stopped</span>`,
  }[r.status] || esc(r.status));

  $('#main').innerHTML = `
    <div class="panel">
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <h2 style="margin:0">naus reports${site ? ' · ' + esc(site.name) : ''}</h2> ${nausPcStatus()}
        <div class="spacer" style="flex:1"></div>
        ${NAUS_ONLY ? `<button onclick="NAUS.site=null;renderNaus()">Change site</button>`
          : `<button class="${NAUS.edit ? 'primary' : ''}" onclick="nausToggleEdit()">${NAUS.edit ? 'Done editing' : '✎ Edit buttons'}</button>`}
      </div>
      <p class="muted" style="margin:6px 0 14px">Press a report, check the email and dates, and it's generated from naus and emailed — usually within a few minutes (the PTS Payment Summary can take longer).</p>
      ${NAUS.error ? `<p style="color:var(--bad)"><b>${esc(NAUS.error)}</b></p>` : ''}
      ${btns.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:12px">
        ${btns.map(b => `
          <div style="border:1px solid var(--line);border-top:5px solid ${esc(b.color || '#e2701a')};border-radius:12px;padding:12px;display:flex;flex-direction:column;gap:6px;background:#fff">
            <b style="font-size:16px">${esc(b.label)}</b>
            <span class="muted" style="font-size:13px">${esc(nausReportName(b.report))} · ${esc(nausDateName(b.dates))}</span>
            ${b.email ? `<span class="muted" style="font-size:12px">→ ${esc(b.email)}</span>` : ''}
            ${!NAUS_ONLY && (b.sites || []).length ? `<span class="muted" style="font-size:12px">Site: ${esc(b.sites.map(id => (NAUS.sites.get(id) || { name: '?' }).name).join(', '))}</span>` : ''}
            <div style="display:flex;gap:6px;margin-top:auto;padding-top:6px">
              ${NAUS.edit
                ? `<button class="small" onclick="nausEditBtn('${b.id}')">Edit</button>
                   <button class="small" onclick="nausMove('${b.id}',-1)" title="Move earlier">◀</button>
                   <button class="small" onclick="nausMove('${b.id}',1)" title="Move later">▶</button>
                   <button class="small danger" onclick="nausDelBtn('${b.id}')" title="Delete button">✕</button>`
                : `<button class="primary" style="flex:1" onclick="nausPress('${b.id}')">Generate</button>`}
            </div>
          </div>`).join('')}
        ${NAUS.edit ? `<button onclick="nausEditBtn()" style="border-style:dashed;min-height:120px;font-size:16px">＋ Add button</button>` : ''}
      </div>` : NAUS_ONLY ? `<p class="muted">No reports have been set up for ${esc(site.name)} yet.</p>` : `<p class="muted">No report buttons yet.</p>
        <button class="primary" onclick="nausSeed()">Add the standard buttons</button> <button onclick="nausEditBtn()">＋ Add a button</button>`}
    </div>
    <div class="panel">
      <h2>Recent requests</h2>
      ${reqs.length ? `<div class="tbl-wrap"><table>
        <tr><th>Requested</th><th>Report</th><th>Dates</th><th>Email</th><th>Status</th><th></th></tr>
        ${reqs.map(r => `<tr>
          <td>${fmtDate(r.createdAt)}</td>
          <td><b>${esc(r.label || nausReportName(r.report))}</b></td>
          <td>${esc(r.start)}${r.end && r.end !== r.start ? ' – ' + esc(r.end) : ''}</td>
          <td>${esc(r.email)}</td>
          <td>${st(r)}${r.message ? `<div class="muted" style="white-space:normal;max-width:340px;font-size:12px">${esc(r.message)}</div>` : ''}</td>
          <td>${r.status === 'pending' ? `<button class="small danger" onclick="nausCancel('${r.id}')">Cancel</button>`
               : NAUS_ONLY && (r.status === 'running' || r.status === 'cancel') ? ''
               : r.status === 'running' ? `<button class="small danger" onclick="nausStop('${r.id}')">Stop</button>`
               : r.status === 'cancel' ? `<button class="small" onclick="nausStop('${r.id}')" title="Clear it if the report PC isn't running">Clear</button>`
               : `<button class="small" onclick="nausAgain('${r.id}')">Run again</button>`}</td></tr>`).join('')}
      </table></div>` : '<p class="muted">Nothing requested yet.</p>'}
    </div>`;
}

/* ---------- press a button ---------- */
function nausPress(id){
  const b = NAUS.buttons.get(id); if (!b) return;
  let email = b.email || '';
  try { email = email || localStorage.getItem(NAUS_EMAIL_KEY) || ''; } catch(e) {}
  const r = nausRange(b.dates) || nausRange('last_week');
  openDlg(b.label, `
    <p class="muted" style="margin-top:0">${esc(nausReportName(b.report))}</p>
    <label>Email to <span class="muted">(${NAUS_EMAIL_DOMAINS.map(d => '@' + d).join(', ')} only — separate several with commas)</span></label>
    <input id="nz-email" type="text" value="${esc(email)}" style="width:100%" placeholder="name@${NAUS_EMAIL_DOMAINS[0]}">
    <div style="display:flex;gap:12px;margin-top:12px;flex-wrap:wrap">
      <div><label>From</label><input id="nz-start" type="date" value="${isoOf(r[0])}"></div>
      <div><label>To</label><input id="nz-end" type="date" value="${isoOf(r[1])}"></div>
    </div>
    <p class="muted" style="font-size:13px">${b.dates === 'ask' ? 'Pick the dates for this report.' : `Preset: ${esc(nausDateName(b.dates))} — change the dates if you need different ones.`}</p>
    <p id="nz-err" style="color:var(--bad);margin:0"></p>`,
    `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="nausSubmit('${id}')">Generate &amp; email</button>`);
}
function nausEmails(text){
  const list = String(text || '').split(/[,;\s]+/).map(s => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length) return { err: 'Enter an email address.' };
  const bad = list.filter(e => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || !NAUS_EMAIL_DOMAINS.some(d => e.endsWith('@' + d)));
  if (bad.length) return { err: `Can't send to ${bad.join(', ')} — reports only go to ${NAUS_EMAIL_DOMAINS.map(d => '@' + d).join(', ')} addresses.` };
  return { list };
}
function nausSubmit(id){
  const b = NAUS.buttons.get(id); if (!b) return;
  const em = nausEmails($('#nz-email').value);
  if (em.err) return $('#nz-err').textContent = em.err;
  const s = $('#nz-start').value, e = $('#nz-end').value;
  if (!s || !e) return $('#nz-err').textContent = 'Pick both dates.';
  if (s > e) return $('#nz-err').textContent = 'The From date is after the To date.';
  if (e > isoOf(new Date())) return $('#nz-err').textContent = "The To date can't be in the future.";
  try { localStorage.setItem(NAUS_EMAIL_KEY, em.list.join(', ')); } catch(e) {}
  nausQueue(Object.assign({ label: b.label, report: b.report, start: nDay(fromIso(s)), end: nDay(fromIso(e)), email: em.list.join(', ') }, NAUS_ONLY && NAUS.site ? { site: NAUS.site } : {}));
  closeDlg();
}
function nausQueue(r){
  const id = uid(), now = new Date().toISOString();
  nausSet('nausRequests', id, Object.assign({ id, status: 'pending', message: '', createdAt: now, updatedAt: now }, r));
  toast('Requested — it will be emailed when ready');
}
function nausCancel(id){ if (confirm('Cancel this request?')) nausDel('nausRequests', id); }
/* running: ask the report PC to stop it. If the PC isn't running, just clear it. */
function nausPcOnline(){ const hb = NAUS.heartbeat && Date.parse(NAUS.heartbeat.updatedAt); return hb && Date.now() - hb < 5 * 60000; }
function nausStop(id){
  const r = NAUS.requests.get(id); if (!r) return;
  const now = new Date().toISOString();
  if (!nausPcOnline() || r.status === 'cancel'){
    if (!confirm("The report PC isn't responding, so this will just mark the request as stopped. Carry on?")) return;
    return nausSet('nausRequests', id, Object.assign({}, r, { status: 'cancelled', message: 'Cleared in MRF Life', updatedAt: now }));
  }
  if (!confirm('Stop this report?')) return;
  nausSet('nausRequests', id, Object.assign({}, r, { status: 'cancel', updatedAt: now }));
  toast('Stopping — the report PC will stop it within a few seconds');
}
function nausAgain(id){
  const r = NAUS.requests.get(id); if (!r) return;
  nausQueue(Object.assign({ label: r.label, report: r.report, start: r.start, end: r.end, email: r.email }, r.site ? { site: r.site } : {}));
}

/* ---------- edit buttons ---------- */
function nausToggleEdit(){ NAUS.edit = !NAUS.edit; renderNaus(); }
function nausEditBtn(id){
  const b = (id && NAUS.buttons.get(id)) || { label: '', report: 'PTS', dates: 'last_week', email: '', color: '#e2701a' };
  openDlg(id ? 'Edit button' : 'New button', `
    <label>Button name</label><input id="nb-label" value="${esc(b.label)}" style="width:100%" placeholder="e.g. PTS Payment Summary – last week">
    <label style="margin-top:10px">Report</label>
    <select id="nb-report" style="width:100%">${NAUS_REPORTS.map(r => `<option value="${esc(r.v)}" ${r.v === b.report ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
    <label style="margin-top:10px">Dates</label>
    <select id="nb-dates" style="width:100%">${NAUS_DATES.map(d => `<option value="${d.v}" ${d.v === b.dates ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
    <label style="margin-top:10px">Default email <span class="muted">(optional — people can change it when they press the button)</span></label>
    <input id="nb-email" value="${esc(b.email || '')}" style="width:100%" placeholder="name@${NAUS_EMAIL_DOMAINS[0]}">
    <label style="margin-top:10px">Colour</label><input id="nb-color" type="color" value="${esc(b.color || '#e2701a')}">
    <label style="margin-top:10px">Sites <span class="muted">(which sites can see this report in the naus-only view; none ticked = every site)</span></label>
    ${nausSiteList().length ? nausSiteList().map(s => `<label style="display:flex;gap:6px;align-items:center;font-weight:400;margin:2px 0"><input type="checkbox" class="nb-site" value="${esc(s.id)}" ${(b.sites || []).includes(s.id) ? 'checked' : ''} style="width:auto"> ${esc(s.name)}</label>`).join('') : '<p class="muted" style="margin:2px 0">No sites yet — add them in Setup → naus sites.</p>'}
    <p id="nb-err" style="color:var(--bad);margin:8px 0 0"></p>`,
    `<button onclick="closeDlg()">Cancel</button><button class="primary" onclick="nausSaveBtn('${id || ''}')">Save</button>`);
}
function nausSaveBtn(id){
  const label = $('#nb-label').value.trim();
  if (!label) return $('#nb-err').textContent = 'Give the button a name.';
  const emailText = $('#nb-email').value.trim();
  let email = '';
  if (emailText){ const em = nausEmails(emailText); if (em.err) return $('#nb-err').textContent = em.err; email = em.list.join(', '); }
  const old = id ? NAUS.buttons.get(id) : null;
  const order = old ? old.order : Math.max(0, ...[...NAUS.buttons.values()].map(x => x.order || 0)) + 1;
  id = id || uid();
  nausSet('nausButtons', id, { id, label, report: $('#nb-report').value, dates: $('#nb-dates').value, email, color: $('#nb-color').value, order, sites: [...document.querySelectorAll('.nb-site:checked')].map(i => i.value) });
  closeDlg(); toast('Saved');
}
function nausDelBtn(id){
  const b = NAUS.buttons.get(id);
  if (b && confirm(`Delete the "${b.label}" button?`)) nausDel('nausButtons', id);
}
function nausMove(id, dir){
  const list = [...NAUS.buttons.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const i = list.findIndex(b => b.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  list.forEach((b, k) => { if (b.order !== k + 1) nausSet('nausButtons', b.id, Object.assign({}, b, { order: k + 1 })); });
}
function nausSeed(){
  NAUS_DEFAULT_BUTTONS.forEach((b, k) => { const id = uid() + k; nausSet('nausButtons', id, Object.assign({ id, email: '', order: k + 1 }, b)); });
  toast('Standard buttons added');
}

/* ---------- sites ---------- */
const nausSiteList = () => [...NAUS.sites.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(b.name));
const nausOnSite = (b, siteId) => !(b.sites || []).length || b.sites.includes(siteId);
function nausPickSiteHtml(){
  const sites = nausSiteList();
  $('#main').innerHTML = `<div class="panel" style="max-width:560px;margin:30px auto;text-align:center">
    <h2>Which site?</h2>
    ${NAUS.error ? `<p style="color:var(--bad)"><b>${esc(NAUS.error)}</b></p>` : ''}
    ${sites.length ? `<div style="display:grid;gap:10px;margin-top:10px">${sites.map(s => `<button class="primary" style="font-size:18px;padding:14px" onclick="NAUS.site='${s.id}';renderNaus()">${esc(s.name)}</button>`).join('')}</div>`
      : `<p class="muted">${NAUS.sitesLoaded ? 'No sites have been set up yet. Ask the MRF Life admin to add them in Setup → naus sites.' : 'Loading…'}</p>`}
  </div>`;
}
function secNausSites(){
  nausListen();
  return `<div class="panel" id="s-naus">${nausSitesInner()}</div>`;
}
function nausSitesInner(){
  const sites = nausSiteList(), n = id => [...NAUS.buttons.values()].filter(b => (b.sites || []).includes(id)).length;
  return `<h2>naus sites</h2>
    <p class="muted">The sites people choose from on the naus-only page (<b>naus.html</b>). Add a report to a site by ticking it under <b>✎ Edit buttons</b> on the naus tab. A report with no site ticked shows for every site.</p>
    <div class="row" style="margin-bottom:12px"><div><label>Site name</label><input id="ns-name" style="width:220px" placeholder="e.g. Portsmith MRF" onkeydown="if(event.key==='Enter')nausSiteAdd()"></div>
      <div><label>&nbsp;</label><button class="primary" onclick="nausSiteAdd()">Add site</button></div></div>
    ${sites.length ? `<div class="tbl-wrap"><table><tr><th>Site</th><th class="n">Reports on it</th><th></th></tr>
      ${sites.map(s => `<tr><td><input value="${esc(s.name)}" style="width:240px" onchange="nausSiteRename('${s.id}',this.value)"></td><td class="n">${n(s.id)}</td>
        <td><button class="small danger" onclick="nausSiteDel('${s.id}')">Delete</button></td></tr>`).join('')}</table></div>` : '<p class="muted">No sites yet.</p>'}`;
}
function nausSitesRefresh(){
  const el = $('#s-naus'), a = document.activeElement;
  if (!el || (a && el.contains(a) && a.tagName === 'INPUT')) return;
  el.innerHTML = nausSitesInner();
}
function nausSiteAdd(){
  const name = $('#ns-name').value.trim(); if (!name) return;
  if (nausSiteList().some(s => s.name.toLowerCase() === name.toLowerCase())) return toast('That site already exists');
  const id = uid(), order = Math.max(0, ...nausSiteList().map(s => s.order || 0)) + 1;
  nausSet('nausSites', id, { id, name, order }); $('#ns-name').value = ''; toast('Site added');
}
function nausSiteRename(id, name){
  const s = NAUS.sites.get(id); name = name.trim(); if (!s || !name) return;
  nausSet('nausSites', id, Object.assign({}, s, { name }));
}
function nausSiteDel(id){
  const s = NAUS.sites.get(id);
  if (s && confirm(`Delete the site "${s.name}"? Reports ticked only for it will then show for every site.`)){
    [...NAUS.buttons.values()].filter(b => (b.sites || []).includes(id)).forEach(b => nausSet('nausButtons', b.id, Object.assign({}, b, { sites: b.sites.filter(x => x !== id) })));
    nausDel('nausSites', id);
  }
}
/* the naus-only page: just this tab, no editing */
function nausOnlySetup(){
  document.body.classList.add('nausmode');
  document.title = 'MRF Life · naus reports';
  $('#yard-tag').textContent = 'naus';
  $('#nav').remove(); $('#btn-swap').remove();
  view = 'naus';
}

/* keep the online indicator fresh while the tab is open */
setInterval(() => { if (view === 'naus' && NAUS.unsubs) nausScheduleRender(); }, 60000);
