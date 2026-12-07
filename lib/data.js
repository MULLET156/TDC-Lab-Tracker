'use strict';
// Everything the Lab Tracker module reads from Open Dental, through the gateway only
// (CONTRACT §7), with the shared core/ code.
//
// Open Dental data stays in memory, briefly (CONTRACT §1): a small cache of report
// answers for CACHE_MS, never written to disk, cleared when the demo/real check fails
// (lib/demo.js), when the gateway switches between demo and real, or on a recheck.
//
// Reports used (opendental-claude core/reports.js, the "lab" gateway preset):
//   lab_cases_for_sync  open lab cases plus those checked in the last KEEP_DAYS days, with
//                       the seat appointment and its status (the "Ready to deliver" group)
// API reads (lab preset): labcases/{n}, patients/{n} (name only), laboratories, providers,
// appointments/{n}. Writes: the shared od_update_lab_case_status tool (checks the case
// belongs to the patient, keeps the steps in order, and reads the case back).

const { createClient } = require('../vendor/opendental-core/odclient');
const { runReport } = require('../vendor/opendental-core/reports');
const { buildLabTools } = require('../vendor/opendental-core/lab-tools');
const { checkOpenDental } = require('./demo');

const CACHE_MS = 60 * 1000;
const CHECK_EVERY_MS = 5 * 60 * 1000;
const CACHE_MAX = 100;

/** Open Dental's "no date" is 0001-01-01; anything before 1880 means not set. */
function odDay(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v || ''));
  if (!m || Number(m[1]) < 1880) return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}
function odDateTime(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(v || ''));
  if (!m || Number(m[1]) < 1880) return null;
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
}

/** "J. Smith" from FName / LName (DESIGN.md §5): the minimum on screen. */
function shortName(lname, fname) {
  const l = String(lname || '').trim();
  const f = String(fname || '').trim();
  if (!l && !f) return 'Patient';
  return f ? `${f[0].toUpperCase()}. ${l}`.trim() : l;
}

const APT_STATUS = { 1: 'Scheduled', 2: 'Complete', 3: 'UnschedList', 5: 'Broken', 6: 'Planned' };
const aptStatusName = (v) => (typeof v === 'string' && !/^\d+$/.test(v) ? v : APT_STATUS[Number(v)] || '');

/** A doctor's name for screens: "Dr. Millet" from a provider row, never just the code. */
function doctorName(p) {
  if (!p) return '';
  const l = String(p.LName || '').trim();
  if (l && String(p.IsSecondary) !== 'true' && p.IsSecondary !== true) return `Dr. ${l}`;
  return [p.FName, p.LName].map((x) => String(x || '').trim()).filter(Boolean).join(' ') || String(p.Abbr || '');
}

const KEEP_DAYS = 30;
const SINCE_YEARS = 3;

/** One row of lab_cases_for_sync (or lab_cases_open), as the pages and tiles use it. */
function caseFromRow(r) {
  const lname = r.LastName !== undefined ? r.LastName : r.LName;
  const fname = r.FirstInitial !== undefined ? r.FirstInitial : r.FName;
  const aptStatus = r.SeatStatus !== undefined ? r.SeatStatus : r.AptStatus;
  return {
    labCaseNum: Number(r.LabCaseNum),
    patNum: Number(r.PatNum),
    patient: shortName(lname, fname),
    lastName: String(lname || '').trim(),
    lab: String(r.Lab || ''),
    provNum: Number(r.ProvNum) || null,
    created: odDay(r.DateTimeCreated),
    sent: odDay(r.DateTimeSent),
    due: odDay(r.DateTimeDue),
    received: odDay(r.DateTimeRecd),
    checked: odDay(r.DateTimeChecked),
    aptNum: Number(r.AptNum) || null,
    seat: odDateTime(r.SeatAppt),
    seatDone: aptStatusName(aptStatus) === 'Complete',
    cancelled: Number(r.Cancelled) === 1,
  };
}

