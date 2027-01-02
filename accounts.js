/* accounts.js — the Accounts screen: admins add logins, choose what each one can see, give each a picture.
   Everyone signed in can also change their own name, picture and password here.  Needs the Pi data server. */
const ACC = { list: null, sites: [], tabs: [], edit: null, anon: null, anonEdit: null, err: '', busy: false };
const ACC_LV = [['hidden', 'Hidden'], ['view', 'View'], ['edit', 'Edit']];
const accTabName = t => (AX_TABS.find(x => x[0] === t) || [t, t])[1];
const ACC_YARD = ['daysheet', 'runsheet', 'cleanaway', 'yard', 'mrflots', 'lots', 'crs', 'history', 'naus', 'setup'];
const accPreset = (name, anon) => { const tabs = {}; AX_TABS.forEach(([t]) => { tabs[t] = name === 'view' ? (t === 'invoices' ? 'hidden' : 'view') : ACC_YARD.includes(t) && name !== 'none' ? 'edit' : 'hidden'; });
  if (name === 'station'){ tabs.sites = 'view'; tabs.data = 'edit'; tabs.sitesheet = 'edit'; } return { tabs, revenue: !anon && name !== 'yard', export: !anon && name !== 'yard' }; };
const ACC_TABS = { invoices: ['🧾', 'Invoices'], sites: ['🏭', 'Sites'], data: ['📊', 'Reports (naus data)'], sitesheet: ['🗒️', 'Site Day Sheet'] };
const accMe = () => CLOUD.pauth.currentUser;
const accApi = (m, p, b) => PI.api(m, p, b);
const accInit = n => { n = String(n || '?').trim(); const w = n.split(/[\s@._-]+/).filter(Boolean); return ((w[0] || '?')[0] + (w[1] ? w[1][0] : '')).toUpperCase(); };
const accHue = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const accAv = (u, size = 44) => u.avatar ? `<img src="${esc(u.avatar)}" alt="" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex:none">`
  : `<span style="width:${size}px;height:${size}px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;background:hsl(${accHue(u.email)} 55% 42%);color:#fff;font-weight:700;font-size:${Math.round(size * .38)}px">${esc(accInit(u.name || u.email))}</span>`;
window.accAvatarHTML = (u, size) => accAv(u, size);

