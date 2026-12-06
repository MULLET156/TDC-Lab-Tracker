'use strict';
// Settings from the Dashboard (CONTRACT §8): /config/shared/module.env, re-read while running,
// and the "switched off" answer when it has no gateway key. Fake gateway, invented people.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createModuleSettings } = require('../lib/settings');
const { createData } = require('../lib/data');
const { createApp } = require('../lib/app');
const { createStore } = require('../lib/store');
const { createPhotos } = require('../lib/photos');
const { SECRET, KEY, startFakeGateway, call, close } = require('./helpers');

// Every temporary folder a test makes is removed when the file's tests finish.
const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-managed-')); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

test('module.env wins over .env, and changes are picked up', () => {
  const dir = tmp();
  const file = path.join(dir, 'module.env');
  const changes = [];
  const s = createModuleSettings({ env: { MODULE_SECRET: 'e'.repeat(64), GATEWAY_KEY: 'odg_from_env_key_000000001' }, file, onChange: (v) => changes.push(v) });
  // No file yet: .env values.
  assert.equal(s.gatewayKey(), 'odg_from_env_key_000000001');
  assert.equal(s.get().fromFile, false);
  // The Dashboard writes the secret, the gateway hasn't added a key yet: switched off.
  fs.writeFileSync(file, `MODULE_SECRET=${'f'.repeat(64)}\n`);
  assert.equal(s.refresh(), true);
  assert.equal(s.secret(), 'f'.repeat(64));
  assert.equal(s.gatewayKey(), '', 'no key in module.env means switched off, even if .env has one');
  // The key arrives.
  fs.writeFileSync(file, `MODULE_SECRET=${'f'.repeat(64)}\nGATEWAY_KEY=${KEY}\n`);
  assert.equal(s.refresh(), true);
  assert.equal(s.gatewayKey(), KEY);
  assert.equal(s.refresh(), false, 'same file: nothing changed');
  assert.equal(changes.length, 2);
  // Removed again (switched off in the Dashboard).
  fs.writeFileSync(file, `MODULE_SECRET=${'f'.repeat(64)}\n`);
  s.refresh();
  assert.equal(s.gatewayKey(), '');
});

test('switched off: friendly page and tile, no Open Dental calls; switching on works without a restart', async () => {
  const gateway = await startFakeGateway();
  const data = createData({ gatewayUrl: `http://127.0.0.1:${gateway.address().port}`, gatewayKey: '', demoOnly: true });
  const app = createApp({ secret: () => SECRET, data, store: createStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lab-m-')) }), photos: createPhotos({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lab-p-')) }), log: () => {} });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = app.address().port;
  try {
    assert.equal(data.isOff(), true);
    const page = await call(port, 'GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.text, /switched off in the Dashboard/);
    assert.doesNotMatch(page.text, /<script>/);
    const tile = await call(port, 'GET', '/tiles/late');
    assert.equal(tile.json.value, 'Switched off');
    assert.deepEqual(tile.json.items, []);
    assert.equal(gateway.calls.length, 0, 'no reports asked for');

    assert.equal(data.setGatewayKey(KEY), true);
    const on = await call(port, 'GET', '/');
    assert.equal(on.status, 200);
    assert.doesNotMatch(on.text, /switched off/);
  } finally {
    await close(app);
    await close(gateway);
  }
});

test('no secret from the Dashboard yet: signed pages wait, /health answers', async () => {
  let secret = '';
  const data = createData({ gatewayUrl: 'http://127.0.0.1:9', gatewayKey: '', demoOnly: true });
  const app = createApp({ secret: () => secret, data, store: createStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lab-m-')) }), photos: createPhotos({ dir: fs.mkdtempSync(path.join(os.tmpdir(), 'lab-p-')) }), log: () => {} });
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  const port = app.address().port;
  try {
    assert.equal((await call(port, 'GET', '/health')).status, 200);
    const waiting = await call(port, 'GET', '/');
    assert.equal(waiting.status, 503);
    assert.match(waiting.text, /waiting for its settings/);
    secret = SECRET; // the Dashboard wrote module.env
    assert.equal((await call(port, 'GET', '/')).status, 200);
    assert.equal((await call(port, 'GET', '/', { sign: false })).status, 401);
  } finally {
    await close(app);
  }
});

test('recheck file (CONTRACT §8): runs the recheck once, then deletes the file', async () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const { createModuleSettings } = require('../lib/settings');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-recheck-'));
  const file = path.join(dir, 'module.env');
  fs.writeFileSync(file, 'MODULE_SECRET=x\nGATEWAY_KEY=y\n');
  let n = 0;
  const s = createModuleSettings({ env: {}, file, onRecheck: async () => { n++; } });
  assert.strictEqual(n, 0);
  fs.writeFileSync(path.join(dir, 'recheck'), '');
  s.refresh();
  await s.checkRecheck();
  await new Promise((r) => setTimeout(r, 10));
  assert.strictEqual(n, 1);
  assert.ok(!fs.existsSync(path.join(dir, 'recheck')));
  s.refresh();
  assert.strictEqual(n, 1, 'no file, no recheck');
  fs.rmSync(dir, { recursive: true, force: true });
});
