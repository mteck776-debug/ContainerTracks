'use strict';
/* Counts each Sidelift (recycling) truck's bin lifts and unloads (tips) for today from ECHO's GPS trail events
   ("Bin Lift Count" and "Unload"). ECHO gives recycling rounds no job total, so these counts are what the Tracker
   uses to show the run number and predict the next MRF visit.  One doc per day:  cleanaway/bins-YYYY-MM-DD
   { date, trucks: { <name>: { id, round, bins, lastId, unl: [{ t, b, lat, lon }] } } }   t = ms, b = bins lifted so far at that unload */
const local = s => { if (!s) return 0; const t = /([zZ]|[+-]\d\d:?\d\d)$/.test(s) ? Date.parse(s) : Date.parse(s + '+10:00'); return isNaN(t) ? 0 : t; };
function makeBins(db, getHistory, log) {
  let day = '', st = {}, last = {}, sampled = false;
  const dayKey = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  return async function count(trucks) {
    const key = dayKey(), ref = db.collection('cleanaway').doc('bins-' + key);
    if (day !== key) { day = key; st = ((await ref.get()).data() || {}).trucks || {}; last = {}; }
    let changed = false;
    for (const t of trucks) {
      if (!/side/i.test(t.type || '') || !t.seen || Date.now() - t.seen > 20 * 60000) continue;
      if (Date.now() - (last[t.name] || 0) < 100000) continue;                  // each truck's trail about every 2 minutes
      last[t.name] = Date.now();
      let pts; try { pts = await getHistory(t.id, key); } catch (e) { log('Cleanaway bins ' + t.name + ':', String(e.message || e).slice(0, 120)); continue; }
      if (!Array.isArray(pts)) continue;
      const s = st[t.name] || (st[t.name] = { id: t.id, round: '', bins: 0, lastId: 0, unl: [] });
      if (t.round && s.round !== t.round) { s.round = t.round; changed = true; }
      pts.filter(p => p.event === 'Bin Lift Count' || p.event === 'Unload').filter(p => (p.gpsTrailId || 0) > s.lastId).sort((a, b) => local(a.positionDate) - local(b.positionDate)).forEach(p => {
        if (!sampled && p.event === 'Bin Lift Count') { sampled = true; log('Cleanaway: a Bin Lift Count event looks like', JSON.stringify({ e: p.extensibleData, sev: p.eventSeverity }).slice(0, 300)); }
        if (p.event === 'Bin Lift Count') s.bins++;
        else { const tm = local(p.positionDate), u = s.unl[s.unl.length - 1];
          if (u && tm - u.t < 10 * 60000) { u.t = tm; u.b = s.bins; } else s.unl.push({ t: tm, b: s.bins, lat: p.position ? +p.position.lat : null, lon: p.position ? +p.position.lon : null }); }   // several Unload events in one tip count once
        s.lastId = Math.max(s.lastId, p.gpsTrailId || 0); changed = true;
      });
    }
    if (changed) await ref.set({ date: key, trucks: st, at: Date.now() });
  };
}
module.exports = { makeBins };
