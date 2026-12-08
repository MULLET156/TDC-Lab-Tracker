'use strict';
// The tracker's own fields (lib/store.js, lib/extras.js) on the case page. Invented data only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { startFakeGateway, startModule, call, close } = require('./helpers');
const { createStore } = require('../lib/store');
const X = require('../lib/extras');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });
const fileText = () => fs.readFileSync(path.join(mod.dir, 'lab.json'), 'utf8');

test('case details are saved in the module, not in Open Dental, and fill in the default material', async () => {
  const r = await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown', teeth: '3, 14-15', f_shade: 'A2', rush: 'on', notes: 'Check contacts', labNo: 'L-42' } });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(r.headers.location, '/case/703?saved=details');
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT' || c.method === 'POST').length, 0);
  const e = mod.store.getCase(703);
  assert.deepStrictEqual(e.teeth, [3, 14, 15]);
  assert.deepStrictEqual(e.fields, { shade: 'A2', material: 'IPS e.max CAD HT' });
  assert.strictEqual(e.rush, true);
  assert.strictEqual(e.steps.length, 6); // Crown (CEREC) in-house steps
  assert.strictEqual(e.log[0].by, 'Jo Tester');
  const page = await call(mod.port, 'GET', '/case/703?saved=details');
  assert.match(page.text, /Details saved/);
  assert.match(page.text, /<option value="crown" selected>Crown \(CEREC\)<\/option>/);
  assert.match(page.text, /Mill/);
  // Only the case number links the file to Open Dental: no names.
  assert.doesNotMatch(fileText(), /Mockford|Cy\b|9003/);
  assert.ok(mod.logs.some((l) => /"event":"case_saved","what":"details","case":703/.test(l)));
  assert.doesNotMatch(mod.logs.join('\n'), /Check contacts|A2/);
});

test('bad teeth and unknown case types are refused with a message', async () => {
  let r = await call(mod.port, 'POST', '/case/703/details', { form: { teeth: '33' } });
  assert.strictEqual(r.status, 400);
  assert.match(r.text, /Teeth: use tooth numbers/);
  r = await call(mod.port, 'POST', '/case/703/details', { form: { type: 'rocket' } });
  assert.strictEqual(r.status, 400);
  assert.strictEqual(mod.store.getCase(703), null);
});

test('checklist: tick and untick, with who and when; a stale page is refused', async () => {
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown' } });
  let r = await call(mod.port, 'POST', '/case/703/check', { form: { i: '0', l: 'Scan / prep scan', done: '1' } });
  assert.strictEqual(r.status, 303);
  let e = mod.store.getCase(703);
  assert.deepStrictEqual(e.steps[0], { l: 'Scan / prep scan', done: true, by: 'Jo Tester', at: new Date('2026-11-16T18:00:00Z').getTime() });
  r = await call(mod.port, 'POST', '/case/703/check', { form: { i: '1', l: 'Mill', done: '1' } }); // label doesn't match step 1
  assert.strictEqual(r.status, 400);
  r = await call(mod.port, 'POST', '/case/703/check', { form: { i: '0', l: 'Scan / prep scan', done: '0' } });
  e = mod.store.getCase(703);
  assert.deepStrictEqual(e.steps[0], { l: 'Scan / prep scan', done: false });
  const page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /Unchecked &quot;Scan \/ prep scan&quot;/);
});

test('outside labs: one checklist as in the Hostinger app, with the three Open Dental steps in it', async () => {
  const page = await call(mod.port, 'GET', '/case/702');
  const names = [...page.text.split('lab-checklist')[1].split('</ul>')[0].matchAll(/> <span>([^<]+)<\/span><\/label>|<input type="checkbox"> ([^<]+)<\/label>/g)].map((m) => m[1] || m[2]);
  assert.deepStrictEqual(names, ['Rx &amp; scans sent to lab', 'Shipped / uploaded', 'Lab confirmed received', 'Back in office', 'Checked &amp; ready to deliver']);
  // imported Hostinger steps with the same names as Open Dental's aren't shown twice
  mod.store.updateCase(702, (e) => ({ ...e, steps: [{ l: 'Rx & scans sent to lab', done: true, by: 'JT', at: 1 }, { l: 'Shipped / uploaded', done: true, by: 'JT', at: 2 }, { l: 'Lab confirmed received', done: false }] }));
  const again = await call(mod.port, 'GET', '/case/702');
  assert.strictEqual((again.text.match(/<span>Shipped \/ uploaded/g) || []).length, 1);
});

test('lab messages', async () => {
  assert.strictEqual((await call(mod.port, 'POST', '/case/702/comm', { form: { text: '  ' } })).status, 400);
  assert.strictEqual((await call(mod.port, 'POST', '/case/702/comm', { form: { text: 'Lab says Friday' } })).status, 303);
  const page = await call(mod.port, 'GET', '/case/702');
  assert.match(page.text, /Lab says Friday/);
});