function renderAccounts(){
  const el = $('#main');
  if (!CLOUD || !(window.PI && PI.on && PI.routes.has('invoices'))){ el.innerHTML = '<div class="panel"><h2>👥 Accounts</h2><p>This needs the Pi data server (pi-config.js).</p></div>'; return; }
  invBind();
  const u = accMe();
  if (!u || u.isAnonymous){ invLogin('', '👥 Accounts', 'Sign in to manage logins, or to change your own picture and password.'); return; }
  invIdle();
  if ($('#acc') && ACC.list) return;                                   // don't wipe the form while it is open
  if ((u.role === 'admin' || u.role === 'manager') && !ACC.list){ el.innerHTML = '<div class="panel">Loading…</div>'; accLoad(); return; }
  el.innerHTML = '<div id="acc"></div>'; accDraw();
}
function accAuth(u){ if (!(u && !u.isAnonymous)){ ACC.list = null; ACC.edit = null; } if (view === 'accounts') renderAccounts(); }
async function accLoad(){
  try { const r = await accApi('GET', '/users'); ACC.list = r.users; ACC.sites = r.sites; ACC.tabs = r.tabs; ACC.anon = r.anon; ACC.ceil = r.ceil; ACC.err = ''; }
  catch (e){ ACC.err = e.message || String(e); ACC.list = []; }
  if (view === 'accounts'){ $('#main').innerHTML = '<div id="acc"></div>'; accDraw(); }
}
const accPill = (t, c = '#e8eef7') => `<span style="background:${c};border-radius:999px;padding:2px 9px;font-size:12px;white-space:nowrap">${t}</span>`;
function accDraw(){
  const root = $('#acc'); if (!root) return; const me = accMe(), admin = me.role === 'admin', manage = admin || me.role === 'manager';
  const ago = t => t ? new Date(t).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never';
  root.innerHTML = `
  <div class="panel noprint" style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
    ${accAv(me, 52)}<div><h2 style="margin:0">${esc(me.name || me.email)}</h2><small class="muted">${esc(me.email)} · ${me.role === 'admin' ? 'Admin' : me.role === 'manager' ? 'Manager' : 'Site account'}</small></div>
    <span style="flex:1"></span><button class="small" onclick="ACC.edit={self:1};accDraw()">My profile</button><button class="small" onclick="invSignOut()">Sign out</button>
  </div>
  ${admin ? `<div class="panel noprint"><b>My menu</b> <small class="muted">Untick a tab to tuck it out of your own menu. Saved with your login, so it follows you to any device; nobody else's menu changes.</small>
    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px">${AX_TABS.filter(([t]) => t !== 'sitesheet' || true).map(([t, l]) => `<label style="display:inline-flex;gap:5px;align-items:center;border:1px solid var(--line);border-radius:999px;padding:3px 10px;font-weight:400;cursor:pointer"><input type="checkbox" ${axTucked(t) ? '' : 'checked'} onchange="axTuck('${t}',!this.checked)"> ${esc(l)}</label>`).join('')}</div></div>` : ''}
  ${ACC.err ? `<div class="panel" style="color:#b91c1c"><b>${esc(ACC.err)}</b></div>` : ''}
  ${admin && ACC.log ? accLogPanel() : ''}
  ${ACC.edit ? accForm() : ''}${ACC.anonEdit ? accAnonForm() : ''}${ACC.ceilEdit ? accCeilForm() : ''}
  ${manage ? `<div class="panel noprint"><div style="display:flex;align-items:center;gap:10px;margin-bottom:8px"><h2 style="margin:0">👥 Logins</h2><span style="flex:1"></span><button class="primary" onclick="accNew()">+ New login</button></div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px">${accAnonCard()}${accCeilCard()}${(ACC.list || []).map(x => `
      <div style="border:1px solid var(--line);border-radius:12px;padding:12px;display:flex;gap:12px;${x.disabled ? 'opacity:.55' : ''}">
        ${accAv(x, 48)}<div style="min-width:0;flex:1">
          <div style="font-weight:700">${esc(x.name || x.email)} ${x.disabled ? accPill('Turned off', '#fee2e2') : ''}</div>
          <small class="muted" style="word-break:break-all">${esc(x.email)}</small>
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin:6px 0">${accPill(x.role === 'admin' ? 'Admin' : x.role === 'manager' ? 'Manager' : 'Site account', x.role === 'admin' ? '#ffe9d6' : x.role === 'manager' ? '#efe4fb' : '#e8eef7')}${x.role !== 'admin' ? x.sites.map(s => accPill(esc(siteName(s)))).join('') : accPill('All sites')}${x.canPassword === false ? accPill('Can\u2019t set own password', '#fee2e2') : ''}</div>
          <div style="display:flex;gap:5px;flex-wrap:wrap">${x.role === 'admin' ? accPill('Everything', '#eef6ee') + (((x.perms && x.perms.tabs && x.perms.tabs.office) || 'hidden') !== 'hidden' ? accPill('Office' + (x.perms.tabs.office === 'view' ? ' \u{1F441}' : ''), '#eef6ee') : '') : AX_TABS.filter(([t]) => (x.perms.tabs[t] || 'hidden') !== 'hidden').map(([t, l]) => accPill(l + (x.perms.tabs[t] === 'view' ? ' \u{1F441}' : ''), '#eef6ee')).join('') || '<small class="muted">No screens</small>'}</div>
          <small class="muted">Last sign-in: ${ago(x.lastLogin)}</small>${admin ? ` <button class="small" style="margin-left:6px" onclick="accLogOpen('${esc(x.email)}')">Changes</button>` : ''}
        </div>
        <div style="display:flex;flex-direction:column;gap:4px"><button class="small" onclick="accEdit('${esc(x.email)}')">Edit</button></div>
      </div>`).join('')}</div></div>` : `<div class="panel muted">Only admins and managers can add logins or change who sees what. Ask an admin if you need access changed.</div>`}`;
}
/* change log per login (admins only): what each login changed over the last week */
const ACC_COL = { officeCapex: 'Capex project', officeFiles: 'Office picture/file', officeMonthly: 'Monthly report page', officePhotos: 'Monthly report picture', containers: 'Container', bays: 'Bays', prefixes: 'Prefixes', materials: 'Materials', trucks: 'Trucks', history: 'History', loads: 'CRS load', crsSheets: 'CRS sheet', nausButtons: 'naus buttons', nausSites: 'naus sites', nausRequests: 'naus request', allotrac: 'Allotrac', cleanaway: 'Cleanaway', invoices: 'Invoices', sitestats: 'Site stats', nausReports: 'naus report', nausFolders: 'naus folders', ptsSnapshots: 'PTS snapshot', siteItems: 'Site day sheet', stocktakes: 'Stocktake', balerTotals: 'Baler totals' };
const ACC_SET = { runsheet: 'Run sheet', daynotes: 'Day sheet notes', arrivals: 'Arrivals', companies: 'Companies' };
const ACC_ACT = { login: 'Signed in', 'login-fail': 'Failed sign-in', 'password-self': 'Changed own password', 'user-add': 'Added a login', 'user-edit': 'Edited a login', 'user-remove': 'Removed a login' };
async function accLogOpen(who){
  const x = who === '-' ? null : (ACC.list || []).find(r => r.email === who);
  ACC.log = { who, label: who === '-' ? 'Not signed in (yard screens)' : ((x && x.name) || who), rows: null, err: '' }; accDraw();
  try { ACC.log.rows = (await accApi('GET', '/users/changes?who=' + encodeURIComponent(who))).rows; } catch (e){ ACC.log.err = e.message || String(e); }
  accDraw(); const el = $('#acc-log'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'nearest' });
}
function accLogPanel(){
  const L = ACC.log, fmtT = t => new Date(t).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' }), fmtD = t => new Date(t).toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'short' });
  let body;
  if (L.err) body = `<div style="color:#b91c1c">${esc(L.err)}</div>`;
  else if (!L.rows) body = '<small class="muted">Loading…</small>';
  else if (!L.rows.length) body = '<small class="muted">Nothing recorded for this login in the last 7 days.</small>';
  else {
    let day = '';
    body = L.rows.map(r => {
      const d = fmtD(r.ts), head = d !== day ? `<div style="font-weight:700;margin:12px 0 4px">${esc(d)}</div>` : ''; day = d;
      let what;
      if (r.action === 'change' || r.action === 'set' || r.action === 'update' || r.action === 'delete'){
        const lab = r.col === 'settings' ? (ACC_SET[r.id] || 'Setting ' + r.id) : (ACC_COL[r.col] || r.col);
        const k = r.detail && r.detail.k ? r.detail.k : [], n = r.detail && r.detail.n > 1 ? ` · saved ${r.detail.n} times` : '';
        const verb = k[0] === '(new)' ? 'Added' : (k[0] === '(deleted)' || r.action === 'delete') ? 'Removed' : 'Changed';
        what = `<b>${verb} ${esc(lab)}</b>${r.col !== 'settings' && r.id && r.col !== 'bays' ? ` <small class="muted">${esc(String(r.id).slice(0, 24))}</small>` : ''}${k.length && k[0][0] !== '(' ? ` <small class="muted">(${esc(k.join(', '))})</small>` : ''}<small class="muted">${n}</small>`;
      } else what = `<b>${esc(ACC_ACT[r.action] || r.action)}</b>${r.id && r.col === 'users' ? ` <small class="muted">${esc(r.id)}</small>` : ''}`;
      return `${head}<div style="display:flex;gap:10px;padding:3px 0;border-bottom:1px solid var(--line)"><small class="muted" style="width:64px;flex:none">${fmtT(r.ts)}</small><div>${what}</div></div>`;
    }).join('');
  }
  return `<div class="panel noprint" id="acc-log" style="border:2px solid var(--accent,#f47230)"><div style="display:flex;align-items:center;gap:10px"><h2 style="margin:0">Changes by ${esc(L.label)}</h2><small class="muted">last 7 days, newest first. Repeated saves of the same thing within 15 minutes show as one line.</small><span style="flex:1"></span><button class="small" onclick="ACC.log=null;accDraw()">Close</button></div>${body}</div>`;
}
function accNew(){ ACC.edit = { isNew: 1, email: '', name: '', role: 'site', sites: [], perms: accPreset('station'), avatar: '', disabled: false }; ACC.anonEdit = null; accDraw(); $('#acc-email') && $('#acc-email').focus(); }
function accEdit(email){ const x = ACC.list.find(r => r.email === email); if (!x) return; ACC.edit = JSON.parse(JSON.stringify(x)); ACC.anonEdit = null; if (!ACC.edit.perms) ACC.edit.perms = accPreset('station'); accDraw(); window.scrollTo(0, 0); }
function accForm(){
  const f = ACC.edit, me = accMe(), self = !!f.self, admin = me.role === 'admin', manage = admin || me.role === 'manager';
  if (self){ f.email = me.email; if (f.name === undefined) f.name = me.name || ''; if (f.avatar === undefined) f.avatar = me.avatar || ''; }
  const ck = (id, on, label, extra = '') => `<label style="font-weight:400;display:inline-flex;gap:6px;align-items:center;margin-right:12px"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${extra}> ${label}</label>`;
  return `<div class="panel noprint" id="acc-form" style="border:2px solid var(--accent,#f47230)"><h2 style="margin-top:0">${self ? 'My profile' : f.isNew ? 'New login' : 'Edit ' + esc(f.email)}</h2>
    <div style="display:flex;gap:16px;flex-wrap:wrap">
      <div style="text-align:center;width:150px"><div id="acc-pic">${accAv(f, 96)}</div>
        <div style="display:flex;gap:6px;justify-content:center;margin-top:8px;flex-wrap:wrap"><button class="small" onclick="$('#acc-file').click()">Choose picture…</button>${f.avatar ? '<button class="small" onclick="accPic(\'\')">Remove</button>' : ''}</div>
        <input type="file" id="acc-file" accept="image/*" style="display:none" onchange="accFile(this)"></div>
      <div style="flex:1;min-width:280px;display:grid;gap:10px;align-content:start">
        <div><label>Email (the login)</label><input id="acc-email" value="${esc(f.email)}" ${f.isNew ? '' : 'disabled'} placeholder="name@example.com" style="width:100%" autocomplete="off"></div>
        <div><label>Name shown</label><input id="acc-name" value="${esc(f.name || '')}" placeholder="e.g. Leanne" style="width:100%" maxlength="60"></div>
        ${self && me.canPassword === false ? `<div><label>Password</label><small class="muted" style="display:block">Your login can\u2019t change its own password. Ask whoever looks after your logins.</small></div>` : self ? `<div><label>Change password</label><div style="display:grid;gap:6px"><input type="password" id="acc-cur" value="${esc(f.cur || '')}" placeholder="Current password" autocomplete="current-password"><input type="password" id="acc-pw" value="${esc(f.pw || '')}" placeholder="New password (10+ characters)" autocomplete="new-password"></div></div>`
          : `<div><label>${f.isNew ? 'Password' : 'Reset password (leave empty to keep)'}</label><div style="display:flex;gap:6px"><input id="acc-pw" value="${esc(f.pw || '')}" placeholder="10+ characters" style="flex:1" autocomplete="off"><button class="small" onclick="accGen()">Make one</button></div><small class="muted">Passwords are never shown again. Tell the person it, ideally in person.</small></div>`}
      </div>
      ${self || !manage ? '' : `<div style="flex:1;min-width:280px;display:grid;gap:10px;align-content:start">
        ${admin ? `<div><label>Role</label><select id="acc-role" onchange="accRole(this.value)"><option value="site" ${f.role === 'site' ? 'selected' : ''}>Site account: only the sites you tick</option><option value="manager" ${f.role === 'manager' ? 'selected' : ''}>Manager: looks after the site logins for the sites you tick (not an admin)</option><option value="admin" ${f.role === 'admin' ? 'selected' : ''}>Admin: all sites, can manage everything</option></select></div>` : ''}
        ${f.role !== 'admin' ? `<div><label>Sites they can see</label><div>${ACC.sites.map(s => ck('acc-s-' + s, f.sites.includes(s), siteName(s))).join('')}</div></div>` : ''}
        ${f.role !== 'admin' ? `<div><label>What they can do on each screen</label>${accMatrix(f.perms, false, me.role === 'manager' ? ACC.ceil : null)}${me.role === 'manager' ? '<small class="muted" style="display:block">You can only give a login the screens an admin has made available to you.</small>' : ''}</div><div>${ck('acc-canpw', f.canPassword !== false, 'Can change their own password')}</div>` : `<small class="muted">Admins can see and change everything, on every site, except the Office tab.</small><div><label>Office tab (Capex form filler, Monthly report)</label>${ACC_LV.map(([v, l]) => `<label style="font-weight:400;display:inline-flex;gap:5px;align-items:center;margin-right:12px"><input type="radio" name="acc-ofc" value="${v}" ${((f.perms && f.perms.tabs && f.perms.tabs.office) || 'hidden') === v ? 'checked' : ''}> ${l}</label>`).join('')}<small class="muted" style="display:block">Hidden for everyone until you switch it on here.</small></div>`}
        ${f.isNew ? '' : `<div>${ck('acc-off', f.disabled, 'Turn this login off (can\u2019t sign in)', f.email === me.email ? 'disabled' : '')}</div>`}
      </div>`}
    </div>
    <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><button class="primary" onclick="accSave()" ${ACC.busy ? 'disabled' : ''}>${ACC.busy ? 'Saving…' : 'Save'}</button><button onclick="ACC.edit=null;ACC.err='';accDraw()">Cancel</button>
      ${!self && !f.isNew && f.email !== me.email ? '<span style="flex:1"></span><button class="danger" onclick="accDelete()">Delete this login</button>' : ''}</div></div>`;
}
function accGen(){ const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = new Uint32Array(14); crypto.getRandomValues(r); const pw = [...r].map(n => a[n % a.length]).join(''); const i = $('#acc-pw'); i.value = pw; i.focus(); i.select(); }
function accRole(v){ accRead(); ACC.edit.role = v; accDraw(); }
function accSetPreset(name){ accRead(); ACC.edit.perms = accPreset(name); accDraw(); }
function accRead(){                                                 // copy the form back into ACC.edit before redrawing
  const f = ACC.edit; if (!f) return;
  if ($('#acc-pw')) f.pw = $('#acc-pw').value; if ($('#acc-cur')) f.cur = $('#acc-cur').value;
  if ($('#acc-name')) f.name = $('#acc-name').value; if ($('#acc-email') && f.isNew) f.email = $('#acc-email').value;
  if (!f.self && ($('#acc-role') || $('#acc-matrix-managed') || $('input[name^="acc-p-"]'))){ if ($('#acc-role')) f.role = $('#acc-role').value; if (f.role !== 'admin'){ f.perms = accReadPerms(f.perms); f.sites = ACC.sites.filter(s => $('#acc-s-' + s) && $('#acc-s-' + s).checked); if ($('#acc-canpw')) f.canPassword = $('#acc-canpw').checked; } if (f.role === 'admin'){ const o = document.querySelector('input[name="acc-ofc"]:checked'); f.perms = { tabs: { office: o ? o.value : ((f.perms && f.perms.tabs && f.perms.tabs.office) || 'hidden') } }; } if ($('#acc-off')) f.disabled = $('#acc-off').checked; }
}
const accCk = (id, on, label, extra = '') => `<label style="font-weight:400;display:inline-flex;gap:6px;align-items:center;margin-right:12px"><input type="checkbox" id="${id}" ${on ? 'checked' : ''} ${extra}> ${label}</label>`;
const ACC_RK = { hidden: 0, view: 1, edit: 2 };
function accMatrix(p, anon, ceil, noPreset){
  const row = ([t, l]) => { const forced = anon && (t === 'invoices' || t === 'data' || t === 'office'), top = ceil ? (ceil.tabs[t] || 'hidden') : 'edit';
    return `<tr><td>${l}${forced ? ' <small class="muted">(sign-in only)</small>' : top === 'hidden' ? ' <small class="muted">(not available to you)</small>' : top === 'view' ? ' <small class="muted">(view only)</small>' : ''}</td>${ACC_LV.map(([v]) => { const dis = forced && v !== 'hidden' || anon && t === 'sites' && v === 'edit' || ACC_RK[v] > ACC_RK[top];
      return `<td style="text-align:center"><input type="radio" name="acc-p-${t}" value="${v}" ${(p.tabs[t] || 'hidden') === v ? 'checked' : ''} ${dis ? 'disabled' : ''}></td>`; }).join('')}</tr>`; };
  return `<table class="rpt" style="max-width:420px"><thead><tr><th>Screen</th>${ACC_LV.map(([, l]) => `<th style="text-align:center">${l}</th>`).join('')}</tr></thead><tbody>${AX_TABS.map(row).join('')}</tbody></table>
    <div style="margin-top:6px">${accCk('acc-rev', !!p.revenue, 'Can see money figures (revenue)', anon || (ceil && !ceil.revenue) ? 'disabled' : '')}${accCk('acc-exp', !!p.export, 'Can export and print', anon || (ceil && !ceil.export) ? 'disabled' : '')}</div>
    ${noPreset ? '' : `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px"><small class="muted">Quick set:</small><button class="small" type="button" onclick="${anon ? 'accAnonPreset' : 'accSetPreset'}('yard')">Yard screens only</button>${anon ? '' : `<button class="small" type="button" onclick="accSetPreset('station')">Transfer station staff</button><button class="small" type="button" onclick="accSetPreset('view')">Everything view only</button>`}<button class="small" type="button" onclick="${anon ? 'accAnonPreset' : 'accSetPreset'}('none')">Nothing</button></div>`}
    <small class="muted" style="display:block;margin-top:4px">Hidden: not shown. View: can look, can\u2019t change. Edit: can change. ${anon ? 'Not-signed-in visitors only ever see the MRF site, and never Invoices or Data.' : 'Sites, Data and the PTS Payment Summary only show the sites ticked above.'}</small>`;
}
function accReadPerms(old){ const p = { tabs: {}, revenue: !!($('#acc-rev') && $('#acc-rev').checked), export: !!($('#acc-exp') && $('#acc-exp').checked) };
  AX_TABS.forEach(([t]) => { const r = document.querySelector(`input[name="acc-p-${t}"]:checked`); p.tabs[t] = r ? r.value : ((old && old.tabs[t]) || 'hidden'); }); return p; }
function accAnonCard(){
  const a = ACC.anon; if (!a) return '';
  const shown = AX_TABS.filter(([t]) => (a.tabs[t] || 'hidden') !== 'hidden').map(([t, l]) => accPill(l + (a.tabs[t] === 'view' ? ' \u{1F441}' : ''), '#eef6ee')).join('');
  return `<div style="border:1px dashed var(--line);border-radius:12px;padding:12px;display:flex;gap:12px;background:#fafbfc"><span style="width:48px;height:48px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;background:#e5e7eb;font-size:22px">\u{1F310}</span><div style="min-width:0;flex:1">
    <div style="font-weight:700">Not signed in</div><small class="muted">Anyone who opens the site without a login</small>
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">${shown || '<small class="muted">No screens</small>'}</div></div>
    <div style="display:flex;flex-direction:column;gap:4px"><button class="small" onclick="accAnonOpen()">Edit</button>${accMe().role === 'admin' ? `<button class="small" onclick="accLogOpen('-')">Changes</button>` : ''}</div></div>`;
}
function accCeilCard(){
  const a = ACC.ceil; if (!a || accMe().role !== 'admin') return '';
  const shown = AX_TABS.filter(([t]) => (a.tabs[t] || 'hidden') !== 'hidden').map(([t, l]) => accPill(l + (a.tabs[t] === 'view' ? ' \u{1F441}' : ''), '#eef6ee')).join('');
  return `<div style="border:1px dashed var(--line);border-radius:12px;padding:12px;display:flex;gap:12px;background:#faf8fe"><span style="width:48px;height:48px;border-radius:50%;flex:none;display:inline-flex;align-items:center;justify-content:center;background:#efe4fb;font-size:22px">\u{1F6E0}</span><div style="min-width:0;flex:1">
    <div style="font-weight:700">What managers can hand out</div><small class="muted">The most a manager can give the site logins they look after. Anything set to Hidden here is out of their reach.</small>
    <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:6px">${shown || '<small class="muted">No screens</small>'}</div></div>
    <div><button class="small" onclick="ACC.edit=null;ACC.anonEdit=null;ACC.ceilEdit={perms:JSON.parse(JSON.stringify(ACC.ceil))};accDraw();window.scrollTo(0,0)">Edit</button></div></div>`;
}
function accCeilForm(){
  return `<div class="panel noprint" style="border:2px solid var(--accent,#f47230)"><h2 style="margin-top:0">\u{1F6E0} What managers can hand out to site logins</h2>
    <p class="muted" style="margin-top:0">A manager can give a login any screen set to View or Edit here, up to that level. Hidden screens can\u2019t be given out by managers (only by admins).</p>
    ${accMatrix(ACC.ceilEdit.perms, false, null, true)}
    <div style="display:flex;gap:8px;margin-top:12px"><button class="primary" onclick="accCeilSave()" ${ACC.busy ? 'disabled' : ''}>${ACC.busy ? 'Saving\u2026' : 'Save'}</button><button onclick="ACC.ceilEdit=null;accDraw()">Cancel</button></div></div>`;
}
async function accCeilSave(){
  ACC.ceilEdit.perms = accReadPerms(ACC.ceilEdit.perms); ACC.busy = true; ACC.err = '';
  try { const r = await accApi('PUT', '/users/ceiling', { perms: ACC.ceilEdit.perms }); ACC.ceil = r.ceil; ACC.ceilEdit = null; toast && toast('Saved'); } catch (e){ ACC.err = e.message || String(e); }
  ACC.busy = false; accDraw();
}
function accAnonOpen(){ ACC.edit = null; ACC.anonEdit = { perms: JSON.parse(JSON.stringify(ACC.anon)) }; accDraw(); window.scrollTo(0, 0); }
function accAnonPreset(name){ ACC.anonEdit.perms = accPreset(name, true); accDraw(); }
function accAnonForm(){
  return `<div class="panel noprint" style="border:2px solid var(--accent,#f47230)"><h2 style="margin-top:0">\u{1F310} Not signed in: what a visitor can see and edit</h2>
    ${accMatrix(ACC.anonEdit.perms, true)}
    <div style="display:flex;gap:8px;margin-top:12px"><button class="primary" onclick="accAnonSave()" ${ACC.busy ? 'disabled' : ''}>${ACC.busy ? 'Saving…' : 'Save'}</button><button onclick="ACC.anonEdit=null;accDraw()">Cancel</button></div></div>`;
}
async function accAnonSave(){
  ACC.anonEdit.perms = accReadPerms(ACC.anonEdit.perms); ACC.busy = true; ACC.err = '';
  try { const r = await accApi('PUT', '/users/anon', { perms: ACC.anonEdit.perms }); ACC.anon = r.anon; ACC.anonEdit = null; toast && toast('Saved'); } catch (e){ ACC.err = e.message || String(e); }
  ACC.busy = false; accDraw();
}
function accPic(v){ accRead(); ACC.edit.avatar = v; accDraw(); }
function accFile(inp){                                              // shrink to a 128px square so it stays tiny
  const file = inp.files && inp.files[0]; if (!file) return;
  const img = new Image(), url = URL.createObjectURL(file);
  img.onload = () => { const c = document.createElement('canvas'), n = 128, m = Math.min(img.width, img.height); c.width = c.height = n;
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, n, n); g.drawImage(img, (img.width - m) / 2, (img.height - m) / 2, m, m, 0, 0, n, n); URL.revokeObjectURL(url); accPic(c.toDataURL('image/jpeg', .85)); };
  img.onerror = () => { URL.revokeObjectURL(url); ACC.err = 'That file isn\u2019t a picture the browser can read.'; accDraw(); };
  img.src = url;
}
async function accSave(){
  accRead(); const f = ACC.edit, pw = ($('#acc-pw') || {}).value || ''; ACC.err = ''; ACC.busy = true;
  try {
    if (f.self){
      const body = { name: f.name, avatar: f.avatar || '' }; if (pw){ body.newPassword = pw; body.password = ($('#acc-cur') || {}).value || ''; }
      const r = await accApi('PATCH', '/auth/me', body); Object.assign(accMe(), { name: r.user.name, avatar: r.user.avatar });
      if (ACC.list){ const x = ACC.list.find(r2 => r2.email === r.user.email); if (x) Object.assign(x, { name: r.user.name, avatar: r.user.avatar }); }
    } else if (f.isNew){
      const r = await accApi('POST', '/users', { email: f.email, password: pw, name: f.name, role: f.role, sites: f.sites, perms: f.perms, canPassword: f.canPassword !== false, avatar: f.avatar || '' }); ACC.list = r.users;
    } else {
      const body = { name: f.name, avatar: f.avatar || '', role: f.role, sites: f.sites, perms: f.perms, canPassword: f.canPassword !== false, disabled: !!f.disabled }; if (pw) body.password = pw;
      const r = await accApi('PATCH', '/users/' + encodeURIComponent(f.email), body); ACC.list = r.users;
      const mine = r.users.find(x => x.email === accMe().email); if (mine) Object.assign(accMe(), { name: mine.name, avatar: mine.avatar, tabs: mine.tabs, perms: mine.perms });
    }
    ACC.edit = null; toast && toast('Saved');
    if (typeof axLoad === 'function') axLoad();                    // a change to your own login shows in your menu straight away
  } catch (e){ ACC.err = e.message || String(e); }
  ACC.busy = false; accDraw(); if (ACC.err) window.scrollTo(0, 0);
}
async function accDelete(){
  const f = ACC.edit; if (!confirm(`Delete the login ${f.email}? They won't be able to sign in any more.`)) return;
  try { ACC.list = (await accApi('DELETE', '/users/' + encodeURIComponent(f.email))).users; ACC.edit = null; ACC.err = ''; } catch (e){ ACC.err = e.message || String(e); }
  accDraw();
}
