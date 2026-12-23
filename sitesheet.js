/* sitesheet.js — each site's own Day Sheet: notes for the day, a to-do list, and projects.
   Stored on the Pi in the siteItems collection, one small document per item, id "<site code>--<random>" (CA--k3j9x2):
     note     { site, kind:'note',    date:'YYYY-MM-DD', text, by, at }
     todo     { site, kind:'todo',    text, done, doneAt, doneBy, due, project, by, at }
     project  { site, kind:'project', name, status:'planned'|'active'|'done', due, notes, by, at }
   Everyone signed in for the site shares the sheet; the Pi only lets a login see and change the sites it has (admins: all). */
const SS = { items: new Map(), unsub: null, site: '', date: '', err: '', ready: false, showDone: false };
const SS_ALL_SITES = ['CA', 'SF', 'BB', 'GV', 'MRF'];
const SS_STATUS = [['planned', 'Planned'], ['active', 'In progress'], ['done', 'Done']];
const ssToday = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const ssId = site => site + '--' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const ssMe = () => { const u = CLOUD && CLOUD.pauth && CLOUD.pauth.currentUser; return u && !u.isAnonymous ? u : null; };
const ssCanEdit = () => axLevel('sitesheet') === 'edit';
const ssSites = () => { const u = ssMe(); if (!u) return []; const mine = (typeof AX !== 'undefined' && (AX.role === 'site' || AX.role === 'manager')) ? (AX.sites || []) : SS_ALL_SITES; return SS_ALL_SITES.filter(s => mine.includes(s)); };
const ssDay = iso => new Date(iso + 'T12:00:00').toLocaleDateString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const ssShort = iso => iso ? new Date(iso + 'T12:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) : '';
const ssWhen = t => t ? new Date(t).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '';
const ssBy = () => { const u = ssMe(); return u ? (u.name || u.email || '') : ''; };

function ssListen(){
  if (SS.unsub || !CLOUD || !CLOUD.loaded) return;
  const { F, db } = CLOUD;
  SS.unsub = F.onSnapshot(F.collection(db, 'siteItems'), snap => {
    SS.items.clear(); snap.forEach(d => SS.items.set(d.id, d.data())); SS.ready = true; SS.err = '';
    if (view === 'sitesheet') ssRedraw();
  }, err => { SS.err = err.code === 'permission-denied' ? 'Your login can\u2019t open the Day Sheet.' : (err.message || String(err)); SS.ready = true; if (view === 'sitesheet') ssRedraw(); });
}
function ssAuth(u){ if (!(u && !u.isAnonymous)){ if (SS.unsub) { try { SS.unsub(); } catch (e) {} } SS.unsub = null; SS.items.clear(); SS.ready = false; SS.site = ''; } if (view === 'sitesheet') renderSiteSheet(); }

function renderSiteSheet(){
  const el = $('#main');
  if (!CLOUD || !(window.PI && PI.on && PI.routes.has('siteItems'))){ el.innerHTML = '<div class="panel"><h2>\u{1F5D2}\uFE0F Day Sheet</h2><p>This needs the Pi data server (pi-config.js).</p></div>'; return; }
  invBind();
  if (!SS.bound){ SS.bound = true; CLOUD.PA.onAuthStateChanged(CLOUD.pauth, ssAuth); }
  const u = ssMe();
  if (!u){ invLogin('', '\u{1F5D2}\uFE0F Day Sheet', 'Notes, to-dos and projects for your site. Sign in to continue.'); return; }
  invIdle(); ssListen();
  const sites = ssSites();
  if (!sites.length){ el.innerHTML = '<div class="panel"><h2>\u{1F5D2}\uFE0F Day Sheet</h2><p>No site is set up for this login. Ask the person who looks after MRF Life to add one in Accounts.</p></div>'; return; }
  if (!sites.includes(SS.site)) SS.site = sites[0];
  if (!SS.date) SS.date = ssToday();
  if ($('#ss') && SS.drawn) return ssRedraw();
  el.innerHTML = '<div id="ss"></div>'; ssRedraw();
}
/* a refresh from another person must not wipe what you're typing */
function ssTyping(){ const a = document.activeElement; return !!(a && a.closest && a.closest('#ss') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && (a.value || '').length && a.type !== 'checkbox'); }
function ssRedraw(){
  const root = $('#ss'); if (!root) return;
  if (ssTyping()){ SS.late = true; return; }
  SS.late = false; SS.drawn = true; root.innerHTML = ssHTML();
}
addEventListener('focusout', () => setTimeout(() => { if (SS.late && !ssTyping()) ssRedraw(); }, 150), true);

const ssList = kind => [...SS.items.entries()].filter(([id, d]) => d && d.kind === kind && String(id).startsWith(SS.site + '--')).map(([id, d]) => ({ id, ...d }));
function ssHTML(){
  const edit = ssCanEdit(), sites = ssSites(), day = SS.date, today = ssToday();
  if (SS.err) return `<div class="panel"><b style="color:#b91c1c">${esc(SS.err)}</b></div>`;
  if (!SS.ready) return '<div class="panel">Loading\u2026</div>';
  const notes = ssList('note').filter(n => n.date === day).sort((a, b) => (a.at || 0) - (b.at || 0));
  const todos = ssList('todo'), projects = ssList('project').sort((a, b) => (a.status === 'done') - (b.status === 'done') || (a.due || '9').localeCompare(b.due || '9') || (a.at || 0) - (b.at || 0));
  const open = todos.filter(t => !t.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9') || (a.at || 0) - (b.at || 0));
  const doneT = todos.filter(t => t.done).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0));
  const doneToday = doneT.filter(t => ssYmdOf(t.doneAt) === day), doneShown = SS.showDone ? doneT.slice(0, 60) : doneToday;
  const pname = id => { const p = projects.find(x => x.id === id); return p ? p.name : ''; };
  const projOpts = sel => `<option value="">No project</option>` + projects.filter(p => p.status !== 'done' || p.id === sel).map(p => `<option value="${esc(p.id)}" ${sel === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const todoRow = t => `<div class="ss-row" style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--line)">
      <input type="checkbox" ${t.done ? 'checked' : ''} ${edit ? '' : 'disabled'} onchange="ssTick('${esc(t.id)}',this.checked)" style="margin-top:4px;width:18px;height:18px">
      <div style="flex:1;min-width:0"><div style="${t.done ? 'text-decoration:line-through;color:var(--muted)' : ''};word-break:break-word">${esc(t.text)}</div>
        <small class="muted">${t.project ? '\u{1F4C1} ' + esc(pname(t.project)) + ' \u00b7 ' : ''}${t.due ? (!t.done && t.due < today ? '<b style="color:#b91c1c">Due ' + ssShort(t.due) + '</b>' : 'Due ' + ssShort(t.due)) + ' \u00b7 ' : ''}${t.done ? 'Done ' + ssWhen(t.doneAt) + (t.doneBy ? ' by ' + esc(t.doneBy) : '') : esc(t.by || '') + (t.at ? ' \u00b7 ' + ssWhen(t.at) : '')}</small></div>
      ${edit ? `<button class="small" title="Delete" onclick="ssDel('${esc(t.id)}')">\u2715</button>` : ''}</div>`;
  const projCard = p => {
    const mine = todos.filter(t => t.project === p.id), n = mine.length, d = mine.filter(t => t.done).length;
    return `<div style="border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin-top:8px;${p.status === 'done' ? 'opacity:.7' : ''}">
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        ${edit ? `<input value="${esc(p.name)}" onchange="ssSet('${esc(p.id)}',{name:this.value})" style="flex:1;min-width:140px;font-weight:700">` : `<b style="flex:1">${esc(p.name)}</b>`}
        ${edit ? `<select onchange="ssSet('${esc(p.id)}',{status:this.value})">${SS_STATUS.map(([v, l]) => `<option value="${v}" ${p.status === v ? 'selected' : ''}>${l}</option>`).join('')}</select>` : `<span class="pill">${esc((SS_STATUS.find(x => x[0] === p.status) || [, p.status])[1])}</span>`}
        ${edit ? `<button class="small" title="Delete project" onclick="ssDelProject('${esc(p.id)}')">\u2715</button>` : ''}</div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px"><small class="muted">Due</small>${edit ? `<input type="date" value="${esc(p.due || '')}" onchange="ssSet('${esc(p.id)}',{due:this.value})">` : `<span>${p.due ? ssShort(p.due) : '\u2014'}</span>`}
        <small class="muted">${n ? d + ' of ' + n + ' to-dos done' : 'No to-dos linked yet'}</small></div>
      ${n ? `<div style="height:6px;border-radius:4px;background:#e5e7eb;margin-top:6px;overflow:hidden"><div style="height:100%;width:${Math.round(d / n * 100)}%;background:#16a34a"></div></div>` : ''}
      ${edit ? `<textarea rows="2" placeholder="Notes about this project\u2026" onchange="ssSet('${esc(p.id)}',{notes:this.value})" style="width:100%;margin-top:6px">${esc(p.notes || '')}</textarea>` : (p.notes ? `<p style="white-space:pre-wrap;margin:6px 0 0">${esc(p.notes)}</p>` : '')}</div>`;
  };
  return `<div class="panel noprint" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
      <h2 style="margin:0">\u{1F5D2}\uFE0F Day Sheet</h2>
      ${sites.length > 1 ? sites.map(s => `<button class="small ${s === SS.site ? 'primary' : ''}" onclick="ssSite('${s}')">${esc(siteName(s))}</button>`).join('') : `<b>${esc(siteName(SS.site))}</b>`}
      <span style="flex:1"></span>
      <button class="small" onclick="ssGo(-1)" title="Previous day">\u25C0</button><input type="date" value="${esc(day)}" onchange="ssPick(this.value)"><button class="small" onclick="ssGo(1)" title="Next day">\u25B6</button>
      <button class="small ${day === today ? 'primary' : ''}" onclick="ssPick('${today}')">Today</button>
      ${axExport() ? '<button class="small" onclick="window.print()">Print</button>' : ''}</div>
    ${edit ? '' : '<div class="panel noprint" style="background:#fff7e6">\u{1F441} <b>View only.</b> Your login can read this sheet but not change it.</div>'}
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:14px;align-items:start">
      <div class="panel"><h3 style="margin-top:0">Notes \u2014 ${esc(ssDay(day))}</h3>
        ${edit ? `<div class="noprint" style="display:flex;gap:6px;margin-bottom:8px"><textarea id="ss-note" rows="2" placeholder="Add a note for this day\u2026" style="flex:1" onkeydown="if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){ssAddNote();event.preventDefault()}"></textarea><button class="primary" onclick="ssAddNote()">Add</button></div>` : ''}
        ${notes.length ? notes.map(n => `<div style="border-bottom:1px solid var(--line);padding:6px 0">
            ${edit ? `<textarea rows="${Math.min(6, Math.max(2, String(n.text).split('\n').length))}" style="width:100%" onchange="ssSet('${esc(n.id)}',{text:this.value})">${esc(n.text)}</textarea>` : `<div style="white-space:pre-wrap;word-break:break-word">${esc(n.text)}</div>`}
            <small class="muted">${esc(n.by || '')} \u00b7 ${ssWhen(n.at)}</small>${edit ? ` <button class="small noprint" onclick="ssDel('${esc(n.id)}')">Delete</button>` : ''}</div>`).join('') : '<p class="muted">No notes for this day.</p>'}
      </div>
      <div class="panel"><h3 style="margin-top:0">To-do list <small class="muted" style="font-weight:400">open items carry over each day</small></h3>
        ${edit ? `<div class="noprint" style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px"><input id="ss-todo" placeholder="Add a to-do\u2026" style="flex:1;min-width:160px" onkeydown="if(event.key==='Enter')ssAddTodo()"><input id="ss-due" type="date" title="Due date (optional)"><select id="ss-proj">${projOpts('')}</select><button class="primary" onclick="ssAddTodo()">Add</button></div>` : ''}
        ${open.length ? open.map(todoRow).join('') : '<p class="muted">Nothing left to do.</p>'}
        ${doneShown.length ? `<div style="margin-top:10px"><b style="font-size:13px">${SS.showDone ? 'Recently done' : 'Done on this day'}</b>${doneShown.map(todoRow).join('')}</div>` : ''}
        ${doneT.length > doneToday.length || SS.showDone ? `<button class="small noprint" style="margin-top:8px" onclick="SS.showDone=!SS.showDone;ssRedraw()">${SS.showDone ? 'Only show this day' : 'Show recently done (' + doneT.length + ')'}</button>` : ''}
      </div>
      <div class="panel"><h3 style="margin-top:0">Projects</h3>
        ${edit ? `<div class="noprint" style="display:flex;gap:6px"><input id="ss-proj-new" placeholder="New project name\u2026" style="flex:1" onkeydown="if(event.key==='Enter')ssAddProject()"><button class="primary" onclick="ssAddProject()">Add</button></div>` : ''}
        ${projects.length ? projects.map(projCard).join('') : '<p class="muted">No projects yet.</p>'}
      </div>
    </div>`;
}
const ssYmdOf = t => { if (!t) return ''; const d = new Date(t); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

/* ---------- changes ---------- */
async function ssSave(id, data){ try { await CLOUD.F.setDoc(CLOUD.F.doc(CLOUD.db, 'siteItems', id), data); } catch (e){ toast('Could not save: ' + (e.message || e)); } }
async function ssSet(id, patch){ try { await CLOUD.F.updateDoc(CLOUD.F.doc(CLOUD.db, 'siteItems', id), patch); } catch (e){ toast('Could not save: ' + (e.message || e)); } }
async function ssDel(id){ try { await CLOUD.F.deleteDoc(CLOUD.F.doc(CLOUD.db, 'siteItems', id)); } catch (e){ toast('Could not delete: ' + (e.message || e)); } }
function ssSite(s){ SS.site = s; SS.showDone = false; ssRedraw(); }
function ssPick(d){ if (!d) return; SS.date = d; ssRedraw(); }
function ssGo(n){ const d = new Date(SS.date + 'T12:00:00'); d.setDate(d.getDate() + n); SS.date = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); ssRedraw(); }
function ssAddNote(){ const t = $('#ss-note'), text = t && t.value.trim(); if (!text) return; t.value = ''; ssSave(ssId(SS.site), { site: SS.site, kind: 'note', date: SS.date, text, by: ssBy(), at: Date.now() }); }
function ssAddTodo(){ const t = $('#ss-todo'), text = t && t.value.trim(); if (!text) return; const due = $('#ss-due').value || '', project = $('#ss-proj').value || ''; t.value = ''; ssSave(ssId(SS.site), { site: SS.site, kind: 'todo', text, done: false, due, project, by: ssBy(), at: Date.now() }); }
function ssAddProject(){ const t = $('#ss-proj-new'), name = t && t.value.trim(); if (!name) return; t.value = ''; ssSave(ssId(SS.site), { site: SS.site, kind: 'project', name, status: 'active', due: '', notes: '', by: ssBy(), at: Date.now() }); }
function ssTick(id, on){ ssSet(id, on ? { done: true, doneAt: Date.now(), doneBy: ssBy() } : { done: false, doneAt: null, doneBy: '' }); }
function ssDelProject(id){
  const p = SS.items.get(id), linked = [...SS.items.entries()].filter(([, d]) => d && d.kind === 'todo' && d.project === id);
  if (!confirm('Delete the project "' + (p && p.name || '') + '"?' + (linked.length ? '\n\nIts ' + linked.length + ' to-do' + (linked.length > 1 ? 's' : '') + ' stay on the list, just no longer in a project.' : ''))) return;
  linked.forEach(([i]) => ssSet(i, { project: '' })); ssDel(id);
}
