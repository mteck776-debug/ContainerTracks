'use strict';
/* Read-only query service over the naus archive (naus.db, written by naus_archive.py).
   - meta(user)            what fields exist, which sites/dates this account may use
   - query(user, spec)     report builder: filters + group by + measures, or a plain ticket list (all values are bound parameters,
                           field names must be real columns of the tickets table, so nothing from the browser is ever pasted into SQL)
   - mrfTickets(from, to)  MRF tickets without prices, for matching against the yard's loads (no login needed, like the yard data)  */
const fs = require('fs'), os = require('os'), path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.NAUS_DB || path.join(os.homedir(), 'naus-reports', 'naus.db');
const SITES = ['BB', 'CA', 'GV', 'MRF', 'SF'];
const MAX_DETAIL = 20000, MAX_GROUPS = 10000;
let conn = null, catalog = null, metaCache = null;

function open() {
  if (conn) return conn;
  if (!fs.existsSync(DB_PATH)) throw Object.assign(new Error('The naus archive is not on this Pi yet (' + DB_PATH + ').'), { code: 404 });
  conn = new Database(DB_PATH, { fileMustExist: true });
  conn.pragma('busy_timeout = 8000'); conn.pragma('query_only = ON');
  return conn;
}
function columns() {
  if (catalog) return catalog;
  const db = open(), rows = db.prepare('PRAGMA table_info(tickets)').all(), skip = /(ID|Number|Plate|Account|Code|Partition|Paging|Order|Phone|Barcode|TCN|Date|Time)/i;
  catalog = new Map(rows.map(r => {
    const t = String(r.type || '').toUpperCase(), internal = r.name.startsWith('_');
    let num = false, cast = false;
    if (!internal && !/ID$/.test(r.name)) {
      if (t.includes('REAL') || t.includes('FLOA') || t.includes('DOUB')) num = true;
      else if (t.includes('INT')) num = !skip.test(r.name);
      else if (!skip.test(r.name)) {            // the archive stores most numbers as text: treat a field as a number when its values all look like numbers
        const v = db.prepare(`SELECT "${r.name.replace(/"/g, '""')}" v FROM tickets WHERE "${r.name.replace(/"/g, '""')}" IS NOT NULL AND "${r.name.replace(/"/g, '""')}" <> '' LIMIT 300`).raw().all().map(x => String(x[0]));
        if (v.length >= 3 && v.filter(x => /^-?\d+(\.\d+)?$/.test(x.trim())).length / v.length >= 0.97) { num = true; cast = true; }
      }
    }
    return [r.name, { name: r.name, numeric: num, cast }];
  }));
  return catalog;
}
const numExpr = c => (c.cast ? `CAST(${qid(c.name)} AS REAL)` : qid(c.name));

