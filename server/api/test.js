'use strict';
/* Self-test: starts the server on a temp data folder and checks sign-in, permissions, live updates and limits.  node test.js */
const os = require('os'), fs = require('fs'), path = require('path');
process.env.MRF_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'mrf-'));
process.env.LOGIN_LIMIT = '200';   // the tests sign in a lot from one address
process.env.NAUS_DB = path.join(process.env.MRF_DATA, 'naus.db');
{ const D = require('better-sqlite3')(process.env.NAUS_DB);
  D.exec(`CREATE TABLE tickets(_site TEXT NOT NULL, TransactionLogID TEXT NOT NULL, _date_in TEXT, _day TEXT, _first_seen TEXT, _fetched TEXT, _gone INTEGER DEFAULT 0, TicketNumber TEXT, Direction TEXT, ClientName TEXT, CarrierName TEXT, ClientOrderNumber TEXT, LicensePlate TEXT, ProductName TEXT, ProductCategory TEXT, DateIn TEXT, GrossWeight REAL, TareWeight REAL, NetWeight REAL, NettWeightTonnes REAL, TotalExTax REAL, SiteID INTEGER, PRIMARY KEY(_site, TransactionLogID))`);
  const ins = D.prepare('INSERT INTO tickets (_site,TransactionLogID,_date_in,_day,TicketNumber,Direction,ClientName,CarrierName,ClientOrderNumber,LicensePlate,ProductName,ProductCategory,GrossWeight,TareWeight,NetWeight,NettWeightTonnes,TotalExTax,_gone) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  [['MRF','1','2026-12-01 08:00:00','2026-12-01','T1','OUT','Linfox','Linfox','CRCMRF-OCC0101','ABC123','OCC','Paper',41000,24000,17000,17,1700,0],
   ['MRF','2','2026-12-01 09:00:00','2026-12-01','T2','OUT','Blacks','Blacks','CRCMRF-MXP0102','XYZ789','MXP','Plastic',40000,22000,18000,18,1800,0],
   ['MRF','3','2026-12-08 09:00:00','2026-12-08','T3','IN','Council','Council','','CRC001','OCC','Paper',20000,10000,10000,10,0,0],
   ['MRF','4','2026-12-08 10:00:00','2026-12-08','T4','OUT','Gone','Gone','','G1','OCC','Paper',1,1,1,1,1,1],
   ['CA','5','2026-12-02 09:00:00','2026-12-02','T5','IN','Public','Public','','CA1','Green','Garden',3000,2000,1000,1,50,0],
   ['SF','6','2026-12-02 09:00:00','2026-12-02','T6','IN','Public','Public','','SF1','Green','Garden',3000,2000,1000,1,50,0]].forEach(r => ins.run(...r));
  D.close(); }
