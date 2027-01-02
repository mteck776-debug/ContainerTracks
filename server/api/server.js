'use strict';
/*
  MRF Life data server (runs on the Raspberry Pi, behind a Cloudflare Tunnel).

  A small document store (collection / id -> JSON) in SQLite with live updates over WebSocket, so the MRF Life web app can use it
  the same way it uses Firestore, but with no read/write quotas. See README.md.

  Security model (all enforced HERE, never in the browser):
   - Listens on 127.0.0.1 only. The only way in from outside is the Cloudflare Tunnel (HTTPS, DDoS filtering).
   - Passwords: scrypt + per-user salt. Sessions: random 256-bit tokens, only their hash is stored, 30 min idle / 12 h absolute.
   - Roles: admin (everything), site (read the dashboards of the sites listed for them), anonymous (yard collections only,
     exactly like the app works today), machine (the Pi's own helpers, secret key file, refused if the request came via the tunnel).
   - Collection allow-list, id / size limits, per-IP rate limits, login lockout, CORS + Origin checks, audit log of logins and invoice writes.
*/
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');
const { WebSocketServer } = require('ws');

const CFG = {
  port: +process.env.PORT || 8787,
  host: process.env.HOST || '127.0.0.1',
  dataDir: process.env.MRF_DATA || path.join(os.homedir(), 'mrf-data'),
  origins: (process.env.ALLOWED_ORIGINS || 'https://mteck776-debug.github.io').split(',').map(s => s.trim()).filter(Boolean),
  idleMs: 30 * 60e3, absMs: 12 * 3600e3,
  maxBody: 1.5 * 1024 * 1024, maxDoc: 1024 * 1024,
};
fs.mkdirSync(CFG.dataDir, { recursive: true, mode: 0o700 });

/* ---------- which collections exist, and who may do what ---------- */
const YARD = new Set(['bays', 'containers', 'prefixes', 'materials', 'trucks', 'history', 'settings', 'loads', 'crsSheets', 'nausButtons', 'nausSites', 'nausRequests', 'allotrac', 'cleanaway']);
const OFFICE = new Set(['officeCapex', 'officeFiles', 'officeMonthly', 'officePhotos']);      // the Office tab: capex projects, monthly report pages and their pictures (shared by everyone who has the tab)
const PRIVATE = new Set(['officeCapex', 'officeFiles', 'officeMonthly', 'officePhotos', 'invoices', 'sitestats', 'nausReports', 'nausFolders', 'ptsSnapshots', 'siteItems', 'stocktakes', 'balerTotals']);
const NAUS = require('./naus');
const BALER = require('./baler');
const SITES = ['BB', 'CA', 'GV', 'MRF', 'SF'];
const ALL_TABS = ['daysheet', 'runsheet', 'cleanaway', 'yard', 'mrflots', 'lots', 'crs', 'invoices', 'sites', 'data', 'sitesheet', 'stocktake', 'history', 'naus', 'setup', 'office'];   // 'accounts' is always admins only. 'office' (Capex form filler, Monthly report) is hidden for everyone, admins too, until it is switched on per login
const YARD_TABS = ['daysheet', 'runsheet', 'cleanaway', 'yard', 'mrflots', 'lots', 'crs', 'history', 'naus', 'setup'];     // the tabs that sit on the open yard data
const LEVELS = ['hidden', 'view', 'edit'];
const TABS = ALL_TABS;
function defPerms(kind) {                                        // kind: 'admin' | 'site' | 'anon'
  const tabs = {}; ALL_TABS.forEach(t => { tabs[t] = t !== 'office' && (kind === 'admin' || YARD_TABS.includes(t)) ? 'edit' : 'hidden'; });
  if (kind === 'site') { tabs.sites = 'view'; tabs.data = 'edit'; tabs.sitesheet = 'edit'; }      // Data 'edit' = may also save report set-ups
  return { tabs, revenue: kind !== 'anon', export: kind !== 'anon' };
}
const adminPerms = p => { const o = defPerms('admin'), l = p && p.tabs && p.tabs.office; o.tabs.office = LEVELS.includes(l) ? l : 'hidden'; return o; };      // admins see every tab except Office, which is switched on per login
function cleanPerms(p, kind) {                                   // kind: 'site' | 'anon'; fills gaps from the defaults and removes anything not allowed
  const d = defPerms(kind), out = { tabs: {}, revenue: p && 'revenue' in p ? !!p.revenue : d.revenue, export: p && 'export' in p ? !!p.export : d.export };
  for (const t of ALL_TABS) { const l = p && p.tabs && p.tabs[t]; out.tabs[t] = LEVELS.includes(l) ? l : d.tabs[t]; }
  if (kind === 'anon') { out.tabs.invoices = 'hidden'; out.tabs.data = 'hidden'; out.tabs.sitesheet = 'hidden'; out.tabs.stocktake = 'hidden'; out.tabs.office = 'hidden'; if (out.tabs.sites === 'edit') out.tabs.sites = 'view'; out.revenue = false; out.export = false; }   // not-signed-in visitors never get Invoices or Data
  return out;
}
let anonCache = null;
const anonPerms = () => anonCache || (anonCache = (() => { try { const r = db.prepare("SELECT v FROM config WHERE k='anon'").get(); return cleanPerms(r ? JSON.parse(r.v) : null, 'anon'); } catch (e) { return cleanPerms(null, 'anon'); } })());
const mgrCeil = () => { try { const r = db.prepare("SELECT v FROM config WHERE k='mgrCeil'").get(); return cleanPerms(r ? JSON.parse(r.v) : null, 'site'); } catch (e) { return cleanPerms(null, 'site'); } };      // the most a manager may give a site login: whatever an admin hasn't set to Hidden here
const permsOf = u => u.role === 'machine' ? defPerms('admin') : u.role === 'admin' ? (u.perms || defPerms('admin')) : u.role === 'anon' ? anonPerms() : (u.perms || defPerms('site'));
const lvl = (u, t) => permsOf(u).tabs[t] || 'hidden';
const hasTab = (u, t) => u.role === 'machine' || lvl(u, t) !== 'hidden';
const editTab = (u, t) => u.role === 'machine' || lvl(u, t) === 'edit';
const anyYard = (u, need) => YARD_TABS.some(t => need === 'edit' ? lvl(u, t) === 'edit' : lvl(u, t) !== 'hidden');
const siteScope = u => u.role === 'admin' || u.role === 'machine' ? SITES : u.role === 'anon' ? ['MRF'] : (u.sites || []);
const COL_OK = c => YARD.has(c) || PRIVATE.has(c);
const ID_OK = /^(?!\.{1,2}$)[^/\\\u0000-\u001f]{1,200}$/;      // any id the yard uses (encoded ids contain % and the like); never a slash, control character, or . / ..

