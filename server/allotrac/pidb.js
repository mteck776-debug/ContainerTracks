'use strict';
/* Lets the helpers (allotrac-fetch, cleanaway, mams, visits) use the MRF Life data server on this Pi instead of Firestore.
   Same calls as the Firestore admin SDK:  db.collection(c).doc(id).set(data, {merge}) / .get() / .onSnapshot(cb, errCb)
   PI_API=http://127.0.0.1:8787   PI_ROUTES=allotrac,cleanaway   (collections listed in PI_ROUTES go to the Pi, the rest stay on Firestore)
   Authenticates with the machine key (~/mrf-data/machine.key); the server only accepts it from this Pi itself. */
const fs = require('fs'), os = require('os'), path = require('path');
const WebSocket = require('ws');

function open(base, routes, firestore) {
  base = base.replace(/\/+$/, '');
  const keyFile = process.env.PI_MACHINE_KEY_FILE || path.join(os.homedir(), 'mrf-data', 'machine.key');
  const key = fs.readFileSync(keyFile, 'utf8').trim();
  const H = { 'Content-Type': 'application/json', 'X-Machine-Key': key };
  const enc = encodeURIComponent;
  const call = async (method, p, body) => {
    const r = await fetch(base + p, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`data server ${r.status} ${method} ${p}: ${j.error || ''}`);
    return j;
  };
  const clean = v => JSON.parse(JSON.stringify(v));        // drops undefined like Firestore would complain about
  const snap = (id, data) => ({ id, exists: data != null, data: () => (data == null ? undefined : data) });

  function piDoc(col, id) {
    return {
      async set(data, opts) { await call('PUT', `/d/${col}/${enc(id)}`, { data: clean(data), merge: !!(opts && opts.merge) }); },
      async get() { const j = await call('GET', `/d/${col}/${enc(id)}`); return snap(id, j.exists ? j.data : null); },
      onSnapshot(next, error) {
        let ws = null, stopped = false, retry = 0, timer = null;
        const connect = () => {
          if (stopped) return;
          ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws', { headers: { 'X-Machine-Key': key } });
          ws.on('open', () => { retry = 0; ws.send(JSON.stringify({ t: 'sub', sid: 1, col, id })); });
          ws.on('message', raw => {
            let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
            if (m.t === 'snap') next(snap(id, m.docs.length ? m.docs[0].data : null));
            else if (m.t === 'upd') next(snap(id, m.data));
            else if (m.t === 'err' && error) error(new Error(m.code || 'error'));
          });
          ws.on('close', () => { if (!stopped) timer = setTimeout(connect, Math.min(15000, 1000 * 2 ** Math.min(retry++, 4))); });
          ws.on('error', e => { if (error && retry === 0) error(e); });
        };
        connect();
        return () => { stopped = true; clearTimeout(timer); try { ws && ws.close(); } catch (e) {} };
      },
    };
  }
  return {
    collection(col) {
      if (!routes.has(col)) return firestore().collection(col);
      return { doc: id => piDoc(col, id) };
    },
  };
}

/* db for the helpers: all-Firestore as before unless PI_API is set */
function openDb(initFirebase) {
  const base = process.env.PI_API;
  if (!base) return initFirebase();
  const routes = new Set((process.env.PI_ROUTES || 'allotrac,cleanaway').split(',').map(s => s.trim()).filter(Boolean));
  let fb = null; const firestore = () => (fb = fb || initFirebase());
  return open(base, routes, firestore);
}
module.exports = { openDb };
