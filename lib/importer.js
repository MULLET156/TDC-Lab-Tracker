'use strict';
// Moving the Hostinger app's data into the module (one time, at the switch).
//
// Input: the Hostinger app's own "Full backup (.json)" (Setup → Backup, import & export;
// app "tdc-lab-cases", version 1). The module never connects to Hostinger.
//
// Each tracker case is matched to an Open Dental lab case. Cases the old lab sync made
// (id "od-…") are looked up by key through the gateway (lab_sync_keys) when it can; the
// rest by the same patient number, then the lab and the dates (sent, due, received,
// checked, created). Matched cases bring
// their own fields (case type, teeth, details, checklist, notes, lab messages, history)
// into lib/store.js under the LabCaseNum. Names, chart numbers and birth dates are NOT
// copied: those stay in Open Dental. Lab website logins are not copied either.
//   - open cases with no match are listed, to be matched by hand (or left);
//   - delivered or cancelled cases with no match stay behind on Hostinger.

const { odDay } = require('./data');

const KEEP = ['type', 'teeth', 'fields', 'steps', 'notes', 'rush', 'remake', 'remakeReason', 'labNo', 'tracking', 'comms', 'log'];
const { IN_HOUSE } = require('./extras');
const CLOSED = new Set(['delivered', 'cancelled']);
const MAX_CASES = 50000;

function bad(message) { return Object.assign(new Error(message), { code: 'bad_input' }); }

/** Read and check a backup file. Returns { cases[], labsById, settings, exportedAt }. */
function parseBackup(buf) {
  let d;
  try { d = JSON.parse(Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf)); } catch { throw bad("That file isn't a valid backup (it isn't JSON)."); }
  if (!d || d.app !== 'tdc-lab-cases') throw bad("That file isn't a Lab Tracker backup. In the Hostinger app use Setup → Backup, import & export → Full backup (.json).");
  if (d.version !== 1) throw bad(`This backup is version ${d.version}; the module reads version 1.`);
  if (!Array.isArray(d.cases) || d.cases.length > MAX_CASES) throw bad('The backup has no case list, or too many cases.');
  const labsById = {};
  for (const l of Array.isArray(d.labs) ? d.labs : []) if (l && l.id) labsById[l.id] = { name: String(l.name || '').trim() };
  const t = d.types || {};
  const lists = d.lists || {};
  const settings = {};
  if (Array.isArray(t.types) && t.types.length) settings.types = t.types.filter((x) => x && typeof x.id === 'string' && Array.isArray(x.steps)).map((x) => ({ id: x.id.slice(0, 40), name: String(x.name || x.id).slice(0, 80), group: String(x.group || 'Other').slice(0, 40), fields: (x.fields || []).filter((f) => typeof f === 'string').slice(0, 20), steps: x.steps.map((s) => String(s).slice(0, 120)).slice(0, 40) }));
  // Open Dental keeps sent, received and checked: those outside-lab steps aren't copied.
  if (Array.isArray(t.outSteps)) settings.outSteps = t.outSteps.map((s) => String(s).slice(0, 120)).filter((s) => !/shipped|back in office|checked/i.test(s)).slice(0, 40);
  if (t.fieldDefs && typeof t.fieldDefs === 'object') settings.fieldDefs = t.fieldDefs;
  if (Array.isArray(lists.shades)) settings.shades = lists.shades.map((s) => String(s).slice(0, 20)).slice(0, 100);
  if (Array.isArray(lists.matCats)) settings.matcats = lists.matCats.filter((c) => c && c.id).map((c) => ({ id: String(c.id).slice(0, 40), name: String(c.name || c.id).slice(0, 80), items: (c.items || []).map((i) => String(i).slice(0, 120)).slice(0, 200) }));
  if (Array.isArray(lists.remakeReasons)) settings.remakeReasons = lists.remakeReasons.map((s) => String(s).slice(0, 120)).slice(0, 50);
  return { cases: d.cases.filter((c) => c && typeof c === 'object'), labsById, settings, exportedAt: String(d.exportedAt || '') };
}

/** "J. Smith", for the preview only (never stored). */
function shortPatient(name) {
  const n = String(name || '').trim();
  if (!n) return 'Patient';
  if (n.includes(',')) { const [l, f] = n.split(',').map((x) => x.trim()); return f ? `${f[0].toUpperCase()}. ${l}` : l; }
  return n;
}

const dayOf = (v) => (typeof v === 'number' ? new Date(v).toISOString().slice(0, 10) : odDay(v));
const daysApart = (a, b) => Math.abs((new Date(`${a}T12:00:00Z`) - new Date(`${b}T12:00:00Z`)) / 864e5);

/** How well a tracker case fits an Open Dental lab case. 0 = not at all. */
function score(tc, labName, inHouse, row, odLabName) {
  if (Number(row.PatNum) !== Number(tc.patNum)) return 0;
  let s = 1;
  if (labName && odLabName && labName.toLowerCase() === odLabName.toLowerCase()) s += 3;
  else if (inHouse && IN_HOUSE.test(odLabName || '')) s += 2;
  const last = (tc.od && tc.od.last) || {};
  for (const [mine, theirs] of [[last.sent || tc.sentAt, row.DateTimeSent], [last.due || tc.due, row.DateTimeDue], [last.received, row.DateTimeRecd], [last.checked, row.DateTimeChecked]]) {
    const a = dayOf(mine); const b = odDay(theirs);
    if (a && b && a === b) s += 2;
  }
  const made = tc.createdAt ? dayOf(Number(tc.createdAt)) : null;
  const odMade = odDay(row.DateTimeCreated);
  if (made && odMade) { const d = daysApart(made, odMade); if (d <= 1) s += 2; else if (d <= 7) s += 1; }
  return s;
}

