/* start.js - the first screen and the Log in / Log out button (replaces the old sidebar "Truck swap" button).
   Normal page only (not ?yard, ?station, ?weighbridge, ?weighbridge-admin or ?naus):
   - Opening the page with no login and no saved choice shows: Log in  /  Continue without logging in.
   - "Continue without logging in" asks MRF or Transfer stations. MRF is remembered on this browser (localStorage 'mrf:start').
     Transfer stations shows a message: those users must be logged in and should ask for help.
   - A login for a transfer station (a site or manager account with no MRF in its sites) opens the transfer station view (?station);
     every other login opens the normal view.
   The two PTS weighbridge pages skip all of this. Logins are the Pi accounts (PI.A), the same ones the Accounts tab uses. */
(() => {
  const KEY = 'mrf:start';
  let flag = false, shown = false, mode = 'choose', from = 'start';
  const q = new URLSearchParams(location.search);
  const special = () => ['yard', 'station', 'weighbridge', 'weighbridge-admin', 'naus'].some(k => q.has(k));
  const piOn = () => !!(window.PI && PI.on && PI.routes && PI.routes.size);
  const me = () => (window.PI && PI.auth && PI.auth.currentUser) || null;
  const signedIn = () => { const u = me(); return !!(u && !u.isAnonymous); };
  const isStationLogin = u => !!u && (u.role === 'site' || u.role === 'manager') && Array.isArray(u.sites) && u.sites.length > 0 && !u.sites.includes('MRF');
  const esc2 = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const getFlag = () => { try { return localStorage.getItem(KEY) === 'mrf'; } catch (e) { return false; } };

  function css(){
    if (document.getElementById('start-style')) return;
    const s = document.createElement('style'); s.id = 'start-style';
    s.textContent = `#start{position:fixed;inset:0;background:#1c2530;display:flex;align-items:center;justify-content:center;z-index:9000;padding:16px}
      .ui2 #start{background:var(--bg)}
      #start .card{background:#fff;border-radius:14px;padding:26px;width:min(400px,100%);box-shadow:0 20px 60px rgba(0,0,0,.4);color:var(--ink)}
      #start h2{margin:0 0 4px;font-size:22px}#start p{margin:6px 0 14px}
      #start .big{display:block;width:100%;padding:13px 14px;font-size:16px;margin-top:10px;cursor:pointer}
      #start input{width:100%}#start label{display:block;margin-top:10px;font-size:13px;color:var(--muted)}
      #start .err{color:var(--bad);font-size:13px;min-height:18px;margin-top:8px}
      #start .back{background:none;border:0;color:var(--muted);cursor:pointer;margin-top:12px;padding:4px 0;text-decoration:underline}`;
    document.head.appendChild(s);
  }
  function body(){
    if (mode === 'login') return `<h2>Log in</h2><p class="muted">Use your MRF Life login.</p>
      <form onsubmit="startSignIn(event)"><label>Email</label><input id="st-email" type="email" autocomplete="username" required><label>Password</label><input id="st-pass" type="password" autocomplete="current-password" required>
      <div class="err" id="st-err"></div><button class="primary big" type="submit" id="st-btn">Log in</button></form>
      <button class="back" onclick="startMode('${from === 'button' ? 'close' : 'choose'}')">${from === 'button' ? 'Cancel' : 'Back'}</button>`;
    if (mode === 'anon') return `<h2>Continue without logging in</h2><p class="muted">Where are you?</p>
      <button class="primary big" onclick="startMrf()">MRF</button><button class="big" onclick="startMode('ts')">Transfer stations</button><button class="back" onclick="startMode('choose')">Back</button>`;
    if (mode === 'ts') return `<h2>Transfer stations</h2><p>Transfer station users must be logged in. Please request assistance if you don\u2019t have a login.</p>
      <button class="primary big" onclick="startMode('login')">Log in</button><button class="back" onclick="startMode('anon')">Back</button>`;
    return `<h2>CRC MRF Dashboard</h2><p class="muted">Log in, or carry on without a login.</p>
      <button class="primary big" onclick="startMode('login')">Log in</button><button class="big" onclick="startMode('anon')">Continue without logging in</button>`;
  }
  function draw(){
    let el = document.getElementById('start');
    if (!el){ el = document.createElement('div'); el.id = 'start'; el.innerHTML = '<div class="card"></div>'; document.body.appendChild(el); }
    el.firstChild.innerHTML = `<div class="brand" style="color:var(--ink);margin-bottom:10px"><img src="favicon.svg" alt="" width="34" height="34">MRF Life</div>` + body();
    const f = document.getElementById(mode === 'login' ? 'st-email' : ''); if (f) setTimeout(() => f.focus(), 30);
  }
  function show(m, f){ css(); mode = m || 'choose'; from = f || 'start'; shown = true; draw(); }
  function hide(){ shown = false; const el = document.getElementById('start'); if (el) el.remove(); }
  function button(){
    const b = document.getElementById('btn-swap'); if (!b || special()) return;
    const on = signedIn(); b.textContent = on ? 'Log out' : 'Log in'; b.dataset.mode = on ? 'out' : 'login'; b.title = on ? 'Log out of ' + esc2((me() || {}).email) : 'Log in';
    b.setAttribute('onclick', 'startButton()');
  }
  window.startMode = m => { if (m === 'close'){ hide(); return; } show(m, m === 'choose' ? 'start' : from); };
  window.startMrf = () => { try { localStorage.setItem(KEY, 'mrf'); } catch (e) {} flag = true; hide(); };
  window.startSignIn = async ev => {
    ev.preventDefault(); const b = document.getElementById('st-btn'), er = document.getElementById('st-err'); b.disabled = true; er.textContent = '';
    try { await PI.A.signInWithEmailAndPassword(PI.auth, document.getElementById('st-email').value.trim(), document.getElementById('st-pass').value); }
    catch (e){ er.textContent = e.code === 'auth/invalid-credential' ? 'Wrong email or password.' : e.code === 'auth/too-many-requests' ? 'Too many tries. Wait a few minutes and try again.' : (e.message || 'Log in failed'); b.disabled = false; const p = document.getElementById('st-pass'); if (p){ p.value = ''; p.focus(); } }
  };
  window.startButton = async () => {
    if (signedIn()){ if (confirm('Log out?')) { await PI.A.signOut(PI.auth); show('choose', 'start'); } }      // logging out always goes back to the start screen
    else show('login', 'button');
  };
  function auth(u){
    button();
    if (u && !u.isAnonymous){
      if (isStationLogin(u)){ location.replace(location.pathname + '?station'); return; }      // a transfer station login opens the transfer station view
      hide(); return;
    }
    if (!flag && !shown) show('choose', 'start');                                                    // logged out (or the session ran out) and no saved choice
  }
  function init(){
    if (!piOn()){ const b = document.getElementById('btn-swap'); if (b){ b.textContent = 'Truck swap'; b.setAttribute('onclick', 'openSwap()'); b.removeAttribute('data-mode'); } return; }      // no Pi data server: no logins, keep the old button
    if (special()){
      if (q.has('yard')){ const b = document.getElementById('btn-swap'); if (b){ b.textContent = 'Truck swap'; b.setAttribute('onclick', 'openSwap()'); b.removeAttribute('data-mode'); } }      // the yard screen keeps its Truck swap button
      return;
    }
    flag = getFlag(); css();
    let tok = false; try { tok = !!sessionStorage.getItem('pi-token'); } catch (e) {}
    if (!flag && !tok) show('choose', 'start');                                                      // first thing seen: the choice (before anything loads behind it)
    button();
    PI.A.onAuthStateChanged(PI.auth, auth);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
