'use strict';
/* Each visit also stores dn/tt = round jobs done / total on arrival (used by the Tracker to predict runs left).
   Counts each truck's visits to the Recovery Way spot (set on the Tracker tab, stored in Firestore cleanaway/settings).
   in = first fix inside the circle; out = two fixes in a row outside. One Firestore doc per day:  cleanaway/<prefix>YYYY-MM-DD  */
function makeCounter(db, prefix, field) {
  field = field || 'yard';      // settings field holding the spot: 'yard' = Recovery Way, 'ptsYard' = Portsmith Weighbridge (PTS)
  const settingsDoc = db.collection('cleanaway').doc('settings');
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const metres = (a, b, c, d) => { const R = 6371000, r = x => x * Math.PI / 180, dl = r(c - a), dg = r(d - b);
    const h = Math.sin(dl / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(dg / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(h)); };
  let vDay = '', vList = null, outCount = {};
  return async function count(trucks) {
    const set = (await settingsDoc.get()).data(), y = set && set[field];
    if (!y || y.lat == null) return;
    const key = dayKey(), ref = db.collection('cleanaway').doc(prefix + key);
    if (vDay !== key) { vDay = key; vList = ((await ref.get()).data() || {}).visits || []; outCount = {}; }
    let changed = false; const now = Date.now();
    trucks.forEach(t => {
      if (!t.seen || now - t.seen > 15 * 60000) return;                      // no recent signal: leave things as they are
      const inside = metres(t.lat, t.lon, y.lat, y.lon) <= (y.r || 200), open = vList.find(v => v.n === t.name && !v.out);
      if (inside) { outCount[t.name] = 0; if (!open) { vList.push({ n: t.name, in: now, out: 0, ty: t.type || '', d: t.driver || '', dn: t.done == null ? null : t.done, tt: t.total == null ? null : t.total }); changed = true; } }
      else if (open) { outCount[t.name] = (outCount[t.name] || 0) + 1; if (outCount[t.name] >= 2) { open.out = now; changed = true; } }
    });
    trucks.forEach(t => { const o = vList.find(v => v.n === t.name && !v.out); if (o && t.driver && o.d !== t.driver) { o.d = t.driver; changed = true; } });   // driver can be filled in after arrival
    if (changed) await ref.set({ date: key, visits: vList, at: now });
  };
}
module.exports = { makeCounter };
