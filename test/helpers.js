'use strict';
// Test helpers: a fake Open Dental gateway with invented patients, and a way to
// call the module the way the Dashboard does (signed). Fake data only.
const http = require('node:http');
const crypto = require('node:crypto');
const { tdcSignature } = require('../lib/tdc-verify');
const { createApp } = require('../lib/app');
const { createData } = require('../lib/data');
const { createStore } = require('../lib/store');
const { createPhotos } = require('../lib/photos');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SECRET = crypto.randomBytes(32).toString('hex');
const TODAY = '2026-11-16'; // a Monday
const NOW = new Date('2026-11-16T18:00:00Z'); // 10 am in Los Angeles
const KEY = 'odg_test_key_for_unit_tests_0001';
const Z = '0001-01-01 00:00:00';

// Invented people only.
function fakeRows(name) {
  if (name === 'lab_turnaround') return [{ Lab: 'Smile Lab', Cases: 12, AvgDays: 7.5, MaxDays: 14, ReturnedLate: 2 }];
  if (name === 'lab_cases_for_sync') {
    // The report's own columns (opendental-claude core/reports.js).
    return baseRows().map((r) => ({ LabCaseNum: r.LabCaseNum, PatNum: r.PatNum, FirstInitial: r.FName[0], LastName: r.LName, LaboratoryNum: r.Lab === 'In-house' ? 2 : 1, Lab: r.Lab, Provider: 'DOC1', DateTimeCreated: r.DateTimeCreated, DateTimeSent: r.DateTimeSent, DateTimeDue: r.DateTimeDue, DateTimeRecd: r.DateTimeRecd, DateTimeChecked: r.DateTimeChecked || Z, AptNum: r.AptNum, SeatAppt: r.SeatAppt, SeatStatus: r.AptStatus, Cancelled: r.Cancelled || 0 }));
  }
  return null;
}
function baseRows() {
  return [
    // late: due Nov 13, not received
    { LabCaseNum: 701, PatNum: 9001, LName: 'Sampleton', FName: 'Bea', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-02 09:00:00', DateTimeSent: '2026-11-03 10:00:00', DateTimeDue: '2026-11-13 00:00:00', DateTimeRecd: Z, AptNum: 501, SeatAppt: '2026-11-17 09:00:00', AptStatus: 1, Status: 'at_lab', Overdue: 1, SeatRisk: 1 },
    // due this week (Thu), at the lab
    { LabCaseNum: 702, PatNum: 9002, LName: 'Testerson', FName: 'Al', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-10 09:00:00', DateTimeSent: '2026-11-10 10:00:00', DateTimeDue: '2026-11-19 00:00:00', DateTimeRecd: Z, AptNum: 0, SeatAppt: null, AptStatus: null, Status: 'at_lab', Overdue: 0, SeatRisk: 0 },
    // received, not checked
    { LabCaseNum: 703, PatNum: 9003, LName: 'Mockford', FName: 'Cy', Lab: 'In-house', ProvNum: 1, DateTimeCreated: '2026-11-09 09:00:00', DateTimeSent: '2026-11-09 10:00:00', DateTimeDue: '2026-11-14 00:00:00', DateTimeRecd: '2026-11-14 15:00:00', AptNum: 503, SeatAppt: '2026-11-18 10:00:00', AptStatus: 1, Status: 'received_not_checked', Overdue: 0, SeatRisk: 0 },
    // not sent, no due date
    { LabCaseNum: 704, PatNum: 9004, LName: 'Dummer', FName: 'Di', Lab: 'Smile Lab', ProvNum: 2, DateTimeCreated: '2026-11-16 08:00:00', DateTimeSent: Z, DateTimeDue: Z, DateTimeRecd: Z, AptNum: 0, SeatAppt: null, AptStatus: null, Status: 'not_sent', Overdue: 0, SeatRisk: 0 },
    // checked, seat appointment still to come: Ready to deliver
    { LabCaseNum: 705, PatNum: 9005, LName: 'Placeholder', FName: 'Pia', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-01 09:00:00', DateTimeSent: '2026-11-02 10:00:00', DateTimeDue: '2026-11-10 00:00:00', DateTimeRecd: '2026-11-10 12:00:00', DateTimeChecked: '2026-11-11 08:00:00', AptNum: 505, SeatAppt: '2026-11-20 09:00:00', AptStatus: 1 },
    // cancelled in Open Dental: not on the board
    { LabCaseNum: 708, PatNum: 9008, LName: 'Voided', FName: 'Val', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-03 09:00:00', DateTimeSent: Z, DateTimeDue: Z, DateTimeRecd: Z, AptNum: 0, SeatAppt: null, AptStatus: null, Cancelled: 1 },
    // checked and seated: delivered, not on the board
    { LabCaseNum: 706, PatNum: 9006, LName: 'Gone', FName: 'Gus', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-10-01 09:00:00', DateTimeSent: '2026-10-02 10:00:00', DateTimeDue: '2026-10-10 00:00:00', DateTimeRecd: '2026-10-10 12:00:00', DateTimeChecked: '2026-10-11 08:00:00', AptNum: 506, SeatAppt: '2026-10-15 09:00:00', AptStatus: 2 },
  ];
}

// The same invented cases as API records (labcases/{n}) plus their patients, labs, providers, appointments.
function fakeApi() {
  const cases = {};
  for (const r of baseRows()) {
    cases[r.LabCaseNum] = { LabCaseNum: r.LabCaseNum, PatNum: r.PatNum, LaboratoryNum: r.Lab === 'In-house' ? 2 : 1, ProvNum: r.ProvNum, AptNum: r.AptNum, PlannedAptNum: 0, DateTimeCreated: r.DateTimeCreated, DateTimeSent: r.DateTimeSent, DateTimeDue: r.DateTimeDue, DateTimeRecd: r.DateTimeRecd, DateTimeChecked: r.DateTimeChecked || Z, Instructions: r.LabCaseNum === 701 ? 'Zirconia crown #3, shade A2' : '' };
  }
  const patients = Object.fromEntries(baseRows().map((r) => [r.PatNum, { PatNum: r.PatNum, LName: r.LName, FName: r.FName, Preferred: '', Birthdate: '1970-01-01' }]));
  return {
    cases,
    patients,
    labs: [{ LaboratoryNum: 1, Description: 'Smile Lab', Phone: '(555) 010-0000', Email: 'cases@example.com', Address: '1 Example St', City: 'Exampleton', State: 'OR', Zip: '97000' }, { LaboratoryNum: 2, Description: 'In-house', Phone: '' }],
    providers: [{ ProvNum: 1, Abbr: 'DOC1', FName: 'Pat', LName: 'Example', IsSecondary: 'false' }, { ProvNum: 2, Abbr: 'HYG1', FName: 'Hy', LName: 'Gienist', IsSecondary: 'true' }],
    appointments: { 501: { AptNum: 501, PatNum: 9001, AptDateTime: '2026-11-17 09:00:00', AptStatus: 'Scheduled' }, 503: { AptNum: 503, PatNum: 9003, AptDateTime: '2026-11-18 10:00:00', AptStatus: 'Scheduled' } },
    failPut: false,
    ignorePut: false,
  };
}

/** A pretend gateway. opendental: "demo" | "real" | "not-set" (CONTRACT §1). */
function startFakeGateway({ opendental = 'demo' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://gw');
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (url.pathname === '/health') return send(200, { ok: true, version: '0.38.1', opendental: server.opendental });
      if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: { message: 'bad key' } });
      const od = url.pathname.match(/^\/v1\/od(\/.*)$/);
      if (od) {
        const api = server.api;
        calls.push({ method: req.method, path: od[1], body: body ? JSON.parse(body) : null });
        let m2;
        if (req.method === 'GET' && (m2 = od[1].match(/^\/labcases\/(\d+)$/))) return api.cases[m2[1]] ? send(200, api.cases[m2[1]]) : send(404, { error: { message: 'not found' } });
        if (req.method === 'PUT' && (m2 = od[1].match(/^\/labcases\/(\d+)$/))) {
          if (api.failPut) return send(500, { error: { message: 'Open Dental is busy' } });
          if (!api.ignorePut) Object.assign(api.cases[m2[1]], JSON.parse(body));
          return send(200, { ok: true });
        }
        if (req.method === 'GET' && (m2 = od[1].match(/^\/patients\/(\d+)$/))) return send(200, api.patients[m2[1]]);
        if (req.method === 'GET' && (m2 = od[1].match(/^\/appointments\/(\d+)$/))) return send(200, api.appointments[m2[1]]);
        if (req.method === 'GET' && od[1] === '/laboratories') return send(200, api.labs);
        if (req.method === 'GET' && od[1] === '/labturnarounds') return send(200, [{ LabTurnaroundNum: 1, LaboratoryNum: 1, Description: 'Zirconia crown', DaysPublished: 10, DaysActual: 8 }]);
        if (req.method === 'GET' && (m2 = od[1].match(/^\/laboratories\/(\d+)$/))) { const l = api.labs.find((x) => String(x.LaboratoryNum) === m2[1]); return l ? send(200, l) : send(404, { error: { message: 'not found' } }); }
        if (req.method === 'GET' && od[1] === '/patients') {
          const ln = String(url.searchParams.get('LName') || '').toLowerCase();
          return send(200, Object.values(api.patients).filter((x) => x.LName.toLowerCase().startsWith(ln)));
        }
        if (req.method === 'GET' && od[1] === '/appointments') return send(200, Object.values(api.appointments).filter((x) => String(x.PatNum) === url.searchParams.get('PatNum')));
        if (req.method === 'POST' && od[1] === '/labcases') {
          const b = JSON.parse(body);
          if (api.failPost) return send(500, { error: { message: 'Open Dental is busy' } });
          const n = 800 + Object.keys(api.cases).length;
          api.cases[n] = { LabCaseNum: n, PlannedAptNum: 0, AptNum: 0, DateTimeSent: Z, DateTimeDue: Z, DateTimeRecd: Z, DateTimeChecked: Z, Instructions: '', ...b };
          return send(201, api.cases[n]);
        }
        if (req.method === 'GET' && od[1] === '/labcases') return send(200, Object.values(api.cases).filter((c) => String(c.PatNum) === url.searchParams.get('PatNum')));
        if (req.method === 'GET' && od[1] === '/providers') return send(200, api.providers);
        return send(403, { error: { message: 'not allowed' } });
      }
      if (url.pathname === '/v1/actions/lab_ready_note') {
        const b = JSON.parse(body || '{}');
        calls.push({ action: 'lab_ready_note', body: b });
        if (server.noteFails) return send(403, { error: { code: 'forbidden', message: 'That appointment is not Scheduled.' } });
        const c = server.api.cases[b.LabCaseNum];
        const added = !server.notesDone.has(b.LabCaseNum);
        server.notesDone.add(b.LabCaseNum);
        return send(200, { action: 'lab_ready_note', note: { PatNum: b.PatNum, AptNum: b.AptNum, LabCaseNum: b.LabCaseNum, AptDateTime: '2026-11-18 10:00:00', text: 'Lab case ready to deliver (In-house)', added, checked: c && c.DateTimeChecked } });
      }
      if (url.pathname === '/v1/actions/lab_sync_keys') {
        const keys = (JSON.parse(body || '{}').keys) || [];
        calls.push({ action: 'lab_sync_keys', count: keys.length });
        if (!server.syncKeys) return send(503, { error: { code: 'not_configured', message: 'LAB_SYNC_SECRET is not set on this gateway.' } });
        return send(200, { action: 'lab_sync_keys', matches: keys.filter((k) => server.syncKeys[k]).map((k) => ({ key: k, labCaseNum: server.syncKeys[k] })), unmatched: keys.filter((k) => !server.syncKeys[k]).length });
      }
      const m = url.pathname.match(/^\/v1\/reports\/([a-z0-9_]+)$/);
      if (!m) return send(403, { error: { message: 'not allowed' } });
      const params = (body && JSON.parse(body).params) || {};
      calls.push({ report: m[1], params });
      const rows = fakeRows(m[1], params);
      if (!rows) return send(403, { error: { message: 'not allowed for this key' } });
      return send(200, { report: m[1], count: rows.length, truncated: false, rows });
    });
  });
  server.opendental = opendental;
  server.api = fakeApi();
  server.notesDone = new Set();
  server.calls = calls;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startModule({ gateway, gatewayUrl, demoOnly = true, gatewayKey = KEY } = {}) {
  const logs = [];
  const url = gatewayUrl || `http://127.0.0.1:${gateway.address().port}`;
  const data = createData({ gatewayUrl: url, gatewayKey, demoOnly });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-test-'));
  const store = createStore({ dir, now: () => NOW.getTime() });
  const photos = createPhotos({ dir });
  const app = createApp({ secret: SECRET, data, store, photos, log: (o) => logs.push(o), now: () => NOW });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  return { app, data, store, photos, dir, logs, port: app.address().port };
}

function call(port, method, pathAndQuery, { user = 'jtester', name = 'Jo Tester', roles = 'front', base = '/m/lab', sign = true, time = Date.now(), headers: extra = {}, form = null, file = null, secret = SECRET } = {}) {
  const headers = { 'x-tdc-office': 'tz=America/Los_Angeles', ...extra };
  let body = form ? new URLSearchParams(form).toString() : null;
  if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; headers['content-length'] = Buffer.byteLength(body); }
  if (file) {
    const bnd = 'testboundary' + Date.now();
    body = Buffer.concat([Buffer.from(`--${bnd}\r\nContent-Disposition: form-data; name="${file.name}"; filename="${file.filename}"\r\nContent-Type: ${file.type || 'application/json'}\r\n\r\n`), Buffer.isBuffer(file.data) ? file.data : Buffer.from(file.data), Buffer.from(`\r\n--${bnd}--\r\n`)]);
    headers['content-type'] = `multipart/form-data; boundary=${bnd}`; headers['content-length'] = body.length;
  }
  if (sign) {
    headers['x-tdc-user'] = user; headers['x-tdc-name'] = name; headers['x-tdc-roles'] = roles; headers['x-tdc-base'] = base;
    headers['x-tdc-time'] = String(time);
    headers['x-tdc-sig'] = tdcSignature(secret, String(time), method, pathAndQuery, user, roles, base);
  }
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: pathAndQuery, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json = null; try { json = JSON.parse(text); } catch { /* html */ } resolve({ status: res.statusCode, headers: res.headers, text, json }); });
    });
    req.on('error', reject);
    req.end(body || undefined);
  });
}

const close = (s) => new Promise((r) => s.close(r));

module.exports = { SECRET, TODAY, NOW, KEY, startFakeGateway, startModule, call, close };
