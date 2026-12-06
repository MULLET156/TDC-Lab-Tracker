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

test('photos from the Hostinger app go onto the imported cases, once', async () => {
  mod.store.setSettings((s) => ({ ...s, importedIds: { 'hc-1': 701 } }));
  const file = { app: 'tdc-lab-photos', version: 1, part: 1, parts: 1, photos: [
    { id: 'hc-1~a', caseId: 'hc-1', src: 'data:image/png;base64,' + PNG.toString('base64'), at: 1, by: 'JT' },
    { id: 'hc-2~a', caseId: 'hc-2', src: 'data:image/png;base64,' + PNG.toString('base64') },
    { id: 'hc-1~b', caseId: 'hc-1', src: 'data:image/png;base64,PHN2Zz4=' },
  ] };
  const send = () => call(mod.port, 'POST', '/settings/photos', { roles: 'admin', file: { name: 'photos', filename: 'TDC lab photos.json', data: JSON.stringify(file) } });
  let r = await send();
  assert.strictEqual(r.status, 303);
  let page = await call(mod.port, 'GET', '/settings?saved=1', { roles: 'admin' });
  assert.match(page.text, /Photos: 1 added, 1 belong to cases that weren&#39;t imported, 1 couldn&#39;t be used\./);
  assert.strictEqual(mod.photos.list(701).length, 1);
  r = await send();
  page = await call(mod.port, 'GET', '/settings?saved=1', { roles: 'admin' });
  assert.match(page.text, /Photos: 0 added, 1 were already here/);
  assert.strictEqual(mod.photos.list(701).length, 1);
  assert.strictEqual((await call(mod.port, 'POST', '/settings/photos', { roles: 'front', file: { name: 'photos', filename: 'x.json', data: '{}' } })).status, 403);
});

test('the photos import needs the cases imported first, and the right file', async () => {
  let r = await call(mod.port, 'POST', '/settings/photos', { roles: 'admin', file: { name: 'photos', filename: 'x.json', data: JSON.stringify({ app: 'tdc-lab-photos', version: 1, photos: [] }) } });
  assert.match(r.text, /Import the cases first/);
  r = await call(mod.port, 'POST', '/settings/photos', { roles: 'admin', file: { name: 'photos', filename: 'x.json', data: '{"app":"tdc-lab-cases"}' } });
  assert.match(r.text, /isn't a Lab Tracker photos file/);
});

test('case label: printer sizes, the case on it, QR drawn in the browser', async () => {
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown', teeth: '3', f_shade: 'A2', rush: 'on' } });
  let r = await call(mod.port, 'GET', '/case/703/label');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /<option value="d30252" selected>DYMO 30252/);
  assert.match(r.text, /width:3\.5in;height:1\.125in/);
  assert.match(r.text, /<span class="lab-label-flag">RUSH<\/span>Cy Mockford/);
  assert.match(r.text, /Crown \(CEREC\)/);
  assert.match(r.text, /#3 · Shade A2/);
  assert.match(r.text, /data-qr="\/m\/lab\/case\/703"/);
  assert.match(r.text, /@page\{size:3\.5in 1\.125in;margin:0\}/);
  assert.ok(r.text.indexOf('/static/qr.js') < r.text.indexOf('/static/lab.js'));
  r = await call(mod.port, 'GET', '/case/703/label?size=z4x6');
  assert.match(r.text, /width:6in;height:4in/);
  assert.strictEqual((await call(mod.port, 'GET', '/case/999/label')).status, 404);
  assert.match((await call(mod.port, 'GET', '/case/703')).text, /href="\/m\/lab\/case\/703\/label"/);
  assert.strictEqual((await call(mod.port, 'GET', '/static/qr.js')).status, 200);
});