/**
 * Match every tracker case to an Open Dental lab case.
 * od: { labCasesFor(patNum) → rows, labs() → rows }. Calls Open Dental once per patient.
 * progress(done, total) is called as patients are looked up.
 */
async function planImport(backup, od, { has = () => false, progress = () => {} } = {}) {
  const odLabs = await od.labs();
  const labName = new Map(odLabs.map((l) => [Number(l.LaboratoryNum), String(l.Description || '').trim()]));
  const byPatient = new Map();
  for (const tc of backup.cases) {
    const pn = Number(tc.patNum);
    if (Number.isInteger(pn) && pn > 0) (byPatient.get(pn) || byPatient.set(pn, []).get(pn)).push(tc);
  }
  const usedTc = new Set(); const usedRow = new Set(); const matched = [];
  // 1. The sync's own keys, when the gateway can map them (exact).
  const keyed = backup.cases.filter((tc) => /^od-[0-9a-f]{24}$/.test(String(tc.id || '')));
  const map = keyed.length && od.syncKeys ? await od.syncKeys(keyed.map((tc) => tc.id)) : null;
  for (const tc of keyed) {
    const num = map && map.get(tc.id);
    if (!num || usedRow.has(num)) continue;
    usedTc.add(tc); usedRow.add(num);
    matched.push({ tc, labCaseNum: num, already: has(num), by: 'key' });
  }
  // 2. Everything else: patient number, lab and dates.
  const pairs = [];
  let n = 0;
  for (const [pn, list] of byPatient) {
    if (list.every((tc) => usedTc.has(tc))) { progress(++n, byPatient.size); continue; }
    const rows = (await od.labCasesFor(pn)).filter((r) => !usedRow.has(Number(r.LabCaseNum)));
    for (const tc of list) {
      if (usedTc.has(tc)) continue;
      const last = (tc.od && tc.od.last) || {};
      const inHouse = tc.lab === 'inhouse' || Boolean(last.labIn);
      const name = String(last.lab || (backup.labsById[tc.lab] || {}).name || '').trim();
      for (const row of rows) {
        const sc = score(tc, name, inHouse, row, labName.get(Number(row.LaboratoryNum)));
        if (sc >= (String(tc.id || '').startsWith('od-') ? 4 : 3)) pairs.push({ tc, row, sc });
      }
    }
    progress(++n, byPatient.size);
  }
  // Best pairs first; each tracker case and each Open Dental case is used once.
  pairs.sort((a, b) => b.sc - a.sc);
  for (const p of pairs) {
    if (usedTc.has(p.tc) || usedRow.has(Number(p.row.LabCaseNum))) continue;
    const rival = pairs.find((q) => q !== p && q.tc === p.tc && q.sc === p.sc && !usedRow.has(Number(q.row.LabCaseNum)));
    if (rival) continue; // two equally good Open Dental cases: leave it for a person to pick
    usedTc.add(p.tc); usedRow.add(Number(p.row.LabCaseNum));
    matched.push({ tc: p.tc, labCaseNum: Number(p.row.LabCaseNum), already: has(Number(p.row.LabCaseNum)), by: 'dates' });
  }
  const unmatched = backup.cases.filter((tc) => !usedTc.has(tc));
  const open = unmatched.filter((tc) => !CLOSED.has(tc.state));
  return {
    matched,
    needsMatch: open.map((tc) => ({ tc, why: Number(tc.patNum) > 0 ? 'No matching lab case in Open Dental' : 'No Open Dental patient number' })),
    leftBehind: unmatched.length - open.length,
    keys: map ? 'used' : keyed.length ? 'not_available' : 'none',
    total: backup.cases.length,
    settings: backup.settings,
  };
}

/** The module's fields for one imported case. */
function extrasFrom(tc, { by, at }) {
  const e = {};
  for (const k of KEEP) if (tc[k] !== undefined && tc[k] !== null && tc[k] !== '') e[k] = JSON.parse(JSON.stringify(tc[k]));
  if (!Array.isArray(e.teeth)) delete e.teeth;
  if (!Array.isArray(e.steps)) delete e.steps;
  else e.steps = e.steps.filter((s) => s && typeof s.l === 'string').map((s) => (s.done ? { l: s.l, done: true, by: String(s.by || ''), at: Number(s.at) || 0 } : { l: s.l, done: false }));
  if (e.fields && typeof e.fields !== 'object') delete e.fields;
  if (tc.state === 'hold') e.hold = true;
  if (tc.state === 'delivered') e.delivered = Number(tc.deliveredAt) || at;
  e.log = [...(Array.isArray(e.log) ? e.log : []), { at, by, what: 'Imported from the Hostinger app' }].slice(-200);
  return e;
}

module.exports = { parseBackup, planImport, extrasFrom, shortPatient, score };
