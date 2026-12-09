'use strict';
// Settings → the office's case types, steps and lists (owners and admins). Checks every
// change; saved in lib/store.js settings, which override lib/library.js.

const { FIELDS, GROUPS, DEFAULT_TYPES, DEFAULT_MATCATS, SHADES } = require('./library');
const { OUT_DEFAULT } = require('./extras');

const bad = (m) => Object.assign(new Error(m), { code: 'bad_input' });
const lines = (text, max, each = 120) => String(text || '').split(/\r?\n/).map((l) => l.replace(/[\u0000-\u001f]/g, '').trim().slice(0, each)).filter(Boolean).slice(0, max);
const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, max);

const current = (st) => ({
  types: Array.isArray(st.types) && st.types.length ? st.types : DEFAULT_TYPES,
  outSteps: Array.isArray(st.outSteps) ? st.outSteps : OUT_DEFAULT,
  matcats: Array.isArray(st.matcats) && st.matcats.length ? st.matcats : DEFAULT_MATCATS,
  shades: Array.isArray(st.shades) && st.shades.length ? st.shades : SHADES,
  defaultDoctor: Number(st.defaultDoctor) || null,
  // Ryan, 2026-12-07: in-house cases made before October and received in Open Dental are done.
  inHouseDoneBefore: st.inHouseDoneBefore === '' ? '' : st.inHouseDoneBefore || '2026-10-01',
});

function slug(name, taken) {
  const base = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'type';
  let id = base; let n = 2;
  while (taken.has(id)) id = `${base}-${n++}`;
  return id;
}

/** One case type from its form: name, group, steps (one per line), fields (checkboxes). */
function typeFromForm(form, id) {
  const name = clean(form.get('name'), 80);
  if (!name) throw bad('Give the case type a name.');
  const group = GROUPS.includes(form.get('group')) ? form.get('group') : 'Other';
  const steps = lines(form.get('steps'), 40);
  const fields = Object.keys(FIELDS).filter((k) => form.get('f_' + k) === 'on');
  return { id, name, group, fields, steps };
}

/** Apply one Settings form. what: type | addtype | typeon | deltype | outsteps | materials | shades | doctor | reset */
function applySettings(st, what, form, { doctors = [], labs = [] } = {}) {
  const cur = current(st);
  const next = { ...st };
  if (what === 'type') {
    const id = String(form.get('id') || '');
    const i = cur.types.findIndex((t) => t.id === id);
    if (i < 0) throw bad('That case type is gone. Reload the page.');
    const types = cur.types.slice();
    types[i] = { ...typeFromForm(form, id), ...(cur.types[i].off ? { off: true } : {}) };
    if (types.some((t, j) => j !== i && t.name.toLowerCase() === types[i].name.toLowerCase())) throw bad('Another case type already has that name.');
    next.types = types;
    return { settings: next, message: `Saved ${types[i].name}.` };
  }
  if (what === 'addtype') {
    const types = cur.types.slice();
    const t = typeFromForm(form, slug(form.get('name'), new Set(types.map((x) => x.id))));
    if (types.some((x) => x.name.toLowerCase() === t.name.toLowerCase())) throw bad('A case type already has that name.');
    if (types.length >= 80) throw bad('That is a lot of case types; remove one first.');
    next.types = [...types, t];
    return { settings: next, message: `Added ${t.name}.` };
  }
  if (what === 'typeon') {
    // On/off switches (Ryan, 2026-12-08): an off type isn't offered for new cases; cases that have it keep it.
    const on = form.get('on') === '1';
    const group = form.get('group');
    const ids = group ? cur.types.filter((t) => (t.group || 'Other') === group).map((t) => t.id) : [String(form.get('id') || '')];
    if (!ids.length || !ids.every((id) => cur.types.some((t) => t.id === id))) throw bad('That case type is gone. Reload the page.');
    const types = cur.types.map((t) => (ids.includes(t.id) ? (on ? (({ off, ...rest }) => rest)(t) : { ...t, off: true }) : t));
    if (!types.some((t) => !t.off)) throw bad('Keep at least one case type on.');
    next.types = types;
    const name = group ? `every ${group} type` : cur.types.find((t) => t.id === ids[0]).name;
    return { settings: next, message: `Turned ${on ? 'on' : 'off'} ${name}.` };
  }
  if (what === 'deltype') {
    const id = String(form.get('id') || '');
    const t = cur.types.find((x) => x.id === id);
    if (!t) throw bad('That case type is gone. Reload the page.');
    if (cur.types.length <= 1) throw bad('Keep at least one case type.');
    next.types = cur.types.filter((x) => x.id !== id);
    return { settings: next, message: `Removed ${t.name}. Cases that had it keep their checklist; pick a new type on them when you like.` };
  }
  if (what === 'outsteps') {
    next.outSteps = lines(form.get('steps'), 40);
    return { settings: next, message: 'Saved the outside-lab steps.' };
  }
  if (what === 'materials') {
    next.matcats = cur.matcats.map((c) => ({ ...c, items: form.has('m_' + c.id) ? lines(form.get('m_' + c.id), 200) : c.items }));
    return { settings: next, message: 'Saved the materials.' };
  }
  if (what === 'shades') {
    const shades = lines(form.get('shades'), 100, 20);
    if (!shades.length) throw bad('Keep at least one shade.');
    next.shades = shades;
    return { settings: next, message: 'Saved the shades.' };
  }
  if (what === 'doctor') {
    const n = Number(form.get('doctor'));
    if (n && !doctors.some((d) => d.provNum === n)) throw bad('Pick a doctor from the list.');
    next.defaultDoctor = n || undefined;
    return { settings: next, message: n ? 'Saved the default doctor.' : 'No default doctor.' };
  }
  if (what === 'donebefore') {
    const d = String(form.get('date') || '');
    if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad('Pick a date.');
    next.inHouseDoneBefore = d;
    return { settings: next, message: d ? 'Saved the date for older cases made here.' : 'Older cases made here are no longer counted as delivered.' };
  }
  if (what === 'inhouse') {
    if (!labs.length) throw bad('Open Dental\'s labs can\'t be read right now. Try again in a moment.');
    next.inHouseLabs = form.getAll('lab').filter((l) => labs.includes(l));
    return { settings: next, message: 'Saved which labs are made here.' };
  }
  if (what === 'office') {
    next.officeName = clean(form.get('officeName'), 80) || undefined;
    return { settings: next, message: 'Saved the office name for lab slips.' };
  }
  if (what === 'reset') {
    const part = form.get('part');
    if (part === 'types') delete next.types;
    else if (part === 'outsteps') delete next.outSteps;
    else if (part === 'materials') delete next.matcats;
    else if (part === 'shades') delete next.shades;
    else if (part === 'inhouse') delete next.inHouseLabs;
    else throw bad('Nothing to reset.');
    return { settings: next, message: 'Back to the standard list.' };
  }
  throw bad('Unknown setting.');
}

module.exports = { current, applySettings, typeFromForm };
