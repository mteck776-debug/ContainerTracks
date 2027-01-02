/* bridge.js - lets the Office tools (capex.html, monthly.html) save on the MRF Life data server instead of in the browser.
   The tool pages run in frames inside the Office tab; every request goes up to the parent page (office.js), which sends it
   with the signed-in login. Big things (screenshots, the template) are cut into pieces of about 500 KB, because the server keeps one
   document per piece (1 MB limit). */
(function(){
  const pend = new Map(); let n = 0;
  const OFFICE = window.OFFICE = { ctx: { level: 'edit', email: '', name: '', ok: false }, ready: null };
  let resolveReady; OFFICE.ready = new Promise(r => resolveReady = r);
  const listeners = [];
  OFFICE.onCtx = f => { listeners.push(f); if (OFFICE.ctx.ok) f(OFFICE.ctx); };
  addEventListener('message', e => {
    if (e.origin !== location.origin || e.source !== parent) return;
    const m = e.data || {};
    if (m.type === 'office-ctx'){ OFFICE.ctx = Object.assign({ ok: true }, m.ctx); resolveReady(OFFICE.ctx); listeners.forEach(f => { try { f(OFFICE.ctx); } catch (x) {} }); }
    if (m.type === 'office-rpc-res'){ const p = pend.get(m.id); if (!p) return; pend.delete(m.id); m.ok ? p.res(m.data) : p.rej(Object.assign(new Error(m.error || 'The server did not accept that'), { status: m.status })); }
  });
  const api = OFFICE.api = (method, path, body) => new Promise((res, rej) => {
    if (parent === window) return rej(new Error('Open this from the Office tab in MRF Life to save.'));
    const id = ++n; pend.set(id, { res, rej }); parent.postMessage({ type: 'office-rpc', id, method, path, body }, location.origin);
    setTimeout(() => { if (pend.delete(id)) rej(new Error('The data server did not answer. Check the connection.')); }, 90000);
  });
  OFFICE.canWrite = () => OFFICE.ctx.level === 'edit';
  const enc = encodeURIComponent;
  OFFICE.get = async (col, id) => { try { return (await api('GET', `/d/${col}/${enc(id)}`)).data; } catch (e) { if (e.status === 404) return null; throw e; } };
  OFFICE.list = async col => (await api('GET', `/c/${col}`)).docs || [];
  OFFICE.set = (col, id, data) => api('POST', '/batch', { ops: [{ kind: 'set', col, id, data }] });
  OFFICE.del = (col, id) => api('POST', '/batch', { ops: [{ kind: 'delete', col, id }] });
  /* ---- big text/binary values stored as pieces in officeFiles ---- */
  const PIECE = 500000;
  OFFICE.b64 = u8 => { let s = '', i = 0; for (; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); };
  OFFICE.unb64 = t => { const s = atob(t), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  OFFICE.sha = async u8 => [...new Uint8Array(await crypto.subtle.digest('SHA-256', u8))].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  OFFICE.blobPut = async (id, text, extra) => {
    const n = Math.max(1, Math.ceil(text.length / PIECE));
    for (let i = 0; i < n; i += 2){
      const ops = []; for (let j = i; j < Math.min(n, i + 2); j++) ops.push({ kind: 'set', col: 'officeFiles', id: id + '~' + j, data: { d: text.slice(j * PIECE, (j + 1) * PIECE) } });
      await api('POST', '/batch', { ops });
    }
    await OFFICE.set('officeFiles', id, Object.assign({ n, len: text.length, at: Date.now() }, extra || {}));
  };
  OFFICE.blobGet = async id => {
    const man = await OFFICE.get('officeFiles', id); if (!man) return null;
    const parts = new Array(man.n);
    for (let i = 0; i < man.n; i += 3) await Promise.all([0, 1, 2].filter(k => i + k < man.n).map(async k => { const d = await OFFICE.get('officeFiles', id + '~' + (i + k)); parts[i + k] = d ? d.d : ''; }));
    return { text: parts.join(''), meta: man };
  };
  OFFICE.blobDel = async id => {
    const man = await OFFICE.get('officeFiles', id).catch(() => null); if (!man) return;
    const ops = [{ kind: 'delete', col: 'officeFiles', id }]; for (let i = 0; i < man.n; i++) ops.push({ kind: 'delete', col: 'officeFiles', id: id + '~' + i });
    await api('POST', '/batch', { ops });
  };
  addEventListener('load', () => { try { parent.postMessage({ type: 'office-ready' }, location.origin); } catch (e) {} });
  try { parent.postMessage({ type: 'office-ready' }, location.origin); } catch (e) {}
})();
