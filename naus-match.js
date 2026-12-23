/* naus-match.js — matches the weighbridge (naus) tickets to the yard's own loads.
   - the naus ticket's net weight is the official weight, so when a load is matched it replaces the yard's own net
     (that feeds the t/bale averages, the planned load sizes and the reports)
   - anything that disagrees (weight, material, company, rego, order no.) or has no partner gets a "!" with the reasons
   Tickets come from the Pi data server (/naus/tickets: MRF only, no prices). */
(function(){
  const NM = window.NM = { tix: [], from: null, to: null, ver: 0, err: null, loadedAt: 0, loading: false, by: new Map(), key: '', extra: [], flags: {}, covered: new Set() };
  const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const rego = s => norm(s).replace(/O/g, '0');
  const TOL_KG = 150;                                   // weights closer than this count as the same

  /* CRCMRF-OCCO111, CRCMRF-OCC0117, occ0081 → "OCC:117" (naus operators type a letter O for a zero) */
  function orderKey(s){
    let x = norm(s).replace(/^CRCMRF/, ''); if (!x) return '';
    const m = x.match(/^(.*?)([O0-9]+)$/); if (!m) return x;
    const n = parseInt(m[2].replace(/O/g, '0'), 10);
    return (m[1] || '') + ':' + (isNaN(n) ? m[2] : n);
  }
  const matOf = p => { p = String(p || ''); return /\bOCC\b|cardboard/i.test(p) ? 'OCC' : /mixed paper|\bMXP\b/i.test(p) ? 'MXP' : /alumin/i.test(p) ? 'ALI' : /hdpe/i.test(p) ? 'HDPE C' : /steel/i.test(p) ? 'STEEL' : null; };
  const words = s => String(s || '').toLowerCase().replace(/pty|ltd|limited|group|the|and|recycling|transport|services?|[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2);
  const sameCo = (a, b) => { const x = words(a), y = words(b); if (!x.length || !y.length) return true; return x.some(w => y.some(v => v.startsWith(w) || w.startsWith(v))); };
  const dayDiff = (a, b) => Math.abs(Math.round((new Date(a + 'T12:00:00') - new Date(b + 'T12:00:00')) / 864e5));
  const t2kg = v => v == null || v === '' || isNaN(Number(v)) ? null : Math.round(Number(v) * 1000);

  function tickets(){
    return NM.tix;
  }
  async function load(){
    if (!window.PI || !PI.on || !PI.api || NM.loading || typeof S === 'undefined') return;
    const days = [...(S.history || []).map(h => ymd(h.date)), ...(S.loads || []).filter(l => l.weighOut != null || l.lotId).map(l => l.date)].filter(d => /^\d{4}-/.test(d)).sort();
    if (!days.length) return;
    const from = addDays(days[0], -2), to = addDays(ymd(), 1);
    NM.loading = true;
    try {
      const r = await PI.api('GET', `/naus/tickets?from=${from}&to=${to}`);
      const ix = Object.fromEntries(r.keys.map((k, i) => [k, i]));
      NM.tix = r.rows.map(a => { const o = {}; for (const k in ix) o[k] = a[ix[k]]; return o; })
        .filter(t => /out/i.test(t.Direction || '')).map(t => ({
          no: t.TicketNumber, id: t.TransactionLogID, day: t._day, at: t.DateIn, client: t.ClientName || '', carrier: t.CarrierName || '', order: t.ClientOrderNumber || '', ok: orderKey(t.ClientOrderNumber),
          rego: t.LicensePlate || '', product: t.ProductName || '', cat: t.ProductCategory || '', mat: matOf(t.ProductName),
          gross: t2kg(t.GrossWeight), tare: t2kg(t.TareWeight), net: t2kg(t.NetWeight), notes: t.Notes || '' }));
      NM.from = from; NM.to = to; NM.err = null; NM.loadedAt = Date.now(); NM.ver++;
      try { match(); if (typeof autoBales === 'function') autoBales(); } catch (e) { console.error(e); }
      if (typeof render === 'function') { try { render(); } catch (e) {} }
    } catch (e) { NM.err = e.message || String(e); }
    NM.loading = false;
  }

  /* local rows to match: finished containers and MRF truck loads */
  function locals(){
    const out = [];
    (S.history || []).forEach(h => out.push({ id: h.id, kind: 'container', day: ymd(h.date), mat: h.material, company: h.company || '', rego: h.rego || '', order: h.orderNo || '', bales: h.bales,
      net: (() => { const t = h.weighIn != null ? h.weighIn - (h.inTare || 0) : (h.truckTare ?? null); return h.actualOut != null && t != null ? h.actualOut - t - h.outTare : null; })(), gross: h.actualOut ?? null }));
    (S.loads || []).forEach(l => { if (l.weighOut == null && !l.lotId) return;
      out.push({ id: l.id, kind: l.lotId ? 'crs' : 'truck', day: l.date, mat: l.material, company: l.company || '', rego: l.rego || '', order: '', bales: l.bales ?? null, net: l.tare != null && l.weighOut != null ? l.weighOut - l.tare : null, gross: l.weighOut ?? null }); });
    return out;
  }

  function match(){
    const key = [NM.ver, (S.history || []).length, (S.loads || []).length].join('|');
    if (key === NM.key) return; NM.key = key;
    const res = new Map(), used = new Set(), rows = locals();
    const byOrder = new Map(); NM.tix.forEach((t, i) => { if (t.ok) (byOrder.get(t.ok) || byOrder.set(t.ok, []).get(t.ok)).push(i); });
    const nausDays = new Set(NM.tix.map(t => t.day));
    const take = (r, i, how) => { used.add(i); res.set(r.id, { t: NM.tix[i], how }); };
    /* 1) order number */
    rows.forEach(r => { const k = orderKey(r.order); if (!k) return;
      const c = (byOrder.get(k) || []).filter(i => !used.has(i)); if (!c.length) return;
      c.sort((a, b) => dayDiff(NM.tix[a].day, r.day) - dayDiff(NM.tix[b].day, r.day)); if (dayDiff(NM.tix[c[0]].day, r.day) <= 45) take(r, c[0], 'order'); });
    /* 2) same rego, same material (when both known) within a day, closest weight */
    rows.forEach(r => { if (res.has(r.id) || !r.rego) return;
      const c = []; NM.tix.forEach((t, i) => { if (used.has(i) || rego(t.rego) !== rego(r.rego) || dayDiff(t.day, r.day) > 1 || (r.kind !== 'crs' && t.mat && r.mat && t.mat !== r.mat)) return; c.push(i); });
      c.sort((a, b) => Math.abs((NM.tix[a].net ?? 0) - (r.net ?? 0)) - Math.abs((NM.tix[b].net ?? 0) - (r.net ?? 0)) || dayDiff(NM.tix[a].day, r.day) - dayDiff(NM.tix[b].day, r.day));
      if (c.length) take(r, c[0], 'rego'); });
    /* 3) discrepancies */
    NM.flags = {}; NM.net = new Map(); const today = ymd();
    rows.forEach(r => { const m = res.get(r.id), f = [];
      if (m){
        const t = m.t;
        if (r.net != null && t.net != null && Math.abs(r.net - t.net) > TOL_KG) f.push(`Net weight: yard ${r.net.toLocaleString('en-AU')} kg, naus ${t.net.toLocaleString('en-AU')} kg (${(r.net - t.net) > 0 ? '+' : ''}${(r.net - t.net).toLocaleString('en-AU')} kg)`);
        if (r.net == null && t.net != null) f.push('Yard has no net weight yet, naus has ' + t.net.toLocaleString('en-AU') + ' kg');
        if (r.kind !== 'crs' && r.mat && t.mat && r.mat !== t.mat) f.push(`Material: yard ${r.mat}, naus ${t.mat}`);
        if (r.company && t.client && !sameCo(r.company, t.client) && !sameCo(r.company, t.carrier)) f.push(`Company: yard “${r.company}”, naus “${t.client}”`);
        if (r.rego && t.rego && rego(r.rego) !== rego(t.rego)) f.push(`Rego: yard ${r.rego}, naus ${t.rego}`);
        if (m.how === 'rego' && r.order) f.push(`Order no. ${r.order} not on the naus ticket (${t.order || 'none'})`);
        if (m.how === 'order' && r.rego && t.rego && rego(r.rego) !== rego(t.rego)) {/* already listed above */}
        if (m.how === 'order' && dayDiff(t.day, r.day) > 1) f.push(`Date: yard ${r.day}, naus ${t.day}`);
        if (t.net != null) NM.net.set(r.id, t.net);
      } else if (r.kind !== 'crs' && r.day <= addDays(today, -2) && r.net != null && nausDays.has(r.day)) f.push('No naus ticket found for this load');
      if (f.length) NM.flags[r.id] = f;
      if (m) NM.flags['@' + r.id] = m;
    });
    /* naus bale tickets with no yard load (only for days the yard has been keeping loads) */
    const first = rows.map(r => r.day).sort()[0] || '9999';
    NM.extra = NM.tix.map((t, i) => [t, i]).filter(([t, i]) => !used.has(i) && t.mat && t.day >= first && /outgoing/i.test(t.cat)).map(([t]) => t);
  }
  NM.ensure = match;
  NM.tmatch = id => { if (!NM.tix.length) return null; match(); return NM.flags['@' + id] || null; };
  NM.flagsOf = id => { if (!NM.tix.length) return null; match(); return NM.flags[id] || null; };
  NM.netOf = id => { if (!NM.tix.length) return null; match(); return NM.net.get(id) ?? null; };   // kg, the weighbridge's own figure
  NM.load = load; NM.orderKey = orderKey;

  const start = () => { if (typeof S !== 'undefined' && window.PI && PI.on && ((S.history || []).length || (S.loads || []).length)) load(); };
  setInterval(() => { if (!NM.loadedAt || Date.now() - NM.loadedAt > 5 * 60e3) start(); }, 5000);
})();