test('the board shows the case type, rush, teeth and checklist progress', async () => {
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown', teeth: '3', rush: 'on' } });
  const r = await call(mod.port, 'GET', '/');
  assert.match(r.text, /<span class="tdc-chip">Crown \(CEREC\)<\/span><span class="tdc-chip">#3<\/span><span class="tdc-chip">In-house<\/span><span class="tdc-chip" data-status="warn">Rush<\/span>/);
  // rush cases come first in their group, as in the Hostinger app
  assert.match(r.text, /<span class="tdc-meter" style="--value:0%"><\/span><\/div><div>0\/6 steps<\/div>/);
  assert.match(r.text, /Next: <strong>Scan \/ prep scan<\/strong>/);
  // an outside lab's case gets the outside steps
  assert.match(r.text.split('D. Dummer')[1].split('</a>')[0], /\/5 steps/);
  await call(mod.port, 'POST', '/case/703/check', { form: { i: '0', l: 'Scan / prep scan', done: '1' } });
  const r2 = await call(mod.port, 'GET', '/');
  assert.match(r2.text, /Next: <strong>Design<\/strong> · Last: Scan \/ prep scan \(JT\)/);
  assert.match(r2.text, /1\/6 steps/);
});

test('a case Open Dental does not have cannot get extras', async () => {
  assert.strictEqual((await call(mod.port, 'POST', '/case/999/details', { form: { type: 'crown' } })).status, 404);
  assert.strictEqual(mod.store.getCase(999), null);
});

test('the store survives a restart and keeps a backup', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lab-store-'));
  const a = createStore({ dir });
  a.updateCase(5, (e) => ({ ...e, notes: 'one' }));
  a.updateCase(5, (e) => ({ ...e, notes: 'two' }));
  const b = createStore({ dir });
  assert.strictEqual(b.getCase(5).notes, 'two');
  assert.ok(fs.existsSync(path.join(dir, 'lab.json.bak')));
  assert.throws(() => a.updateCase('x', (e) => e), /Bad case number/);
  fs.writeFileSync(path.join(dir, 'lab.json'), '{"hello":1}');
  assert.throws(() => createStore({ dir }), /not a Lab Tracker data file/);
});

test('teeth parsing', () => {
  assert.deepStrictEqual(X.parseTeeth('#8 #9, a'), [8, 9, 'A']);
  assert.deepStrictEqual(X.parseTeeth(''), []);
  assert.strictEqual(X.parseTeeth('0'), null);
  assert.strictEqual(X.parseTeeth('5-3'), null);
  assert.strictEqual(X.parseTeeth('U'), null);
});

test('board: search, lab filter and Group by', async () => {
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown', teeth: '3', notes: 'zirconia please' } });
  let r = await call(mod.port, 'GET', '/?q=zircon');
  assert.match(r.text, /C\. Mockford/);
  assert.doesNotMatch(r.text, /B\. Sampleton/);
  assert.match(r.text, /Clear search/);
  r = await call(mod.port, 'GET', '/?q=nobody-matches');
  assert.match(r.text, /No cases match/);
  r = await call(mod.port, 'GET', '/?lab=In-house');
  assert.match(r.text, /C\. Mockford/);
  assert.doesNotMatch(r.text, /D\. Dummer/);
  r = await call(mod.port, 'GET', '/?group=type');
  assert.match(r.text, /<span>Crown \(CEREC\)<\/span><span class="tdc-gcount">1<\/span>/);
  assert.match(r.text, /<span>No case type<\/span>/);
  assert.match(r.text, /value="type" aria-pressed="true"/);
  r = await call(mod.port, 'GET', '/?group=lab');
  assert.match(r.text, /<span>Smile Lab<\/span><span class="tdc-gcount">4<\/span>/);
  r = await call(mod.port, 'GET', '/?group=%3Cx%3E');
  assert.match(r.text, /value="status" aria-pressed="true"/);
});

test('an in-house case with no case type has no steps, so no meter', async () => {
  gw.api.cases[703].Instructions = '';
  const r = await call(mod.port, 'GET', '/');
  assert.doesNotMatch(r.text.split('C. Mockford')[1].split('</a>')[0], /tdc-meter|steps/);
});

test('linked cases: two-way, only this patient\'s cases, chip on the board', async () => {
  gw.api.cases[707] = { ...gw.api.cases[703], LabCaseNum: 707, LaboratoryNum: 1, DateTimeCreated: '2026-11-10 09:00:00' };
  let page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /<option value="707">No case type · Smile Lab · made Nov 10<\/option>/);
  assert.doesNotMatch(page.text, /<option value="701">/); // another patient's case
  assert.strictEqual((await call(mod.port, 'POST', '/case/703/link', { form: { other: '701', on: '1' } })).status, 400);
  let r = await call(mod.port, 'POST', '/case/703/link', { form: { other: '707', on: '1' } });
  assert.strictEqual(r.headers.location, '/case/703?saved=link');
  assert.deepStrictEqual(mod.store.getCase(703).links, [707]);
  assert.deepStrictEqual(mod.store.getCase(707).links, [703]);
  page = await call(mod.port, 'GET', '/case/703?saved=link');
  assert.match(page.text, /Cases linked/);
  assert.match(page.text, /href="\/m\/lab\/case\/707">No case type · Smile Lab · made Nov 10<\/a>/);
  assert.match((await call(mod.port, 'GET', '/')).text, /C\. Mockford[\s\S]*?<span class="tdc-chip">Linked<\/span>/);
  r = await call(mod.port, 'POST', '/case/703/link', { form: { other: '707', on: '0' } });
  assert.strictEqual(mod.store.getCase(703).links, undefined);
  assert.strictEqual(mod.store.getCase(707).links, undefined);
});
