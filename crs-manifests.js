/* =========================================================
   CRS Various → Manifests
   Upload Containers for Change freight manifests (PDF). Each line (Asset ID, material,
   qty, weight) is matched against the bags / IBCs recorded in CRS Various, showing which
   truck load it came in on and what is still missing. Manifests are kept, so bags that
   arrive on later trucks match as they are recorded.

   Data: one Firestore settings doc per manifest, id "crsman-<manifest id>":
     { id, date, from, location, provider, reg, gross, units, file, addedAt,
       lines: [{ a: asset id, m: material as printed, q: qty, w: weight kg }] }
   Scanned PDFs (no text layer) are read with OCR (Tesseract.js, loaded the first time).
   `units` is the "Total Number of Shipper Units" printed on the form, used to flag lines the reader missed.
   ========================================================= */
const PDFJS_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.min.js';
const PDFJS_WORKER = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/legacy/build/pdf.worker.min.js';
let CRS_MAN = false;                 // showing the manifests page
let MAN_OPEN = {};                   // manifest id -> expanded
let MAN_FILTER = 'all';              // 'all' (default) | 'open' (not all found)
let MAN_Q = '';

const crsManifests = () => S.crsManifests || (S.crsManifests = []);

(function manStyles(){
  const st = document.createElement('style');
  st.textContent = `
  .man-drop{border:2px dashed var(--line,#cbd5e1);border-radius:12px;padding:22px;text-align:center;background:#f8fafc}
  .man-drop.over{border-color:var(--accent,#2563eb);background:#eff6ff}
  .man-card{border:1px solid var(--line,#e2e8f0);border-radius:10px;margin:8px 0;background:#fff}
  .man-head{display:flex;gap:12px;align-items:center;flex-wrap:wrap;padding:10px 12px;cursor:pointer}
  .man-head .grow{flex:1}
  .man-bar{height:8px;border-radius:99px;background:#e2e8f0;overflow:hidden;width:140px;display:inline-block;vertical-align:middle}
  .man-bar b{display:block;height:100%;background:#16a34a}
  .man-body{padding:0 12px 12px}
  .man-body td.ok{color:#15803d;font-weight:700}
  .man-body td.miss{color:#b45309;font-weight:700}
  .man-body tr.miss td{background:#fffbeb}
  .man-pill{font-size:12px;border-radius:99px;padding:2px 9px;background:#e2e8f0;font-weight:700}
  .man-pill.ok{background:#dcfce7;color:#166534}
  .man-pill.part{background:#fef3c7;color:#92400e}
  .man-pill.none{background:#fee2e2;color:#991b1b}
  .man-id{font-family:ui-monospace,Consolas,monospace;font-size:12px;color:#64748b}
  .man-edit input{font:inherit;padding:4px 6px;border:1px solid var(--line,#cbd5e1);border-radius:6px;width:100%;box-sizing:border-box}
  .man-fields{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:8px;margin-bottom:10px}
  .man-f{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#64748b}
  .man-f input{color:#0f172a;font-size:14px}
  .man-tickets{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px;margin-bottom:10px}
  .man-tk label{display:block;font-size:12px;color:#64748b;margin-bottom:3px}
  .man-tk-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
  .man-tk-row input{width:120px;font:inherit;padding:5px 8px;border:1px solid var(--line,#cbd5e1);border-radius:6px}
  .man-miss{display:inline-block;margin-top:3px;background:#fef3c7;color:#92400e;border-radius:6px;padding:1px 8px;font-size:12px;font-weight:700}
  .man-conf{background:#dbeafe;color:#1e40af}
  .man-card tr.pend td{background:#eff6ff}
  .man-card td.pend{color:#1e40af;font-weight:700}
  .crs-potwrap{display:grid;grid-template-columns:minmax(0,820px) minmax(360px,1fr);gap:14px;align-items:start;justify-content:center}
  @media(max-width:1250px){.crs-potwrap{grid-template-columns:1fr}}
  .man-pc{border:1px solid var(--line,#e2e8f0);border-radius:10px;padding:10px;margin:8px 0;background:#fff}
  .man-pc tr.here td{background:#bbf7d0}.man-pc tr.here td:first-child{box-shadow:inset 5px 0 0 #16a34a}.man-pc tr.oth td{background:#dbeafe}.man-pc tr.oth td:first-child{box-shadow:inset 5px 0 0 #2563eb}.man-pc tr.gone td{background:#fde68a}.man-pc tr.gone td:first-child{box-shadow:inset 5px 0 0 #d97706}.man-pc tr.dn td{color:#64748b;background:#fff}.man-pc tr.dn td:first-child{box-shadow:inset 5px 0 0 #cbd5e1}
  .crs-toolbar button.on{background:#dbeafe;border-color:#2563eb}
  .man-warn{background:#fef3c7;color:#92400e;border-radius:8px;padding:8px 10px;font-size:13px;font-weight:600}`;
  document.head.appendChild(st);
})();

/* ---------- reading the PDF ---------- */
function loadPdfJs(){
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  return new Promise((ok, bad) => {
    const s = document.createElement('script'); s.src = PDFJS_URL;
    s.onload = () => { pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; ok(pdfjsLib); };
    s.onerror = () => bad(new Error('Could not load the PDF reader (no internet?)'));
    document.head.appendChild(s);
  });
}
/* text rows: items grouped by their height on the page, left to right */
async function manRows(buf, dpi = 300){
  const lib = await loadPdfJs(), pdf = await lib.getDocument({ data: buf }).promise, rows = [];
  rows.ocr = false;                  // set when a page had no text layer and was read with OCR
  for (let p = 1; p <= pdf.numPages; p++){
    const page = await pdf.getPage(p);
    const items = (await page.getTextContent()).items.filter(i => i.str && i.str.trim());
    if (items.length < 3){ rows.ocr = true; rows.push(...await manScanRows(page, dpi)); continue; }
    const byY = [];
    items.forEach(i => {
      const y = i.transform[5], x = i.transform[4];
      let r = byY.find(r => Math.abs(r.y - y) < 3);
      if (!r){ r = { y, items: [] }; byY.push(r); }
      r.items.push({ x, s: i.str.trim() });
    });
    byY.sort((a, b) => b.y - a.y).forEach(r => rows.push(r.items.sort((a, b) => a.x - b.x).map(i => i.s)));
  }
  return rows;
}
/* ---------- scanned manifests (no text layer): read the page with OCR ---------- */
const MAN_OCR_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
let MAN_OCR = null;                  // Tesseract worker, started on the first scan
function loadOcr(){
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  return new Promise((ok, bad) => {
    const s = document.createElement('script'); s.src = MAN_OCR_URL;
    s.onload = () => ok(window.Tesseract);
    s.onerror = () => bad(new Error('Could not load the scan reader (no internet?)'));
    document.head.appendChild(s);
  });
}
async function manScanRows(page, dpi){
  const T = await loadOcr();
  if (!MAN_OCR){
    toast('Scanned manifest: reading it with OCR, this can take a minute…');
    MAN_OCR = await T.createWorker('eng');
    await MAN_OCR.setParameters({ tessedit_pageseg_mode: '6' });   // one uniform block: keeps the table rows together
  }
  const vp = page.getViewport({ scale: dpi / 72 });
  const cv = document.createElement('canvas'); cv.width = Math.ceil(vp.width); cv.height = Math.ceil(vp.height);
  const cx = cv.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
  await page.render({ canvasContext: cx, viewport: vp }).promise;
  const { data } = await MAN_OCR.recognize(cv, {}, { blocks: true });
  return manGroupWords(manWords(data));
}
/* OCR words, whether the reader gave them flat or nested in blocks → paragraphs → lines */
function manWords(data){
  if (Array.isArray(data.words) && data.words.length) return data.words;
  const out = [];
  (data.blocks || []).forEach(b => (b.paragraphs || []).forEach(p => (p.lines || []).forEach(l => (l.words || []).forEach(w => out.push(w)))));
  return out;
}
/* words → rows, top to bottom, left to right. A word the reader boxed twice (overlapping) is dropped */
function manGroupWords(words){
  const ws = words.filter(w => w.text && w.text.trim() && w.bbox)
    .map(w => ({ s: w.text.trim(), x0: w.bbox.x0, x1: w.bbox.x1, y: (w.bbox.y0 + w.bbox.y1) / 2, h: w.bbox.y1 - w.bbox.y0 }));
  if (!ws.length) return [];
  const hs = ws.map(w => w.h).sort((a, b) => a - b), tol = Math.max(6, hs[hs.length >> 1] * 0.6);
  const groups = []; let cur = null;
  ws.sort((a, b) => a.y - b.y).forEach(w => {
    if (cur && Math.abs(cur.y - w.y) < tol){ cur.items.push(w); cur.y = cur.items.reduce((t, i) => t + i.y, 0) / cur.items.length; }
    else { cur = { y: w.y, items: [w] }; groups.push(cur); }
  });
  return groups.map(g => {
    const kept = [];
    g.items.sort((a, b) => a.x0 - b.x0).forEach(w => {
      const prev = kept[kept.length - 1];
      if (prev && w.x0 < prev.x1 - 0.4 * Math.min(w.x1 - w.x0, prev.x1 - prev.x0)) return;
      kept.push(w);
    });
    return kept.map(w => w.s);
  });
}
/* scanned rows: "T.I 373" (or "T.L 375", "T1373" as read) · handwriting · material · qty · weight */
function manScanLine(toks){
  const a = toks.findIndex(t => /\d{3}/.test(t) && !/-/.test(t));    // first number of 3+ digits = asset
  if (a < 0) return null;
  let id = toks[a];
  if (a > 0 && /^T\W{0,2}[1IL|]?\W{0,2}$/i.test(toks[a - 1]) && /^\d{3,}$/.test(toks[a])) id = 'T.I ' + toks[a];
  else { const t = /^T\W{0,2}[1IL|]?\W{0,2}(\d{3,})$/i.exec(toks[a]); if (t) id = 'T.I ' + t[1]; }
  const mat = [], nums = [];
  for (let i = a + 1; i < toks.length; i++){
    const d = toks[i].replace(/,/g, '');
    if (/^\d{2,}$/.test(d)){ if (mat.length) nums.push(Number(d)); }
    else if (!nums.length && /[A-Za-z]{3,}/.test(toks[i]) && !/\d/.test(toks[i])) mat.push(toks[i]);
  }
  if (!mat.length || nums.length < 2) return null;
  return { a: id, m: mat.join(' '), q: nums[0], w: nums[1] };
}
function manScanLines(rows){
  const out = [];
  rows.forEach(r => { const l = manScanLine(r); if (l) out.push(l); });
  return out;
}

