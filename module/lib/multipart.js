'use strict';
// A small multipart/form-data reader for the one upload the module takes: the Hostinger
// app's backup file on Settings → Import. Text fields and files, size-limited.
// (Same approach as the Dashboard's lib/multipart.js.)

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = []; let over = false;
    req.on('data', (c) => { size += c.length; if (size > limit) over = true; else chunks.push(c); });
    req.on('end', () => (over ? reject(Object.assign(new Error('too big'), { code: 'too_big' })) : resolve(Buffer.concat(chunks))));
    req.on('error', reject);
  });
}

/** { fields: { name: value }, files: { name: { filename, data: Buffer } } } */
async function readMultipart(req, limit) {
  const ct = String(req.headers['content-type'] || '');
  const m = /^multipart\/form-data;.*boundary=(?:"([^"]{1,70})"|([^\s;]{1,70}))/i.exec(ct);
  if (!m) { await readBody(req, limit); return { fields: {}, files: {} }; }
  const boundary = Buffer.from(`--${m[1] || m[2]}`);
  const body = await readBody(req, limit);
  const fields = {}; const files = {};
  let pos = body.indexOf(boundary);
  while (pos !== -1) {
    const start = pos + boundary.length;
    if (body.slice(start, start + 2).toString() === '--') break;
    const headEnd = body.indexOf('\r\n\r\n', start);
    if (headEnd === -1) break;
    const head = body.slice(start + 2, headEnd).toString('utf8');
    const next = body.indexOf(boundary, headEnd);
    if (next === -1) break;
    const data = body.slice(headEnd + 4, next - 2);
    const name = /name="([^"]{1,64})"/i.exec(head)?.[1];
    const filename = /filename="([^"]{0,200})"/i.exec(head)?.[1];
    if (name) {
      if (filename !== undefined) files[name] = { filename, data };
      else fields[name] = data.toString('utf8');
    }
    pos = next;
  }
  return { fields, files };
}

module.exports = { readMultipart, readBody };