function can(u, op, col, id) {            // op: 'read' | 'write'
  if (!COL_OK(col)) return false;
  if (u.role === 'machine') return true;
  if (YARD.has(col)) return anyYard(u, op === 'write' ? 'edit' : 'view');       // the yard screens: each account / the not-signed-in visitor gets what the Accounts tab says
  if (OFFICE.has(col)) return op === 'write' ? editTab(u, 'office') : hasTab(u, 'office');
  if (col === 'invoices') return op === 'write' ? editTab(u, 'invoices') : hasTab(u, 'invoices');
  if (col === 'nausReports') return op === 'write' ? editTab(u, 'data') : hasTab(u, 'data');      // saved report set-ups (who owns what is checked on the document, see reportRead / reportWrite)
  if (col === 'nausFolders') {                                    // folder lists: your own, plus the shared one (only admins change that)
    if (!hasTab(u, 'data')) return false; if (!id) return op === 'read';
    const mine = id === folderKey(u.email), shared = id === 'shared';
    return op === 'read' ? mine || shared : editTab(u, 'data') && (mine || (shared && u.role === 'admin'));
  }
  if (col === 'siteItems') {                                      // each site's day sheet: notes, to-dos and projects. Document ids start with the site code (CA--abc123)
    if (!hasTab(u, 'sitesheet') || (op === 'write' && !editTab(u, 'sitesheet'))) return false;
    if (!id) return op === 'read';                                // collection-level read is filtered per document
    return siteScope(u).includes(String(id).split('--')[0]);
  }
  if (col === 'stocktakes' || col === 'balerTotals') return siteScope(u).includes('MRF') && (op === 'write' ? editTab(u, 'stocktake') : hasTab(u, 'stocktake'));      // the Monday MRF yard count: one document per week ('w-YYYY-MM-DD') plus 'setup' (the list of lines)
  if (col === 'ptsSnapshots') return op === 'read' && (hasTab(u, 'data') || hasTab(u, 'sites')) && siteScope(u).includes('CA');   // hourly PTS Payment Summary: only the Pi's helper writes
  if (col === 'sitestats') {
    if (op !== 'read' || !hasTab(u, 'sites')) return false;       // only the Pi's helpers write the figures
    return id ? siteScope(u).includes(String(id).split('-')[0]) : true;      // collection-level read is filtered per document below
  }
  return false;
}
const folderKey = email => 'u-' + String(email || '').toLowerCase().replace(/[^a-z0-9._-]/g, c => c === '@' ? '~at~' : '~' + c.charCodeAt(0).toString(16) + '~');
const repSites = d => Array.isArray(d.sites) && d.sites.length ? d.sites.map(String) : d.site ? [String(d.site)] : [];
function reportOk(u, d) {                                       // read: your own personal reports, and the default (shared) ones offered to a site you have
  if (!d || u.role === 'machine') return true;
  if (d.owner) return String(d.owner) === u.email || (Array.isArray(d.sharedWith) && d.sharedWith.includes(u.email));      // yours, or its owner shared it with you (read only)
  const ss = repSites(d); return !ss.length || ss.some(x => siteScope(u).includes(x));
}
function reportWriteOk(u, id, d) {                              // write: a personal report only by its owner; a shared one only by an admin
  if (!d || u.role === 'machine') return true;
  if (d.owner) return String(d.owner) === u.email && String(id).startsWith(folderKey(u.email) + '--');
  return u.role === 'admin';
}
function shape(u, col, data) {              // accounts without the revenue switch get the figures with the money zeroed
  if (col !== 'sitestats' || !data || permsOf(u).revenue) return data;
  try { const j = JSON.parse(data.json); (j.rows || []).forEach(r => { if (r.length > 6) r[6] = 0; }); return Object.assign({}, data, { json: JSON.stringify(j) }); } catch (e) { return data; }
}

/* ---------- storage ---------- */
const db = new Database(path.join(CFG.dataDir, 'mrf.db'));
db.pragma('journal_mode = WAL'); db.pragma('synchronous = NORMAL'); db.pragma('busy_timeout = 5000');
db.exec(`
CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, rev INTEGER NOT NULL DEFAULT 1, updated INTEGER NOT NULL, PRIMARY KEY (col, id)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, hash TEXT NOT NULL, role TEXT NOT NULL, sites TEXT NOT NULL DEFAULT '[]', created INTEGER NOT NULL, disabled INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS config (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS avatars (email TEXT PRIMARY KEY, img TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS menuprefs (email TEXT PRIMARY KEY, hidden TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (th TEXT PRIMARY KEY, email TEXT NOT NULL, created INTEGER NOT NULL, seen INTEGER NOT NULL, ip TEXT);
CREATE TABLE IF NOT EXISTS audit (ts INTEGER NOT NULL, who TEXT, ip TEXT, action TEXT, col TEXT, id TEXT);
`);
try { db.exec('ALTER TABLE audit ADD COLUMN detail TEXT'); } catch (e) {}
try { db.exec('CREATE INDEX IF NOT EXISTS audit_who ON audit (who, ts)'); } catch (e) {}
for (const c of ['name TEXT', 'tabs TEXT', 'last_login INTEGER', 'perms TEXT', 'can_pw INTEGER NOT NULL DEFAULT 1']) { try { db.exec('ALTER TABLE users ADD COLUMN ' + c); } catch (e) {} }
const q = {
  get: db.prepare('SELECT data, rev FROM docs WHERE col=? AND id=?'),
  all: db.prepare('SELECT id, data FROM docs WHERE col=?'),
  put: db.prepare('INSERT INTO docs (col,id,data,rev,updated) VALUES (?,?,?,1,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data, rev=rev+1, updated=excluded.updated'),
  del: db.prepare('DELETE FROM docs WHERE col=? AND id=?'),
  user: db.prepare('SELECT * FROM users WHERE email=?'),
  sessNew: db.prepare('INSERT INTO sessions (th,email,created,seen,ip) VALUES (?,?,?,?,?)'),
  sessGet: db.prepare('SELECT * FROM sessions WHERE th=?'),
  sessSeen: db.prepare('UPDATE sessions SET seen=? WHERE th=?'),
  sessDel: db.prepare('DELETE FROM sessions WHERE th=?'),
  sessClean: db.prepare('DELETE FROM sessions WHERE seen<? OR created<?'),
  audit: db.prepare('INSERT INTO audit (ts,who,ip,action,col,id) VALUES (?,?,?,?,?,?)'),
};
const audit = (who, ip, action, col, id) => { try { q.audit.run(Date.now(), who || '', ip || '', action, col || '', id || ''); } catch (e) {} };