process.env.PORT = '0'; process.env.ALLOWED_ORIGINS = 'https://app.example';
const { server, db, hashPw, MACHINE_KEY, folderKey, INGEST_KEY } = require('./server.js');
const { parseBaler } = require('./baler.js');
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
  // site day sheet items: shared by a site's logins, nobody else's
  ok((await call('PUT', '/d/siteItems/CA--n1', { token: C, body: { data: { site: 'CA', kind: 'note', text: 'hello' } } })).s === 200, 'site login adds to its own site sheet');
  ok((await call('PUT', '/d/siteItems/MRF--n2', { token: C, body: { data: { site: 'MRF', kind: 'note', text: 'x' } } })).s === 403, 'site login cannot write another site sheet');
  ok((await call('PUT', '/d/siteItems/MRF--n3', { token: A, body: { data: { site: 'MRF', kind: 'todo', text: 'office' } } })).s === 200, 'admin writes any site sheet');
  ok((await call('GET', '/d/siteItems/MRF--n3', { token: C })).s === 403, 'site login cannot read another site sheet');
    ok((await call('PUT', '/d/stocktakes/w-2026-12-20', { token: A, body: { data: { date: '2026-12-20', counts: { 'MRF|HDPE Clear': 24 } } } })).s === 200, 'admin saves a stocktake week');
  ok((await call('GET', '/d/stocktakes/w-2026-12-20', { token: C })).s === 403, 'a site login has no stocktake until given the tab');
  ok((await call('PUT', '/d/stocktakes/w-2026-12-27', { token: C, body: { data: { date: '2026-12-27', counts: {} } } })).s === 403, 'site login cannot write a stocktake');
  ok((await call('GET', '/c/stocktakes', { token: A })).j.docs.length === 1, 'admin lists stocktake weeks');
    { const T = 'Materials Recycling Facility\n Baler totals for 22-DEC-2026\n\nProduct   # Bales*\n\nPaper Baler Blend Product Count      1\n\nPaper Baler OCC Product Count     21\n\nPaper Baler All Products (Sum of MXP/OCC/Blend/Commercial) Product Coun      57\n\nTIE QUANTITY      206\n\nMRF STEEL - Mode 5      2\n\nCRS HDPE - Mode 13      -\n\n  * a - indicates no SCADA data\n';
    const r = parseBaler(T); ok(r && r.date === '2026-12-22' && r.products['Paper Baler OCC'] === 21 && r.products['Paper Baler All Products'] === 57 && r.products['MRF STEEL - Mode 5'] === 2 && r.products['TIE QUANTITY'] === 206 && !('CRS HDPE - Mode 13' in r.products), 'baler report text is read');
    ok(parseBaler('hello') === null, 'a different document is refused');
    ok((await call('POST', '/ingest/baler', { body: { text: T } })).s === 403, 'baler ingest needs the key or a login');
    ok((await call('POST', '/ingest/baler', { headers: { 'x-ingest-key': 'wrong' }, body: { text: T } })).s === 403, 'wrong ingest key refused');
    ok((await call('POST', '/ingest/baler', { headers: { 'x-ingest-key': INGEST_KEY }, body: { text: 'hello' } })).s === 400, 'ingest refuses a different document');
    ok((await call('POST', '/ingest/baler', { headers: { 'x-ingest-key': INGEST_KEY }, body: { text: T } })).s === 200, 'email worker key adds a day');
    ok((await call('GET', '/d/balerTotals/2026-12-22', { token: A })).j.data.products['Paper Baler OCC'] === 21, 'admin reads the baler day');
    ok((await call('GET', '/d/balerTotals/2026-12-22', { token: C })).s === 403, 'site login cannot read baler totals'); }
  { const l = (await call('GET', '/c/siteItems', { token: C })).j.docs; ok(l.length === 1 && l[0].id === 'CA--n1', 'collection list only holds this site'); }
  ok((await call('GET', '/c/siteItems')).s === 403 && (await call('PUT', '/d/siteItems/CA--n9', { body: { data: { text: 'x' } } })).s === 403, 'not signed in: no site sheet at all');
  ok((await call('PATCH', '/d/siteItems/CA--n1', { token: C, body: { data: { done: true } } })).s === 200 && (await call('GET', '/d/siteItems/CA--n1', { token: A })).j.data.done === true, 'a login can update its site items; admin sees them');
  ok((await call('DELETE', '/d/siteItems/CA--n1', { token: C })).s === 200, 'and delete them');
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
  { const id = 'C%2E12 A%2FB+x(1)'; ok((await call('PUT', '/d/containers/' + encodeURIComponent(id), { body: { data: { n: 1 } } })).s === 200 && (await call('GET', '/d/containers/' + encodeURIComponent(id))).j.exists === true, 'ids with % + ( ) and spaces work (yard ids are URL-encoded)');
    ok((await call('PUT', '/d/containers/' + encodeURIComponent('..'), { body: { data: { n: 1 } } })).s >= 400, 'the id .. is refused'); }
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
  // naus archive: reports
  { const a2 = (await login('boss@x.com')).j.token, c2 = (await login('ca@x.com')).j.token;
    const meta = (await call('GET', '/naus/meta', { token: a2 })).j; ok(meta.sites.length === 5 && meta.fields.some(f => f.name === 'NetWeight' && f.numeric), 'admin meta lists all sites and fields');
    ok((await call('GET', '/naus/meta')).s === 403, 'anon has no meta'); const cm = (await call('GET', '/naus/meta', { token: c2 })).j; ok(cm.sites.length === 2 && cm.sites.map(x => x.site).join() === 'CA,SF', 'site user sees only own sites in meta');
    const q1 = await call('POST', '/naus/query', { token: a2, body: { groupBy: ['month'], measures: [{ fn: 'sum', col: 'NettWeightTonnes' }, { fn: 'count' }, { fn: 'wavg', col: 'TotalExTax', by: 'NettWeightTonnes' }] } });
    ok(q1.j.rows.length === 1 && q1.j.rows[0][0] === '2026-12' && q1.j.rows[0][1] === 47 && q1.j.rows[0][2] === 5, 'group by month, gone tickets excluded: ' + JSON.stringify(q1.j.rows));
    const q2 = await call('POST', '/naus/query', { token: a2, body: { sites: ['MRF'], groupBy: ['Direction', 'week'], measures: [{ fn: 'sum', col: 'NetWeight' }], filters: [{ col: 'ProductName', op: 'in', val: 'OCC, MXP' }] } });
    ok(q2.j.rows.length === 2, 'two group keys, in filter: ' + JSON.stringify(q2.j.rows));
    const q3 = await call('POST', '/naus/query', { token: c2, body: { groupBy: ['site'], measures: [{ fn: 'count' }] } }); ok(q3.j.rows.length === 2 && q3.j.rows.every(r => ['CA', 'SF'].includes(r[0])), 'site user query limited to own sites');
    const q4 = await call('POST', '/naus/query', { token: c2, body: { sites: ['MRF'], cols: ['TicketNumber'] } }); ok(q4.s === 403, 'site user cannot ask for another site');
    const q5 = await call('POST', '/naus/query', { token: a2, body: { cols: ['TicketNumber', 'NetWeight'], filters: [{ col: 'NetWeight', op: 'gt', val: '17500' }], orderBy: [{ key: 'NetWeight', dir: 'desc' }] } }); ok(q5.j.rows.length === 1 && q5.j.rows[0][1] === 'T2', 'ticket list with number filter');
    ok((await call('POST', '/naus/query', { token: a2, body: { cols: ['x; DROP TABLE tickets'] } })).s === 400, 'unknown field refused');
    ok((await call('POST', '/naus/query', { token: a2, body: { groupBy: ['month'], measures: [{ fn: 'sum', col: 'ProductName' }] } })).s === 400, 'sum of a text field refused');
    ok((await call('POST', '/naus/query', { body: { cols: ['TicketNumber'] } })).s === 403, 'anon cannot query');
    const t = (await call('GET', '/naus/tickets?from=2026-12-01&to=2026-12-31')).j; ok(t.rows.length === 3 && !t.keys.includes('TotalExTax'), 'open MRF ticket list has no prices');
    ok((await call('GET', '/naus/tickets?from=bad&to=x')).s === 400, 'bad dates refused');
    ok((await call('PUT', '/d/nausReports/' + folderKey('ca@x.com') + '--r1', { token: c2, body: { data: { name: 'x', owner: 'ca@x.com' } } })).s === 200 && (await call('GET', '/d/nausReports/' + folderKey('ca@x.com') + '--r1')).s === 403, 'saved reports: signed-in write, anon cannot read'); }
  // hourly PTS snapshots: machine writes, Portsmith people and admins read
  { const mk = { 'X-Machine-Key': MACHINE_KEY };
    ok((await call('PUT', '/d/ptsSnapshots/latest', { headers: mk, body: { data: { tickets: 5 } } })).s === 200, 'machine writes a PTS snapshot');
    ok((await call('PUT', '/d/ptsSnapshots/x', { token: A, body: { data: { tickets: 5 } } })).s === 403, 'admin cannot write snapshots');
    ok((await call('GET', '/d/ptsSnapshots/latest', { token: A })).j.data.tickets === 5 && (await call('GET', '/d/ptsSnapshots/latest', { token: C })).s === 200, 'admin and CA account read snapshots');
    ok((await call('GET', '/d/ptsSnapshots/latest')).s === 403, 'anon cannot read snapshots'); }
  // account management
  { const png = 'data:image/png;base64,iVBORw0KGgo=';
    ok((await call('GET', '/users', { token: C })).s === 403 && (await call('GET', '/users')).s === 403, 'only admins list accounts');
    const L = await call('GET', '/users', { token: A }); ok(L.s === 200 && L.j.users.length >= 2 && L.j.users[0].tabs.length, 'admin lists accounts with tabs');
    ok((await call('POST', '/users', { token: A, body: { email: 'new@x.com', password: 'short', role: 'site', sites: ['CA'] } })).s === 400, 'short password refused');
    ok((await call('POST', '/users', { token: A, body: { email: 'new@x.com', password: 'a-good-password', role: 'site', sites: [] } })).s === 400, 'site account needs sites');
    const cr = await call('POST', '/users', { token: A, body: { email: 'New@x.com', password: 'a-good-password', role: 'site', sites: ['SF'], perms: { tabs: { sites: 'view', data: 'hidden' } }, name: 'Nina <b>', avatar: png } });
    ok(cr.s === 200 && cr.j.users.find(x => x.email === 'new@x.com' && x.name === 'Nina b' && x.avatar === png), 'admin creates an account with name and picture');
    ok((await call('POST', '/users', { token: A, body: { email: 'new@x.com', password: 'a-good-password', role: 'admin' } })).s === 400, 'duplicate refused');
    ok((await call('POST', '/users', { token: A, body: { email: 'bad@x.com', password: 'a-good-password', role: 'admin', avatar: 'data:text/html;base64,AAAA' } })).s === 400, 'non-image picture refused');
    const N = (await call('POST', '/auth/login', { body: { email: 'new@x.com', password: 'a-good-password' } })).j.token; ok(N, 'new account signs in');
    ok((await call('GET', '/auth/me', { token: N })).j.user.avatar === png, 'me carries the picture');
    ok((await call('POST', '/naus/query', { token: N, body: { cols: ['TicketNumber'] } })).s === 403, 'account without the Data screen is refused');
    ok((await call('GET', '/c/sitestats', { token: N })).s === 200, 'account with the Sites screen can read sitestats');
    const ed = await call('PATCH', '/users/new%40x.com', { token: A, body: { perms: { tabs: { sites: 'hidden', data: 'view' } }, sites: ['SF', 'CA'] } }); ok(ed.s === 200, 'admin edits access');
    ok((await call('GET', '/auth/me', { token: N })).s === 401, 'edited account is signed out');
    const N2 = (await call('POST', '/auth/login', { body: { email: 'new@x.com', password: 'a-good-password' } })).j.token;
    ok((await call('GET', '/c/sitestats', { token: N2 })).s === 403 && (await call('POST', '/naus/query', { token: N2, body: { cols: ['TicketNumber'] } })).s === 200, 'new tabs take effect');
    ok((await call('PATCH', '/users/new%40x.com', { token: A, body: { password: 'another-password-1', disabled: true } })).s === 200 && (await call('POST', '/auth/login', { body: { email: 'new@x.com', password: 'another-password-1' } })).s === 401, 'disabled account cannot sign in');
    ok((await call('PATCH', '/users/boss%40x.com', { token: A, body: { role: 'site', sites: ['CA'] } })).s === 400, 'cannot demote yourself');
    ok((await call('DELETE', '/users/boss%40x.com', { token: A })).s === 400, 'cannot delete yourself');
    ok((await call('PATCH', '/auth/me', { token: C, body: { name: 'Cass', newPassword: 'whatever-long-1', password: 'wrong' } })).s === 403, 'own password change needs the current one');
    ok((await call('PATCH', '/auth/me', { token: C, body: { name: 'Cass', avatar: png } })).j.user.name === 'Cass', 'own name and picture');
    ok((await call('DELETE', '/users/new%40x.com', { token: A })).s === 200 && !(await call('GET', '/users', { token: A })).j.users.some(x => x.email === 'new@x.com'), 'admin removes an account');
  }
  // lockout
  { const mu = (email, tabs) => call('POST', '/users', { token: A, body: { email, password: 'a-good-password', role: 'site', sites: ['CA'], perms: { tabs } } }), lg = async em => (await call('POST', '/auth/login', { body: { email: em, password: 'a-good-password' } })).j.token;
    await mu('own@x.com', { data: 'edit' }); await mu('sf2@x.com', { data: 'view' });
    const O = await lg('own@x.com'), S2 = await lg('sf2@x.com'), ck = folderKey('own@x.com');
    await call('PUT', '/d/nausReports/' + ck + '--shr', { token: O, body: { data: { name: 'Shared one', owner: 'own@x.com', folder: 'F', sharedWith: ['sf2@x.com'] } } });
    await call('PUT', '/d/nausReports/' + ck + '--prv', { token: O, body: { data: { name: 'Private one', owner: 'own@x.com', folder: '', sharedWith: [] } } });
    const ids = async t => (await call('GET', '/c/nausReports', { token: t })).j.docs.map(d => d.id);
    ok((await ids(S2)).includes(ck + '--shr') && !(await ids(S2)).includes(ck + '--prv'), 'folder sharing: the person it is shared with sees the shared report, not the private one');
    ok((await call('PUT', '/d/nausReports/' + ck + '--shr', { token: S2, body: { data: { name: 'hijack', owner: 'own@x.com' } } })).s === 403, 'folder sharing: read only for the person it is shared with');
    ok(!(await ids(A)).includes(ck + '--shr'), 'folder sharing: not offered to anyone else, admins included');
    const pp = (await call('GET', '/auth/people', { token: O })).j.people; ok(pp.some(x => x.email === 'boss@x.com') && !pp.some(x => x.email === 'own@x.com'), 'people list: other logins only');
    ok((await call('GET', '/auth/people')).s === 401, 'people list needs a login');
  ok((await call('PUT', '/auth/menu', { token: A, body: { hidden: ['naus', 'sites', 'bogus', 'accounts', 'naus'] } })).j.hiddenTabs.join() === 'naus,sites' && (await call('GET', '/access', { token: A })).j.hiddenTabs.join() === 'naus,sites', 'admin menu: saved on the server, junk dropped, comes back with /access');
  ok((await call('PUT', '/auth/menu', { token: O, body: { hidden: ['sites'] } })).s === 403 && (await call('GET', '/access', { token: O })).j.hiddenTabs.length === 0, 'menu tucking is admin only');
    ok((await call('PUT', '/auth/menu/order', { token: O, body: { order: ['sites', 'bogus', 'daysheet', 'sites'] } })).j.menuOrder.join() === 'sites,daysheet' && (await call('GET', '/access', { token: O })).j.menuOrder.join() === 'sites,daysheet' && (await call('GET', '/access', { token: A })).j.menuOrder.length === 0, 'each login saves its own menu order')
    ok((await call('PUT', '/auth/menu/order', { body: { order: ['sites'] } })).s === 401, 'menu order needs a login')
    ok((await call('PUT', '/auth/menu', { token: A, body: { hidden: ['naus'] } })).j.hiddenTabs.join() === 'naus' && (await call('GET', '/access', { token: A })).j.menuOrder.length === 0, 'tucking tabs does not disturb the order')
  }
  { const lg2 = async em => (await call('POST', '/auth/login', { body: { email: em, password: 'a-good-password' } })).j.token;
    const mkm = await call('POST', '/users', { token: A, body: { email: 'dan@x.com', password: 'a-good-password', role: 'manager', sites: ['CA'], perms: { tabs: { data: 'edit', sites: 'view', yard: 'edit', invoices: 'hidden' }, revenue: true, export: false } } });
    ok(mkm.s === 200 && mkm.j.users.find(x => x.email === 'dan@x.com').role === 'manager', 'admin can make a manager');
    const D = await lg2('dan@x.com'); ok(!!D, 'manager can sign in');
    ok((await call('PUT', '/users/ceiling', { token: A, body: { perms: { tabs: { invoices: 'hidden', data: 'view', yard: 'edit' }, revenue: true, export: false } } })).s === 200, 'admin sets what managers may hand out');
    ok((await call('PUT', '/users/ceiling', { token: D, body: { perms: {} } })).s === 403, 'manager can\u2019t change that');
    const dl = await call('GET', '/users', { token: D }); const em = dl.j.users.map(x => x.email);
    ok(dl.s === 200 && em.includes('own@x.com') && !em.includes('boss@x.com') && !em.includes('ca@x.com') && !em.includes('dan@x.com') && dl.j.anon === null && dl.j.sites.join() === 'CA', 'manager only lists site logins inside their own sites');
    ok((await call('POST', '/users', { token: D, body: { email: 'new1@x.com', password: 'a-good-password', role: 'site', sites: ['CA'], perms: { tabs: { invoices: 'edit', data: 'edit' }, revenue: true, export: true } } })).j.users.find(x => x.email === 'new1@x.com').perms.tabs.invoices === 'hidden' && (await call('GET', '/users', { token: D })).j.users.find(x => x.email === 'new1@x.com').perms.tabs.data === 'view', 'manager adds a site login, but only gets to hand out what an admin hasn\u2019t set to hidden (and no more than the level set)');
    ok((await call('GET', '/users', { token: D })).j.users.find(x => x.email === 'new1@x.com').perms.export === false, 'manager can\u2019t grant what the admin ceiling forbids (export)');
    ok((await call('POST', '/users', { token: D, body: { email: 'new2@x.com', password: 'a-good-password', role: 'site', sites: ['SF'] } })).s === 403, 'manager can\u2019t give a site they don\u2019t have');
    ok((await call('POST', '/users', { token: D, body: { email: 'new3@x.com', password: 'a-good-password', role: 'admin' } })).s === 403 && (await call('POST', '/users', { token: D, body: { email: 'new4@x.com', password: 'a-good-password', role: 'manager', sites: ['CA'] } })).s === 403, 'manager can\u2019t make admins or managers');
    ok((await call('PATCH', '/users/boss%40x.com', { token: D, body: { name: 'x' } })).s === 404 && (await call('PATCH', '/users/ca%40x.com', { token: D, body: { name: 'x' } })).s === 404 && (await call('DELETE', '/users/boss%40x.com', { token: D })).s === 404, 'manager can\u2019t touch admins or logins outside their sites');
    ok((await call('PATCH', '/users/own%40x.com', { token: D, body: { role: 'admin' } })).s === 403 && (await call('PATCH', '/users/dan%40x.com', { token: D, body: { name: 'me' } })).s === 404, 'manager can\u2019t promote anyone, or edit managers');
    ok((await call('PATCH', '/users/own%40x.com', { token: D, body: { sites: ['CA', 'SF'] } })).s === 403 && (await call('PUT', '/users/anon', { token: D, body: { perms: {} } })).s === 403, 'manager can\u2019t widen sites or change visitor access');
    ok((await call('DELETE', '/users/new1%40x.com', { token: D })).s === 200, 'manager can delete a login they look after');
    const pc = await call('PATCH', '/users/own%40x.com', { token: A, body: { canPassword: false } }); const O2 = await lg2('own@x.com');
    ok(pc.s === 200 && (await call('PATCH', '/auth/me', { token: O2, body: { newPassword: 'another-good-password', password: 'a-good-password' } })).s === 403, 'a login switched to \u201ccan\u2019t change own password\u201d is refused');
    ok((await call('GET', '/auth/me', { token: O2 })).j.user.canPassword === false, 'the login is told it can\u2019t change its password');
    ok((await call('PATCH', '/users/own%40x.com', { token: D, body: { password: 'reset-by-the-manager-1' } })).s === 200, 'a manager can still reset it for them');
  }
  for (let i = 0; i < 5; i++) await login('ca@x.com', 'bad' + i); ok((await login('ca@x.com')).s === 429, 'locked out after 5 wrong passwords');
  // logout
  await call('POST', '/auth/logout', { token: A }); ok((await call('GET', '/d/invoices/rates', { token: A })).s === 401, 'token dead after logout');
    /* ---- per-tab access, the not-signed-in visitor, revenue switch ---- */
  {
    const A = (await login('boss@x.com')).j.token;
    await call('PUT', '/d/sitestats/MRF-2026-12', { headers: { 'X-Machine-Key': MACHINE_KEY }, body: { data: { json: JSON.stringify({ cols: [], rows: [['01', 'IN', 'General', 'Scrap', 3, 1.5, 10]] }) } } });
    await call('PUT', '/d/sitestats/CA-2026-12', { headers: { 'X-Machine-Key': MACHINE_KEY }, body: { data: { json: JSON.stringify({ cols: [], rows: [['01', 'IN', 'General', 'Scrap', 3, 1.5, 10]] }) } } });
    const acc = await call('GET', '/access'); ok(acc.s === 200 && acc.j.role === 'anon' && acc.j.perms.tabs.yard === 'edit' && acc.j.perms.tabs.invoices === 'hidden' && acc.j.sites.join() === 'MRF', 'anonymous gets yard tabs, MRF only');
    ok((await call('PUT', '/d/bays/b1', { body: { data: { a: 1 } } })).s === 200, 'anon may edit the yard by default');
    const sv = await call('PUT', '/users/anon', { token: A, body: { perms: { tabs: { yard: 'view', daysheet: 'view', runsheet: 'view', cleanaway: 'view', mrflots: 'view', lots: 'view', crs: 'view', history: 'view', naus: 'view', setup: 'view', invoices: 'edit', data: 'edit', sites: 'edit' }, revenue: true, export: true } } });
    ok(sv.s === 200 && sv.j.anon.tabs.invoices === 'hidden' && sv.j.anon.tabs.data === 'hidden' && sv.j.anon.tabs.sites === 'view' && sv.j.anon.revenue === false, 'anon can never be given Invoices, Data or revenue');
    ok((await call('PUT', '/d/bays/b1', { body: { data: { a: 2 } } })).s === 403 && (await call('GET', '/d/bays/b1')).s === 200, 'anon view only: reads yes, writes refused');
    ok((await call('PUT', '/users/anon', { token: C, body: { perms: {} } })).s === 403, 'only admins change the anonymous settings');
    const ss = await call('GET', '/d/sitestats/MRF-2026-12'); ok(ss.s === 200, 'anon reads MRF site figures');
    if (ss.j.data) ok(JSON.parse(ss.j.data.json).rows.every(r => r[6] === 0), 'anon sees no revenue');
    ok((await call('GET', '/d/sitestats/CA-2026-12')).s === 403, 'anon cannot read other sites');
    await call('PUT', '/users/anon', { token: A, body: { perms: { tabs: {} } } });      // back to the defaults
    const mk = await call('POST', '/users', { token: A, body: { email: 'ro@x.com', password: 'a-good-password', role: 'site', sites: ['CA'], perms: { tabs: { data: 'view', sites: 'view', yard: 'view', daysheet: 'hidden' }, revenue: false } } });
    ok(mk.s === 200, 'account with per-tab levels created');
    const R = (await call('POST', '/auth/login', { body: { email: 'ro@x.com', password: 'a-good-password' } })).j.token;
    const me = (await call('GET', '/access', { token: R })).j; ok(me.perms.tabs.data === 'view' && me.perms.tabs.daysheet === 'hidden' && me.perms.revenue === false && me.sites.join() === 'CA', 'access reports the account levels');
    ok((await call('PUT', '/d/nausReports/ro1', { token: R, body: { data: { name: 'x' } } })).s === 403, 'Data set to view cannot save reports');
    ok((await call('GET', '/d/nausReports/ro1', { token: R })).s === 200, 'Data view can read reports');
    ok((await call('POST', '/naus/query', { token: R, body: { cols: ['TicketNumber'] } })).s === 200, 'Data view can query');
  }
  /* ---- saved reports tied to a site ---- */
  {
    const A = (await login('boss@x.com')).j.token;
    await call('PUT', '/d/nausReports/pts1', { token: A, body: { data: { name: 'PTS daily', site: 'CA' } } });
    await call('PUT', '/d/nausReports/mrf1', { token: A, body: { data: { name: 'MRF only', site: 'MRF' } } });
    await call('PUT', '/d/nausReports/all1', { token: A, body: { data: { name: 'Everyone' } } });
    const list = (await call('GET', '/c/nausReports', { token: C })).j.docs.map(d => d.id);   // C has CA + SF
    ok(list.includes('pts1') && list.includes('all1') && !list.includes('mrf1'), 'site user sees reports for their sites and the shared ones only');
    ok((await call('GET', '/d/nausReports/mrf1', { token: C })).s === 403, 'site user cannot open another site\u2019s report');
    ok((await call('PUT', '/d/nausReports/mrf1', { token: C, body: { data: { name: 'hijack', site: 'MRF' } } })).s === 403, 'site user cannot overwrite another site\u2019s report');
    ok((await call('PUT', '/d/nausReports/new1', { token: C, body: { data: { name: 'mine', site: 'MRF' } } })).s === 403, 'site user cannot make a report for a site they do not have');
    ok((await call('PUT', '/d/nausReports/new2', { token: C, body: { data: { name: 'mine', site: 'SF' } } })).s === 403, 'site user cannot make a default (shared) report');
    const ck = 'u-ca~at~x.com'; ok(ck === folderKey('ca@x.com'), 'folder key');
    ok((await call('PUT', '/d/nausReports/' + ck + '--mine', { token: C, body: { data: { name: 'mine', owner: 'ca@x.com', folder: 'Weekly', cfg: {} } } })).s === 200, 'site user saves a personal report');
    ok((await call('PUT', '/d/nausReports/' + ck + '--fake', { token: C, body: { data: { name: 'x', owner: 'boss@x.com' } } })).s === 403, 'cannot save a report as someone else');
    ok((await call('PUT', '/d/nausReports/other--x', { token: C, body: { data: { name: 'x', owner: 'ca@x.com' } } })).s === 403, 'personal report ids must carry the owner key');
    ok(!(await call('GET', '/c/nausReports', { token: A })).j.docs.some(d => d.id === ck + '--mine') && (await call('GET', '/d/nausReports/' + ck + '--mine', { token: A })).s === 403, 'admin cannot see another login\u2019s personal report');
    ok((await call('GET', '/c/nausReports', { token: C })).j.docs.some(d => d.id === ck + '--mine'), 'owner sees their personal report');
    ok((await call('PUT', '/d/nausFolders/' + ck, { token: C, body: { data: { names: ['Weekly'] } } })).s === 200 && (await call('PUT', '/d/nausFolders/shared', { token: C, body: { data: { names: ['x'] } } })).s === 403 && (await call('PUT', '/d/nausFolders/shared', { token: A, body: { data: { names: ['Defaults'] } } })).s === 200, 'folders: own list yes, shared list admin only');
    ok((await call('GET', '/d/nausFolders/' + ck, { token: A })).s === 403 && (await call('GET', '/d/nausFolders/shared', { token: C })).s === 200, 'folders: private to the owner, shared one readable');
    ok((await call('PUT', '/d/nausReports/multi', { token: A, body: { data: { name: 'Multi', sites: ['CA', 'SF'], defSites: ['CA'] } } })).s === 200 && (await call('GET', '/d/nausReports/multi', { token: C })).s === 200, 'default report offered to several sites');
    ok((await call('GET', '/c/nausReports', { token: A })).j.docs.length >= 4, 'admin sees the shared reports');
  }
  // change log (admins only), one line per login, repeated saves merged
  {
    const A = (await login('boss@x.com')).j.token, C = (await login('ca@x.com')).j.token;
    await call('PUT', '/d/containers/c9', { token: A, body: { data: { n: 'X1', qty: 1 } } });
    await call('PUT', '/d/containers/c9', { token: A, body: { data: { n: 'X1', qty: 2 } } });
    await call('PUT', '/d/containers/c9', { token: A, body: { data: { n: 'X2', qty: 2 } } });
    await call('PUT', '/d/containers/c8', { body: { data: { n: 'Y' } } });
    const lr = await call('GET', '/users/changes?who=boss@x.com', { token: A }); const lg = lr.j.rows;
    const ch = lg.filter(r => r.action === 'change' && r.id === 'c9');
    ok(ch.length === 1 && ch[0].detail.n === 3 && ch[0].detail.k.includes('n') && ch[0].detail.k.includes('qty'), 'change log: saves merged into one line with the fields');
    ok(lg.some(r => r.action === 'login'), 'change log: includes sign-ins');
    ok((await call('GET', '/users/changes?who=-', { token: A })).j.rows.some(r => r.id === 'c8'), 'change log: not signed in shown under "-"');
    ok((await call('GET', '/users/changes?who=boss@x.com', { token: C })).s === 403, 'change log: site login refused');
  }
  // Office tab: hidden for everyone (admins too) until switched on per login
  {
    const A = (await login('boss@x.com')).j.token, C = (await login('ca@x.com')).j.token;
    ok((await call('GET', '/access', { token: A })).j.perms.tabs.office === 'hidden', 'office: hidden by default for an admin');
    ok((await call('GET', '/c/officeCapex', { token: A })).s === 403 && (await call('POST', '/batch', { token: A, body: { ops: [{ kind: 'set', col: 'officeFiles', id: 'x', data: { a: 1 } }] } })).s === 403, 'office: refused while switched off, even for an admin');
    ok((await call('GET', '/c/officeMonthly', { token: C })).s === 403 && (await call('GET', '/c/officeCapex')).s === 403, 'office: site login and not-signed-in refused');
  }
  {
    const A = (await login('boss@x.com')).j.token;
    ok((await call('POST', '/users', { token: A, body: { email: 'off@x.com', password: 'office-pass-123', role: 'site', sites: ['CA'], perms: { tabs: { office: 'hidden' } } } })).s === 200, 'office: test login created');
    ok((await call('GET', '/access', { token: (await login('off@x.com', 'office-pass-123')).j.token })).j.perms.tabs.office === 'hidden', 'office: hidden for a new site login');
    ok((await call('PATCH', '/users/off%40x.com', { token: A, body: { perms: { tabs: { office: 'view' } } } })).s === 200, 'office: admin switches it on for a site login');
    const C2 = (await login('off@x.com', 'office-pass-123')).j.token;
    ok((await call('GET', '/access', { token: C2 })).j.perms.tabs.office === 'view' && (await call('GET', '/c/officeCapex', { token: C2 })).s === 200 && (await call('POST', '/batch', { token: C2, body: { ops: [{ kind: 'set', col: 'officeCapex', id: 'z', data: { a: 1 } }] } })).s === 403, 'office: site login then sees it (view): can read, cannot change');
    ok((await call('PATCH', '/users/boss%40x.com', { token: A, body: { perms: { tabs: { office: 'edit' } } } })).s === 200, 'office: admin switches it on for themselves');
    const A2 = (await login('boss@x.com')).j.token;
    ok((await call('GET', '/access', { token: A2 })).j.perms.tabs.office === 'edit', 'office: admin then sees it (edit)');
  }
console.log(`${pass} passed, ${fail} failed`); server.close(); db.close(); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
