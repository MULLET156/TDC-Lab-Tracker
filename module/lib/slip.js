'use strict';
// The lab slip as a real PDF (US Letter), written directly with built-ins: the same slip as
// the Hostinger app's "Lab slip (PDF)". Rows are [label, value] pairs; empty values are left out.

function slipPDF({ title, printed, rows, steps }) {
  const W = 612; const H = 792; const M = 48; const pages = []; let ops = []; let y = H - M;
  const pe = (v) => String(v ?? '').replace(/[–—]/g, '-').replace(/[·•]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/→/g, '->').replace(/[^\x20-\x7e]/g, '?').replace(/([()\\])/g, '\\$1');
  const txt = (x, yy, v, sz, b) => ops.push(`BT /${b ? 'F2' : 'F1'} ${sz} Tf ${x} ${yy.toFixed(1)} Td (${pe(v)}) Tj ET`);
  const ln = (x1, y1, x2, y2) => ops.push(`${x1} ${y1.toFixed(1)} m ${x2} ${y2.toFixed(1)} l S`);
  const box = (x, yy, w, h) => ops.push(`${x} ${yy.toFixed(1)} ${w} ${h} re S`);
  const wrap = (v, sz, w) => {
    const cap = Math.max(8, Math.floor(w / (sz * 0.52))); const out = [];
    for (const para of String(v ?? '').split(/\n/)) {
      let cur = '';
      for (const word of para.split(/\s+/)) {
        if (!word) continue;
        if (cur && (cur + ' ' + word).length > cap) { out.push(cur); cur = word; } else cur = cur ? cur + ' ' + word : word;
        while (cur.length > cap) { out.push(cur.slice(0, cap)); cur = cur.slice(cap); }
      }
      out.push(cur);
    }
    return out.length ? out : [''];
  };
  const room = (h) => { if (y - h < M) { pages.push(ops); ops = []; y = H - M; } };
  txt(M, y - 14, title, 18, true); y -= 22;
  txt(M, y - 10, 'Printed ' + printed, 9); y -= 24;
  ops.push('0.5 w');
  const LW = 150; const TW = W - 2 * M;
  for (const [k, v] of rows.filter((r) => r[1])) {
    const lines = wrap(v, 11, TW - LW - 12); const h = Math.max(1, lines.length) * 14 + 8;
    room(h);
    box(M, y - h, TW, h); ln(M + LW, y, M + LW, y - h); txt(M + 6, y - 15, k, 11, true);
    lines.forEach((l, i) => txt(M + LW + 6, y - 15 - i * 14, l, 11, k === 'Rush'));
    y -= h;
  }
  if (steps && steps.length) {
    y -= 18; room(20); txt(M, y - 12, 'Steps', 13, true); y -= 22;
    for (const s of steps) {
      room(18); box(M, y - 11, 10, 10);
      if (s.done) { ln(M + 2, y - 6, M + 4.5, y - 9); ln(M + 4.5, y - 9, M + 9, y - 2); }
      txt(M + 18, y - 10, s.l + (s.done && s.by ? '   - ' + s.by + (s.when ? ' ' + s.when : '') : ''), 11); y -= 17;
    }
  }
  pages.push(ops);
  const objs = ['<< /Type /Catalog /Pages 2 0 R >>', null, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'];
  const kids = [];
  for (const pg of pages) {
    const body = pg.join('\n');
    objs.push(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`);
    const cn = objs.length;
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${cn} 0 R >>`);
    kids.push(objs.length + ' 0 R');
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n'; const off = [];
  objs.forEach((o, i) => { off.push(Buffer.byteLength(out, 'latin1')); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xr = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + off.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

module.exports = { slipPDF };