/* ---------- machine key (the Pi's own helpers) ---------- */
const KEY_FILE = path.join(CFG.dataDir, 'machine.key');
if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(32).toString('hex') + '\n', { mode: 0o600 });
const MACHINE_KEY = fs.readFileSync(KEY_FILE, 'utf8').trim();
const INGEST_FILE = path.join(CFG.dataDir, 'ingest.key');      // lets the email worker add baler totals (and nothing else)
if (!fs.existsSync(INGEST_FILE)) fs.writeFileSync(INGEST_FILE, crypto.randomBytes(24).toString('hex') + '\n', { mode: 0o600 });
const INGEST_KEY = fs.readFileSync(INGEST_FILE, 'utf8').trim();
const safeEq = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

/* ---------- passwords + sessions ---------- */
const hashPw = (pw, salt = crypto.randomBytes(16)) => 'scrypt$' + salt.toString('hex') + '$' + crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
const checkPw = (pw, stored) => { const [t, s, h] = String(stored).split('$'); if (t !== 'scrypt') return false; return safeEq(crypto.scryptSync(pw, Buffer.from(s, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex'), h); };
const DUMMY = hashPw('not-a-real-password');
const th = t => crypto.createHash('sha256').update(t).digest('hex');
function userOf(row) {
  const sites = JSON.parse(row.sites || '[]'); let perms;
  if (row.role === 'admin') perms = adminPerms(row.perms ? JSON.parse(row.perms) : null);
  else if (row.perms) perms = cleanPerms(JSON.parse(row.perms), 'site');
  else { perms = defPerms('site'); const old = row.tabs ? JSON.parse(row.tabs) : null; if (old) ['sites', 'data'].forEach(t => { if (!old.includes(t)) perms.tabs[t] = 'hidden'; }); }      // accounts made before per-tab settings
  return { email: row.email, name: row.name || '', role: row.role, sites, perms, canPassword: row.role === 'admin' || row.can_pw !== 0, tabs: ALL_TABS.filter(t => perms.tabs[t] !== 'hidden') };
}
try { db.exec('ALTER TABLE menuprefs ADD COLUMN ord TEXT'); } catch (e) {}      // each login's own menu order (added later)
const MENU_KEYS = ALL_TABS.concat(['accounts']);
const menuOrderOf = email => { const r = db.prepare('SELECT ord FROM menuprefs WHERE email=?').get(email); try { return r && r.ord ? JSON.parse(r.ord).filter(t => MENU_KEYS.includes(t)) : []; } catch (e) { return []; } };
const hiddenTabsOf = email => { const r = db.prepare('SELECT hidden FROM menuprefs WHERE email=?').get(email); try { return r ? JSON.parse(r.hidden) : []; } catch (e) { return []; } };   // tabs an admin tucked out of their own menu
const avatarOf = email => { const r = db.prepare('SELECT img FROM avatars WHERE email=?').get(email); return r ? r.img : ''; };
const withAvatar = u => Object.assign({}, u, { avatar: avatarOf(u.email) });
function sessionUser(token) {
  if (!token || typeof token !== 'string' || token.length > 100) return null;
  const s = q.sessGet.get(th(token)); if (!s) return null;
  const now = Date.now();
  if (now - s.seen > CFG.idleMs || now - s.created > CFG.absMs) { q.sessDel.run(s.th); return null; }
  const u = q.user.get(s.email); if (!u || u.disabled) { q.sessDel.run(s.th); return null; }
  q.sessSeen.run(now, s.th);
  return userOf(u);
}

/* ---------- rate limits ---------- */
const buckets = new Map();
function limit(key, max, windowMs) {
  const now = Date.now(); let b = buckets.get(key);
  if (!b || now > b.reset) b = { n: 0, reset: now + windowMs };
  b.n++; buckets.set(key, b); return b.n <= max;
}
setInterval(() => { const n = Date.now(); for (const [k, b] of buckets) if (n > b.reset) buckets.delete(k); q.sessClean.run(n - CFG.idleMs, n - CFG.absMs); }, 60e3).unref();
const fails = new Map();     // login failures per ip|email, 5 per 15 min
function lockedOut(k) { const f = fails.get(k); return f && Date.now() < f.until && f.n >= 5; }
function noteFail(k) { const f = fails.get(k); const now = Date.now(); if (!f || now > f.until) fails.set(k, { n: 1, until: now + 15 * 60e3 }); else f.n++; }

/* ---------- request helpers ---------- */
const isLoop = a => a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
function clientIp(req) { const cf = req.headers['cf-connecting-ip']; return (cf && isLoop(req.socket.remoteAddress)) ? String(cf) : req.socket.remoteAddress; }
const viaTunnel = req => !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.headers['cf-ray']);
function identify(req) {
  const mk = req.headers['x-machine-key'];
  if (mk) { if (!viaTunnel(req) && isLoop(req.socket.remoteAddress) && safeEq(mk, MACHINE_KEY)) return { role: 'machine', email: 'machine', sites: SITES }; return null; }
  const a = req.headers.authorization || '';
  if (a.startsWith('Bearer ')) return sessionUser(a.slice(7)) || null;
  return { role: 'anon', email: '', sites: [] };
}
function cors(req, res) {
  const o = req.headers.origin;
  if (o && CFG.origins.includes(o)) { res.setHeader('Access-Control-Allow-Origin', o); res.setHeader('Vary', 'Origin'); res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type'); res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS'); res.setHeader('Access-Control-Max-Age', '600'); }
}
const originOk = req => !req.headers.origin || CFG.origins.includes(req.headers.origin);
function send(res, code, obj) { const b = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' }); res.end(b); }
function body(req) {
  return new Promise((ok, no) => {
    let n = 0; const parts = [];
    req.on('data', c => { n += c.length; if (n > CFG.maxBody) { no(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { ok(parts.length ? JSON.parse(Buffer.concat(parts).toString('utf8')) : {}); } catch (e) { no(Object.assign(new Error('bad json'), { code: 400 })); } });
    req.on('error', no);
  });
}

/* ---------- document operations (Firestore-like semantics) ---------- */
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
function deepMerge(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = isObj(v) && isObj(out[k]) ? deepMerge(out[k], v) : v;
  return out;
}
function resolveSentinels(data, cur) {      // {"$inc":n} and {"$del":1} come from the client's increment() / deleteField()
  const out = Array.isArray(data) ? [] : {};
  for (const [k, v] of Object.entries(data)) {
    if (isObj(v) && '$del' in v) continue;
    if (isObj(v) && '$inc' in v) { out[k] = (typeof (cur && cur[k]) === 'number' ? cur[k] : 0) + Number(v.$inc); continue; }
    out[k] = isObj(v) ? resolveSentinels(v, cur && isObj(cur[k]) ? cur[k] : {}) : v;
  }
  return out;
}
function applyPatchPaths(cur, patch) {       // updateDoc: keys may be "a.b.c"
  let out = JSON.parse(JSON.stringify(cur));
  for (const [k, v] of Object.entries(patch)) {
    const parts = k.split('.'); let o = out;
    for (let i = 0; i < parts.length - 1; i++) { if (!isObj(o[parts[i]])) o[parts[i]] = {}; o = o[parts[i]]; }
    const last = parts[parts.length - 1];
    if (isObj(v) && '$del' in v) delete o[last];
    else if (isObj(v) && '$inc' in v) o[last] = (typeof o[last] === 'number' ? o[last] : 0) + Number(v.$inc);
    else o[last] = isObj(v) ? resolveSentinels(v, {}) : v;
  }
  return out;
}
const subs = new Set();     // live listeners: { ws, sid, col, id, user }
function notify(col, id, data) {
  for (const s of subs) {
    if (s.col !== col || (s.id && s.id !== id)) continue;
    if (!can(s.user, 'read', col, id)) continue;
    if (col === 'nausReports' && data && !reportOk(s.user, data)) continue;
    try { s.ws.send(JSON.stringify({ t: 'upd', sid: s.sid, id, data: data === null ? null : shape(s.user, col, data) })); } catch (e) {}
  }
}
/* change log: who changed what, kept 8 days. Repeated saves of the same document by the same login within 15 minutes become one line (typing saves often). */
const CHG_KEEP = 8 * 864e5, CHG_MERGE = 15 * 60e3;
const chgFind = db.prepare("SELECT rowid AS rid, ts, detail FROM audit WHERE who=? AND col=? AND id=? AND action='change' ORDER BY ts DESC LIMIT 1");
const chgUpd = db.prepare('UPDATE audit SET ts=?, detail=? WHERE rowid=?');
function trackChange(u, kind, col, id, cur, next) {
  try {
    if (col === 'invoices' || u.role === 'machine') return;      // invoices already have their own audit lines; the home server's own writes aren't a person
    let keys;
    if (kind === 'delete') keys = ['(deleted)'];
    else if (!cur) keys = ['(new)'];
    else { keys = []; const all = new Set([...Object.keys(cur), ...Object.keys(next)]); for (const k of all) if (JSON.stringify(cur[k]) !== JSON.stringify(next[k])) keys.push(k); }
    if (!keys.length) return;
    const who = String(u.email || '').toLowerCase(), now = Date.now(), prev = chgFind.get(who, col, id);
    if (prev && now - prev.ts < CHG_MERGE) {
      let d = {}; try { d = JSON.parse(prev.detail || '{}'); } catch (e) {}
      const set = new Set([...(d.k || []), ...keys]); d = { k: [...set].slice(0, 12), n: (d.n || 1) + 1 };
      chgUpd.run(now, JSON.stringify(d), prev.rid);
    } else {
      db.prepare('INSERT INTO audit (ts,who,ip,action,col,id,detail) VALUES (?,?,?,?,?,?,?)').run(now, who, '', 'change', col, id, JSON.stringify({ k: keys.slice(0, 12), n: 1 }));
    }
  } catch (e) {}
}
const chgPurge = () => { try { db.prepare("DELETE FROM audit WHERE ts<? AND action='change'").run(Date.now() - CHG_KEEP); } catch (e) {} };
chgPurge(); setInterval(chgPurge, 3600e3).unref();
function opWrite(u, ip, op, out) {      // out collects change notices, sent only after the write has committed
  const { kind, col, id } = op;
  if (!COL_OK(col) || !ID_OK.test(String(id || ''))) throw Object.assign(new Error('bad path'), { code: 400 });
  if (!can(u, 'write', col, id)) throw Object.assign(new Error('forbidden'), { code: 403 });
  const row = q.get.get(col, id); const cur = row ? JSON.parse(row.data) : null;
  if (col === 'nausReports' && cur && !reportWriteOk(u, id, cur)) throw Object.assign(new Error('forbidden'), { code: 403 });
  if (op.ifRev !== undefined && (row ? row.rev : 0) !== op.ifRev) throw Object.assign(new Error('changed by someone else, try again'), { code: 409 });   // optimistic concurrency for read-modify-write clients
  let next;
  if (kind === 'delete') { q.del.run(col, id); trackChange(u, 'delete', col, id, cur, null); if (col === 'invoices') audit(u.email, ip, 'delete', col, id); out.push([col, id, null]); return; }
  if (!isObj(op.data)) throw Object.assign(new Error('data must be an object'), { code: 400 });
  if (kind === 'set') next = op.merge && cur ? deepMerge(cur, resolveSentinels(op.data, cur)) : resolveSentinels(op.data, cur || {});
  else if (kind === 'update') { if (!cur) throw Object.assign(new Error('no such document'), { code: 404 }); next = applyPatchPaths(cur, op.data); }
  else throw Object.assign(new Error('bad op'), { code: 400 });
  if (col === 'nausReports' && !reportWriteOk(u, id, next)) throw Object.assign(new Error('forbidden'), { code: 403 });
  const json = JSON.stringify(next);
  if (Buffer.byteLength(json) > CFG.maxDoc) throw Object.assign(new Error('document too large'), { code: 413 });
  q.put.run(col, id, json, Date.now());
  trackChange(u, kind, col, id, cur, next);
  if (col === 'invoices') audit(u.email, ip, kind, col, id);
  out.push([col, id, next]);
}
const cleanName = v => String(v || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, 60);
function setAvatar(email, img) {                      // a small data: image (the browser shrinks it first); '' removes it
  if (!img) { db.prepare('DELETE FROM avatars WHERE email=?').run(email); return; }
  if (typeof img !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(img) || img.length > 150000) throw Object.assign(new Error('Pictures must be a small PNG, JPG or WebP.'), { code: 400 });
  db.prepare('INSERT INTO avatars (email,img) VALUES (?,?) ON CONFLICT(email) DO UPDATE SET img=excluded.img').run(email, img);
}
function cleanAccess(b) {
  const role = ['admin', 'site', 'manager'].includes(b.role) ? b.role : null; if (!role) return { error: 'Role must be admin, manager or site.' };
  const sites = role !== 'admin' ? [...new Set((b.sites || []).map(x => String(x).toUpperCase()))] : [];
  if (role !== 'admin' && (!sites.length || sites.some(x => !SITES.includes(x)))) return { error: 'Pick at least one site.' };
  const perms = role === 'admin' ? adminPerms(b.perms) : cleanPerms(b.perms, 'site');
  return { role, sites, perms, tabs: ALL_TABS.filter(t => perms.tabs[t] !== 'hidden') };
}
const kick = em => { db.prepare('DELETE FROM sessions WHERE email=?').run(em); for (const x of subs) if (x.user && x.user.email === em) { try { x.ws.close(); } catch (e) {} } };
const flush = out => out.forEach(([c, i, d]) => notify(c, i, d));
const batchTx = db.transaction((u, ip, ops, out) => { for (const op of ops) opWrite(u, ip, op, out); });

/* ---------- HTTP ---------- */
const server = http.createServer(async (req, res) => {
  cors(req, res);
  const ip = clientIp(req), url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    if (req.method === 'OPTIONS') { res.writeHead(originOk(req) ? 204 : 403); return res.end(); }
    if (!originOk(req)) return send(res, 403, { error: 'origin not allowed' });
    if (!limit('ip:' + ip, 300, 60e3)) return send(res, 429, { error: 'slow down' });
    if (p === '/health') return send(res, 200, { ok: true });

    if (p === '/auth/login' && req.method === 'POST') {
      const { email, password } = await body(req); const e = String(email || '').trim().toLowerCase();
      const k = ip + '|' + e;
      if (!limit('login:' + ip, +process.env.LOGIN_LIMIT || 20, 15 * 60e3) || lockedOut(k)) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
      const row = e.length < 255 ? q.user.get(e) : null;
      const ok = checkPw(String(password || '').slice(0, 200), row ? row.hash : DUMMY) && row && !row.disabled;   // always runs scrypt, so timing doesn't reveal which emails exist
      if (!ok) { noteFail(k); audit(e, ip, 'login-fail'); await new Promise(r => setTimeout(r, 400)); return send(res, 401, { error: 'Wrong email or password.' }); }
      fails.delete(k);
      const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
      q.sessNew.run(th(token), row.email, now, now, ip); audit(row.email, ip, 'login');
      db.prepare('UPDATE users SET last_login=? WHERE email=?').run(now, row.email);
      return send(res, 200, { token, user: withAvatar(userOf(row)) });
    }
    if (p === '/auth/logout' && req.method === 'POST') { const a = req.headers.authorization || ''; if (a.startsWith('Bearer ')) q.sessDel.run(th(a.slice(7))); return send(res, 200, { ok: true }); }

    if (p === '/ingest/baler' && req.method === 'POST') {                  // the 8:21am Paper Baler Totals email: PDF (base64) or its text; from the email worker (ingest key) or a signed-in editor
      if (!limit('ing:' + ip, 40, 60e3)) return send(res, 429, { error: 'slow down' });
      const key = req.headers['x-ingest-key'], viaKey = !!key && safeEq(key, INGEST_KEY); let who = 'email';
      if (!viaKey) { const iu = identify(req); if (!iu || !can(iu, 'write', 'balerTotals', 'x')) return send(res, 403, { error: 'forbidden' }); who = iu.email || 'upload'; }
      const b = await body(req); let text = typeof b.text === 'string' ? b.text : '';
      if (!text && typeof b.pdf === 'string') { const buf = Buffer.from(b.pdf, 'base64'); if (buf.length < 100 || buf.slice(0, 4).toString() !== '%PDF') return send(res, 400, { error: 'that is not a PDF' }); text = await BALER.pdfText(buf); }
      const r = BALER.parseBaler(text); if (!r) return send(res, 400, { error: 'That does not look like the Paper Baler Totals report.' });
      const out = []; opWrite({ role: 'machine', email: who }, ip, { kind: 'set', col: 'balerTotals', id: r.date, data: { date: r.date, products: r.products, source: viaKey ? 'email' : 'upload', by: who, at: Date.now() } }, out); flush(out);
      return send(res, 200, { ok: true, date: r.date, products: Object.keys(r.products).length });
    }
    const u = identify(req); if (!u) return send(res, 401, { error: 'not signed in' });
    if (p === '/access' && req.method === 'GET') return send(res, 200, { perms: permsOf(u), role: u.role, sites: siteScope(u), signedIn: u.role !== 'anon', hiddenTabs: u.role === 'admin' ? hiddenTabsOf(u.email) : [], menuOrder: u.role === 'anon' || u.role === 'machine' ? [] : menuOrderOf(u.email) });
    if (p === '/auth/people' && req.method === 'GET') {                                // names and emails of the other logins, so a folder can be shared with them
      if (u.role === 'anon' || u.role === 'machine') return send(res, 401, { error: 'not signed in' });
      return send(res, 200, { people: db.prepare('SELECT email,name FROM users WHERE disabled=0 AND email<>? ORDER BY name,email').all(u.email).map(r => ({ email: r.email, name: r.name || '' })) });
    }
    if (p === '/auth/menu/order' && req.method === 'PUT') {                              // any signed-in login: the order of their own menu tabs (follows the account to any device)
      if (u.role === 'anon' || u.role === 'machine') return send(res, 401, { error: 'not signed in' });
      const b = await body(req), list = [...new Set((Array.isArray(b.order) ? b.order : []).filter(t => MENU_KEYS.includes(t)))];
      db.prepare("INSERT INTO menuprefs (email,hidden,ord) VALUES (?,'[]',?) ON CONFLICT(email) DO UPDATE SET ord=excluded.ord").run(u.email, JSON.stringify(list));
      return send(res, 200, { ok: true, menuOrder: list });
    }
    if (p === '/auth/menu' && req.method === 'PUT') {                                   // an admin's own menu: which tabs to hide for themselves (menu only, permissions untouched)
      if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change their menu.' });
      const b = await body(req), list = [...new Set((Array.isArray(b.hidden) ? b.hidden : []).filter(t => ALL_TABS.includes(t) && t !== 'history'))];
      db.prepare('INSERT INTO menuprefs (email,hidden) VALUES (?,?) ON CONFLICT(email) DO UPDATE SET hidden=excluded.hidden').run(u.email, JSON.stringify(list));
      return send(res, 200, { ok: true, hiddenTabs: list });
    }
    if (p === '/auth/me' && req.method === 'GET') return send(res, u.role === 'anon' ? 401 : 200, u.role === 'anon' ? { error: 'not signed in' } : { user: withAvatar(u) });

    /* ---- account management: admins only (and your own name / picture / password for anyone signed in) ---- */
    if (p === '/auth/me' && req.method === 'PATCH') {
      if (u.role === 'anon' || u.role === 'machine') return send(res, 401, { error: 'not signed in' });
      const b = await body(req), row = q.user.get(u.email);
      if (b.name !== undefined) db.prepare('UPDATE users SET name=? WHERE email=?').run(cleanName(b.name), u.email);
      if (b.avatar !== undefined) setAvatar(u.email, b.avatar);
      if (b.newPassword) {
        if (row.can_pw === 0 && u.role !== 'admin') return send(res, 403, { error: 'Your login can\u2019t change its own password. Ask whoever looks after your logins to do it.' });
        if (!checkPw(String(b.password || '').slice(0, 200), row.hash)) { await new Promise(r => setTimeout(r, 400)); return send(res, 403, { error: 'Your current password is wrong.' }); }
        if (String(b.newPassword).length < 10) return send(res, 400, { error: 'New password needs at least 10 characters.' });
        db.prepare('UPDATE users SET hash=? WHERE email=?').run(hashPw(String(b.newPassword)), u.email); audit(u.email, ip, 'password-self');
      }
      return send(res, 200, { user: withAvatar(userOf(q.user.get(u.email))) });
    }
    if (p === '/users' || p.startsWith('/users/')) {
      const isMgr = u.role === 'manager';                      // a manager looks after the site logins for their own sites; never admins, managers or anyone with a site they don't have
      if (u.role !== 'admin' && !isMgr) return send(res, 403, { error: 'Admins and managers only.' });
      if (!limit('adm:' + u.email, 120, 60e3)) return send(res, 429, { error: 'slow down' });
      const rk = { hidden: 0, view: 1, edit: 2 }, myScope = u.sites || [];
      const inScope = r => !isMgr || (r.role === 'site' && (() => { const x = JSON.parse(r.sites || '[]'); return x.length && x.every(c => myScope.includes(c)); })());
      const ceil = mgrCeil(), capPerms = pm => { if (!isMgr) return pm; const o = JSON.parse(JSON.stringify(pm)); ALL_TABS.forEach(t => { const top = ceil.tabs[t] || 'hidden'; if ((rk[o.tabs[t]] || 0) > rk[top]) o.tabs[t] = top; }); if (ceil.revenue === false) o.revenue = false; if (ceil.export === false) o.export = false; return o; };
      const list = () => db.prepare('SELECT * FROM users ORDER BY email').all().filter(inScope).map(r => Object.assign(withAvatar(userOf(r)), { disabled: !!r.disabled, created: r.created, lastLogin: r.last_login || 0 }));
      if (p === '/users' && req.method === 'GET') return send(res, 200, { users: list(), sites: isMgr ? myScope : SITES, tabs: ALL_TABS, anon: isMgr ? null : anonPerms(), ceil });
      if (p === '/users/changes' && req.method === 'GET') {       // admins only: one login's activity over the last week ("-" = people who were not signed in)
        if (u.role !== 'admin') return send(res, 403, { error: 'Admins only.' });
        const w = String(url.searchParams.get('who') || ''), who = w === '-' ? '' : w.toLowerCase();
        const rows = db.prepare("SELECT ts, action, col, id, detail FROM audit WHERE who=? AND ts>? AND action IN ('change','login','login-fail','set','update','delete','password-self','user-add','user-edit','user-remove') ORDER BY ts DESC LIMIT 600").all(who, Date.now() - 7 * 864e5)
          .map(r => ({ ts: r.ts, action: r.action, col: r.col, id: r.id, detail: (() => { try { return JSON.parse(r.detail || 'null'); } catch (e) { return null; } })() }));
        return send(res, 200, { rows });
      }
      if (p === '/users/ceiling' && req.method === 'PUT') {      // what managers may hand out to the site logins they look after (admins only)
        if (isMgr) return send(res, 403, { error: 'Only admins can change what managers may hand out.' });
        const np = cleanPerms((await body(req)).perms, 'site'); db.prepare('INSERT INTO config (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('mgrCeil', JSON.stringify(np)); audit(u.email, ip, 'manager-ceiling', 'config', 'mgrCeil');
        return send(res, 200, { ceil: np });
      }
      if (p === '/users/anon' && req.method === 'PUT') {
        if (isMgr) return send(res, 403, { error: 'Only admins can change what a visitor who is not signed in sees.' });      // what a visitor who is not signed in can see and edit
        const np = cleanPerms((await body(req)).perms, 'anon'); db.prepare('INSERT INTO config (k,v) VALUES (?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run('anon', JSON.stringify(np)); anonCache = np; audit(u.email, ip, 'anon-access', 'config', 'anon');
        return send(res, 200, { anon: np });
      }
      if (p === '/users' && req.method === 'POST') {
        const b = await body(req), e = String(b.email || '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+$/.test(e) || e.length > 200) return send(res, 400, { error: 'Enter a real email address.' });
        if (String(b.password || '').length < 10) return send(res, 400, { error: 'Password needs at least 10 characters.' });
        if (q.user.get(e)) return send(res, 400, { error: 'That email already has an account.' });
        if (isMgr && (b.role && b.role !== 'site')) return send(res, 403, { error: 'Managers can only add site logins.' });
        const f = cleanAccess(isMgr ? { ...b, role: 'site' } : b); if (f.error) return send(res, 400, { error: f.error });
        if (isMgr && f.sites.some(c => !myScope.includes(c))) return send(res, 403, { error: 'You can only give a login sites that you have yourself.' });
        if (isMgr) { f.perms = capPerms(f.perms); f.tabs = ALL_TABS.filter(t => f.perms.tabs[t] !== 'hidden'); }
        db.prepare('INSERT INTO users (email,hash,role,sites,tabs,perms,name,created,can_pw) VALUES (?,?,?,?,?,?,?,?,?)').run(e, hashPw(String(b.password)), f.role, JSON.stringify(f.sites), JSON.stringify(f.tabs), JSON.stringify(f.perms), cleanName(b.name), Date.now(), f.role === 'admin' || b.canPassword !== false ? 1 : 0);
        if (b.avatar) setAvatar(e, b.avatar); audit(u.email, ip, 'user-add', 'users', e);
        return send(res, 200, { users: list() });
      }
      const um = /^\/users\/([^/]+)$/.exec(p); let em; try { em = um && decodeURIComponent(um[1]).toLowerCase(); } catch (e) { em = null; }
      const row = em && q.user.get(em); if (!row || !inScope(row)) return send(res, 404, { error: 'No such account.' });
      if (isMgr && em === u.email) return send(res, 403, { error: 'Use My profile to change your own details.' });
      const admins = () => db.prepare("SELECT COUNT(*) n FROM users WHERE role='admin' AND disabled=0").get().n;
      if (req.method === 'DELETE') {
        if (em === u.email) return send(res, 400, { error: 'You can\u2019t delete the account you are signed in with.' });
        if (row.role === 'admin' && !row.disabled && admins() <= 1) return send(res, 400, { error: 'That is the last admin.' });
        db.prepare('DELETE FROM users WHERE email=?').run(em); kick(em); db.prepare('DELETE FROM avatars WHERE email=?').run(em); db.prepare('DELETE FROM menuprefs WHERE email=?').run(em); audit(u.email, ip, 'user-remove', 'users', em);
        return send(res, 200, { users: list() });
      }
      if (req.method === 'PATCH') {
        const b = await body(req), cur = userOf(row);
        if (isMgr && b.role && b.role !== 'site') return send(res, 403, { error: 'Managers can only look after site logins.' });
        const f = cleanAccess({ role: isMgr ? 'site' : (b.role ?? cur.role), sites: b.sites ?? cur.sites, perms: b.perms ?? cur.perms });
        if (f.error) return send(res, 400, { error: f.error });
        if (isMgr && f.sites.some(c => !myScope.includes(c))) return send(res, 403, { error: 'You can only give a login sites that you have yourself.' });
        if (isMgr) { f.perms = capPerms(f.perms); f.tabs = ALL_TABS.filter(t => f.perms.tabs[t] !== 'hidden'); }
        const disabled = b.disabled === undefined ? !!row.disabled : !!b.disabled;
        if (em === u.email && (f.role !== 'admin' || disabled)) return send(res, 400, { error: 'You can\u2019t remove your own admin access or disable yourself.' });
        if (row.role === 'admin' && !row.disabled && (f.role !== 'admin' || disabled) && admins() <= 1) return send(res, 400, { error: 'That is the last admin.' });
        db.prepare('UPDATE users SET role=?, sites=?, tabs=?, perms=?, disabled=? WHERE email=?').run(f.role, JSON.stringify(f.sites), JSON.stringify(f.tabs), JSON.stringify(f.perms), disabled ? 1 : 0, em);
        if (b.name !== undefined) db.prepare('UPDATE users SET name=? WHERE email=?').run(cleanName(b.name), em);
        if (b.canPassword !== undefined) db.prepare('UPDATE users SET can_pw=? WHERE email=?').run(f.role === 'admin' || b.canPassword ? 1 : 0, em);
        if (b.avatar !== undefined) setAvatar(em, b.avatar);
        if (b.password) { if (String(b.password).length < 10) return send(res, 400, { error: 'Password needs at least 10 characters.' }); db.prepare('UPDATE users SET hash=? WHERE email=?').run(hashPw(String(b.password)), em); }
        if (em !== u.email) kick(em);       // changed access signs that person out (not yourself)
        audit(u.email, ip, 'user-edit', 'users', em);
        return send(res, 200, { users: list() });
      }
      return send(res, 405, { error: 'method not allowed' });
    }

    let m;
    if ((m = /^\/c\/([A-Za-z0-9]+)$/.exec(p)) && req.method === 'GET') {            // whole collection
      const col = m[1]; if (!can(u, 'read', col)) return send(res, 403, { error: 'forbidden' });
      const docs = q.all.all(col).filter(r => can(u, 'read', col, r.id)).map(r => ({ id: r.id, data: shape(u, col, JSON.parse(r.data)) })).filter(d => col !== 'nausReports' || reportOk(u, d.data));
      return send(res, 200, { docs });
    }
    if ((m = /^\/d\/([A-Za-z0-9]+)\/([^/]+)$/.exec(p))) {                             // one document
      const col = m[1]; let id; try { id = decodeURIComponent(m[2]); } catch (e) { return send(res, 400, { error: 'bad id' }); }
      if (!ID_OK.test(id) || !COL_OK(col)) return send(res, 400, { error: 'bad path' });
      if (req.method === 'GET') { if (!can(u, 'read', col, id)) return send(res, 403, { error: 'forbidden' }); const r = q.get.get(col, id), dd = r ? JSON.parse(r.data) : null; if (col === 'nausReports' && !reportOk(u, dd)) return send(res, 403, { error: 'forbidden' }); return send(res, 200, { exists: !!r, rev: r ? r.rev : 0, data: r ? shape(u, col, dd) : null }); }
      if (req.method === 'PUT' || req.method === 'PATCH') { const b = await body(req); const out = []; opWrite(u, ip, { kind: req.method === 'PUT' ? 'set' : 'update', col, id, data: b.data, merge: !!b.merge, ifRev: b.ifRev }, out); flush(out); return send(res, 200, { ok: true }); }
      if (req.method === 'DELETE') { const out = []; opWrite(u, ip, { kind: 'delete', col, id }, out); flush(out); return send(res, 200, { ok: true }); }
    }
    if (p === '/naus/tickets' && req.method === 'GET') {                              // MRF tickets without prices, open like the yard data
      if (!limit('nt:' + ip, 30, 60e3)) return send(res, 429, { error: 'slow down' });
      return send(res, 200, NAUS.mrfTickets(url.searchParams.get('from'), url.searchParams.get('to')));
    }
    if ((p === '/naus/meta' || p === '/naus/query') && !hasTab(u, 'data')) return send(res, 403, { error: 'This account does not have the Data screen.' });
    if (p === '/naus/meta' && req.method === 'GET') return send(res, 200, NAUS.meta(u));
    if (p === '/naus/query' && req.method === 'POST') {
      if (!limit('nq:' + ip, 60, 60e3)) return send(res, 429, { error: 'slow down' });
      return send(res, 200, NAUS.query(u, await body(req)));
    }
    if (p === '/batch' && req.method === 'POST') {
      const b = await body(req); if (!Array.isArray(b.ops) || b.ops.length > 500) return send(res, 400, { error: 'bad batch' });
      const out = []; batchTx(u, ip, b.ops, out); flush(out); return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: 'not found' });
  } catch (e) {
    const code = e.code === 400 || e.code === 403 || e.code === 404 || e.code === 409 || e.code === 413 ? e.code : 500;
    if (code === 500) console.error(new Date().toISOString(), 'error', e);
    return send(res, code, { error: code === 500 ? 'server error' : e.message });
  }
});

/* ---------- WebSocket: live snapshots ---------- */
const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
server.on('upgrade', (req, socket, head) => {
  if (new URL(req.url, 'http://x').pathname !== '/ws' || !originOk(req) || !limit('ws:' + clientIp(req), 60, 60e3)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); return socket.destroy(); }
  wss.handleUpgrade(req, socket, head, ws => { ws.ip = clientIp(req); ws.req = req; wss.emit('connection', ws); });
});
wss.on('connection', ws => {
  let user = identify(ws.req) || { role: 'anon', email: '', sites: [] };     // machine key works here too (loopback only)
  ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; });
  const mine = new Set();
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw.toString()); } catch (e) { return; }
    if (m.t === 'auth') { const u = sessionUser(m.token); if (u) user = u; else { ws.send(JSON.stringify({ t: 'authfail' })); } return; }
    if (m.t === 'sub') {
      const col = String(m.col || ''), id = m.id == null ? null : String(m.id);
      if (!COL_OK(col) || !can(user, 'read', col, id || undefined)) return ws.send(JSON.stringify({ t: 'err', sid: m.sid, code: 'permission-denied', as: user.role + (user.email ? ' ' + user.email : '') }));
      const s = { ws, sid: m.sid, col, id, user }; subs.add(s); mine.add(s);
      let docs; if (id) { const r = q.get.get(col, id); docs = r && (col !== 'nausReports' || reportOk(user, JSON.parse(r.data))) ? [{ id, data: shape(user, col, JSON.parse(r.data)) }] : []; } else docs = q.all.all(col).filter(r => can(user, 'read', col, r.id)).map(r => ({ id: r.id, data: shape(user, col, JSON.parse(r.data)) })).filter(d => col !== 'nausReports' || reportOk(user, d.data));
      return ws.send(JSON.stringify({ t: 'snap', sid: m.sid, docs }));
    }
    if (m.t === 'unsub') { for (const s of mine) if (s.sid === m.sid) { subs.delete(s); mine.delete(s); } }
  });
  ws.on('close', () => { for (const s of mine) subs.delete(s); });
  ws.on('error', () => {});
});
setInterval(() => { for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; try { ws.ping(); } catch (e) {} } }, 30e3).unref();

if (require.main === module) {
  server.listen(CFG.port, CFG.host, () => console.log(`MRF data server on http://${CFG.host}:${CFG.port} (data: ${CFG.dataDir}, origins: ${CFG.origins.join(', ')})`));
  const bye = () => { try { db.close(); } catch (e) {} process.exit(0); };
  process.on('SIGTERM', bye); process.on('SIGINT', bye);
}
module.exports = { INGEST_KEY, folderKey, server, db, hashPw, CFG, MACHINE_KEY, SITES };
