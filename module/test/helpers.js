'use strict';
// Test helpers: a fake Open Dental gateway with invented patients, and a way to
// call the module the way the Dashboard does (signed). Fake data only.
const http = require('node:http');
const crypto = require('node:crypto');
const { tdcSignature } = require('../lib/tdc-verify');
const { createApp } = require('../lib/app');
const { createData } = require('../lib/data');

const SECRET = crypto.randomBytes(32).toString('hex');
const TODAY = '2026-11-16'; // a Monday
const NOW = new Date('2026-11-16T18:00:00Z'); // 10 am in Los Angeles
const KEY = 'odg_test_key_for_unit_tests_0001';
const Z = '0001-01-01 00:00:00';

// Invented people only.
function fakeRows(name) {
  if (name !== 'lab_cases_open') return null;
  return [
    // late: due Nov 13, not received
    { LabCaseNum: 701, PatNum: 9001, LName: 'Sampleton', FName: 'Bea', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-02 09:00:00', DateTimeSent: '2026-11-03 10:00:00', DateTimeDue: '2026-11-13 00:00:00', DateTimeRecd: Z, AptNum: 501, SeatAppt: '2026-11-17 09:00:00', AptStatus: 1, Status: 'at_lab', Overdue: 1, SeatRisk: 1 },
    // due this week (Thu), at the lab
    { LabCaseNum: 702, PatNum: 9002, LName: 'Testerson', FName: 'Al', Lab: 'Smile Lab', ProvNum: 1, DateTimeCreated: '2026-11-10 09:00:00', DateTimeSent: '2026-11-10 10:00:00', DateTimeDue: '2026-11-19 00:00:00', DateTimeRecd: Z, AptNum: 0, SeatAppt: null, AptStatus: null, Status: 'at_lab', Overdue: 0, SeatRisk: 0 },
    // received, not checked
    { LabCaseNum: 703, PatNum: 9003, LName: 'Mockford', FName: 'Cy', Lab: 'In-house', ProvNum: 1, DateTimeCreated: '2026-11-09 09:00:00', DateTimeSent: '2026-11-09 10:00:00', DateTimeDue: '2026-11-14 00:00:00', DateTimeRecd: '2026-11-14 15:00:00', AptNum: 503, SeatAppt: '2026-11-18 10:00:00', AptStatus: 1, Status: 'received_not_checked', Overdue: 0, SeatRisk: 0 },
    // not sent, no due date
    { LabCaseNum: 704, PatNum: 9004, LName: 'Dummer', FName: 'Di', Lab: 'Smile Lab', ProvNum: 2, DateTimeCreated: '2026-11-16 08:00:00', DateTimeSent: Z, DateTimeDue: Z, DateTimeRecd: Z, AptNum: 0, SeatAppt: null, AptStatus: null, Status: 'not_sent', Overdue: 0, SeatRisk: 0 },
  ];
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
  server.calls = calls;
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

async function startModule({ gateway, gatewayUrl, demoOnly = true, gatewayKey = KEY } = {}) {
  const logs = [];
  const url = gatewayUrl || `http://127.0.0.1:${gateway.address().port}`;
  const data = createData({ gatewayUrl: url, gatewayKey, demoOnly });
  const app = createApp({ secret: SECRET, data, log: (o) => logs.push(o), now: () => NOW });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  return { app, data, logs, port: app.address().port };
}

function call(port, method, pathAndQuery, { user = 'jtester', name = 'Jo Tester', roles = 'front', base = '/m/lab', sign = true, time = Date.now(), headers: extra = {}, form = null, secret = SECRET } = {}) {
  const headers = { 'x-tdc-office': 'tz=America/Los_Angeles', ...extra };
  const body = form ? new URLSearchParams(form).toString() : null;
  if (body) { headers['content-type'] = 'application/x-www-form-urlencoded'; headers['content-length'] = Buffer.byteLength(body); }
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
