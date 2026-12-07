'use strict';
// Case photos: kept in the module's data folder (data/photos/<LabCaseNum>/<id>.<ext>,
// /config/data/photos on TrueNAS), never on Hostinger and never in logs. JPEG, PNG and
// WebP only (checked by their first bytes, not the name); 12 MB each, 30 per case.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_PER_CASE = 30;
const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function kindOf(buf) {
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 8 && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length > 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

function createPhotos({ dir }) {
  const root = path.join(dir, 'photos');
  const caseDir = (num) => {
    const n = Number(num);
    if (!Number.isInteger(n) || n < 1) throw Object.assign(new Error('Bad case number'), { code: 'bad_input' });
    return path.join(root, String(n));
  };
  /** [{ id, ext, bytes, at }] newest first. */
  function list(num) {
    const d = caseDir(num);
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).map((f) => /^([0-9a-f]{16})\.(jpg|png|webp)$/.exec(f)).filter(Boolean).map((m) => {
      const st = fs.statSync(path.join(d, m[0]));
      return { id: m[1], ext: m[2], bytes: st.size, at: st.mtimeMs };
    }).sort((a, b) => b.at - a.at);
  }
  /** Add a photo. fromId: a stable id for imported photos, so importing twice adds nothing. Returns the id, or null if already there. */
  function add(num, buf, fromId) {
    const bad = (m) => { throw Object.assign(new Error(m), { code: 'bad_input' }); };
    if (!buf || !buf.length) bad('Choose a photo first.');
    if (buf.length > MAX_BYTES) bad('That photo is over 12 MB.');
    const ext = kindOf(buf);
    if (!ext) bad('Only JPEG, PNG or WebP photos. On an iPhone, Settings → Camera → Formats → Most Compatible.');
    const id = fromId ? crypto.createHash('sha256').update('hostinger-photo:' + fromId).digest('hex').slice(0, 16) : crypto.randomBytes(8).toString('hex');
    const have = list(num);
    if (fromId && have.some((x) => x.id === id)) return null;
    if (have.length >= MAX_PER_CASE) bad(`This case already has ${MAX_PER_CASE} photos. Delete one first.`);
    const d = caseDir(num);
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(d, `${id}.${ext}`), buf, { mode: 0o600 });
    return id;
  }
  function get(num, id) {
    if (!/^[0-9a-f]{16}$/.test(String(id))) return null;
    const p = list(num).find((x) => x.id === id);
    return p ? { type: TYPES[p.ext], data: fs.readFileSync(path.join(caseDir(num), `${p.id}.${p.ext}`)) } : null;
  }
  function remove(num, id) {
    const p = list(num).find((x) => x.id === id);
    if (!p) return false;
    fs.unlinkSync(path.join(caseDir(num), `${p.id}.${p.ext}`));
    return true;
  }
  return { list, add, get, remove };
}

module.exports = { createPhotos, kindOf, MAX_BYTES, MAX_PER_CASE };
