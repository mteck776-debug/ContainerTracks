'use strict';
/* Self-test: starts the server on a temp data folder and checks sign-in, permissions, live updates and limits.  node test.js */
const os = require('os'), fs = require('fs'), path = require('path');
process.env.MRF_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mrf-'));
process.env.PORT = '0'; process.env.ALLOWED_ORIGINS = 'https://app.example';
const { server, db, hashPw, MACHINE_KEY } = require('./server.js');
const WebSocket = require('ws');
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + server.address().port;
  const add = (e, role, sites) => db.prepare('INSERT INTO users (email,hash,role,sites,created) VALUES (?,?,?,?,?)').run(e, hashPw('correct-horse-1'), role, JSON.stringify(sites || []), Date.now());
  add('boss@x.com', 'admin'); add('ca@x.com', 'site', ['CA', 'SF']);
  const call = async (method, p, { token, body, headers } = {}) => { const r = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Origin: 'https://app.example', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined }); let j = {}; try { j = await r.json(); } catch (e) {} return { s: r.status, j }; };
  const login = async (e, pw = 'correct-horse-1') => call('POST', '/auth/login', { body: { email: e, password: pw } });
  // sign-in
  ok((await login('boss@x.com', 'nope')).s === 401, 'wrong password refused'); ok((await login('nobody@x.com')).s === 401, 'unknown email refused');
  const A = (await login('boss@x.com')).j.token, C = (await login('ca@x.com')).j.token; ok(A && C, 'logins work');
  // yard data is open (anonymous), as today
  ok((await call('PUT', '/d/containers/c1', { body: { data: { n: 'ABC', qty: 1 } } })).s === 200, 'anon writes yard');
  ok((await call('GET', '/d/containers/c1')).j.data.n === 'ABC', 'anon reads yard');
  { const g = (await call('GET', '/d/containers/c1')).j; ok(g.rev >= 1, 'rev reported'); ok((await call('PUT', '/d/containers/c1', { body: { data: { n: 'Z' }, ifRev: g.rev + 5 } })).s === 409, 'stale ifRev refused'); ok((await call('PUT', '/d/containers/c1', { body: { data: { n: 'ABC', qty: 1 }, ifRev: g.rev } })).s === 200, 'matching ifRev accepted'); }
  // private data
  ok((await call('PUT', '/d/invoices/rates', { body: { data: { json: '{}' } } })).s === 403, 'anon cannot write invoices');
  ok((await call('GET', '/d/invoices/rates')).s === 403, 'anon cannot read invoices');
  ok((await call('PUT', '/d/invoices/rates', { token: C, body: { data: { json: '{}' } } })).s === 403, 'site user cannot write invoices');
  ok((await call('PUT', '/d/invoices/m-2026-12', { token: A, body: { data: { json: '[1]' } } })).s === 200, 'admin writes invoices');
  ok((await call('GET', '/d/invoices/m-2026-12', { token: A })).j.data.json === '[1]', 'admin reads invoices');
  ok((await call('GET', '/c/invoices', { token: C })).s === 403, 'site user cannot list invoices');
  // sitestats: machine writes, site users limited
  ok((await call('PUT', '/d/sitestats/CA-2026-12', { token: A, body: { data: { json: 'x' } } })).s === 403, 'even admin cannot write sitestats via the web');
  ok((await call('PUT', '/d/sitestats/CA-2026-12', { headers: { 'X-Machine-Key': MACHINE_KEY }, body: { data: { json: 'ca' } } })).s === 200, 'machine writes sitestats');
  ok((await call('PUT', '/d/sitestats/MRF-2026-12', { headers: { 'X-Machine-Key': MACHINE_KEY }, body: { data: { json: 'mrf' } } })).s === 200, 'machine writes sitestats MRF');
  ok((await call('PUT', '/d/sitestats/MRF-2026-12', { headers: { 'X-Machine-Key': MACHINE_KEY, 'CF-Connecting-IP': '1.2.3.4' }, body: { data: {} } })).s === 401, 'machine key refused when it came via the tunnel');
  ok((await call('GET', '/d/sitestats/CA-2026-12', { token: C })).j.data.json === 'ca', 'site user reads own site');
  ok((await call('GET', '/d/sitestats/MRF-2026-12', { token: C })).s === 403, 'site user refused other site');
  ok((await call('GET', '/d/sitestats/MRF-2026-12')).s === 403, 'anon refused sitestats');
  const lst = (await call('GET', '/c/sitestats', { token: C })).j.docs; ok(lst.length === 1 && lst[0].id === 'CA-2026-12', 'collection list filtered per site');
  ok((await call('GET', '/d/sitestats/MRF-2026-12', { token: A })).s === 200, 'admin reads all sites');
  // bad input
  ok((await call('GET', '/d/secrets/x')).s === 400, 'unknown collection refused'); ok((await call('PUT', '/d/containers/..%2Fetc', { body: { data: {} } })).s === 400, 'bad id refused');
  ok((await call('PUT', '/d/containers/big', { body: { data: { x: 'a'.repeat(1.2 * 1024 * 1024) } } })).s === 413, 'huge body refused');
  ok((await call('PUT', '/d/containers/c2', { body: { data: {} }, headers: { Origin: 'https://evil.example' } })).s === 403, 'other websites refused');
  // semantics
  await call('PUT', '/d/settings/s', { body: { data: { a: { b: 1, c: 2 }, n: 1 } } });
  await call('PUT', '/d/settings/s', { body: { data: { a: { b: 9 }, n: { $inc: 4 } }, merge: true } });
  let s = (await call('GET', '/d/settings/s')).j.data; ok(s.a.b === 9 && s.a.c === 2 && s.n === 5, 'merge + increment: ' + JSON.stringify(s));
  await call('PATCH', '/d/settings/s', { body: { data: { 'a.c': { $del: 1 }, 'a.d': 7 } } }); s = (await call('GET', '/d/settings/s')).j.data; ok(s.a.c === undefined && s.a.d === 7, 'update with paths + delete field');
  ok((await call('POST', '/batch', { body: { ops: [{ kind: 'set', col: 'bays', id: 'b1', data: { x: 1 } }, { kind: 'set', col: 'bays', id: 'b2', data: { x: 2 } }] } })).s === 200, 'batch ok');
  ok((await call('POST', '/batch', { body: { ops: [{ kind: 'set', col: 'bays', id: 'b3', data: { x: 3 } }, { kind: 'set', col: 'invoices', id: 'z', data: { x: 3 } }] } })).s === 403, 'batch with a forbidden write fails');
  ok((await call('GET', '/d/bays/b3')).j.exists === false, 'failed batch wrote nothing');
  // live updates
  const msgs = []; const ws = new WebSocket(base.replace('http', 'ws') + '/ws', { headers: { Origin: 'https://app.example' } });
  await new Promise(r => ws.on('open', r)); ws.on('message', d => msgs.push(JSON.parse(d)));
  ws.send(JSON.stringify({ t: 'sub', sid: 1, col: 'bays' })); ws.send(JSON.stringify({ t: 'sub', sid: 2, col: 'invoices' }));
  await new Promise(r => setTimeout(r, 200));
  ok(msgs.find(m => m.t === 'snap' && m.sid === 1 && m.docs.length === 2), 'initial snapshot'); ok(msgs.find(m => m.t === 'err' && m.sid === 2), 'invoices subscription refused for anon');
  await call('PUT', '/d/bays/b9', { body: { data: { x: 9 } } }); await new Promise(r => setTimeout(r, 150));
  ok(msgs.find(m => m.t === 'upd' && m.sid === 1 && m.id === 'b9' && m.data.x === 9), 'live update arrives');
  ws.send(JSON.stringify({ t: 'auth', token: A })); ws.send(JSON.stringify({ t: 'sub', sid: 3, col: 'invoices' })); await new Promise(r => setTimeout(r, 200));
  ok(msgs.find(m => m.t === 'snap' && m.sid === 3 && m.docs.length === 1), 'admin websocket can subscribe to invoices');
  ws.close();
  // lockout
  for (let i = 0; i < 5; i++) await login('ca@x.com', 'bad' + i); ok((await login('ca@x.com')).s === 429, 'locked out after 5 wrong passwords');
  // logout
  await call('POST', '/auth/logout', { token: A }); ok((await call('GET', '/d/invoices/rates', { token: A })).s === 401, 'token dead after logout');
  console.log(`${pass} passed, ${fail} failed`); server.close(); db.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