function createData({ gatewayUrl, gatewayKey, demoOnly, client, now = () => Date.now(), log = () => {} }) {
  // The gateway key can change while running (Dashboard → /config/shared/module.env, CONTRACT §8).
  // No key = the module is switched off in the Dashboard: no client, no Open Dental calls.
  const makeClient = (key) => (key ? createClient({ gatewayUrl: gatewayUrl || 'http://127.0.0.1:8787', gatewayKey: key, timeoutMs: 20000 }) : null);
  let key = client ? 'given' : String(gatewayKey || '').trim();
  let od = client || makeClient(key);
  const onlyDemo = Boolean(demoOnly);
  const cache = new Map();
  const guard = { ok: false, reason: 'Not checked yet', checkedAt: 0, gateway: null };
  let checking = null;

  /** New key from the Dashboard: new client, nothing cached from the old one, check demo/real again. */
  function setGatewayKey(next) {
    next = String(next || '').trim();
    if (client || next === key) return false;
    key = next;
    od = makeClient(key);
    cache.clear();
    Object.assign(guard, { ok: false, reason: key ? 'Not checked yet' : 'Switched off', checkedAt: 0, gateway: null });
    return true;
  }
  const isOff = () => !od;

  async function checkNow() {
    if (checking) return checking;
    if (!od) {
      cache.clear();
      Object.assign(guard, { ok: false, reason: 'Switched off', checkedAt: now(), gateway: null });
      return guard;
    }
    checking = (async () => {
      try {
        const { health: h, kind } = await checkOpenDental(od, onlyDemo);
        if (guard.gateway && guard.gateway.opendental !== kind) cache.clear(); // demo ↔ real: nothing from the other one
        Object.assign(guard, { ok: true, reason: '', gateway: { version: h.version, opendental: kind } });
      } catch (e) {
        guard.ok = false;
        guard.reason = e && e.code === 'unreachable' ? 'The Open Dental gateway is not responding.' : String((e && e.message) || 'Open Dental check failed');
        guard.gateway = null;
        cache.clear(); // never keep data from a gateway we no longer trust
        log({ time: new Date(now()).toISOString(), event: 'opendental_check_failed', code: (e && e.code) || 'error' });
      } finally {
        guard.checkedAt = now();
        checking = null;
      }
      return guard;
    })();
    return checking;
  }

  /** CONTRACT §10 recheck file: forget every Open Dental answer and check demo/real again. */
  async function recheck() {
    cache.clear();
    guard.checkedAt = 0;
    return checkNow();
  }

  async function ready() {
    if (!guard.checkedAt || now() - guard.checkedAt > CHECK_EVERY_MS || (!guard.ok && now() - guard.checkedAt > 30 * 1000)) await checkNow();
    return guard;
  }

  function cached(name, params) {
    const k = name + ' ' + JSON.stringify(params);
    const hit = cache.get(k);
    if (hit && now() - hit.at < CACHE_MS) return hit.value;
    let value;
    try {
      if (!od) return Promise.reject(Object.assign(new Error('Switched off'), { code: 'off' }));
      value = runReport(od, name, params).then((r) => r.rows);
    } catch (e) {
      value = Promise.reject(e);
    }
    value.catch(() => cache.delete(k));
    for (const [ck, v] of cache) if (now() - v.at >= CACHE_MS) cache.delete(ck);
    while (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
    cache.set(k, { at: now(), value });
    return value;
  }

  /** Open lab cases, and checked ones until delivered (up to KEEP_DAYS). Throws { code: 'paused' } when patient pages must stop. */
  async function openCases() {
    const g = await ready();
    if (!g.ok) throw Object.assign(new Error(g.reason), { code: isOff() ? 'off' : 'paused' });
    const since = new Date(now() - SINCE_YEARS * 365 * 864e5).toISOString().slice(0, 10);
    const rows = await cached('lab_cases_for_sync', { since, keep_days: KEEP_DAYS, limit: 2000 });
    // Checked and its seat appointment is done: delivered, off the board.
    // Off the board: cancelled in Open Dental, or delivered, i.e. its seat appointment is Complete
    // (seated, whether or not anyone marked it received or checked).
    return rows.map(caseFromRow).filter((c) => !c.cancelled && !c.seatDone);
  }

  /** The client, only when the demo/real check allows patient data right now. */
  async function live() {
    const g = await ready();
    if (!g.ok) throw Object.assign(new Error(g.reason), { code: isOff() ? 'off' : 'paused' });
    return od;
  }

  /** A short-lived cached API read (labs and providers change rarely). */
  function cachedGet(apiPath) {
    const k = 'GET ' + apiPath;
    const hit = cache.get(k);
    if (hit && now() - hit.at < CACHE_MS * 10) return hit.value;
    const value = od.getAll(apiPath).then((r) => r.rows);
    value.catch(() => cache.delete(k));
    cache.set(k, { at: now(), value });
    return value;
  }

  /** One lab case with what the case page shows. null when Open Dental has no such case. */
  async function caseDetail(num) {
    const o = await live();
    let c;
    try { c = await o.request('GET', `/labcases/${num}`); } catch (e) { if (e && (e.status === 404 || e.code === 'not_found')) return null; throw e; }
    if (!c || typeof c !== 'object' || Array.isArray(c) || !Number(c.LabCaseNum)) return null;
    const [pat, labs, provs, apt] = await Promise.all([
      o.request('GET', `/patients/${Number(c.PatNum)}`).catch(() => null),
      cachedGet('/laboratories').catch(() => []),
      cachedGet('/providers').catch(() => []),
      Number(c.AptNum) ? o.request('GET', `/appointments/${Number(c.AptNum)}`).catch(() => null) : null,
    ]);
    const lab = labs.find((l) => Number(l.LaboratoryNum) === Number(c.LaboratoryNum)) || null;
    const prov = provs.find((p) => Number(p.ProvNum) === Number(c.ProvNum)) || null;
    return {
      labCaseNum: Number(c.LabCaseNum),
      patNum: Number(c.PatNum),
      // One patient open: the full name is allowed (DESIGN.md §5), preferred name first.
      patient: pat ? [String(pat.Preferred || '').trim() || String(pat.FName || '').trim(), String(pat.LName || '').trim()].filter(Boolean).join(' ') || 'Patient' : 'Patient',
      lab: lab ? String(lab.Description || '') : '',
      labPhone: lab ? String(lab.Phone || '') : '',
      doctor: doctorName(prov),
      created: odDay(c.DateTimeCreated),
      sent: odDateTime(c.DateTimeSent),
      due: odDay(c.DateTimeDue),
      received: odDateTime(c.DateTimeRecd),
      checked: odDateTime(c.DateTimeChecked),
      instructions: String(c.Instructions || ''),
      aptNum: Number(c.AptNum) || null,
      seat: apt ? odDateTime(apt.AptDateTime) : null,
      seatStatus: apt ? aptStatusName(apt.AptStatus) : '',
    };
  }

  /**
   * Record a step (sent | received | checked) in Open Dental at `when` (office time,
   * "yyyy-MM-dd HH:mm"). The shared tool reads the case back; anything else is an error.
   */
  /**
   * Cancel a case in Open Dental: lab cases are never deleted, so "CANCELLED – <why>" goes at the
   * top of its instructions (the shared od_update_lab_case tool checks the patient and reads it back).
   */
  async function cancelCase(num, patNum, line) {
    const o = await live();
    const cur = await o.request('GET', `/labcases/${Number(num)}`);
    if (!cur || Number(cur.PatNum) !== Number(patNum)) throw Object.assign(new Error('That lab case is not this patient\'s.'), { code: 'bad_input' });
    const old = String(cur.Instructions || '').trim();
    const text = (old ? `${line}\n${old}` : line).slice(0, 4900);
    const tool = buildLabTools(o, { allowWrites: true }).find((t) => t.name === 'od_update_lab_case');
    await tool.run({ pat_num: patNum, lab_case_num: num, instructions: text });
    const back = await o.request('GET', `/labcases/${Number(num)}`);
    if (!back || !String(back.Instructions || '').startsWith(line)) throw Object.assign(new Error('Open Dental did not keep the change.'), { code: 'not_applied' });
    cache.clear();
    return true;
  }

  async function setStep(num, patNum, step, when) {
    const o = await live();
    const tool = buildLabTools(o, { allowWrites: true }).find((t) => t.name === 'od_update_lab_case_status');
    const result = await tool.run({ pat_num: patNum, lab_case_num: num, step, when });
    cache.clear(); // the board and tiles show the change at once
    return result;
  }

  /** Every lab case of one patient (the import's matching). */
  async function labCasesFor(patNum) {
    const o = await live();
    return (await o.getAll('/labcases', { PatNum: Number(patNum) })).rows.filter((r) => r && r.LabCaseNum);
  }
  /** Open Dental's labs (LaboratoryNum, Description, Phone). */
  async function labs() {
    await live();
    return cachedGet('/laboratories');
  }

  /** The Labs page: labs, their turnarounds, and how they did in the last year (lab_turnaround). */
  async function labsOverview(today) {
    const o = await live();
    const from = `${Number(today.slice(0, 4)) - 1}${today.slice(4)}`;
    const [labList, turns, perf] = await Promise.all([
      cachedGet('/laboratories'),
      cachedGet('/labturnarounds').catch(() => []),
      runReport(o, 'lab_turnaround', { from, to: today }).then((r) => r.rows || []).catch(() => []),
    ]);
    return labList.filter((l) => l && String(l.IsHidden) !== 'true' && l.IsHidden !== true).map((l) => {
      const name = String(l.Description || '').trim();
      const p = perf.find((x) => String(x.Lab || '').trim() === name) || null;
      return {
        num: Number(l.LaboratoryNum), name,
        phone: String(l.Phone || '').trim(), fax: String(l.Fax || '').trim(), email: String(l.Email || '').trim(),
        address: [l.Address, l.City, [l.State, l.Zip].filter(Boolean).join(' ')].map((x) => String(x || '').trim()).filter(Boolean).join(', '),
        services: turns.filter((t) => Number(t.LaboratoryNum) === Number(l.LaboratoryNum)).map((t) => ({ name: String(t.Description || ''), days: Number(t.DaysActual) || Number(t.DaysPublished) || null })),
        year: p ? { cases: Number(p.Cases) || 0, avg: p.AvgDays === null ? null : Number(p.AvgDays), max: Number(p.MaxDays) || 0, late: Number(p.ReturnedLate) || 0 } : null,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * The Hostinger sync's case keys ("od-" + 24 hex) → LabCaseNum, from the gateway
   * (lab_sync_keys). null when the gateway can't (no LAB_SYNC_SECRET there).
   */
  async function syncKeys(keys) {
    const o = await live();
    const out = new Map();
    for (let i = 0; i < keys.length; i += 2000) {
      let r;
      try { r = await o.action('lab_sync_keys', { keys: keys.slice(i, i + 2000) }); } catch (e) {
        if (e && (e.code === 'not_configured' || e.status === 503 || e.status === 403 || e.status === 404)) return null;
        throw e;
      }
      for (const m of (r && r.matches) || []) if (m && m.key && Number(m.labCaseNum)) out.set(String(m.key), Number(m.labCaseNum));
    }
    return out;
  }

  /** Patients for the New case search: "smi" or "smi, j" (last, first). Name and birth date only. */
  async function searchPatients(q) {
    const o = await live();
    const [last, first] = String(q || '').split(',').map((x) => x.trim());
    if (!last || last.length < 2) return [];
    const rows = (await o.getAll('/patients', { LName: last.slice(0, 40), FName: first ? first.slice(0, 40) : undefined, hideInactive: true }, { limit: 25 })).rows;
    return rows.filter((r) => r && r.PatNum).map((r) => ({
      patNum: Number(r.PatNum),
      name: [String(r.Preferred || '').trim() || String(r.FName || '').trim(), String(r.LName || '').trim()].filter(Boolean).join(' '),
      born: odDay(r.Birthdate),
    }));
  }

  /** One patient's name for the New case form (null if Open Dental has no such patient). */
  async function patientName(patNum) {
    const o = await live();
    const r = await o.request('GET', `/patients/${Number(patNum)}`).catch((e) => { if (e && e.status === 404) return null; throw e; });
    if (!r || !Number(r.PatNum)) return null;
    return { patNum: Number(r.PatNum), name: [String(r.Preferred || '').trim() || String(r.FName || '').trim(), String(r.LName || '').trim()].filter(Boolean).join(' '), born: odDay(r.Birthdate) };
  }

  /** The patient's Scheduled appointments from today on (a seat appointment to link). */
  async function upcomingAppointments(patNum, today) {
    const o = await live();
    const rows = (await o.getAll('/appointments', { PatNum: Number(patNum) }, { limit: 200 })).rows;
    return rows
      .filter((a) => a && aptStatusName(a.AptStatus) === 'Scheduled' && odDay(a.AptDateTime) && odDay(a.AptDateTime) >= today)
      .map((a) => ({ aptNum: Number(a.AptNum), at: odDateTime(a.AptDateTime), what: String(a.ProcDescript || '').slice(0, 80) }))
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, 10);
  }

  /** Providers who can be the doctor on a case (not hidden), doctors first. */
  async function doctors() {
    await live();
    const rows = await cachedGet('/providers');
    return rows
      .filter((p) => p && String(p.IsHidden) !== 'true' && p.IsHidden !== true)
      .map((p) => ({ provNum: Number(p.ProvNum), name: doctorName(p), secondary: String(p.IsSecondary) === 'true' || p.IsSecondary === true }))
      .sort((a, b) => Number(a.secondary) - Number(b.secondary) || a.name.localeCompare(b.name));
  }

  /**
   * Create a lab case in Open Dental with the shared od_create_lab_case tool (it checks the
   * lab and that a seat appointment is the patient's Scheduled one), then read it back.
   */
  async function createCase(a) {
    const o = await live();
    const tool = buildLabTools(o, { allowWrites: true }).find((t) => t.name === 'od_create_lab_case');
    const res = await tool.run(a);
    const made = res && res.results;
    const num = Number(made && made.LabCaseNum);
    if (!num) throw Object.assign(new Error('Open Dental did not return the new lab case. Check Open Dental before trying again, so it isn\'t made twice.'), { code: 'not_applied' });
    const back = await o.request('GET', `/labcases/${num}`);
    if (!back || Number(back.PatNum) !== Number(a.pat_num) || Number(back.LaboratoryNum) !== Number(a.lab_num)) {
      throw Object.assign(new Error(`Open Dental's lab case ${num} doesn't match what was sent. Check it in Open Dental.`), { code: 'not_applied' });
    }
    cache.clear();
    return num;
  }

  /**
   * "Lab case ready to deliver (lab)" on the seat appointment's note, by the gateway's
   * lab_ready_note action (it checks the case is Checked and linked to that Scheduled,
   * future appointment of the patient, adds the line once and reads it back).
   * Returns { added } ; throws when it was not done.
   */
  async function readyNote(num, patNum, aptNum) {
    const o = await live();
    const r = await o.action('lab_ready_note', { PatNum: Number(patNum), AptNum: Number(aptNum), LabCaseNum: Number(num) });
    if (!r || !r.note) throw Object.assign(new Error('The gateway did not confirm the note.'), { code: 'not_applied' });
    return { added: Boolean(r.note.added) };
  }

  return { checkNow, recheck, ready, setGatewayKey, isOff, openCases, caseDetail, setStep, cancelCase, readyNote, labsOverview, labCasesFor, labs, syncKeys, searchPatients, patientName, upcomingAppointments, doctors, createCase, guard: () => ({ ...guard }) };
}

module.exports = { createData, caseFromRow, shortName, odDay, odDateTime, doctorName };
