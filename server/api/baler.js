'use strict';
/* Reads the "MRF - Previous Day Paper Baler Totals" report (the one-page PDF emailed out at 8:21am).
   The PDF is turned into text with pdftotext (apt install poppler-utils) and the lines read as  "<product name>   <bales>".  */
const { execFile } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const MONTHS = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };

function parseBaler(text) {
  const m = /Baler totals for\s+(\d{1,2})-([A-Za-z]{3})-(\d{4})/i.exec(String(text || ''));
  if (!m || !MONTHS[m[2].toUpperCase()]) return null;
  const date = m[3] + '-' + String(MONTHS[m[2].toUpperCase()]).padStart(2, '0') + '-' + m[1].padStart(2, '0');
  const products = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const l = /^\s*(\S.*?)\s{2,}(-|\d+)\s*$/.exec(raw); if (!l) continue;
    if (/^Product$/i.test(l[1]) || /^\*/.test(l[1])) continue;
    let name = l[1].replace(/\s+Product Coun(t)?$/i, '').replace(/\s+/g, ' ').trim();
    if (/^Paper Baler All Products/i.test(name)) name = 'Paper Baler All Products';
    if (l[2] === '-') continue;                                      // '-' means the SCADA had no data for that tag
    products[name] = +l[2];
  }
  return Object.keys(products).length ? { date, products } : null;
}

function pdfText(buf) {
  return new Promise((ok, no) => {
    const f = path.join(os.tmpdir(), 'baler-' + process.pid + '-' + Date.now() + '.pdf');
    fs.writeFile(f, buf, err => {
      if (err) return no(err);
      execFile('pdftotext', ['-layout', f, '-'], { timeout: 15000, maxBuffer: 2e6 }, (e, out) => { fs.unlink(f, () => {}); e ? no(Object.assign(new Error('Could not read the PDF (is poppler-utils installed on the Pi?)'), { code: 500 })) : ok(out); });
    });
  });
}
module.exports = { parseBaler, pdfText };
