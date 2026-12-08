'use strict';
// CONTRACT.md §1, §3, §4, §5, §8 with a fake gateway and invented patients.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close } = require('./helpers');

let gw; let mod;
test.before(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.after(async () => { await close(mod.app); await close(gw); });

test('/health answers without a signature', async () => {
  const r = await call(mod.port, 'GET', '/health', { sign: false });
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(Object.keys(r.json).sort(), ['contract', 'ok', 'version']);
});

test('unsigned, wrongly signed, old and future requests get 401', async () => {
  for (const p of ['/', '/manifest.json', '/tiles/late', '/static/lab.js']) {
    assert.strictEqual((await call(mod.port, 'GET', p, { sign: false })).status, 401, p);
  }
  assert.strictEqual((await call(mod.port, 'GET', '/', { secret: 'b'.repeat(64) })).status, 401);
  assert.strictEqual((await call(mod.port, 'GET', '/', { time: Date.now() - 40000 })).status, 401);
  assert.strictEqual((await call(mod.port, 'GET', '/', { time: Date.now() + 40000 })).status, 401);
});

test('manifest follows §4', async () => {
  const m = (await call(mod.port, 'GET', '/manifest.json', { user: 'dashboard', roles: 'system' })).json;
  assert.strictEqual(m.contract, 1);
  assert.strictEqual(m.id, 'lab');
  assert.strictEqual(m.icon, 'flask');
  assert.strictEqual(m.opendental, 'write');
  assert.deepStrictEqual(m.tiles.map((t) => t.id), ['due-week', 'late', 'to-check']);
  for (const n of m.nav) assert.match(n.path, /^\/(?!\/)/);
});

test('tiles: JSON, at most 8 items, module-relative links, no HTML or birthdate-like dates', async () => {
  for (const id of ['due-week', 'late', 'to-check']) {
    const t = (await call(mod.port, 'GET', `/tiles/${id}`, { roles: 'hygienist' })).json;
    assert.ok(['ok', 'warn', 'alert'].includes(t.status), id);
    assert.ok(t.items.length <= 8);
    for (const h of [t.link, ...t.items.map((i) => i.href)]) assert.match(h, /^\/(?!\/)/);
    assert.doesNotMatch(JSON.stringify(t), /<[a-z]/i);
    assert.doesNotMatch(JSON.stringify(t.items), /\b(19|20)\d{2}-\d{2}-\d{2}\b/);
  }
});

test('tiles count the right cases', async () => {
  const late = (await call(mod.port, 'GET', '/tiles/late')).json;
  assert.strictEqual(late.value, '2 cases'); // the in-house case isn't ready by its date either
  assert.strictEqual(late.status, 'alert');
  assert.match(late.items[0].text, /^B\. Sampleton · Smile Lab · was due Nov 13$/);
  assert.strictEqual(late.items[0].href, '/case/701');
  const week = (await call(mod.port, 'GET', '/tiles/due-week')).json;
  assert.strictEqual(week.value, '1 case');
  assert.match(week.items[0].text, /due Thu$/);
  // received-not-checked is for outside labs only; the in-house case goes by its steps
  const check = (await call(mod.port, 'GET', '/tiles/to-check')).json;
  assert.strictEqual(check.value, '0 cases');
  assert.strictEqual(check.status, 'ok');
});

test('the board lists open cases in groups, with the shared look and no inline scripts', async () => {
  const r = await call(mod.port, 'GET', '/');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /href="\/shared\/tdc\.css"/);
  assert.match(r.text, /data-module="lab"/);
  assert.doesNotMatch(r.text, /<script>|<script(?![^>]*\bsrc=)[^>]*>|\son[a-z]+=/i);
  for (const g of ['911 · not finished, patient in within 2 days', 'Ready to deliver', 'Next 7 days', 'No due date']) assert.match(r.text, new RegExp(`<span>${g}</span>`));
  assert.match(r.text, /href="\/m\/lab\/case\/701"/);
});

test('a role outside the manifest gets 403 on pages and tiles', async () => {
  assert.strictEqual((await call(mod.port, 'GET', '/', { roles: 'system' })).status, 403);
  assert.strictEqual((await call(mod.port, 'GET', '/tiles/late', { roles: 'system' })).status, 403);
});

test('logs: one JSON line per request, path only, no patient names', async () => {
  await call(mod.port, 'GET', '/?q=Sampleton');
  const all = mod.logs.join('\n');
  assert.doesNotMatch(all, /Sampleton|Testerson|Mockford|q=/);
  assert.deepStrictEqual(Object.keys(JSON.parse(mod.logs.at(-1))).sort(), ['method', 'ms', 'path', 'status', 'time', 'user']);
});

test('demo only: a real Open Dental pauses patient pages and tiles', async () => {
  const real = await startFakeGateway({ opendental: 'real' });
  const m = await startModule({ gateway: real });
  try {
    const r = await call(m.port, 'GET', '/');
    assert.match(r.text, /Paused/);
    assert.doesNotMatch(r.text, /Sampleton/);
    assert.strictEqual((await call(m.port, 'GET', '/tiles/late')).json.value, 'Paused');
    assert.strictEqual(real.calls.length, 0, 'no lab cases asked for');
  } finally { await close(m.app); await close(real); }
});
