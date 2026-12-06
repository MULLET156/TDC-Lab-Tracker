'use strict';
// Everything the Lab Tracker module reads from Open Dental, through the gateway only
// (CONTRACT §7), with the shared core/ code.
//
// Open Dental data stays in memory, briefly (CONTRACT §1): a small cache of report
// answers for CACHE_MS, never written to disk, cleared when the demo/real check fails
// (lib/demo.js), when the gateway switches between demo and real, or on a recheck.
//
// Reports used (opendental-claude core/reports.js, the "lab" gateway preset):
//   lab_cases_open   open lab cases (not yet checked) with the linked seat appointment

const { createClient } = require('../vendor/opendental-core/odclient');
const { runReport } = require('../vendor/opendental-core/reports');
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

/** "Smith, J." from LName / FName: the minimum on screen. */
function shortName(lname, fname) {
  const l = String(lname || '').trim();
  const f = String(fname || '').trim();
  if (!l && !f) return 'Patient';
  return f ? `${l}, ${f[0].toUpperCase()}.` : l;
}

/** One row of lab_cases_open, as the pages and tiles use it. */
function caseFromRow(r) {
  return {
    labCaseNum: Number(r.LabCaseNum),
    patNum: Number(r.PatNum),
    patient: shortName(r.LName, r.FName),
    lab: String(r.Lab || ''),
    provNum: Number(r.ProvNum) || null,
    created: odDay(r.DateTimeCreated),
    sent: odDay(r.DateTimeSent),
    due: odDay(r.DateTimeDue),
    received: odDay(r.DateTimeRecd),
    aptNum: Number(r.AptNum) || null,
    seat: odDateTime(r.SeatAppt),
    seatDone: Number(r.AptStatus) === 2,
    status: String(r.Status || ''),
    overdue: Number(r.Overdue) === 1,
    seatRisk: Number(r.SeatRisk) === 1,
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

  /** Open lab cases (not yet checked in Open Dental). Throws { code: 'paused' } when patient pages must stop. */
  async function openCases() {
    const g = await ready();
    if (!g.ok) throw Object.assign(new Error(g.reason), { code: isOff() ? 'off' : 'paused' });
    const rows = await cached('lab_cases_open', { days_ahead: 7, limit: 2000 });
    return rows.map(caseFromRow);
  }

  return { checkNow, recheck, ready, setGatewayKey, isOff, openCases, guard: () => ({ ...guard }) };
}

module.exports = { createData, caseFromRow, shortName, odDay, odDateTime };
