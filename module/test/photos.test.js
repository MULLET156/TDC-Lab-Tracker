'use strict';
// Case photos, kept in the module's data folder. Invented images only.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close } = require('./helpers');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(64, 2)]);
const up = (num, data, filename = 'a.png') => call(mod.port, 'POST', `/case/${num}/photos`, { file: { name: 'photo', filename, data, type: 'image/png' } });

test('add, show, serve and delete a photo (delete asks first)', async () => {
  let r = await up(701, PNG);
  assert.strictEqual(r.status, 303);
  assert.strictEqual(r.headers.location, '/case/701?saved=photo');
  const [ph] = mod.photos.list(701);
  assert.ok(ph && ph.ext === 'png');
  const page = await call(mod.port, 'GET', '/case/701?saved=photo');
  assert.match(page.text, /Photo added/);
  assert.match(page.text, new RegExp(`<img src="/m/lab/case/701/photo/${ph.id}" alt="Photo 1" loading="lazy">`));
  r = await call(mod.port, 'GET', `/case/701/photo/${ph.id}`);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['content-type'], 'image/png');
  assert.strictEqual(r.headers['x-content-type-options'], 'nosniff');
  assert.strictEqual((await call(mod.port, 'GET', `/case/701/photo/${ph.id}`, { sign: false })).status, 401);
  assert.strictEqual((await call(mod.port, 'GET', `/case/702/photo/${ph.id}`)).status, 404); // another case
  r = await call(mod.port, 'POST', `/case/701/photo/${ph.id}/delete`, { form: {} });
  assert.match(r.text, /Delete this photo\?/);
  assert.strictEqual(mod.photos.list(701).length, 1);
  r = await call(mod.port, 'POST', `/case/701/photo/${ph.id}/delete`, { form: { confirm: 'yes' } });
  assert.strictEqual(r.headers.location, '/case/701?saved=photodel');
  assert.strictEqual(mod.photos.list(701).length, 0);
  const hist = mod.store.getCase(701).log.map((l) => l.what);
  assert.deepStrictEqual(hist, ['Added a photo', 'Deleted a photo']);
  assert.doesNotMatch(mod.logs.join('\n'), /a\.png/);
});

test('only real JPEG, PNG or WebP files, by their bytes', async () => {
  let r = await up(701, Buffer.from('<svg onload=alert(1)>'), 'x.png');
  assert.strictEqual(r.status, 400);
  assert.match(r.text, /Only JPEG, PNG or WebP/);
  r = await up(701, JPG, 'photo.heic');
  assert.strictEqual(r.status, 303);
  assert.strictEqual(mod.photos.list(701)[0].ext, 'jpg');
});

test('photos only for cases Open Dental has; size limit', async () => {
  assert.strictEqual((await up(999, PNG)).status, 404);
  assert.strictEqual(mod.photos.list(999).length, 0);
  const big = Buffer.concat([PNG, Buffer.alloc(13 * 1024 * 1024)]);
  assert.strictEqual((await up(701, big)).status, 413);
});

test('malformed photo paths are not found', async () => {
  assert.strictEqual((await call(mod.port, 'GET', '/case/701/photo/../../lab.json')).status, 404);
  assert.strictEqual((await call(mod.port, 'GET', '/case/701/photo/ZZZZ')).status, 404);
});
