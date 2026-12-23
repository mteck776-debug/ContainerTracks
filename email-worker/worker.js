/* Cloudflare Email Worker: takes the 8:21am "Paper Baler Totals" email, finds the PDF and posts it to the Pi.
   The Pi reads the numbers out of it. Needs two secrets (see README.md): INGEST_KEY and, optionally, ALLOWED_FROM. */
import PostalMime from 'postal-mime';

const b64 = buf => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };

export default {
  async email(message, env) {
    const mail = await PostalMime.parse(await new Response(message.raw).arrayBuffer());
    const allowed = (env.ALLOWED_FROM || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const from = ((mail.from && mail.from.address) || message.from || '').toLowerCase();
    if (allowed.length && !allowed.some(a => from.includes(a))) { console.log('ignored, not from an allowed sender:', from); return; }
    const pdfs = (mail.attachments || []).filter(a => /pdf/i.test(a.mimeType || '') || /\.pdf$/i.test(a.filename || ''));
    if (!pdfs.length) { console.log('no PDF attached:', mail.subject); return; }
    for (const a of pdfs) {
      const r = await fetch(env.INGEST_URL, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-key': env.INGEST_KEY }, body: JSON.stringify({ pdf: b64(a.content) }) });
      console.log(a.filename, '->', r.status, await r.text());
      if (!r.ok && r.status >= 500) throw new Error('The Pi said ' + r.status);        // lets Cloudflare show it as a failed delivery
    }
  },
};
