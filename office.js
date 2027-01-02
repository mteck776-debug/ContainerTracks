/* office.js - the Office tab: the Capex form filler and the Monthly report page maker, side by side under one tab.
   Both tools run in frames (office/capex.html, office/monthly.html) and save on the Pi data server through this page:
   a frame asks (postMessage), we send it with the signed-in login, and the server checks the login's Office permission.
   The frames stay loaded while you visit other tabs, so nothing is lost mid-edit. */
const OFC = { sub: 'capex', ver: '1', frames: {} };
const OFC_TOOLS = [['capex', '\u{1F9FE} Capex form filler', 'office/capex.html'], ['monthly', '\u{1F4F0} Monthly report', 'office/monthly.html']];
const OFC_COLS = /^\/(d|c)\/office(Capex|Files|Monthly|Photos)(\/[^?#]*)?$/, OFC_COLSET = new Set(['officeCapex', 'officeFiles', 'officeMonthly', 'officePhotos']);
function ofcCtx(){
  const lvl = typeof axLevel === 'function' ? axLevel('office') : 'edit';
  let name = ''; try { name = CLOUD.pauth.currentUser.name || ''; } catch (e) {}
  return { level: lvl, email: typeof axMeEmail === 'function' ? axMeEmail() : '', name };
}
function ofcPostCtx(win){ try { win.postMessage({ type: 'office-ctx', ctx: ofcCtx() }, location.origin); } catch (e) {} }
function ofcBuild(){
  const w = document.getElementById('of-wrap'); if (!w || w.dataset.built) return; w.dataset.built = '1';
  w.innerHTML = `<div id="of-bar">${OFC_TOOLS.map(([k, l]) => `<button data-of="${k}">${l}</button>`).join('')}<span id="of-note"></span></div><div id="of-frames"></div>`;
  w.querySelector('#of-bar').addEventListener('click', e => { const b = e.target.closest('[data-of]'); if (b){ OFC.sub = b.dataset.of; ofcShow(); } });
}
function ofcShow(){
  ofcBuild();
  const lvl = ofcCtx().level;
  document.querySelectorAll('#of-bar [data-of]').forEach(b => b.classList.toggle('on', b.dataset.of === OFC.sub));
  const note = document.getElementById('of-note'); if (note) note.textContent = lvl === 'view' ? 'View only: you can look at saved work but not change it.' : '';
  const host = document.getElementById('of-frames');
  OFC_TOOLS.forEach(([k, , src]) => {
    if (k === OFC.sub && !OFC.frames[k]){ const f = document.createElement('iframe'); f.title = k; f.dataset.tool = k; f.allow = 'clipboard-read; clipboard-write'; f.src = src + '?v=' + OFC.ver; host.appendChild(f); OFC.frames[k] = f; }
    if (OFC.frames[k]) OFC.frames[k].style.display = k === OFC.sub ? 'block' : 'none';
  });
}
function renderOffice(){ ofcShow(); }
/* requests from the tool frames */
window.addEventListener('message', async ev => {
  if (ev.origin !== location.origin) return;
  const f = Object.values(OFC.frames).find(x => x.contentWindow === ev.source); if (!f) return;
  const m = ev.data || {};
  if (m.type === 'office-ready'){ ofcPostCtx(ev.source); return; }
  if (m.type !== 'office-rpc') return;
  const reply = (ok, data, error, status) => { try { ev.source.postMessage({ type: 'office-rpc-res', id: m.id, ok, data, error, status }, location.origin); } catch (e) {} };
  try {
    if (!window.PI || !PI.on) return reply(false, null, 'The MRF data server is not connected.');
    const okPath = m.path === '/batch' ? Array.isArray(m.body && m.body.ops) && m.body.ops.length <= 50 && m.body.ops.every(o => OFC_COLSET.has(o.col)) : OFC_COLS.test(String(m.path || ''));
    if (!okPath || !['GET', 'PUT', 'POST', 'DELETE'].includes(m.method)) return reply(false, null, 'That request is not allowed.');
    reply(true, await PI.api(m.method, m.path, m.body));
  } catch (e) { reply(false, null, e.message || String(e), e.status); }
});
/* sign-in / permission changes reach the frames too */
setInterval(() => { Object.values(OFC.frames).forEach(f => { if (f.contentWindow) ofcPostCtx(f.contentWindow); }); const n = document.getElementById('of-note'); if (n) n.textContent = ofcCtx().level === 'view' ? 'View only: you can look at saved work but not change it.' : ''; }, 15000);
