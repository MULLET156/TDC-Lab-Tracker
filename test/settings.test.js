'use strict';
// Settings → case types, steps and lists (owners and admins). Invented data only.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close } = require('./helpers');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });
const save = (form, roles = 'admin') => call(mod.port, 'POST', '/settings/save', { roles, form });

test('only owners and admins change settings', async () => {
  assert.strictEqual((await save({ what: 'shades', shades: 'A1' }, 'front')).status, 403);
  assert.strictEqual(mod.store.settings().shades, undefined);
});

test('edit a case type: name, group, steps, details; new cases use it', async () => {
  const r = await save({ what: 'type', id: 'crown', name: 'Crown (CEREC)', group: 'Crown & bridge', steps: 'Scan\nMill\nGlaze\n\n', f_shade: 'on' });
  assert.strictEqual(r.status, 303);
  const page = await call(mod.port, 'GET', '/settings?saved=1', { roles: 'admin' });
  assert.match(page.text, /Saved Crown \(CEREC\)\./);
  const t = mod.store.settings().types.find((x) => x.id === 'crown');
  assert.deepStrictEqual(t.steps, ['Scan', 'Mill', 'Glaze']);
  assert.deepStrictEqual(t.fields, ['shade']);
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown' } });
  assert.deepStrictEqual(mod.store.getCase(703).steps.map((x) => x.l), ['Scan', 'Mill', 'Glaze']);
});

test('case types switch on and off: an off type is not offered for new cases; cases that have it keep it', async () => {
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown' } });
  let r = await save({ what: 'typeon', id: 'crown', on: '0' });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(mod.store.settings().types.find((x) => x.id === 'crown').off, true);
  let page = await call(mod.port, 'GET', '/settings?saved=1', { roles: 'admin' });
  assert.match(page.text, /Turned off Crown \(CEREC\)\./);
  assert.match(page.text, /aria-label="Turn on Crown \(CEREC\)"/);
  const form = await call(mod.port, 'GET', '/new?pat=9001');
  assert.doesNotMatch(form.text, /value="crown"/);
  page = await call(mod.port, 'GET', '/case/703'); // still its type, still picked
  assert.match(page.text, /<option value="crown" selected>/);
  page = await call(mod.port, 'GET', '/case/701');
  assert.doesNotMatch(page.text, /<option value="crown"/);
  // editing an off type keeps it off; a whole group goes on or off at once
  await save({ what: 'type', id: 'crown', name: 'Crown (CEREC)', group: 'Crown & bridge', steps: 'Scan' });
  assert.strictEqual(mod.store.settings().types.find((x) => x.id === 'crown').off, true);
  await save({ what: 'typeon', group: 'Crown & bridge', on: '1' });
  assert.ok(mod.store.settings().types.filter((x) => x.group === 'Crown & bridge').every((x) => !x.off));
  // at least one stays on
  for (const g of new Set(mod.store.settings().types.map((x) => x.group))) await save({ what: 'typeon', group: g, on: '0' });
  assert.ok(mod.store.settings().types.some((x) => !x.off));
  assert.strictEqual((await save({ what: 'typeon', id: 'nope', on: '0' })).status, 400);
});

test('add and remove a case type (remove asks first)', async () => {
  await save({ what: 'addtype', name: 'Sleep appliance', group: 'Printed appliances', steps: 'Scan\nPrint' });
  const t = mod.store.settings().types.find((x) => x.name === 'Sleep appliance');
  assert.strictEqual(t.id, 'sleep-appliance');
  assert.strictEqual((await save({ what: 'addtype', name: 'sleep appliance' })).status, 400);
  let r = await save({ what: 'deltype', id: t.id });
  assert.match(r.text, /Remove Sleep appliance\?/);
  assert.ok(mod.store.settings().types.some((x) => x.id === t.id));
  r = await save({ what: 'deltype', id: t.id, confirm: 'yes' });
  assert.strictEqual(r.status, 303);
  assert.ok(!mod.store.settings().types.some((x) => x.id === t.id));
});

test('outside steps, materials, shades, default doctor, and back to the standard list', async () => {
  await save({ what: 'outsteps', steps: 'Rx sent\nLab called' });
  assert.deepStrictEqual(mod.store.settings().outSteps, ['Rx sent', 'Lab called']);
  await save({ what: 'materials', m_ceramic: 'Block A\nBlock B' });
  assert.deepStrictEqual(mod.store.settings().matcats.find((c) => c.id === 'ceramic').items, ['Block A', 'Block B']);
  await save({ what: 'shades', shades: 'A1\nA2' });
  let page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /<option value="A1"><option value="A2"><\/datalist>/);
  assert.strictEqual((await save({ what: 'doctor', doctor: '99' })).status, 400);
  await save({ what: 'doctor', doctor: '1' });
  page = await call(mod.port, 'GET', '/new?pat=9001');
  assert.match(page.text, /<option value="1" selected>Dr\. Example<\/option>/);
  await save({ what: 'reset', part: 'shades' });
  assert.strictEqual(mod.store.settings().shades, undefined);
  assert.strictEqual((await save({ what: 'shades', shades: '' })).status, 400);
});