const MAN_MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
const isNumTok = t => /^-?\d[\d,]*(\.\d+)?$/.test(t);
function manTextLines(rows){
  const out = [];
  rows.forEach(r => {
    if (r.length < 4 || !isNumTok(r[r.length - 1]) || !isNumTok(r[r.length - 2])) return;
    const a = r[0];
    if (!/\d/.test(a) || !/^[A-Za-z0-9][A-Za-z0-9_.\/#-]*$/.test(a) || /^Q[A-Z]\d{6,}$/.test(a)) return;
    const mat = r.slice(1, -2).join(' ').trim();
    if (!mat || isNumTok(mat)) return;
    out.push({ a, m: mat, q: Number(r[r.length - 2].replace(/,/g, '')), w: Number(r[r.length - 1].replace(/,/g, '')) });
  });
  return out;
}
function manParse(rows, file){
  const text = rows.map(r => r.join(' ')).join('\n');
  const m = { id:'', date:'', from:'', location:'', provider:'', reg:'', gross:null, file: file || '', lines: [] };
  const id = /\b[0-9A-F]{32}\b/.exec(text); if (id) m.id = id[0];
  const d = /DATE:\s*(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/](\d{4})/.exec(text);
  if (d) m.date = `${d[3]}-${String(MAN_MONTHS[d[2].toLowerCase()] || 1).padStart(2, '0')}-${d[1].padStart(2, '0')}`;
  const g = /Gross load Weight:\s*([\d.,]+)/i.exec(text); if (g) m.gross = Number(g[1].replace(/,/g, ''));
  const reg = /REG NO:\s*(\S+)/i.exec(text); if (reg) m.reg = reg[1];
  const units = /Total Number of Shipper Units:\s*(\d+)/i.exec(text); if (units) m.units = Number(units[1]);   // to check the lines read
  const lp = /LOGISTIC PROVIDER:\s*(.+)/i.exec(text); if (lp) m.provider = lp[1].replace(/\s+(PTY\.?|LTD\.?).*$/i, '').trim();
  /* COLLECT FROM row: "QC37153003 Gulf Cash 4 Cans - Normanton QP12060001 Cairns Regional Council" */
  const cf = /\b(Q[A-Z]\d{6,})\s+(.+?)\s+Q[A-Z]\d{6,}\b/.exec(text);
  if (cf){ m.from = cf[2].trim(); const dash = m.from.lastIndexOf(' - '); m.location = dash > 0 ? m.from.slice(dash + 3).trim() : ''; }
  /* the printed header (collect from / delivery to addresses, phones, user id) so the completed manifest can be recreated; text-layer PDFs only */
  if (!rows.ocr){
    const h = rows.findIndex(r => r.length === 2 && /^COLLECT FROM$/i.test(r[0]) && /^DELIVERY TO$/i.test(r[1]));
    if (h >= 0){
      const L = [], R = []; for (let k = 1; k <= 3; k++){ const r = rows[h + k] || []; if (r.length >= 2){ L.push(r[0]); R.push(r[r.length - 1]); } else if (r.length === 1 && k === 1) L.push(r[0]); }
      const u = rows.find(r => /^USER ID:?$/i.test(r[0] || '')); m.hdr = { cf: L, to: R, user: u && u[1] ? u[1] : '' };
    }
  }
  /* lines: <asset id> <material …> <qty> <weight> (scanned pages use the OCR reader's rows) */
  m.lines = rows.ocr ? manScanLines(rows) : manTextLines(rows);
  if (!m.id) m.id = 'F' + [m.date, m.from, m.lines.map(l => l.a).join(',')].join('|').split('').reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(16).toUpperCase();
  return m;
}

/* ---------- matching ---------- */
/* manifest material → CRS Various product */
function manMat(raw){
  const s = crsNorm(raw);
  if (/glass/.test(s)) return 'Glass';
  if (/alu/.test(s)) return 'Aluminium';
  if (/pet/.test(s)) return /col/.test(s) ? 'PET - Colour' : 'PET - Clear';
  if (/hdpe/.test(s)) return 'HDPE';
  if (/lpb|paper ?board|liquid/.test(s)) return 'LPB';
  if (/steel/.test(s)) return 'Steel';
  return manFuzzy(raw);
}
/* scanned text can lose letters ("ass Mixed" for "Glass - Mixed"): take the product sharing the longest run of letters */
const MAN_PRODUCTS = ['Glass', 'Aluminium', 'PET', 'HDPE', 'LPB', 'Steel'];
function manLcs(a, b){
  let best = 0, prev = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++){
    const cur = new Array(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++){
      if (a[i - 1] === b[j - 1]){ cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; }
    }
    prev = cur;
  }
  return best;
}
function manFuzzy(raw){
  let best = null, n = 0;
  String(raw).split(/[^A-Za-z]+/).filter(t => t.length >= 3).forEach(t => {
    MAN_PRODUCTS.forEach(p => { const c = manLcs(t.toLowerCase(), p.toLowerCase()); if (c >= 3 && c > n){ n = c; best = p; } });
  });
  return best ? manMat(best) : raw;   // best is a product name, so manMat matches it directly
}
const manDigits = s => String(s || '').replace(/\D/g, '').replace(/^0+(?=\d)/, '');
const manLetters = s => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
let MAN_QF = 'all';
let MAN_IDX = null, MAN_IDX_KEY = '';
/* every recorded bag/IBC, indexed by its number (exact) and by digits only */
function manIndex(){
  const sheets = crsSheets(), key = sheets.length + ':' + sheets.reduce((t, s) => t + (s.updatedAt || '') + Object.keys(s.e || {}).length, '');
  if (MAN_IDX && MAN_IDX_KEY === key) return MAN_IDX;
  const exact = new Map(), digits = new Map();
  sheets.forEach(s => crsEntries(s).forEach(e => {
    const no = String((crsGroupOf(e.material) === 'glass' ? e.ibc : e.bag) || ''); if (!no) return;
    const rec = { s, e, no };
    const k1 = crsNum(no); exact.set(k1, (exact.get(k1) || []).concat(rec));
    const k2 = manDigits(no); if (k2) digits.set(k2, (digits.get(k2) || []).concat(rec));
  }));
  MAN_IDX = { exact, digits }; MAN_IDX_KEY = key;
  return MAN_IDX;
}
/* best recorded entry for a manifest line, or null */
/* which recorded loads a manifest may match: Normanton manifests only Normanton loads,
   Thursday Island and Badu Island manifests only MAMS loads */
function manMayMatch(man, s){
  const loc = crsNorm(man.location);
  if (loc === crsNorm('Normanton')) return crsNorm(s.location) === loc;
  if (loc === crsNorm('Thursday Island') || loc === crsNorm('Badu Island')) return /^mam/.test(crsNorm(s.carrier));   // MAMS, Mams, MAMS Group…
  return true;
}
function manFind(line, man){
  const want = manMat(line.m), grp = crsGroupOf(want), idx = manIndex();
  /* the material has to match (PET Clear and PET Colour are different); only Aluminium and Glass use their whole column */
  const sameMat = r => (r.e.material === want || (grp !== 'other' && crsGroupOf(r.e.material) === grp)) && manMayMatch(man, r.s);
  let c = (idx.exact.get(crsNum(line.a)) || []).filter(sameMat), how = 'exact';
  if (!c.length){                     // "GULF-012" recorded as "12" or "GULF12": same digits, no clashing letters
    const L = manLetters(line.a);
    c = (idx.digits.get(manDigits(line.a)) || []).filter(r => sameMat(r) && (!manLetters(r.no) || manLetters(r.no) === L));
    how = 'number';
  }
  if (!c.length) return null;
  const score = r => (r.e.material === want ? 8 : 0) + (man.location && crsNorm(r.s.location) === crsNorm(man.location) ? 4 : 0) + (r.s.date >= (man.date || '') ? 2 : 0) + (how === 'exact' ? 1 : 0);
  c.sort((x, y) => score(y) - score(x) || String(x.s.date).localeCompare(String(y.s.date)));
  return { ...c[0], how, others: c.length - 1, matDiff: c[0].e.material !== want };
}
/* No-number bags (any load, around the manifest date) that could be this unmatched line */
const MAN_NONUM_BEFORE = 7, MAN_NONUM_AFTER = 45;
function manDayShift(d, n){ const t = new Date(d + 'T00:00:00'); t.setDate(t.getDate() + n); return t.toISOString().slice(0, 10); }
function manNoNum(line, man){
  if (!man.date) return [];
  const want = manMat(line.m), grp = crsGroupOf(want), lo = manDayShift(man.date, -MAN_NONUM_BEFORE), hi = manDayShift(man.date, MAN_NONUM_AFTER), out = [];
  crsSheets().forEach(s => {
    if (!s.date || s.date < lo || s.date > hi || !manMayMatch(man, s)) return;
    crsEntries(s).forEach(e => {
      if (!e.noNum || e.man) return;
      if (e.material === want || (grp !== 'other' && crsGroupOf(e.material) === grp)) out.push({ s, e });
    });
  });
  return out.sort((a, b) => String(a.s.date).localeCompare(String(b.s.date)));
}
function manNnAsk(id, i){
  const m = crsManifests().find(x => x.id === id), l = m && m.lines[i]; if (!m || !l) return;
  const c = manNoNum(l, m);
  openDlg('Link a no-number bag', `<p style="margin-top:0"><b>${esc(l.a)}</b> (${esc(l.m)}) isn't recorded. These no-number ${esc(manMat(l.m) || l.m)} entries came in around ${crsD(m.date)}. Click one to open its load sheet and have a look. Press “Link this one” only once you're sure.</p>
    ${c.map(r => `<div class="row" style="align-items:center;margin:3px 0"><button style="flex:1;text-align:left" title="Open that load sheet to look at it" onclick="manOpenLoad('${r.s.id}','${esc(r.e.material)}','')">${crsD(r.s.date)} · ${esc(r.s.carrier)} · ${esc(r.s.rego)}${r.s.location ? ' · ' + esc(r.s.location) : ''} · ${esc(r.e.material)}${r.s.ticket ? ' · ticket ' + esc(r.s.ticket) : ''} ➜</button><button class="small" onclick="manNnYes('${id}',${i},'${r.s.id}','${r.e.id}')">Link this one</button></div>`).join('') || '<p class="muted">None found.</p>'}`,
    `<button onclick="closeDlg()">Cancel</button>`);
}
function manNnYes(id, i, sid, eid){
  const m = crsManifests().find(x => x.id === id), l = m && m.lines[i], s = crsSheet(sid), e = s && s.e && s.e[eid]; if (!l || !e || e.man) return closeDlg();
  const now = crsNow(), k = `e.${eid}`;
  const wasDone = !!l.done;
  l.done = true; l.nn = { s: sid, e: eid }; if (!wasDone) manTakeWeight(l, e);
  crsPatch(sid, { [k + '.done']: true, [k + '.doneAt']: now, [k + '.man']: m.id, [k + '.manNo']: l.a, [k + '.updatedAt']: now });
  manAddTickets(m, s);
  save(); closeDlg(); render(); toast('Linked: ticked off on the manifest and the load sheet');
}
/* an unmatched line's number recorded somewhere it isn't allowed to match (other material, other location/carrier) */
function manNear(line, man){
  const idx = manIndex(), k = manDigits(line.a); if (!k) return null;
  const L = manLetters(line.a), c = (idx.digits.get(k) || []).filter(r => !manLetters(r.no) || manLetters(r.no) === L);
  return c.length ? c[0] : null;
}
function manStatus(man){
  const res = man.lines.map(l => manFind(l, man));
  const matched = res.filter(Boolean).length;
  /* a line only counts as done once its Done box is ticked (a match alone is not enough) */
  const found = man.lines.filter(l => l.done).length;
  const loads = [...new Map(res.filter(Boolean).map(r => [r.s.id, r.s])).values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  return { res, found, matched, pending: man.lines.filter((l, i) => res[i] && !l.done).length, total: man.lines.length, loads };
}

/* ---------- upload ---------- */
async function manUpload(files){
  files = [...(files || [])].filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return toast('Choose manifest PDFs');
  let added = 0, updated = 0, failed = [], short = [], dups = [];
  toast(`Reading ${files.length} manifest${files.length > 1 ? 's' : ''}…`);
  for (const f of files){
    try {
      const buf = await f.arrayBuffer();
      const rows = await manRows(buf.slice(0), 300);
      let m = manParse(rows, f.name);
      /* a scan the reader missed lines on: read it again at a higher resolution and add only the missing lines */
      if (rows.ocr && (!m.lines.length || (m.units && m.lines.length < m.units))) m = manMerge(m, manParse(await manRows(buf.slice(0), 400), f.name));
      if (!m.lines.length){ failed.push(f.name); continue; }
      if (m.units && m.lines.length < m.units) short.push(`${f.name} (${m.lines.length} of ${m.units})`);
      m.addedAt = new Date().toISOString();
      const list = crsManifests(), i = list.findIndex(x => x.id === m.id);
      if (i >= 0){ dups.push({ m, old: list[i], file: f.name }); continue; }      // already uploaded: leave it (and its ticks) alone, ask below
      list.push(m); added++;
      MAN_OPEN[m.id] = files.length === 1;
    } catch(e){ console.error(e); failed.push(f.name); }
  }
  if (added || updated) save();
  render();
  MAN_DUPS = dups;
  if (dups.length) manDupDialog();
  toast([added && `${added} added`, dups.length && `${dups.length} already uploaded (not added again)`, short.length && `missing lines, check the scan: ${short.join(', ')}`, failed.length && `${failed.length} couldn't be read: ${failed.join(', ')}`].filter(Boolean).join(' · ') || 'Nothing read');
}
/* a manifest that is already here (same manifest number) is not added twice */
let MAN_DUPS = [];
function manDupDialog(){
  const fmt = d => d ? d.split('-').reverse().join('/') : '';
  const rows = MAN_DUPS.map(d => `<li style="margin:6px 0"><b>${esc(d.file)}</b><br><span class="muted">Already here: ${esc(fmt(d.old.date))} ${esc(d.old.from || d.old.location || '')} · ${d.old.lines.filter(l => l.done).length} of ${d.old.lines.length} lines done${d.old.file && d.old.file !== d.file ? ' · uploaded as ' + esc(d.old.file) : ''}</span></li>`).join('');
  openDlg(MAN_DUPS.length > 1 ? 'Already uploaded' : 'Already uploaded',
    `<p>${MAN_DUPS.length > 1 ? 'These manifests were' : 'This manifest was'} already uploaded, so nothing was added twice and the ticks on them are untouched.</p><ul style="padding-left:18px">${rows}</ul>
     <p class="muted">Only press Replace if the earlier scan was wrong - the new reading is used for the lines but ticks, links and notes already on the manifest are kept.</p>`,
    `<button class="primary" onclick="closeDlg()">Keep existing</button><button onclick="manDupReplace()">Replace with new upload</button>`);
}
function manDupReplace(){
  const list = crsManifests();
  MAN_DUPS.forEach(d => {
    const i = list.findIndex(x => x.id === d.m.id); if (i < 0) return;
    const o = list[i], used = new Set();
    const lines = d.m.lines.map(nl => { const k = o.lines.findIndex((ol, j) => !used.has(j) && ol.a === nl.a && ol.m === nl.m); if (k < 0) return nl; used.add(k); return { ...o.lines[k], ...nl }; });
    list[i] = { ...o, ...d.m, lines, addedAt: o.addedAt || d.m.addedAt };
  });
  const n = MAN_DUPS.length; MAN_DUPS = []; save(); closeDlg(); render(); toast(`${n} manifest${n > 1 ? 's' : ''} replaced`);
}
function manDrop(ev){ ev.preventDefault(); ev.currentTarget.classList.remove('over'); manUpload(ev.dataTransfer.files); }
/* two readings of the same manifest: keep the first, add the lines only the second found */
function manMerge(a, b){
  const have = new Set(a.lines.map(l => manDigits(l.a)));
  b.lines.forEach(l => { if (!have.has(manDigits(l.a))){ have.add(manDigits(l.a)); a.lines.push(l); } });
  ['date', 'from', 'location', 'provider', 'reg', 'gross', 'units'].forEach(k => { if (a[k] == null || a[k] === '') a[k] = b[k]; });
  if (/^F[0-9A-F]+$/.test(a.id) && /^[0-9A-F]{32}$/.test(b.id)) a.id = b.id;
  return a;
}
function manDel(id){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  if (!confirm(`Remove the manifest from ${m.from || m.location || '?'} (${crsD(m.date)})? The CRS Various loads aren't changed.`)) return;
  S.crsManifests = crsManifests().filter(x => x.id !== id); save(); render();
}
/* write this manifest's number onto the loads its bags came in on (added to any already there) */
/* the number written on loads: the one typed in (m.no) if there is one, else the long code on the form */
const manNo = m => (m.no && String(m.no).trim()) || m.id;
function manSetNo(id, v){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  m.no = String(v).trim(); if (!m.no) delete m.no; save(); render();
}
function manStamp(id){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  const st = manStatus(m); let n = 0, no = manNo(m);
  st.loads.forEach(s => {
    const have = String(s.manifest || '').split(/[,;]\s*/).map(x => x.trim()).filter(Boolean);
    if (have.some(x => x.toUpperCase() === no.toUpperCase())) return;
    crsPatch(s.id, { manifest: have.concat(no).join(', ') }); n++;
  });
  st.loads.forEach(s => manAddTickets(m, s)); save();
  render(); toast(n ? `Manifest number added to ${n} load${n > 1 ? 's' : ''}` : 'Those loads already have this manifest number');
}
/* tick off every bag/IBC on the sheets that this manifest accounts for */
/* tick a manifest line AND the bag/IBC it matched on its load sheet, linking the two
   (the entry keeps man = manifest id, so the sheet can jump back to the manifest) */
/* a load sheet's ticket number(s) go onto the manifest's Materials Various weigh-in tickets */
function manAddTickets(m, s){
  const t = String((s && s.ticket) || '').split(/[,;]\s*/).map(x => x.trim()).filter(Boolean);
  if (!t.length) return false;
  const have = (m.weighIn || []).map(String); let add = false;
  t.forEach(x => { if (!have.some(h => h.toUpperCase() === x.toUpperCase())){ have.push(x); add = true; } });
  if (add) m.weighIn = have;
  return add;
}
/* ticket typed on a sheet that is already ticked against manifests */
function manShareTicket(s, ticket){
  s = { ...s, ticket };
  const ids = new Set(Object.values(s.e || {}).map(e => e && e.man).filter(Boolean));
  let n = 0;
  crsManifests().forEach(m => { if (ids.has(m.id) && manAddTickets(m, s)) n++; });
  if (n){ save(); toast(`Ticket ${ticket} added to ${n} manifest${n > 1 ? 's' : ''}`); }
}
/* a bag ticked off now brings its weight from the load sheet (lines already done before are left alone) */
function manTakeWeight(l, e){
  if (e && e.weight !== '' && e.weight != null && (l.aw == null || l.aw === '')) l.aw = Number(e.weight);
}
function manTickLine(m, i, on){
  const l = m.lines[i], r = manFind(l, m), now = crsNow();
  const wasDone = !!l.done;
  if (on) l.done = true; else delete l.done;
  if (!on && l.nn){                                   // unticking a line done by a no-number bag: free that bag again
    const ns = crsSheet(l.nn.s), ne = ns && ns.e && ns.e[l.nn.e];
    if (ne && ne.man === m.id){ const k = `e.${ne.id}`; crsPatch(ns.id, { [k + '.done']: false, [k + '.doneAt']: null, [k + '.man']: null, [k + '.manNo']: null, [k + '.updatedAt']: now }); }
    delete l.nn;
  }
  if (!r) return false;
  if (on) manAddTickets(m, r.s);
  if (on && !wasDone) manTakeWeight(l, r.e);
  const k = `e.${r.e.id}`;
  if (on) crsPatch(r.s.id, { [k + '.done']: true, [k + '.doneAt']: r.e.done ? (r.e.doneAt || now) : now, [k + '.man']: m.id, [k + '.manNo']: l.a, [k + '.updatedAt']: now });
  else if (r.e.man === m.id) crsPatch(r.s.id, { [k + '.done']: false, [k + '.doneAt']: null, [k + '.man']: null, [k + '.manNo']: null, [k + '.updatedAt']: now });
  return true;
}
function manTick(id){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  let n = 0;
  manStatus(m).res.forEach((r, i) => { if (!r) return; if (!r.e.done) n++; manTickLine(m, i, true); });
  save();
  render(); toast(n ? `Ticked off ${n} bag${n > 1 ? 's' : ''}/IBC${n > 1 ? 's' : ''}` : 'Already all ticked off');
}
/* tick off a manifest line by hand: for bags done before they were recorded here */
function manLineDone(id, i, on){
  const m = crsManifests().find(x => x.id === id); if (!m || !m.lines[i]) return;
  manTickLine(m, i, on);
  save(); render();
}
/* clicking the blue load link: ask whether to tick it (manifest + load sheet), or just open the load */
function manLinkAsk(id, i){
  const m = crsManifests().find(x => x.id === id), l = m && m.lines[i], r = l && manFind(l, m); if (!r) return;
  openDlg('Tick this off?', `<p style="margin-top:0"><b>${esc(l.a)}</b> (${esc(l.m)}) is recorded as <b>${esc(r.no)}</b> on the ${crsD(r.s.date)} ${esc(r.s.carrier)} load${r.s.rego ? ' (' + esc(r.s.rego) + ')' : ''}.</p>
    <p>Tick it off on this manifest <b>and</b> on that load sheet? The sheet will then link back to this manifest.</p>`,
    `<button onclick="manLinkOpen('${id}',${i})" style="margin-right:auto">Just open the load</button><button onclick="closeDlg()">Cancel</button><button class="primary" onclick="manLinkYes('${id}',${i})">Yes, tick it</button>`);
}
function manLinkYes(id, i){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  manTickLine(m, i, true); save(); closeDlg(); render(); toast('Ticked off on the manifest and the load sheet');
}
function manLinkOpen(id, i){
  const m = crsManifests().find(x => x.id === id), r = m && m.lines[i] && manFind(m.lines[i], m); closeDlg();
  if (r) manOpenLoad(r.s.id, r.e.material, r.no);
}
/* from a load sheet: open the manifest a bag was ticked off against */
function manGo(id){
  CRS_OPEN = null; CRS_MAN = true; MAN_OPEN[id] = true; MAN_FILTER = 'all'; MAN_Q = ''; render();
  setTimeout(() => { const el = document.getElementById('man-' + id); if (el) el.scrollIntoView({ block: 'start' }); else scrollTo(0, 0); }, 30);
}
function manOpenLoad(sid, mat, no){ if ($('#dlg') && $('#dlg').open) closeDlg(); CRS_MAN = false; crsOpen(sid, { material: mat, number: crsNum(no) }); }

/* ---------- page ---------- */
function crsManHtml(){
  const all = crsManifests().slice().sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.addedAt).localeCompare(String(a.addedAt)));
  const stats = new Map(all.map(m => [m.id, manStatus(m)]));
  const q = crsNorm(MAN_Q);
  const shown = all.filter(m => (MAN_FILTER === 'all' || stats.get(m.id).found < stats.get(m.id).total)
    && (!q || crsNorm((MAN_QF === 'no' ? [m.id, m.no, ...(m.weighIn || []), ...(m.mandalay || [])] : MAN_QF === 'bag' ? m.lines.map(l => l.a) : MAN_QF === 'loc' ? [m.location, m.from]
      : [m.id, m.no, ...(m.weighIn || []), ...(m.mandalay || []), m.from, m.location, m.provider, m.file, crsD(m.date), ...m.lines.map(l => l.a)]).join(' ')).includes(q)));
  const open = all.filter(m => stats.get(m.id).found < stats.get(m.id).total).length;
  const linesTot = all.reduce((t, m) => t + m.lines.length, 0), linesFound = all.reduce((t, m) => t + stats.get(m.id).found, 0);
  return `
  <div class="panel noprint crs-toolbar"><button onclick="CRS_MAN=false;render()">← CRS Various</button><div class="spacer"></div>
    <button onclick="manExportMissing()">⬇ Export missing summary</button>
    <label class="btn primary">⬆ Upload manifests<input type="file" accept=".pdf,application/pdf" multiple hidden onchange="manUpload(this.files);this.value=''"></label></div>
  <div class="panel">
    <h2>Manifests</h2>
    <p class="muted" style="margin-top:0">Upload the Containers for Change freight manifests (PDF, as many at once as you like). Each line is matched to the bags and IBCs recorded in CRS Various by its Asset ID and material,
      so you can see which truck it came in on and what hasn't turned up yet. Manifests are kept, so bags recorded later match automatically.</p>
    <div class="man-drop noprint" ondragover="event.preventDefault();this.classList.add('over')" ondragleave="this.classList.remove('over')" ondrop="manDrop(event)">
      Drop manifest PDFs here, or <label class="btn small" style="display:inline-block;width:auto;margin:0 4px">choose files<input type="file" accept=".pdf,application/pdf" multiple hidden onchange="manUpload(this.files);this.value=''"></label>
    </div>
    <div class="summary" style="margin-top:12px">
      <div class="stat"><b>${all.length}</b><span>Manifests</span></div>
      <div class="stat"><b>${linesFound} / ${linesTot}</b><span>Lines done</span></div>
      <div class="stat ${open ? 'warn' : ''}"><b>${open}</b><span>Manifests not complete</span></div>
    </div>
    <div class="row noprint" style="align-items:flex-end;margin-top:6px">
      <div><label>Show</label><select onchange="MAN_FILTER=this.value;render()"><option value="open" ${MAN_FILTER === 'open' ? 'selected' : ''}>Not complete</option><option value="all" ${MAN_FILTER === 'all' ? 'selected' : ''}>All manifests</option></select></div>
      <div><label>Search by</label><select onchange="MAN_QF=this.value;render()"><option value="all" ${MAN_QF === 'all' ? 'selected' : ''}>Everything</option><option value="no" ${MAN_QF === 'no' ? 'selected' : ''}>Manifest number</option><option value="bag" ${MAN_QF === 'bag' ? 'selected' : ''}>Bag / IBC number</option><option value="loc" ${MAN_QF === 'loc' ? 'selected' : ''}>Location</option></select></div>
      <div style="flex:1"><label>Search</label><input type="search" value="${esc(MAN_Q)}" placeholder="${{ all: 'Asset ID, location, manifest no…', no: 'Manifest number or ticket…', bag: 'Bag or IBC number…', loc: 'Location…' }[MAN_QF]}" oninput="MAN_Q=this.value;clearTimeout(window._manT);window._manT=setTimeout(()=>{render();const i=document.querySelector('.man-search');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length)}},250)" class="man-search" style="width:100%"></div>
    </div>
    ${shown.map(m => manCardHtml(m, stats.get(m.id))).join('') || `<p class="muted">${all.length ? (MAN_FILTER === 'open' ? 'Every manifest is fully matched ✓ — choose “All manifests” to see them.' : 'No manifests match the search.') : 'No manifests yet. Upload some above.'}</p>`}
  </div>`;
}
function manCardHtml(m, st){
  const pct = st.total ? Math.round(st.found / st.total * 100) : 0;
  const pill = st.found === st.total ? `<span class="man-pill ok">all ${st.total} done</span>` : st.found ? `<span class="man-pill part">${st.found} of ${st.total} done</span>` : `<span class="man-pill none">none done yet</span>`;
  const isOpen = !!MAN_OPEN[m.id];
  const kg = m.lines.reduce((t, l) => t + (l.w || 0), 0);
  const editing = !!MAN_EDIT[m.id];
  /* what is still missing, by material: lines not found on any load sheet and not ticked off by hand */
  const missing = {}, toConfirm = {};
  m.lines.forEach((l, i) => { if (l.done) return; const k = manMat(l.m) || l.m || '?', into = st.res[i] ? toConfirm : missing; into[k] = (into[k] || 0) + 1; });
  const tx = o => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} × ${k}`).join(', ');
  const missText = tx(missing), confirmText = tx(toConfirm);
  const wsp = isOpen && !editing ? manSplit(m) : { ok: false, rows: [] }, seen = {};
  return `<div class="man-card" id="man-${m.id}">
    <div class="man-head" onclick="MAN_OPEN['${m.id}']=!MAN_OPEN['${m.id}'];render()">
      <b>${crsD(m.date) || '—'}</b>
      <span class="grow">${esc(m.from || m.location || m.file)}${m.provider ? ` <span class="muted">· ${esc(m.provider)}</span>` : ''}<br>${m.no ? `<b>No. ${esc(m.no)}</b> · ` : ''}${(m.weighIn || []).length ? `<span class="muted">Weigh-in ${esc(m.weighIn.join(', '))}</span> · ` : ''}${(m.mandalay || []).length ? `<span class="muted">Mandalay ${esc(m.mandalay.join(', '))}</span> · ` : ''}<span class="man-id">${esc(m.id)}</span>${missText ? `<br><span class="man-miss">Missing ${esc(missText)}</span>` : ''}${confirmText ? `<br><span class="man-miss man-conf">To confirm ${esc(confirmText)}</span>` : ''}</span>
      <span class="muted">${m.lines.length} line${m.lines.length === 1 ? '' : 's'}${(h => h.net != null && h.ok ? ' · ' + kgf(h.net) : '')(manSplit(m))}</span>
      <span class="man-bar"><b style="width:${pct}%"></b></span>${pill}
      <span>${isOpen ? '▾' : '▸'}</span>
    </div>
    ${isOpen ? `<div class="man-body">
      ${editing ? manEditHtml(m.id, MAN_DRAFT[m.id]) : `${manTicketsHtml(m)}${manWeightsHtml(m)}${m.units && m.lines.length < m.units ? `<p class="man-warn">Only ${m.lines.length} of the ${m.units} units on this manifest could be read, so ${m.units - m.lines.length} ${m.units - m.lines.length === 1 ? 'is' : 'are'} missing from the list. Check the scan.</p>` : ''}
      <div class="tbl-wrap"><table>
        <tr><th>Asset ID</th><th>Material</th><th class="n">Qty</th><th class="n">Weight (kg)</th><th>Done</th><th></th><th>Came in on</th></tr>
        ${m.lines.map((l, i) => { const r = st.res[i], isGlass = crsGroupOf(manMat(l.m)) === 'glass', bx = !isGlass && wsp.ok ? wsp.rows.find(x => x.id === manMat(l.m)) : null, bk = bx && !(l.aw != null && l.aw !== '') ? (seen[bx.id] = (seen[bx.id] || 0) + 1) - 1 : 0; return `<tr class="${l.done ? '' : r ? 'pend' : 'miss'}">
          <td><b>${esc(l.a)}</b></td><td>${esc(l.m)}</td><td class="n">${l.q ?? ''}</td><td class="n"><input type="number" min="0" step="1" inputmode="decimal" style="width:90px;text-align:right${!isGlass && l.aw != null && l.aw !== '' ? ';font-weight:700' : ''}" placeholder="${isGlass ? 'weigh' : bx && bx.bags && bx.bags[bk] != null ? bx.bags[bk] : ''}" value="${l.aw ?? ''}" title="${isGlass ? 'Actual weight of this IBC' : 'Type a weight if this bag has one (otherwise it is worked out from the net weight)'}" onchange="manLineW('${m.id}',${i},this.value)"></td>
          <td class="c"><input type="checkbox" ${l.done ? 'checked' : ''} title="Done: ticks the load sheet too. Also for bags done before it was recorded here" onchange="manLineDone('${m.id}',${i},this.checked)"></td>
          ${r ? `<td class="${l.done ? 'ok' : 'pend'}">${l.done ? '✓' : '●'}</td><td><a href="#" title="Tick off / open the load" onclick="manLinkAsk('${m.id}',${i});return false">${crsD(r.s.date)} · ${esc(r.s.carrier)} · ${esc(r.s.rego)}${r.s.location ? ' · ' + esc(r.s.location) : ''}</a>
              <span class="muted">— recorded as ${esc(r.no)}${r.how === 'number' ? ' (same number)' : ''}${r.matDiff ? ` · <b style="color:#b45309">material differs: recorded as ${esc(r.e.material)}</b>` : ''}${r.e.done ? ' · already ticked on the load sheet' : ''}${l.done ? '' : ' · <b style="color:#1e40af">click the blue text or tick Done to confirm</b>'}${r.others ? ` · also on ${r.others} other load${r.others > 1 ? 's' : ''}` : ''}</span></td>`
            : l.done ? `<td class="ok">✓</td><td class="muted">${(ns => ns ? `no-number bag on the <a href="#" onclick="manOpenLoad('${ns.id}','${esc(manMat(l.m))}','');return false">${crsD(ns.date)} ${esc(ns.carrier)} ${esc(ns.rego)}</a> load` : 'ticked off by hand')(l.nn && crsSheet(l.nn.s))}</td>` : `<td class="miss">✗</td><td class="muted">not recorded yet${(c => c.length ? ` · <a href="#" class="noprint" onclick="manNnAsk('${m.id}',${i});return false"><b>${c.length} no-number ${c.length > 1 ? 'bags' : 'bag'} came in around then, link one…</b></a>` : '')(manNoNum(l, m))}${(n => n ? ` · <span style="color:#b45309">${esc(n.no)} is on the ${crsD(n.s.date)} ${esc(n.s.carrier)}${n.s.location ? ' · ' + esc(n.s.location) : ''} load as ${esc(n.e.material)}, which doesn't match this line (check the material, location and carrier)</span>` : '')(manNear(l, m))}</td>`}
        </tr>`; }).join('')}
      </table></div>`}
      <div class="row noprint" style="margin-top:8px">
        ${editing ? `<button class="primary" onclick="manSave('${m.id}',this)">Save changes</button>
          <button onclick="manCancel('${m.id}')">Cancel</button>` : `
        ${st.loads.length ? `<button onclick="manStamp('${m.id}')">Add manifest no to ${st.loads.length === 1 ? 'that load' : `those ${st.loads.length} loads`}</button>
          <button onclick="manTick('${m.id}')">Tick off the ${st.matched} recorded</button>` : ''}
          <button onclick="manEdit('${m.id}')">Edit manifest</button>
          <button onclick="manExportPdf('${m.id}')" title="Recreate this manifest as a PDF with the processor weights filled in">⬇ Export completed manifest</button>
          <label class="man-f" style="flex-direction:row;align-items:center;gap:6px">Manifest no <input value="${esc(m.no || '')}" placeholder="${esc(m.id.slice(0, 8))}…" style="width:150px" title="The number written on the loads. Leave blank to use the long code on the form." onchange="manSetNo('${m.id}',this.value)"></label>`}
        <div class="spacer"></div>
        <span class="muted" style="align-self:center">${esc(m.file)}</span>
        <button class="small danger" onclick="manDel('${m.id}')">Remove</button>
      </div>
    </div>` : ''}
  </div>`;
}
/* ---------- weights: the net weight divided up like a CRS Various load sheet ----------
   Glass lines keep the weight typed in the Weight column (the manifest's own weight until then).
   Net weight - glass is shared between the bag materials by bag count x that material's slider.
   Saved on the manifest as net, w (sliders) and, per line, aw (actual weight). */
function manSplit(m){
  const e = {}; let fixedKg = 0, fixedN = 0, free = 0;
  m.lines.forEach((l, i) => {
    const mat = manMat(l.m), id = 'l' + i, createdAt = String(i).padStart(6, '0'), typed = l.aw != null && l.aw !== '';
    if (crsGroupOf(mat) === 'glass'){
      e[id] = { id, material: mat, ibc: '', weight: typed ? Number(l.aw) : '', createdAt };   // the printed weight is never used
    } else if (typed){ fixedKg += Number(l.aw); fixedN++; }        // a bag with a weight typed in: fixed, not shared out
    else { e[id] = { id, material: mat, bag: '', createdAt }; free++; }
  });
  const net = m.net == null || m.net === '' ? null : Number(m.net);
  const glassKg = Object.values(e).reduce((t, x) => t + (crsGroupOf(x.material) === 'glass' ? Number(x.weight) || 0 : 0), 0);
  /* every bag typed in and no net weight: the total is just what was typed */
  const allTyped = net == null && !free && fixedN;
  const total = allTyped ? glassKg + fixedKg : net;
  const sp = crsSplit({ e, net: total == null ? null : total - fixedKg, w: m.w || {} });
  if (sp.net != null) sp.net = total;                              // show the whole net, not net minus the typed bags
  sp.fixedKg = fixedKg; sp.fixedN = fixedN; sp.allTyped = !!allTyped;
  if (sp.rem != null && sp.rem < 0 && !sp.reason) sp.reason = 'The glass and typed weights add up to more than the net weight.';
  return sp;
}
/* ---------- load sheet: "Show potential manifests" ----------
   Puts the manifests that could belong to the open load beside it, with every line of each one: which bags are on
   this load, which turned up on other loads and which are still missing, so a manifest can be judged by eye. */
let CRS_POT = false;                       // this browser only
function manPotentials(meta, sh){
  const t0 = new Date((meta.date || ymd()) + 'T00:00:00').getTime(), day = 86400000, out = [];
  crsManifests().forEach(m => {
    if (!manMayMatch(m, meta)) return;
    const res = m.lines.map(l => manFind(l, m)), here = new Set(), lineHere = m.lines.map((l, i) => { const r = res[i]; const ok = !!(r && sh && r.s.id === sh.id); if (ok) here.add(r.e.id); return ok; });
    const nHere = lineHere.filter(Boolean).length, dt = m.date ? (new Date(m.date + 'T00:00:00').getTime() - t0) / day : 0;
    const complete = m.lines.length && m.lines.every(l => l.done);
    if (!nHere && (complete || dt > 3 || dt < -21)) return;      // not complete and recent enough, or already touching this load
    out.push({ m, res, here, lineHere, nHere, dt });
  });
  return out.sort((a, b) => b.nHere - a.nHere || Math.abs(a.dt) - Math.abs(b.dt)).slice(0, 10);
}
function manPotApply(mid){
  const m = crsManifests().find(x => x.id === mid), sh = crsOpenSheet(); if (!m || !sh) return;
  const no = manNo(m), have = String(sh.manifest || '').split(/[,;]\s*/).map(x => x.trim()).filter(Boolean);
  if (have.some(x => x.toUpperCase() === no.toUpperCase())) return toast('That manifest number is already on this load');
  crsPatch(sh.id, { manifest: have.concat(no).join(', ') }); manAddTickets(m, sh); save(); render(); toast('Manifest number added to this load');
}
function manPotHtml(meta, sh){
  const list = manPotentials(meta, sh), mine = sh ? crsEntries(sh) : [];
  const head = `<div class="panel noprint man-pot"><div class="row" style="align-items:center"><h2 style="margin:0">Potential manifests</h2><div class="spacer"></div><button class="small" onclick="CRS_POT=false;render()">Hide</button></div>
    <p class="muted" style="margin:4px 0 8px">Manifests for ${esc(meta.location || 'this location')} that could belong to this load, best match first. ✅ on this load &nbsp; 📦 recorded on another load &nbsp; ☑️ already done &nbsp; ❌ not recorded anywhere yet.</p>`;
  if (!list.length) return head + `<p>No manifests to compare${crsManifests().length ? ' (none for this location in the last three weeks that still have lines missing)' : ' — upload manifests first'}.</p></div>`;
  return head + list.map(({ m, res, here, lineHere, nHere, dt }) => {
    const miss = mine.filter(e => !here.has(e.id)), used = String(sh && sh.manifest || '').split(/[,;]\s*/).some(x => x && x.toUpperCase() === manNo(m).toUpperCase());
    const rows = m.lines.map((l, i) => { const r = res[i];
      const cls = lineHere[i] ? 'here' : l.done ? 'dn' : r ? 'oth' : 'gone';
      const st = lineHere[i] ? '✅ <b>ON THIS LOAD</b>' : l.done ? '☑️ Already done' : r ? `📦 On another load: ${crsD(r.s.date)} · ${esc(r.s.carrier)} ${esc(r.s.rego)}` : '❌ Not recorded anywhere';
      return `<tr class="${cls}"><td><b>${esc(l.a)}</b></td><td>${esc(manMat(l.m) || l.m)}</td><td>${st}</td></tr>`; }).join('');
    return `<div class="man-pc"><div class="row" style="align-items:center;gap:8px"><b>${crsD(m.date) || '—'}</b><span>${esc(m.from || m.location || m.file)}</span>${m.provider ? `<span class="muted">· ${esc(m.provider)}</span>` : ''}<div class="spacer"></div>
        <span class="man-pill ${nHere ? 'ok' : 'none'}">${nHere} of ${mine.length || 0} bags here</span></div>
      <div class="muted" style="font-size:12px;margin:2px 0 4px">${m.no ? 'No. ' + esc(m.no) + ' · ' : ''}${m.lines.length} lines · ${m.lines.filter(l => l.done).length} done${dt ? ` · ${Math.abs(Math.round(dt))} day${Math.abs(Math.round(dt)) === 1 ? '' : 's'} ${dt < 0 ? 'before' : 'after'} this load` : ''}</div>
      ${miss.length && sh ? `<div class="man-warn" style="margin:4px 0;font-weight:500">${miss.length} bag${miss.length === 1 ? '' : 's'} on this load not on this manifest: ${esc(miss.slice(0, 12).map(e => (crsGroupOf(e.material) === 'glass' ? e.ibc : e.bag) || '?').join(', '))}${miss.length > 12 ? '…' : ''}</div>` : ''}
      <div class="tbl-wrap" style="max-height:320px;overflow:auto"><table><tr><th>Asset ID</th><th>Material</th><th>Status</th></tr>${rows}</table></div>
      ${sh ? `<div class="row" style="margin-top:6px"><button class="small" ${used ? 'disabled' : ''} onclick="manPotApply('${m.id}')">${used ? '✓ Manifest no on this load' : 'Add this manifest no to this load'}</button></div>` : ''}</div>`;
  }).join('') + '</div>';
}
/* ---------- export: the completed manifest, recreated as a PDF like the printed form ---------- */
/* per-line weight as shown on the card: typed weight, else the bag's share of the net weight (glass needs a typed weight) */
function manLineWeights(m){
  const sp = manSplit(m), seen = {};
  return m.lines.map(l => {
    if (l.aw != null && l.aw !== '') return Number(l.aw);
    const mat = manMat(l.m);
    if (crsGroupOf(mat) === 'glass' || !sp.ok) return null;
    const x = sp.rows.find(r => r.id === mat); if (!x || !x.bags) return null;
    const k = seen[mat] = (seen[mat] || 0) + 1; const v = x.bags[k - 1]; return v == null ? null : Number(v);
  });
}
async function manExportPdf(id){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  let lib; try { lib = await loadPdfLib(); } catch (e){ return toast(e.message || 'Could not load the PDF tool'); }
  const { PDFDocument, StandardFonts, rgb } = lib, doc = await PDFDocument.create();
  const F = await doc.embedFont(StandardFonts.Helvetica), B = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, X0 = 40, X1 = W - 40, st = manStatus(m), ws = manLineWeights(m);
  const hdr = m.hdr || {}, cf = hdr.cf || [], to = (hdr.to && hdr.to.length) ? hdr.to : ['QP12060001 Cairns Regional Council', '119-145 Spence Street Cairns QLD', '+61 428777246'];
  const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'], d8 = String(m.date || '').split('-');
  const dateTxt = d8.length === 3 ? `${d8[2]}-${MON[+d8[1] - 1] || d8[1]}-${d8[0]}` : String(m.date || '');
  const k = (v, n) => v == null || isNaN(v) ? '' : String(Math.round(v * 10) / 10);
  /* processor net: on the last received line of each commodity, the total weight of that commodity */
  const mats = {}; m.lines.forEach((l, i) => { if (!l.done) return; const g = manMat(l.m) || l.m || '?'; (mats[g] = mats[g] || []).push(i); });
  const net = {}; Object.values(mats).forEach(ix => { if (ix.every(i => ws[i] != null)) net[ix[ix.length - 1]] = ix.reduce((t, i) => t + ws[i], 0); });
  const recvKg = m.lines.reduce((t, l, i) => t + (l.done && ws[i] != null ? ws[i] : 0), 0), recvN = m.lines.filter(l => l.done).length;
  const cols = [['Asset ID', 62], ['Shipper Unit Type', 55], ['Material Type', 78], ['QTY', 38], ['Gross Shipper Unit Weight (kg)', 58], ['Gross Shipper Unit Weight (kg)', 58], ['Net Shipper Unit Weight (kg)', 58], ['Notes', 108]];
  const cx = []; { let x = X0; cols.forEach(c => { cx.push(x); x += c[1]; }); cx.push(x); }
  const GREY1 = rgb(.85, .85, .85), GREY2 = rgb(.65, .65, .65), LINE = rgb(.2, .2, .2);
  const fit = (t, f, size, w) => { t = String(t == null ? '' : t); while (t.length > 1 && f.widthOfTextAtSize(t, size) > w) t = t.slice(0, -1); return t; };
  const wrap = (t, f, size, w) => { const out = []; let cur = ''; String(t || '').split(/\s+/).forEach(wd => { const tt = cur ? cur + ' ' + wd : wd; if (f.widthOfTextAtSize(tt, size) > w && cur){ out.push(cur); cur = wd; } else cur = tt; }); if (cur) out.push(cur); return out; };
  let page, y, pageNo = 0;
  const txt = (t, x, yy, o = {}) => page.drawText(String(t), { x, y: yy, size: o.size || 8, font: o.bold ? B : F, color: o.color || rgb(0, 0, 0) });
  const ctr = (t, x0, x1, yy, o = {}) => { const f = o.bold ? B : F, sz = o.size || 8, w = f.widthOfTextAtSize(String(t), sz); txt(t, x0 + (x1 - x0 - w) / 2, yy, o); };
  const rect = (x, yy, w, h, fill) => page.drawRectangle({ x, y: yy, width: w, height: h, color: fill, borderColor: LINE, borderWidth: .6 });
  const tableHead = () => {
    const h1 = 16, h2 = 46, top = y;
    rect(cx[0], top - h1, cx[5] - cx[0], h1, rgb(1, 1, 1)); ctr('CRP', cx[0], cx[5], top - 11.5, { bold: true });
    rect(cx[5], top - h1, cx[7] - cx[5], h1, GREY1); ctr('Processor', cx[5], cx[7], top - 11.5, { bold: true });
    rect(cx[7], top - h1, cx[8] - cx[7], h1, GREY2); ctr('Driver', cx[7], cx[8], top - 11.5, { bold: true });
    cols.forEach((c, i) => {
      rect(cx[i], top - h1 - h2, c[1], h2, i === 7 ? GREY2 : i >= 5 ? GREY1 : rgb(1, 1, 1));
      const lines = i === 7 ? ['Notes'] : wrap(c[0], B, 7, c[1] - 6); const ty = top - h1 - h2 / 2 + (lines.length * 8.5) / 2 - 7;
      lines.forEach((ln, j) => ctr(ln, cx[i], cx[i + 1], ty - j * 8.5, { bold: true, size: 7 }));
    });
    y = top - h1 - h2;
  };
  const newPage = first => {
    page = doc.addPage([W, H]); pageNo++; y = H - 40;
    if (!first){ txt(`Freight manifest ${m.no || m.id} (continued)`, X0, y - 6, { bold: true, size: 9 }); y -= 22; return; }
    ctr('FREIGHT MANIFEST / DELIVERY NOTE', 0, W, y - 12, { bold: true, size: 14 }); ctr(m.id, 0, W, y - 30, { bold: true, size: 9 }); y -= 48;
    const colL = X0, colR = W / 2 + 10, L = [['COLLECT FROM', 1], ...(cf.length ? cf.map(t => [t, 0]) : [[m.from || '', 0]]), ['DATE: ' + dateTxt, 0], ['USER ID: ' + (hdr.user || ''), 0]];
    const R = [['DELIVERY TO', 1], ...to.map(t => [t, 0]), ['REG NO: ' + (m.reg || ''), 0], ['LOGISTIC PROVIDER: ' + (m.provider || '') + (m.provider ? ' PTY. LTD.' : ''), 0]];
    L.forEach((r, i) => txt(fit(r[0], r[1] ? B : F, 7.5, W / 2 - 60), colL, y - i * 11, { bold: !!r[1], size: 7.5 }));
    R.forEach((r, i) => txt(fit(r[0], r[1] ? B : F, 7.5, X1 - colR), colR, y - i * 11, { bold: !!r[1], size: 7.5 }));
    y -= Math.max(L.length, R.length) * 11 + 12;
  };
  newPage(true); tableHead();
  const RH = 21;
  m.lines.forEach((l, i) => {
    if (y - RH < 50){ footerOf(); newPage(false); tableHead(); }
    const done = !!l.done, top = y;
    cols.forEach((c, j) => rect(cx[j], top - RH, c[1], RH, j === 7 ? GREY2 : j >= 5 ? GREY1 : rgb(1, 1, 1)));
    const base = top - RH / 2 - 3;
    txt(fit(l.a, F, 8, cols[0][1] - 6), cx[0] + 4, base); txt(fit(manMat(l.m) || l.m, F, 8, cols[2][1] - 6), cx[2] + 4, base);
    txt(k(l.q), cx[3] + 4, base); txt(k(l.w), cx[4] + 4, base);
    if (done){ if (ws[i] != null) txt(k(ws[i]), cx[5] + 4, base, { bold: true }); if (net[i] != null) txt(k(net[i]), cx[6] + 4, base, { bold: true }); }
    else txt('Not received', cx[7] + 4, base, { size: 7, color: rgb(.4, 0, 0) });
    y = top - RH;
  });
  function footerOf(){ txt(`Page ${pageNo}`, X1 - 110, 28, { size: 7, color: rgb(.4, .4, .4) }); }
  /* totals + signature block (needs ~170pt; start a new page if the table ran too low) */
  if (y < 190){ footerOf(); newPage(false); }
  y -= 12;
  rect(cx[0], y - 16, 270, 16, rgb(1, 1, 1)); txt(`Total Number of Shipper Units: ${m.units || m.lines.length}`, cx[0] + 4, y - 11.5, { bold: true, size: 7.5 });
  rect(cx[4], y - 16, X1 - cx[4], 16, rgb(1, 1, 1)); txt(`Gross load Weight: ${m.gross != null ? k(m.gross) : ''}`, cx[4] + 4, y - 11.5, { bold: true, size: 7.5 });
  y -= 24;
  rect(cx[0], y - 16, 270, 16, rgb(1, 1, 1)); txt(`Received: ${recvN} of ${m.lines.length} units${st.found < st.total ? ` (${st.total - st.found} not received)` : ''}`, cx[0] + 4, y - 11.5, { bold: true, size: 7.5 });
  rect(cx[4], y - 16, X1 - cx[4], 16, rgb(1, 1, 1)); txt(`Processor weight: ${k(recvKg)} kg`, cx[4] + 4, y - 11.5, { bold: true, size: 7.5 });
  y -= 24;
  const tk = [m.no ? `Manifest no ${m.no}` : '', (m.weighIn || []).length ? `Materials Various weigh-in ticket ${m.weighIn.join(', ')}` : '', (m.mandalay || []).length ? `Mandalay ticket ${m.mandalay.join(', ')}` : ''].filter(Boolean).join('   |   ');
  if (tk){ txt(fit(tk, F, 8, X1 - X0), X0, y - 4, { size: 8 }); y -= 18; }
  y -= 26; const sx = [290, 428, 472], lab = [['(Consignor Signature - Operator)', '(Date)', '(Print Name)'], ['(Driver Signature)', '(Date)', '(Print Name)'], ['(Consignee Signature - Processor)', '(Date)', '(Print Name)']];
  const sw = [130, 36, 83];
  lab.forEach((row, r) => {
    if (r === 1){ page.drawRectangle({ x: X0, y: y - 12, width: X1 - X0, height: 40, color: rgb(.83, .83, .83) }); wrap('I hereby declare that the freight has been loaded and restrained in accordance with Heavy Vehicle National Law and Chain of Responsibility regulations, and the equipment is in safe and usable condition.', F, 8, 255).forEach((ln, j) => txt(ln, X0 + 6, y + 18 - j * 9.5, { size: 8 })); }
    [0, 1, 2].forEach(c => { const x = sx[c], w = sw[c]; page.drawLine({ start: { x, y: y + 14 }, end: { x: x + w, y: y + 14 }, thickness: .8, color: rgb(.5, .5, .5) }); txt(row[c], x, y, { size: 8 }); });
    y -= 52;
  });
  const now = new Date(), p2 = n => String(n).padStart(2, '0'), ap = now.getHours() >= 12 ? 'PM' : 'AM';
  txt(`${p2(now.getDate())}/${p2(now.getMonth() + 1)}/${now.getFullYear()} ${p2(now.getHours() % 12 || 12)}:${p2(now.getMinutes())} ${ap}`, X0, 28, { size: 6 });
  ctr('www.containersforchange.com.au', 0, W, 28, { size: 6 }); txt('PH: 13 42 42', X1 - 40, 28, { size: 6 }); footerOf();
  const bytes = await doc.save(), a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  a.download = crsSafe(`Completed manifest ${m.no || String(m.id).slice(0, 8)} ${m.location || m.from || ''} ${m.date || ''}.pdf`).replace(/\s+/g, ' ');
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 3000);
  toast(st.found < st.total ? `Exported with ${st.total - st.found} line${st.total - st.found === 1 ? '' : 's'} marked Not received` : 'Completed manifest exported');
}
/* ---------- export: what is still missing on every manifest that isn't complete ---------- */
function manExportMissing(){
  if (!window.downloadXlsx) return toast('Excel export didn’t load, reload the page');
  const list = crsManifests().map(m => ({ m, st: manStatus(m) })).filter(x => x.st.found < x.st.total)
    .sort((a, b) => String(a.m.date).localeCompare(String(b.m.date)));
  if (!list.length) return toast('Every manifest is complete, nothing is missing');
  const sum = [['Missing from manifests, ' + crsD(ymd())], [], ['Date', 'Location', 'Manifest no', 'Collected from', 'Carrier', 'Lines', 'Done', 'Missing', 'Missing numbers', 'To confirm', 'To confirm numbers']];
  const det = [['Date', 'Location', 'Manifest no', 'Bag / IBC number', 'Material', 'Status']];
  let miss = 0, conf = 0;
  list.forEach(({ m, st }) => {
    const gone = [], pend = [];
    m.lines.forEach((l, i) => { if (l.done) return; (st.res[i] ? pend : gone).push(l); });
    miss += gone.length; conf += pend.length;
    const nums = a => a.map(l => l.a).join(', ');
    sum.push([{ date: m.date }, m.location || '', manNo(m), m.from || '', m.provider || '', st.total, st.found, gone.length, nums(gone), pend.length, nums(pend)]);
    gone.forEach(l => det.push([{ date: m.date }, m.location || '', manNo(m), l.a, manMat(l.m) || l.m || '', 'Missing']));
    pend.forEach(l => det.push([{ date: m.date }, m.location || '', manNo(m), l.a, manMat(l.m) || l.m || '', 'Matched, to confirm']));
  });
  sum.push([], ['Total', '', '', '', '', '', '', miss, '', conf, '']);
  window.downloadXlsx(crsSafe(`Missing from manifests - ${ymd()}.xlsx`), [
    { name: 'Missing summary', rows: sum, widths: [12, 16, 16, 30, 22, 7, 7, 9, 60, 11, 40], titleRows: [0], boldRows: [2, sum.length - 1] },
    { name: 'Every missing number', rows: det, widths: [12, 16, 16, 18, 18, 20], boldRows: [0] },
  ]);
  toast(`Exported ${miss} missing and ${conf} to confirm across ${list.length} manifest${list.length === 1 ? '' : 's'}`);
}

/* ---------- ticket numbers: Materials Various weigh-in tickets and Mandalay updates (several of each) ---------- */
const MAN_TICKETS = [['weighIn', 'Materials Various Weigh-in Ticket No'], ['mandalay', 'Updated in Mandalay Ticket No']];
function manTicketSet(id, kind, i, v, was){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  const a = m[kind] = m[kind] || [];
  if (was != null && (a[i] == null ? '' : String(a[i])) !== was) return;   // already changed (a repeated change event): ignore
  v = String(v).trim();
  if (v) a[i] = v; else a.splice(i, 1);
  m[kind] = a.filter(x => x != null && String(x).trim() !== '');
  if (!m[kind].length) delete m[kind];
  save(); render();
}
function manTicketAdd(id, kind){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  const a = (m[kind] = (m[kind] || []).filter(x => String(x).trim() !== ''));
  a.push(''); MAN_ADD[id + kind] = true; render();
  setTimeout(() => { const el = document.querySelector(`#man-${id} [data-tk="${kind}"] input:last-of-type`); if (el) el.focus(); }, 30);
}
let MAN_ADD = {};   // a blank box was just added with the +, keep it until something is typed
function manTicketsHtml(m){
  return `<div class="man-tickets noprint">${MAN_TICKETS.map(([k, label]) => {
    const a = (m[k] || []).slice(), blank = !a.length || MAN_ADD[m.id + k] && a[a.length - 1] === '';
    if (!a.length) a.push('');
    return `<div class="man-tk" data-tk="${k}"><label>${label}</label>
      <div class="man-tk-row">${a.map((v, i) => `<input value="${esc(v)}" placeholder="Ticket no" inputmode="numeric" title="${label}" onchange="manTicketSet('${m.id}','${k}',${i},this.value,this.defaultValue)">`).join('')}
        <button class="small" title="Add another ticket number" onclick="manTicketAdd('${m.id}','${k}')">+</button></div></div>`;
  }).join('')}</div>`;
}
function manNet(id, v){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  m.net = String(v).trim() === '' ? null : Math.max(0, Number(v)); save(); render();
}
function manSlide(id, mat, v){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  (m.w = m.w || {})[mat] = Number(v); save(); render();
}
function manLineW(id, i, v){
  const m = crsManifests().find(x => x.id === id); if (!m || !m.lines[i]) return;
  if (String(v).trim() === '') delete m.lines[i].aw; else m.lines[i].aw = Math.max(0, Number(v));
  save(); render();
}
function manWeightsHtml(m){
  const sp = manSplit(m), typedOf = l => l.aw != null && l.aw !== '';
  /* what is on the manifest, per material: how many bags, which have a typed weight */
  const mats = {}, glassW = []; let glassN = 0;
  m.lines.forEach(l => {
    const id = manMat(l.m);
    if (crsGroupOf(id) === 'glass'){ glassN++; if (typedOf(l)) glassW.push(Number(l.aw)); return; }
    const o = mats[id] = mats[id] || { id, n: 0, typed: [] }; o.n++; if (typedOf(l)) o.typed.push(Number(l.aw));
  });
  const order = CRS_MATS.map(c => c.id), ids = Object.keys(mats).sort((p, q) => (order.indexOf(p) + 1 || 99) - (order.indexOf(q) + 1 || 99));
  const rows = ids.map(id => {
    const o = mats[id], free = o.n - o.typed.length, x = sp.rows.find(r => r.id === id);
    const known = free ? sp.ok && x && x.bags : true;
    const bags = known ? o.typed.concat(x ? x.bags : []) : null, kg = bags ? bags.reduce((t, v) => t + v, 0) : null;
    return `<tr>
      <td><span class="crs-chip crs-${crsGroupOf(id)}">${esc(id)}</span></td>
      <td class="n">${o.n} bag${o.n === 1 ? '' : 's'}${o.typed.length ? ` <span class="muted">(${o.typed.length} typed)</span>` : ''}</td>
      <td class="crs-slcol">${free && x ? `<div class="crs-sl"><small>Lighter</small>
        <input type="range" min="0" max="${CRS_W_MAX}" step="${CRS_W_STEP}" value="${x.f}" oninput="this.nextElementSibling.nextElementSibling.textContent=this.value" onchange="manSlide('${m.id}','${esc(id)}',this.value)">
        <small>Heavier</small><span class="crs-f">${x.f}</span></div>` : '<span class="muted">All typed in</span>'}</td>
      <td class="n">${bags ? crsBagsText({ kg, bags }) : '—'}</td><td class="n"><b>${kg == null ? '—' : kgf(kg)}</b></td></tr>`;
  }).join('');
  const gToWeigh = glassN - glassW.length, gKg = glassW.reduce((t, v) => t + v, 0);
  const glass = glassN ? `<tr><td><span class="crs-chip crs-glass">Glass</span></td><td class="n">${glassN} IBC${glassN === 1 ? '' : 's'}</td>
      <td class="crs-slcol muted">${gToWeigh ? `<span class="neg">${gToWeigh} to weigh</span>, type its weight in the Weight column` : 'Weighed'}</td>
      <td class="n">${glassW.length ? crsBagsText({ kg: gKg, bags: glassW }) : '—'}</td><td class="n"><b>${glassW.length ? kgf(gKg) : '—'}</b></td></tr>` : '';
  return `<div class="panel crs-weights noprint" style="margin:0 0 10px">
    <h2>Weights (kg)</h2>
    <p class="muted" style="margin:0 0 10px">Type a weight on any line in the Weight column below when it's known (glass IBCs, or older manifests with set weights). Enter the net weight and what's left after those is divided between the other bags, rounded to the nearest ${CRS_ROUND} kg. Slide a material towards <b>Heavier</b> if its bags weigh more. The weights printed on the manifest are not used.</p>
    <div class="row" style="align-items:flex-end;margin-bottom:10px">
      <div><label>Net weight (kg)</label><input class="crs-netin" type="number" inputmode="decimal" min="0" step="1" value="${sp.net ?? ''}" placeholder="${sp.allTyped ? sp.net : 'kg'}" onchange="manNet('${m.id}',this.value)"></div>
      ${glassN ? `<div><label>− Glass</label><b style="font-size:18px">${glassW.length ? kgf(gKg) : '—'}</b></div>` : ''}
      ${sp.fixedN ? `<div><label>− Typed in</label><b style="font-size:18px">${kgf(sp.fixedKg)}</b></div>` : ''}
      <div><label>= To divide between bags</label><b style="font-size:18px">${sp.rem != null ? kgf(sp.rem) : '—'}</b></div>
    </div>
    <div class="tbl-wrap"><table>
      <thead><tr><th>Material</th><th class="n">Count</th><th class="crs-slcol">How heavy per bag</th><th class="n">Each bag</th><th class="n">Weight</th></tr></thead>
      <tbody>${rows}${glass}</tbody>
      ${sp.ok && sp.rounding ? `<tr><td colspan="4" class="muted">Rounding (bags are rounded to the nearest ${CRS_ROUND} kg)</td><td class="n muted">${sp.rounding > 0 ? '+' : '−'}${Math.abs(sp.rounding)} kg</td></tr>` : ''}
      <tfoot><tr class="tot"><td>Total</td><td></td><td class="crs-slcol"></td><td></td><td class="n">${sp.ok ? kgf(sp.net) : '—'}</td></tr></tfoot>
    </table></div>
    ${sp.ok ? '' : `<div class="crs-msg">${esc(sp.reason)}</div>`}
  </div>`;
}

