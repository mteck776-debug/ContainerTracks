/* access.js — applies what the Accounts tab says each login (and a visitor who is not signed in) may see and edit.
   The Pi data server enforces it for the data it holds (/access tells us the result); this file hides the screens, shows a
   "view only" notice, and stops saves from view-only screens.  Without the Pi data server nothing is restricted. */
const AX = { perms: null, role: 'anon', sites: [], signedIn: false, loaded: false };
const AX_TABS = [['daysheet', 'Day Sheet'], ['runsheet', 'Run Sheet'], ['cleanaway', 'Tracker'], ['yard', 'Containers'], ['mrflots', 'MRF Lots'], ['lots', 'CRS Lots'], ['crs', 'CRS Various'],
  ['invoices', 'Invoices'], ['sites', 'Sites'], ['data', 'Reports'], ['sitesheet', 'Site Day Sheet'], ['stocktake', 'Stocktake'], ['naus', 'naus'], ['setup', 'Setup']];       // Reports now lives inside Data (MRF loads)
const axLevel = t => !AX.perms || t === 'accounts' ? 'edit' : (AX.perms.tabs[t] || 'edit');
/* an admin can tuck away menu tabs they never use. Only the menu changes (permissions stay as they are); kept on the server against the account, so it follows the login to any device */
const axMeEmail = () => { try { return CLOUD.pauth.currentUser.email || ''; } catch (e) { return ''; } };
const axMine = () => AX.role === 'admin' && AX.signedIn && Array.isArray(AX.hidden) ? AX.hidden : [];
const axTucked = t => t !== 'accounts' && axMine().includes(t);
async function axTuck(t, hide){ const s = new Set(axMine()); hide ? s.add(t) : s.delete(t); AX.hidden = [...s]; axApply();
  try { await PI.api('PUT', '/auth/menu', { hidden: AX.hidden }); } catch (e) { try { toast('Couldn\u2019t save your menu: ' + (e.message || e)); } catch (x) {} } if (typeof accDraw === 'function') accDraw(); }
const axRevenue = () => !AX.perms || AX.perms.revenue !== false;
const axExport = () => !AX.perms || AX.perms.export !== false;
const axVisible = () => [...document.querySelectorAll('#nav button[data-v]')].filter(b => b.dataset.v !== 'history' && (b.dataset.v === 'accounts' || (axLevel(b.dataset.v) !== 'hidden' && !axTucked(b.dataset.v))));
function axGo(v){ const b = document.querySelector(`#nav [data-v="${v}"]`); if (b && b.style.display !== 'none') b.click(); }

async function axLoad(){
  if (!(window.PI && PI.on && PI.routes.size)) return;
  const was = AX.signedIn;
  try { const j = await PI.api('GET', '/access'); AX.perms = j.perms; AX.role = j.role; AX.sites = j.sites || []; AX.hidden = j.hiddenTabs || []; AX.signedIn = !!j.signedIn; }
  catch (e){ if (!AX.perms) return; }                       // the server can't be reached: keep what we had
  AX.loaded = true; axApply();
  if (AX.signedIn !== was || !AX.loaded){ const first = typeof STATION !== 'undefined' && STATION && AX.signedIn ? (axLevel('sitesheet') !== 'hidden' ? 'sitesheet' : 'sites') : AX.signedIn && (AX.role === 'site' || AX.role === 'manager') && AX.sites.length === 1 && axLevel('sites') !== 'hidden' ? 'sites' : null; if (first) axGo(first); }
}
function axApply(){
  if (!AX.perms) return;
  document.querySelectorAll('#nav button[data-v]').forEach(b => {
    const t = b.dataset.v;
    if (t === 'accounts') b.textContent = AX.signedIn ? 'Accounts' : 'Sign in';
    else if (t === 'history') b.style.display = 'none';
    else { b.style.display = axLevel(t) === 'hidden' || axTucked(t) ? 'none' : ''; if (t === 'sites') b.textContent = AX.signedIn && (AX.role === 'site' || AX.role === 'manager') && AX.sites.length === 1 ? siteName(AX.sites[0]) : 'Sites'; }
  });
  if (typeof view !== 'undefined' && view !== 'accounts' && (axLevel(view) === 'hidden' || axTucked(view))){ const f = axVisible()[0]; if (f) f.click(); }
  axBanner();
}
function axBanner(){
  let el = document.getElementById('ax-banner');
  const ro = AX.perms && typeof view !== 'undefined' && axLevel(view) === 'view' && !['sites', 'data', 'accounts'].includes(view);
  if (!ro){ if (el) el.remove(); return; }
  if (!el){ el = document.createElement('div'); el.id = 'ax-banner'; el.className = 'noprint'; el.style.cssText = 'background:#fff7e6;border:1px solid #f3d9a4;border-radius:10px;padding:8px 12px;margin-bottom:12px;font-size:14px'; const m = document.getElementById('main'); m.parentNode.insertBefore(el, m); }
  el.innerHTML = '👁 <b>View only.</b> Your login can look at this screen but changes won\u2019t be saved.';
}
function axWrap(ctx){                                       // stop saves from a screen set to View only
  const F = ctx.F, R = {}; for (const k of Object.keys(F)) R[k] = F[k];
  const guard = () => { if (AX.perms && typeof view !== 'undefined' && axLevel(view) === 'view' && view !== 'accounts'){ try { toast('View only: your login can\u2019t change this screen'); } catch (e) {} throw Object.assign(new Error('View only'), { code: 'permission-denied' }); } };
  ['setDoc', 'updateDoc', 'deleteDoc'].forEach(k => { const f = F[k]; if (f) R[k] = (...a) => { guard(); return f(...a); }; });
  if (F.writeBatch) R.writeBatch = (...a) => { const b = F.writeBatch(...a), c = b.commit.bind(b); b.commit = () => { guard(); return c(); }; return b; };
  return Object.assign({}, ctx, { F: R });
}
if (window.PI && PI.on && PI.routes.size){
  PI.A.onAuthStateChanged(PI.auth, () => axLoad());
  addEventListener('load', () => { const _render = render; render = function(){ const r = _render.apply(this, arguments); try { axApply(); } catch (e) {} return r; }; axApply(); });      // wrapped once index.html has defined render()
}
