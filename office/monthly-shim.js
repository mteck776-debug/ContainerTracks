/* monthly-shim.js - gives the Monthly report page maker the small "db" and "downloads" it expects (it was first built as a
   Claude artifact), but backed by the MRF Life data server through bridge.js. Months are shared by everyone with the Office tab. */
(function(){
  const MAP = { months: 'officeMonthly', photos: 'officePhotos' };
  const ro = () => !(window.OFFICE && OFFICE.canWrite());
  const db = {
    doc(path){ const [c, id] = path.split('/'), col = MAP[c];
      return {
        async set(data){ if (ro()) throw new Error('view only'); await OFFICE.ready; await OFFICE.set(col, id, data); },
        async get(){ await OFFICE.ready; const d = await OFFICE.get(col, id); return { exists: d != null, id, data: () => d }; },
      }; },
    collection(name){ const col = MAP[name];
      return { onSnapshot(cb, err){
        let stop = false, first = true;
        const pull = async () => {
          try { const docs = await OFFICE.list(col); first = false; cb({ metadata: { fromCache: false }, docs: docs.map(d => ({ id: d.id, data: () => d.data, metadata: { hasPendingWrites: false } })) }); }
          catch (e) { if (first && err){ first = false; err(e); } }
        };
        OFFICE.ready.then(pull);
        const t = setInterval(() => { if (!stop && !document.hidden) pull(); }, 20000);
        return () => { stop = true; clearInterval(t); };
      } }; },
  };
  const downloads = { async save({ filename, data }){
    const blob = data instanceof Blob ? data : new Blob([data]); const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } };
  window.claude = { use: async name => name === 'db' ? db : name === 'downloads' ? downloads : null };
})();
