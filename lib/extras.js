'use strict';
// The tracker's own fields on a case (lib/store.js), checked and changed here. Same
// shape as the Hostinger app's cases, so the import carries them over as they are:
//   type, teeth[], fields{}, steps[{ l, done, by, at }], notes, rush, hold, remake, remakeReason,
//   labNo, tracking, comms[{ at, by, text }], log[{ at, by, what }]

const { FIELDS, DEFAULT_TYPES, DEFAULT_OUT, DEF_MAT } = require('./library');
const { MAX_TEXT } = require('./store');

// Labs made here, until Settings → Labs made here says otherwise: "In-House", "IN-HOUSE NIGHTGUARD", "TDC IMPLANT CROWN"…
const IN_HOUSE = /in[\s-]?house|cerec|^tdc\b/i;
/** Outside-lab steps that Open Dental doesn't already keep (it has sent, received, checked). */
const OUT_DEFAULT = DEFAULT_OUT.filter((s) => !/shipped|back in office|checked/i.test(s));

const types = (settings) => (Array.isArray(settings.types) && settings.types.length ? settings.types : DEFAULT_TYPES);
const outSteps = (settings) => (Array.isArray(settings.outSteps) ? settings.outSteps : OUT_DEFAULT);
const isInHouse = (labName, settings = {}) => (Array.isArray(settings.inHouseLabs) ? settings.inHouseLabs.includes(String(labName || '')) : IN_HOUSE.test(String(labName || '')));

/** Where a case stands, the Hostinger app's way: cases made here go by their steps; outside-lab
 * cases by Open Dental's sent / received / checked. Ready wins over late. */
function caseState(c, e, settings, today) {
  const inHouse = isInHouse(c.lab, settings);
  const steps = (e && e.steps) || [];
  const allDone = steps.length > 0 && steps.every((x) => x.done);
  const ready = Boolean(c.checked) || (inHouse && allDone);
  const late = !ready && Boolean(c.due) && c.due < today && (inHouse || !c.received);
  const group = ready ? 'ready' : late ? 'late' : inHouse ? (steps.some((x) => x.done) ? 'making' : 'tostart') : c.received ? 'tocheck' : c.sent ? 'atlab' : 'notsent';
  return { inHouse, ready, late, group, allDone };
}
const typeOf = (settings, id) => types(settings).find((t) => t.id === id) || null;

const clean = (v, max = 200) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);