/* time groupings the builder can use (all from _day, the ticket's date) */
const DIMS = {
  all: "'All'", blank: "''",
  site: '_site', day: '_day',
  week: "date(_day, '-' || ((CAST(strftime('%w', _day) AS INTEGER) + 6) % 7) || ' days')",
  month: 'substr(_day, 1, 7)', year: 'substr(_day, 1, 4)',
  fy: "CASE WHEN CAST(substr(_day, 6, 2) AS INTEGER) >= 7 THEN substr(_day, 1, 4) || '/' || (CAST(substr(_day, 1, 4) AS INTEGER) + 1) ELSE (CAST(substr(_day, 1, 4) AS INTEGER) - 1) || '/' || substr(_day, 1, 4) END",
  hour: 'substr(_date_in, 12, 2)', time: 'substr(_date_in, 12, 5)',
  weekday: "CASE strftime('%w', _day) WHEN '1' THEN '1 Mon' WHEN '2' THEN '2 Tue' WHEN '3' THEN '3 Wed' WHEN '4' THEN '4 Thu' WHEN '5' THEN '5 Fri' WHEN '6' THEN '6 Sat' ELSE '7 Sun' END",
};
const qid = n => '"' + String(n).replace(/"/g, '""') + '"';
const bad = m => Object.assign(new Error(m), { code: 400 });

function allowedSites(u) {
  if (u.role === 'admin' || u.role === 'machine') return SITES;
  if (u.role === 'site' || u.role === 'manager') return SITES.filter(s => (u.sites || []).includes(s));
  return [];
}
function dimExpr(key) {
  if (DIMS[key]) return DIMS[key];
  const c = columns().get(key); if (!c) throw bad('unknown field: ' + key);
  return qid(c.name);
}

function meta(u) {
  const sites = allowedSites(u); if (!sites.length) throw Object.assign(new Error('forbidden'), { code: 403 });
  if (!metaCache || Date.now() - metaCache.at > 5 * 60e3) {
    const rows = open().prepare('SELECT _site s, MIN(_day) a, MAX(_day) b, COUNT(*) n FROM tickets WHERE _gone = 0 GROUP BY _site').all();
    metaCache = { at: Date.now(), by: Object.fromEntries(rows.map(r => [r.s, { from: r.a, to: r.b, tickets: r.n }])) };
  }
  return {
    sites: sites.map(s => ({ site: s, ...(metaCache.by[s] || { from: null, to: null, tickets: 0 }) })),
    fields: [...columns().values()].filter(c => !c.name.startsWith('_')).map(c => ({ name: c.name, numeric: c.numeric })),
    dims: Object.keys(DIMS),
  };
}

function where(u, spec, p) {
  const sites = allowedSites(u); if (!sites.length) throw Object.assign(new Error('forbidden'), { code: 403 });
  const want = Array.isArray(spec.sites) && spec.sites.length ? spec.sites.filter(s => sites.includes(s)) : sites;
  if (!want.length) throw Object.assign(new Error('forbidden'), { code: 403 });
  const w = [`_site IN (${want.map(() => '?').join(',')})`]; p.push(...want);
  if (!spec.includeGone) w.push('_gone = 0');
  if (spec.from && /^\d{4}-\d{2}-\d{2}$/.test(spec.from)) { w.push('_day >= ?'); p.push(spec.from); }
  if (spec.to && /^\d{4}-\d{2}-\d{2}$/.test(spec.to)) { w.push('_day <= ?'); p.push(spec.to); }
  for (const f of (spec.filters || []).slice(0, 30)) {
    const c = columns().get(f.col), num = c && c.numeric, e = num ? numExpr(c) : dimExpr(f.col), v = f.val;
    const val = x => num ? (Number.isFinite(Number(x)) ? Number(x) : (() => { throw bad('not a number: ' + x); })()) : String(x);
    switch (f.op) {
      case 'eq': w.push(`${e} = ?`); p.push(val(v)); break;
      case 'ne': w.push(`(${e} IS NULL OR ${e} <> ?)`); p.push(val(v)); break;
      case 'gt': w.push(`${e} > ?`); p.push(val(v)); break;
      case 'ge': w.push(`${e} >= ?`); p.push(val(v)); break;
      case 'lt': w.push(`${e} < ?`); p.push(val(v)); break;
      case 'le': w.push(`${e} <= ?`); p.push(val(v)); break;
      case 'in': { const L = String(v).split(',').map(s => s.trim()).filter(Boolean).slice(0, 200); if (!L.length) break; w.push(`${e} IN (${L.map(() => '?').join(',')})`); p.push(...L.map(val)); break; }
      case 'nin': { const L = String(v).split(',').map(s => s.trim()).filter(Boolean).slice(0, 200); if (!L.length) break; w.push(`(${e} IS NULL OR ${e} NOT IN (${L.map(() => '?').join(',')}))`); p.push(...L.map(val)); break; }
      case 'contains': w.push(`${e} LIKE ? ESCAPE '\\'`); p.push('%' + String(v).replace(/[\\%_]/g, '\\$&') + '%'); break;
      case 'starts': w.push(`${e} LIKE ? ESCAPE '\\'`); p.push(String(v).replace(/[\\%_]/g, '\\$&') + '%'); break;
      case 'empty': w.push(`(${e} IS NULL OR ${e} = '')`); break;
      case 'notempty': w.push(`(${e} IS NOT NULL AND ${e} <> '')`); break;
      default: throw bad('unknown filter: ' + f.op);
    }
  }
  return w.join(' AND ');
}

function query(u, spec) {
  spec = spec || {}; const t0 = Date.now(), p = [];
  const W = where(u, spec, p), db = open();
  const limit = Math.max(1, Math.min(+spec.limit || 5000, spec.groupBy && spec.groupBy.length ? MAX_GROUPS : MAX_DETAIL)), offset = Math.max(0, +spec.offset || 0);
  const groupBy = (spec.groupBy || []).slice(0, 4);
  if (!groupBy.length) {                                        // plain ticket list
    const cols = (spec.cols && spec.cols.length ? spec.cols : ['TicketNumber', 'DateIn', 'ClientName', 'ProductName', 'NettWeightTonnes', 'TotalExTax']).slice(0, 60);
    const sel = cols.map(c => { const e = dimExpr(c); return DIMS[c] ? `${e} AS ${qid(c)}` : qid(c); }), keys = ['_site', ...cols];
    const ob = (spec.orderBy || []).filter(o => keys.includes(o.key)).map(o => `${qid(o.key)} ${o.dir === 'asc' ? 'ASC' : 'DESC'}`);
    const order = ob.length ? ob.join(', ') : '_date_in DESC';
    const total = db.prepare(`SELECT COUNT(*) n FROM tickets WHERE ${W}`).get(...p).n;
    const rows = db.prepare(`SELECT _site, ${sel.join(', ')} FROM tickets WHERE ${W} ORDER BY ${order} LIMIT ? OFFSET ?`).raw().all(...p, limit, offset);
    return { keys, rows, total, truncated: total > offset + rows.length, ms: Date.now() - t0 };
  }
  const ex = groupBy.map(dimExpr), keys = groupBy.map(String), ms = [];
  (spec.measures && spec.measures.length ? spec.measures : [{ fn: 'count' }]).slice(0, 12).forEach((m, i) => {
    const fn = String(m.fn), a = 'm' + i;
    if (fn === 'count') ms.push({ sql: m.col ? `COUNT(${dimExpr(m.col)})` : 'COUNT(*)', a, key: (m.col ? 'count ' + m.col : 'tickets') });
    else if (fn === 'countd') { if (!m.col) throw bad('pick a field'); ms.push({ sql: `COUNT(DISTINCT ${dimExpr(m.col)})`, a, key: 'distinct ' + m.col }); }
    else if (['sum', 'avg', 'min', 'max'].includes(fn)) { const c = columns().get(m.col); if (!c || !c.numeric) throw bad('not a number field: ' + m.col); ms.push({ sql: `${fn.toUpperCase()}(${numExpr(c)})`, a, key: fn + ' ' + m.col }); }
    else if (fn === 'wavg') { const c = columns().get(m.col), d = columns().get(m.by); if (!c || !c.numeric || !d || !d.numeric) throw bad('weighted average needs two number fields'); ms.push({ sql: `SUM(${numExpr(c)}) * 1.0 / NULLIF(SUM(${numExpr(d)}), 0)`, a, key: m.col + ' per ' + m.by }); }
    else throw bad('unknown measure: ' + fn);
  });
  const outKeys = [...keys, ...ms.map(m => m.key)];
  const ob = (spec.orderBy || []).map(o => { const i = outKeys.indexOf(o.key); return i < 0 ? null : `${i + 1} ${o.dir === 'asc' ? 'ASC' : 'DESC'}`; }).filter(Boolean);
  const order = ob.length ? ob.join(', ') : (keys.every(k => ['day', 'week', 'month', 'year', 'fy', 'hour', 'weekday'].includes(k)) ? ex.map((_, i) => `${i + 1} ASC`).join(', ') : `${groupBy.length + 1} DESC`);
  const sql = `SELECT ${ex.map((e, i) => `${e} AS g${i}`).join(', ')}, ${ms.map(m => `${m.sql} AS ${m.a}`).join(', ')} FROM tickets WHERE ${W} GROUP BY ${ex.map((_, i) => `g${i}`).join(', ')} ORDER BY ${order} LIMIT ? OFFSET ?`;
  const rows = db.prepare(sql).raw().all(...p, limit + 1, offset);
  const truncated = rows.length > limit; if (truncated) rows.pop();
  const tot = db.prepare(`SELECT ${ms.map(m => m.sql).join(', ')} FROM tickets WHERE ${W}`).raw().get(...p);
  return { keys: outKeys, rows, totals: tot, truncated, ms: Date.now() - t0 };
}

/* MRF tickets with only the fields needed to match the yard's own records (no prices, no customer accounts) */
const MRF_FIELDS = ['TransactionLogID', 'TicketNumber', 'DateIn', '_day', 'Direction', 'ClientName', 'CarrierName', 'ClientOrderNumber', 'LicensePlate', 'ProductName', 'ProductCategory',
  'GrossWeight', 'TareWeight', 'NetWeight', 'NettWeightTonnes', 'StockUnitSymbol', 'Quantity', 'Notes', 'DriverName'];
function mrfTickets(from, to) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(to || '')) throw bad('from and to must be dates (YYYY-MM-DD)');
  const cols = columns(), sel = MRF_FIELDS.filter(c => cols.has(c));
  const rows = open().prepare(`SELECT ${sel.map(qid).join(', ')} FROM tickets WHERE _site = 'MRF' AND _gone = 0 AND _day >= ? AND _day <= ? ORDER BY _date_in LIMIT ${MAX_DETAIL}`).raw().all(from, to);
  return { keys: sel, rows };
}
module.exports = { meta, query, mrfTickets, DB_PATH };