test('the settings page lists the types and lists, and a link cannot plant a message', async () => {
  const r = await call(mod.port, 'GET', '/settings?saved=%3Cb%3Ehello', { roles: 'owner' });
  assert.match(r.text, /Crown \(CEREC\)/);
  assert.match(r.text, /Outside-lab steps/);
  assert.match(r.text, /Default doctor/);
  assert.doesNotMatch(r.text, /hello/);
});

test('lab slip PDF with the office name, the case and its steps', async () => {
  await save({ what: 'office', officeName: 'Example Dental' });
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown', teeth: '3', f_shade: 'A2', rush: 'on', notes: 'Check contacts' } });
  const r = await call(mod.port, 'GET', '/case/703/slip');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.headers['content-type'], 'application/pdf');
  assert.match(r.headers['content-disposition'], /filename="Lab slip 703 2026-11-16\.pdf"/); // no patient name in the file name
  assert.match(r.text, /^%PDF-1\.4/);
  assert.match(r.text, /\(Example Dental - Lab slip\)/);
  assert.match(r.text, /\(Cy Mockford, Pt #9003\)/);
  assert.match(r.text, /\(Crown \\\(CEREC\\\)\)/);
  assert.match(r.text, /\(Scan \/ prep scan\)/);
  assert.match(r.text, /%%EOF$/);
  assert.match((await call(mod.port, 'GET', '/case/703')).text, /\/case\/703\/slip/);
});

test('labs page: from Open Dental, with turnarounds, last year, and open cases', async () => {
  const r = await call(mod.port, 'GET', '/labs');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /<h3>Smile Lab<\/h3>/);
  assert.match(r.text, /href="tel:5550100000"/);
  assert.match(r.text, /mailto:cases@example\.com/);
  assert.match(r.text, /1 Example St, Exampleton, OR 97000/);
  assert.match(r.text, /Zirconia crown: 8 days/);
  assert.match(r.text, /12 cases back, 7\.5 days on average \(longest 14\), <span class="tdc-urgent">2 late<\/span>/);
  assert.match(r.text, /href="\/m\/lab\/\?lab=Smile%20Lab">4<\/a> · 2 at the lab/);
  assert.match(r.text, /<h3>In-house <span class="tdc-chip">In-house<\/span><\/h3>/);
  const q = gw.calls.find((c) => c.report === 'lab_turnaround');
  assert.deepStrictEqual(q.params, { from: '2025-11-16', to: '2026-11-16' });
  const man = JSON.parse((await call(mod.port, 'GET', '/manifest.json')).text);
  assert.deepStrictEqual(man.nav.map((n) => n.path), ['/', '/labs']);
});

test('clean up: old cases never seated are listed first, then marked delivered (no Open Dental change)', async () => {
  const real = mod.data.openCases;
  mod.data.openCases = async () => (await real()).map((c) => (c.labCaseNum === 704 ? { ...c, created: '2026-05-01' } : c));
  let r = await call(mod.port, 'POST', '/settings/cleanup', { roles: 'admin', form: { months: '3' } });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Old cases still on the board/);
  const n = Number(/<span class="tdc-count">(\d+)<\/span>/.exec(r.text)[1]);
  assert.strictEqual(n, 1);
  assert.match(r.text, /D\. Dummer/);
  assert.strictEqual(Object.keys(mod.store.allCases()).length, 0);
  r = await call(mod.port, 'POST', '/settings/cleanup', { roles: 'admin', form: { months: '3', confirm: 'yes' } });
  assert.strictEqual(r.status, 303);
  const page = await call(mod.port, 'GET', '/settings?saved=1', { roles: 'admin' });
  assert.match(page.text, new RegExp(`Marked ${n} old`));
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT' || c.method === 'POST').length, 0);
  assert.strictEqual((await call(mod.port, 'POST', '/settings/cleanup', { roles: 'front', form: { months: '6' } })).status, 403);
  assert.ok(mod.store.getCase(704).delivered);
  assert.doesNotMatch((await call(mod.port, 'GET', '/')).text, /D\. Dummer/);
});