/** "3, 14-15, A" → [3, 14, 15, "A"]; Universal numbers 1–32 and primary A–T only. */
function parseTeeth(text) {
  const out = [];
  for (const part of String(text || '').split(/[\s,;#]+/).filter(Boolean)) {
    const r = /^(\d{1,2})-(\d{1,2})$/.exec(part);
    if (r) {
      const a = Number(r[1]); const b = Number(r[2]);
      if (a < 1 || b > 32 || a > b || b - a > 31) return null;
      for (let n = a; n <= b; n++) out.push(n);
    } else if (/^\d{1,2}$/.test(part) && Number(part) >= 1 && Number(part) <= 32) out.push(Number(part));
    else if (/^[A-Ta-t]$/.test(part)) out.push(part.toUpperCase());
    else return null;
  }
  return [...new Set(out)].slice(0, 32);
}
const teethLabel = (teeth) => (Array.isArray(teeth) ? teeth.map((t) => (typeof t === 'number' ? `#${t}` : t)).join(', ') : '');

/** The checklist a case should have: its type's steps in-house, the outside list otherwise. Done steps are kept by name. */
function stepsFor(extras, settings, inHouse) {
  const t = typeOf(settings, extras.type);
  const names = inHouse ? (t ? t.steps : []) : outSteps(settings);
  const old = new Map((extras.steps || []).map((s) => [s.l, s]));
  return names.map((l) => {
    const s = old.get(l);
    return s && s.done ? { l, done: true, by: s.by || '', at: s.at || 0 } : { l, done: false };
  });
}

/** A case's extras ready to show: steps filled in even if never saved. */
function view(extras, settings, inHouse) {
  const e = extras ? { ...extras } : {};
  e.steps = Array.isArray(e.steps) && e.steps.length ? e.steps : stepsFor(e, settings, inHouse);
  e.fields = e.fields || {};
  e.comms = e.comms || [];
  e.teeth = e.teeth || [];
  return e;
}

/** Save the Case details form. Returns { extras, changed[] } or throws { code: 'bad_input' }. */
function applyDetails(extras, form, { settings, inHouse, by, at }) {
  const bad = (m) => { throw Object.assign(new Error(m), { code: 'bad_input' }); };
  const e = { ...extras };
  const changed = [];
  const set = (k, v, label) => { if (JSON.stringify(e[k] ?? '') !== JSON.stringify(v ?? '')) { e[k] = v; changed.push(label); } };

  const typeId = clean(form.get('type'), 40);
  if (typeId && !typeOf(settings, typeId)) bad('Unknown case type.');
  const typeChanged = (e.type || '') !== typeId;
  set('type', typeId || undefined, 'case type');
  const t = typeOf(settings, typeId);

  const teeth = parseTeeth(form.get('teeth'));
  if (teeth === null) bad('Teeth: use tooth numbers 1–32 or letters A–T, like "3, 14-15".');
  set('teeth', teeth, 'teeth');

  const fields = {};
  for (const k of (t ? t.fields : ['shade', 'material'])) {
    if (!FIELDS[k]) continue;
    const v = clean(form.get('f_' + k), 120);
    if (!v) continue;
    if (FIELDS[k].opts && !FIELDS[k].opts.includes(v)) bad(`${FIELDS[k].label}: pick one of the choices.`);
    if (FIELDS[k].num && !/^\d{1,2}(\.\d{1,2})?$/.test(v)) bad(`${FIELDS[k].label}: a number, like 4.1.`);
    fields[k] = v;
  }
  // A new case type fills in its usual material if none was chosen (as the Hostinger app does).
  if (typeChanged && t && !fields.material && t.fields.includes('material') && DEF_MAT[t.id] && DEF_MAT[t.id][1]) fields.material = DEF_MAT[t.id][1];
  set('fields', fields, 'details');

  set('rush', form.get('rush') === 'on' || undefined, 'rush');
  set('hold', form.get('hold') === 'on' || undefined, 'on hold');
  const remake = form.get('remake') === 'on';
  set('remake', remake || undefined, 'remake');
  set('remakeReason', remake ? clean(form.get('remakeReason'), 200) || undefined : undefined, 'remake reason');
  set('labNo', clean(form.get('labNo'), 60) || undefined, 'lab case #');
  set('tracking', clean(form.get('tracking'), 80) || undefined, 'tracking #');
  set('notes', clean(form.get('notes'), MAX_TEXT) || undefined, 'notes');

  if (typeChanged) e.steps = stepsFor(e, settings, inHouse);
  if (changed.length) e.log = [...(e.log || []), { at, by, what: `Changed ${changed.join(', ')}` }].slice(-200);
  return { extras: e, changed };
}

/** Tick or untick step i. */
function setChecked(extras, i, done, { settings, inHouse, by, at }) {
  const e = { ...extras };
  e.steps = Array.isArray(e.steps) && e.steps.length ? e.steps.map((s) => ({ ...s })) : stepsFor(e, settings, inHouse);
  const s = e.steps[i];
  if (!s) throw Object.assign(new Error('No such step.'), { code: 'bad_input' });
  if (Boolean(s.done) === done) return { extras: e, changed: false };
  e.steps[i] = done ? { l: s.l, done: true, by, at } : { l: s.l, done: false };
  e.log = [...(e.log || []), { at, by, what: `${done ? 'Checked' : 'Unchecked'} "${s.l}"` }].slice(-200);
  return { extras: e, changed: true };
}

/** Add a lab message (a call, an email, what the lab said). */
function addComm(extras, text, { by, at }) {
  const t = clean(text, 2000);
  if (!t) throw Object.assign(new Error('Write the message first.'), { code: 'bad_input' });
  return { ...extras, comms: [...(extras.comms || []), { at, by, text: t }].slice(-200) };
}

module.exports = { caseState, IN_HOUSE, types, typeOf, outSteps, isInHouse, parseTeeth, teethLabel, stepsFor, view, applyDetails, setChecked, addComm, OUT_DEFAULT };
