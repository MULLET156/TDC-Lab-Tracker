'use strict';
// The Lab Tracker's own data: what Open Dental doesn't keep (case type, teeth, shade and
// other details, the step checklist with who checked each step, notes, lab messages,
// history) and the module's settings. One JSON file, data/lab.json (TrueNAS:
// /config/data/lab.json), keyed by Open Dental's LabCaseNum. No names, birth dates or
// other patient details are copied here: those stay in Open Dental.
//
// Writes go to a temporary file first and are then renamed over the old one, so a crash
// never leaves half a file. The previous copy is kept as lab.json.bak.

const fs = require('node:fs');
const path = require('node:path');

const MAX_TEXT = 4000;
const MAX_LIST = 200;

function createStore({ dir, now = () => Date.now() }) {
  const file = path.join(dir, 'lab.json');
  let doc = { version: 1, cases: {}, settings: {} };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!parsed || parsed.version !== 1 || typeof parsed.cases !== 'object') throw new Error(`${file} is not a Lab Tracker data file.`);
    doc = { version: 1, cases: parsed.cases || {}, settings: parsed.settings || {} };
  }

  function save() {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(doc), { mode: 0o600 });
    if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`);
    fs.renameSync(tmp, file);
  }

  const key = (num) => String(Number(num));
  /** The extras for one case (a copy), or null. */
  function getCase(num) {
    const c = doc.cases[key(num)];
    return c ? JSON.parse(JSON.stringify(c)) : null;
  }
  /** Change one case's extras with fn(extras) and save. Returns the new extras. */
  function updateCase(num, fn) {
    const k = key(num);
    if (!/^[1-9][0-9]{0,9}$/.test(k)) throw Object.assign(new Error('Bad case number'), { code: 'bad_input' });
    const cur = doc.cases[k] ? JSON.parse(JSON.stringify(doc.cases[k])) : {};
    const next = fn(cur) || cur;
    next.updatedAt = now();
    doc.cases[k] = next;
    save();
    return getCase(k);
  }
  const allCases = () => JSON.parse(JSON.stringify(doc.cases));
  const settings = () => JSON.parse(JSON.stringify(doc.settings));
  function setSettings(fn) {
    doc.settings = fn(settings()) || doc.settings;
    save();
    return settings();
  }
  return { file, getCase, updateCase, allCases, settings, setSettings };
}

module.exports = { createStore, MAX_TEXT, MAX_LIST };