/* ---------- editing a manifest (when the scan read something wrong) ---------- */
let MAN_EDIT = {}, MAN_DRAFT = {};   // manifest id -> being edited, and the copy being changed
function manEditHtml(id, d){
  const inp = (k, v, type = 'text', extra = '') => `<label class="man-f"><span>${extra}</span><input data-mf="${k}" type="${type}" value="${esc(v == null ? '' : String(v))}"></label>`;
  return `<div class="man-edit">
    <div class="man-fields">
      ${inp('no', d.no, 'text', 'Manifest no')}${inp('date', d.date, 'date', 'Date')}${inp('from', d.from, 'text', 'Collected from')}${inp('location', d.location, 'text', 'Location')}
      ${inp('provider', d.provider, 'text', 'Carrier')}${inp('reg', d.reg, 'text', 'Rego')}${inp('gross', d.gross, 'number', 'Gross load (kg)')}${inp('units', d.units, 'number', 'Units on form')}
    </div>
    <div class="tbl-wrap"><table>
      <tr><th>Asset ID</th><th>Material</th><th class="n">Qty</th><th class="n">Printed wt (kg)</th><th>Move</th><th></th></tr>
      ${d.lines.map((l, i) => `<tr>
        <td><input data-ln="${i}" data-lk="a" value="${esc(l.a)}"></td>
        <td>${manMatSelect(id, i, l.m)}</td>
        <td class="n"><input data-ln="${i}" data-lk="q" type="number" value="${l.q ?? ''}" style="width:90px"></td>
        <td class="n"><input data-ln="${i}" data-lk="w" type="number" value="${l.w ?? ''}" style="width:90px"></td>
        <td style="white-space:nowrap"><button class="small" title="Move up" ${i ? '' : 'disabled'} onclick="manLineEdit('${id}',this,'up',${i})">▲</button> <button class="small" title="Move down" ${i < d.lines.length - 1 ? '' : 'disabled'} onclick="manLineEdit('${id}',this,'down',${i})">▼</button></td>
        <td><button class="small danger" onclick="manLineEdit('${id}',this,'del',${i})">Remove</button></td>
      </tr>`).join('')}
    </table></div>
    <p><button class="small" onclick="manLineEdit('${id}',this,'add')">+ Add a line</button></p>
  </div>`;
}
/* materials a manifest line can be: the usual ones plus any added with "+ Add another material" */
const MAN_MAT_NAMES = ['PET - Clear', 'Aluminium', 'Glass - Mixed', 'Liquid Paper Board', 'HDPE', 'PET - Colour'];
const manMatNames = () => MAN_MAT_NAMES.concat((S.crsManMats || []).filter(n => !MAN_MAT_NAMES.includes(n)));
function manMatSelect(id, i, cur){
  const names = manMatNames(); cur = String(cur || '').trim();
  let pick = names.includes(cur) ? cur : '';
  if (!pick && cur){                                   // as scanned: pre-select the usual name for it
    const id2 = manMat(cur);
    pick = names.find(n => manMat(n) === id2 && CRS_MATS.some(c => c.id === id2)) || '';
  }
  const asRead = cur && !pick ? `<option value="${esc(cur)}" selected>${esc(cur)} (as scanned)</option>` : '';
  return `<select data-ln="${i}" data-lk="m" data-prev="${esc(cur)}" onchange="manMatChoose('${id}',this)">
    ${!pick && !cur ? '<option value="" selected>— choose —</option>' : ''}${asRead}
    ${names.map(n => `<option value="${esc(n)}" ${n === pick ? 'selected' : ''}>${esc(n)}</option>`).join('')}
    <option value="__add__">+ Add another material…</option></select>`;
}
function manMatChoose(id, el){
  if (el.value !== '__add__') return;
  const d = manReadDraft(id, el), i = +el.dataset.ln, name = (prompt('Name of the new material (as it appears on the manifest):') || '').trim();
  if (name){
    S.crsManMats = S.crsManMats || [];
    if (!manMatNames().some(n => n.toLowerCase() === name.toLowerCase())){ S.crsManMats.push(name); save(); }
    d.lines[i].m = manMatNames().find(n => n.toLowerCase() === name.toLowerCase());
  } else d.lines[i].m = el.dataset.prev || '';         // cancelled: keep what it was
  render();
}
function manEdit(id){
  const m = crsManifests().find(x => x.id === id); if (!m) return;
  MAN_DRAFT[id] = JSON.parse(JSON.stringify(m)); MAN_EDIT[id] = true; MAN_OPEN[id] = true; render();
}
function manCancel(id){ delete MAN_EDIT[id]; delete MAN_DRAFT[id]; render(); }
/* copy what is typed on the card into the draft, so adding or removing a line keeps the other edits */
function manReadDraft(id, el){
  const d = MAN_DRAFT[id], card = el.closest('.man-card'), num = v => v === '' || v == null ? null : Number(v);
  card.querySelectorAll('[data-mf]').forEach(f => { const k = f.dataset.mf; d[k] = ['gross', 'units'].includes(k) ? num(f.value) : f.value.trim(); });
  card.querySelectorAll('[data-ln]').forEach(f => { const l = d.lines[+f.dataset.ln]; if (l) l[f.dataset.lk] = ['q', 'w'].includes(f.dataset.lk) ? num(f.value) : f.value.trim(); });
  return d;
}
function manLineEdit(id, el, what, i){
  const d = manReadDraft(id, el);
  if (what === 'add') d.lines.push({ a: '', m: '', q: null, w: null });
  else if (what === 'up' || what === 'down'){
    const j = what === 'up' ? i - 1 : i + 1;
    if (j >= 0 && j < d.lines.length) [d.lines[i], d.lines[j]] = [d.lines[j], d.lines[i]];
  } else d.lines.splice(i, 1);
  render();
}
function manSave(id, el){
  const d = manReadDraft(id, el), m = crsManifests().find(x => x.id === id); if (!m) return;
  d.lines = d.lines.filter(l => l.a || l.m);      // drop blank lines
  if (!d.lines.length) return toast('A manifest needs at least one line');
  d.lines.forEach(l => { if (l.w == null) l.w = 0; if (l.q == null) l.q = 0; });
  Object.assign(m, d, { id: m.id, file: m.file, addedAt: m.addedAt });
  delete MAN_EDIT[id]; delete MAN_DRAFT[id];
  save(); render(); toast('Manifest saved');
}
