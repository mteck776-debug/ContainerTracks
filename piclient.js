/* ===========================================================================
   Pi data server client. Lets chosen collections live on the Raspberry Pi instead of Firebase, with the SAME calls the app
   already makes (collection / doc / getDoc / setDoc / updateDoc / deleteDoc / writeBatch / onSnapshot / increment / deleteField).
   Turned on by pi-config.js:   window.PI_CONFIG = { url: 'https://api.example.com', routes: ['invoices', 'sitestats'] };
   Collections not listed in routes stay on Firebase, so the move can be done one area at a time (and undone by editing routes).
   Sign-in for the Pi-side accounts (Invoices, Sites) is handled here too (PI.A / PI.auth), see server/api/README.md.
   =========================================================================== */
(function(){
  const cfg = window.PI_CONFIG;
  const PI = window.PI = { on: !!(cfg && cfg.url), routes: new Set((cfg && cfg.routes) || []) };
  if (!PI.on) return;
  const base = cfg.url.replace(/\/+$/, '');
  let token = null, user = null, ready = false; const authCbs = [];
  try { token = sessionStorage.getItem('pi-token'); } catch (e) {}
  const perm = () => Object.assign(new Error('Not allowed'), { code: 'permission-denied' });
  const down = () => Object.assign(new Error('Can\u2019t reach the MRF data server. Check the internet connection.'), { code: 'unavailable' });

  async function http(method, path, body){
    let r;
    try { r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }); }
    catch (e){ throw down(); }
    let j = {}; try { j = await r.json(); } catch (e) {}
    if (r.status === 401 && token && path !== '/auth/login'){ setUser(null, null); }
    if (r.status === 403 || r.status === 401) throw Object.assign(perm(), { status: r.status, message: j.error || 'Not allowed' });
    if (r.status === 429) throw Object.assign(new Error(j.error || 'Too many tries'), { code: 'too-many-requests' });
    if (!r.ok) throw Object.assign(new Error(j.error || ('Server error ' + r.status)), { code: 'server-error', status: r.status });
    return j;
  }

  /* ---------- sign-in (shaped like the Firebase auth calls the Invoices / Sites tabs already use) ---------- */
  function setUser(u, t){
    user = u ? { email: u.email, name: u.name || '', avatar: u.avatar || '', tabs: u.tabs || [], perms: u.perms || null, role: u.role, sites: u.sites, canPassword: u.canPassword !== false, isAnonymous: false } : null; PI.auth.currentUser = user; token = t;
    try { t ? sessionStorage.setItem('pi-token', t) : sessionStorage.removeItem('pi-token'); } catch (e) {}
    ws.reset(); authCbs.slice().forEach(cb => { try { cb(user); } catch (e) { console.error(e); } });
  }
  PI.api = http;
  PI.auth = { currentUser: null };
  PI.A = {
    onAuthStateChanged(auth, cb){ authCbs.push(cb); if (ready) setTimeout(() => cb(user), 0); return () => { const i = authCbs.indexOf(cb); if (i >= 0) authCbs.splice(i, 1); }; },
    async signInWithEmailAndPassword(auth, email, password){
      try { const j = await http('POST', '/auth/login', { email, password }); setUser(j.user, j.token); return { user }; }
      catch (e){ throw Object.assign(e, { code: e.code === 'permission-denied' ? 'auth/invalid-credential' : e.code === 'too-many-requests' ? 'auth/too-many-requests' : e.code }); }
    },
    async signOut(){ try { if (token) await http('POST', '/auth/logout'); } catch (e) {} setUser(null, null); },
    async sendPasswordResetEmail(){ throw new Error('Ask the person who looks after MRF Life to reset your password.'); },
  };
  (async () => {      // restore a session kept for this browser tab
    if (token){ try { const j = await http('GET', '/auth/me'); user = { email: j.user.email, name: j.user.name || '', avatar: j.user.avatar || '', tabs: j.user.tabs || [], perms: j.user.perms || null, role: j.user.role, sites: j.user.sites, canPassword: j.user.canPassword !== false, isAnonymous: false }; PI.auth.currentUser = user; } catch (e) { token = null; try { sessionStorage.removeItem('pi-token'); } catch (x) {} } }
    ready = true; authCbs.slice().forEach(cb => { try { cb(user); } catch (e) { console.error(e); } });
  })();

  /* ---------- live listeners over one WebSocket ---------- */
  const ws = {
    sock: null, open: false, ever: false, subs: new Map(), nextId: 1, retry: 0, timer: null,
    connect(){
      if (this.sock || !this.subs.size) return;
      let s; try { s = new WebSocket(base.replace(/^http/, 'ws') + '/ws'); } catch (e) { return this.fail(); }
      this.sock = s;
      s.onopen = () => { if (s !== this.sock) return; this.open = true; this.ever = true; this.retry = 0; if (token) s.send(JSON.stringify({ t: 'auth', token })); this.subs.forEach((sub, sid) => this.sendSub(sid, sub)); };
      s.onmessage = ev => { if (s !== this.sock) return; let m; try { m = JSON.parse(ev.data); } catch (e) { return; } const sub = this.subs.get(m.sid);
        if (m.t === 'snap' && sub){ sub.docs = new Map(m.docs.map(d => [d.id, d.data])); sub.fire(); }
        else if (m.t === 'upd' && sub){ if (m.data === null) sub.docs.delete(m.id); else sub.docs.set(m.id, m.data); sub.fire(); }
        else if (m.t === 'err' && sub){ sub.error && sub.error(Object.assign(new Error('Not allowed (the server sees this connection as: ' + (m.as || '?') + ')'), { code: m.code || 'permission-denied', as: m.as })); this.subs.delete(m.sid); } };
      s.onclose = () => { if (s !== this.sock) return; this.sock = null; this.open = false; if (this.subs.size) this.fail(); };
      s.onerror = () => {};
    },
    fail(){ clearTimeout(this.timer); if (!this.ever && this.retry >= 2) this.subs.forEach(sub => sub.error && sub.error(down())); this.retry++; this.timer = setTimeout(() => this.connect(), Math.min(15000, 1000 * 2 ** Math.min(this.retry, 4))); },
    sendSub(sid, sub){ if (this.open) this.sock.send(JSON.stringify({ t: 'sub', sid, col: sub.ref.col, id: sub.ref.kind === 'doc' ? sub.ref.id : null })); },
    add(ref, next, error){
      const sid = this.nextId++, sub = { ref, next, error, docs: new Map(), fire(){ this.next(makeSnap(this.ref, this.docs)); } };
      this.subs.set(sid, sub); if (this.open) this.sendSub(sid, sub); else this.connect();
      return () => { this.subs.delete(sid); if (this.open) try { this.sock.send(JSON.stringify({ t: 'unsub', sid })); } catch (e) {} };
    },
    reset(){ if (this.sock){ const s = this.sock; this.sock = null; this.open = false; try { s.close(); } catch (e) {} } this.retry = 0; if (this.subs.size) this.connect(); },
  };

  /* ---------- Firestore-shaped wrappers ---------- */
  const piRef = (kind, col, id) => ({ __pi: 1, kind, col, id, path: id ? col + '/' + id : col });
  const docSnap = (ref, data) => ({ id: ref.id, ref, exists: () => data != null, data: () => data == null ? undefined : data });
  function makeSnap(ref, map){
    if (ref.kind === 'doc') return docSnap(ref, map.get(ref.id));
    const docs = [...map.entries()].map(([id, d]) => docSnap(piRef('doc', ref.col, id), d));
    return { docs, size: docs.length, empty: !docs.length, metadata: { hasPendingWrites: false, fromCache: false }, forEach: f => docs.forEach(f), docChanges: () => docs.map(d => ({ type: 'added', doc: d })) };
  }
  const enc = v => v && typeof v === 'object' ? (v.__pi ? v.__pi : Array.isArray(v) ? v.map(enc) : (v instanceof Date ? v.toISOString() : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, enc(x)])))) : v;
  const isPi = r => r && r.__pi;

  PI.wrap = ctx => {
    const F = ctx.F, R = {}; for (const k of Object.keys(F)) R[k] = F[k];      // plain copy: a Firebase module namespace is read-only, so it can't be extended in place
    R.collection = (db, name, ...rest) => PI.routes.has(name) && !rest.length ? piRef('col', name) : F.collection(db, name, ...rest);
    R.doc = (a, b, c, ...rest) => isPi(a) ? piRef('doc', a.col, b) : (PI.routes.has(b) && c !== undefined && !rest.length) ? piRef('doc', b, c) : F.doc(a, b, c, ...rest);
    R.getDoc = async (ref, ...o) => { if (!isPi(ref)) return F.getDoc(ref, ...o); const j = await http('GET', `/d/${ref.col}/${encodeURIComponent(ref.id)}`); return docSnap(ref, j.exists ? j.data : null); };
    R.setDoc = async (ref, data, opts, ...o) => { if (!isPi(ref)) return F.setDoc(ref, data, opts, ...o); await http('PUT', `/d/${ref.col}/${encodeURIComponent(ref.id)}`, { data: enc(data), merge: !!(opts && opts.merge) }); };
    R.updateDoc = async (ref, ...a) => { if (!isPi(ref)) return F.updateDoc(ref, ...a); await http('PATCH', `/d/${ref.col}/${encodeURIComponent(ref.id)}`, { data: enc(a.length === 1 ? a[0] : Object.fromEntries(a.reduce((r, x, i) => (i % 2 ? (r[r.length - 1][1] = x) : r.push([x, null]), r), []))) }); };
    R.deleteDoc = async (ref, ...o) => { if (!isPi(ref)) return F.deleteDoc(ref, ...o); await http('DELETE', `/d/${ref.col}/${encodeURIComponent(ref.id)}`); };
    R.onSnapshot = (ref, ...a) => { if (!isPi(ref)) return F.onSnapshot(ref, ...a); const fns = a.filter(x => typeof x === 'function'); const o = a.find(x => x && typeof x === 'object' && typeof x.next === 'function'); return ws.add(ref, o ? o.next : fns[0], o ? o.error : fns[1]); };
    R.increment = n => { const s = F.increment(n); try { s.__pi = { $inc: n }; } catch (e) {} return s; };
    R.deleteField = () => { const s = F.deleteField(); try { s.__pi = { $del: 1 }; } catch (e) {} return s; };
    R.writeBatch = db => {
      const fb = F.writeBatch(db); let fbUsed = false; const pi = [];
      const b = {
        set(ref, data, opts){ if (isPi(ref)) pi.push({ kind: 'set', col: ref.col, id: ref.id, data: enc(data), merge: !!(opts && opts.merge) }); else { fbUsed = true; fb.set(ref, data, opts); } return b; },
        update(ref, ...a){ if (isPi(ref)) pi.push({ kind: 'update', col: ref.col, id: ref.id, data: enc(a[0]) }); else { fbUsed = true; fb.update(ref, ...a); } return b; },
        delete(ref){ if (isPi(ref)) pi.push({ kind: 'delete', col: ref.col, id: ref.id }); else { fbUsed = true; fb.delete(ref); } return b; },
        async commit(){ if (pi.length) await http('POST', '/batch', { ops: pi }); if (fbUsed) await fb.commit(); },
      };
      return b;
    };
    return Object.assign({}, ctx, { F: R });
  };
})();

/* Site code shown to people: naus codes CA/SF/BB/GV are shown as PTS/STS/BBS/GTS everywhere here */
window.siteName = c => ({ CA: 'PTS', SF: 'STS', BB: 'BBS', GV: 'GTS' })[c] || c;
