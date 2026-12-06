'use strict';
// Settings → Import from the Hostinger app's backup. Invented data only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { startFakeGateway, startModule, call, close } = require('./helpers');
const IMP = require('../lib/importer');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });

const T0 = new Date('2026-11-02T17:00:00Z').getTime();
function backup() {
  return {
    app: 'tdc-lab-cases', version: 1, exportedAt: '2026-11-16T20:00:00Z',
    team: ['JT'],
    types: { types: [{ id: 'crown', name: 'Crown (CEREC)', group: 'Crown & bridge', fields: ['shade', 'material'], steps: ['Scan', 'Mill', 'Glaze'] }], outSteps: ['Rx & scans sent to lab', 'Shipped / uploaded', 'Lab confirmed received', 'Back in office', 'Checked & ready to deliver'], fieldDefs: {} },
    lists: { shades: ['A1', 'A2'], matCats: [{ id: 'ceramic', name: 'Blocks', items: ['e.max'] }] },
    labs: [{ id: 'abc', name: 'Smile Lab', password: 'hunter2-fake', account: 'X1' }],
    cases: [
      // synced from Open Dental (701): matches on patient + lab + sent/due dates
      { id: 'od-aaaaaaaaaaaaaaaaaaaaaaaa', patient: 'Sampleton, Bea', patNum: 9001, chart: 'C1', dob: '1960-02-02', lab: 'abc', type: 'crown', teeth: [3], fields: { shade: 'A2' }, notes: 'Fake note one', steps: [{ l: 'Rx & scans sent to lab', done: true, by: 'JT', at: T0 }], comms: [{ at: T0, by: 'JT', text: 'Lab says Friday' }], state: 'open', createdAt: T0, od: { last: { lab: 'Smile Lab', sent: '2026-11-03', due: '2026-11-13', received: '', checked: '', patnum: 9001 } } },
      // made in the tracker, in-house (703)
      { id: 'x1', patient: 'Mockford, Cy', patNum: 9003, lab: 'inhouse', type: 'crown', rush: true, links: ['x3', 'od-aaaaaaaaaaaaaaaaaaaaaaaa'], steps: [{ l: 'Scan', done: true, by: 'JT', at: T0 }, { l: 'Mill', done: false }], state: 'open', createdAt: new Date('2026-11-09T17:00:00Z').getTime(), sentAt: '2026-11-09' },
      // open, no patient number
      { id: 'x2', patient: 'Nobody, Ned', lab: 'abc', state: 'open', due: '2026-11-20' },
      // open, patient in Open Dental but no lab case
      { id: 'x3', patient: 'Testerson, Al', patNum: 9002, lab: 'inhouse', state: 'open', createdAt: new Date('2025-01-01').getTime() },
      // delivered long ago, no match
      { id: 'x4', patient: 'Old, Olive', patNum: 9555, lab: 'abc', state: 'delivered' },
    ],
  };
}
const upload = (data, roles = 'admin') => call(mod.port, 'POST', '/settings/import', { roles, file: { name: 'backup', filename: 'TDC lab cases backup.json', data: JSON.stringify(data) } });
async function waitReady() {
  for (let i = 0; i < 50; i++) { const r = await call(mod.port, 'GET', '/settings/import', { roles: 'admin' }); if (!/data-tdc-pending/.test(r.text)) return r; await new Promise((x) => setTimeout(x, 20)); }
  throw new Error('import never finished');
}

test('settings are for owners and admins only', async () => {
  assert.strictEqual((await call(mod.port, 'GET', '/settings', { roles: 'front' })).status, 403);
  assert.strictEqual((await upload(backup(), 'assistant')).status, 403);
  const r = await call(mod.port, 'GET', '/settings', { roles: 'owner' });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Full backup \(\.json\)/);
  assert.match((await call(mod.port, 'GET', '/', { roles: 'admin' })).text, /href="\/m\/lab\/settings"/);
  assert.doesNotMatch((await call(mod.port, 'GET', '/', { roles: 'front' })).text, /\/settings"/);
});

test('a file that is not a backup is refused', async () => {
  const r = await upload({ app: 'something-else' });
  assert.strictEqual(r.status, 400);
  assert.match(r.text, /isn&#39;t a Lab Tracker backup/);
});

test('preview: matches, unmatched open cases, left behind; nothing saved yet', async () => {
  assert.strictEqual((await upload(backup())).status, 303);
  const r = await waitReady();
  assert.match(r.text, /Cases in the file<\/dt><dd>5/);
  assert.match(r.text, /Matched to an Open Dental lab case<\/dt><dd><strong>2<\/strong>/);
  assert.match(r.text, /Open cases with no match<\/dt><dd>2/);
  assert.match(r.text, /Delivered or cancelled with no match<\/dt><dd>1 /);
  assert.match(r.text, /N\. Nobody/);
  assert.match(r.text, /No Open Dental patient number/);
  assert.match(r.text, /A\. Testerson/);
  assert.strictEqual(Object.keys(mod.store.allCases()).length, 0);
  assert.strictEqual(gw.calls.filter((c) => c.method && c.method !== 'GET').length, 0);
});

test('import: tracker fields saved under the LabCaseNum, no names, logins or birth dates', async () => {
  await upload(backup());
  const ready = await waitReady();
  const jobId = /name="job" value="([0-9a-f]+)"/.exec(ready.text)[1];
  const r = await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: jobId } });
  assert.strictEqual(r.status, 303);
  const done = await call(mod.port, 'GET', '/settings/import', { roles: 'admin' });
  assert.match(done.text, /Imported 2 cases/);
  const a = mod.store.getCase(701);
  assert.strictEqual(a.type, 'crown');
  assert.deepStrictEqual(a.teeth, [3]);
  assert.strictEqual(a.notes, 'Fake note one');
  assert.strictEqual(a.comms[0].text, 'Lab says Friday');
  assert.strictEqual(a.log.at(-1).what, 'Imported from the Hostinger app');
  assert.strictEqual(mod.store.getCase(703).rush, true);
  assert.strictEqual(mod.store.getCase(703).steps[0].by, 'JT');
  assert.deepStrictEqual(mod.store.getCase(703).links, [701]); // x3 wasn't matched
  const file = fs.readFileSync(path.join(mod.dir, 'lab.json'), 'utf8');
  assert.doesNotMatch(file, /Sampleton|Mockford|1960-02-02|hunter2|"chart"|"dob"|"patient"/);
  // the office's case types and lists came along; Open Dental's own steps were left out
  const st = mod.store.settings();
  assert.strictEqual(st.types[0].steps.length, 3);
  assert.deepStrictEqual(st.outSteps, ['Rx & scans sent to lab', 'Lab confirmed received']);
  assert.deepStrictEqual(st.shades, ['A1', 'A2']);
  // the case page shows the imported fields
  const page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /Mill/);
  assert.match(page.text, /name="rush" checked/);
  assert.doesNotMatch(mod.logs.join('\n'), /Sampleton|Mockford|Fake note/);
});

test('cases that already have fields are kept unless Replace is ticked', async () => {
  mod.store.updateCase(701, () => ({ notes: 'Typed here' }));
  await upload(backup());
  let ready = await waitReady();
  assert.match(ready.text, /1 already have tracker fields here/);
  let jobId = /name="job" value="([0-9a-f]+)"/.exec(ready.text)[1];
  await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: jobId } });
  assert.strictEqual(mod.store.getCase(701).notes, 'Typed here');
  await upload(backup());
  ready = await waitReady();
  jobId = /name="job" value="([0-9a-f]+)"/.exec(ready.text)[1];
  await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: jobId, replace: 'on' } });
  assert.strictEqual(mod.store.getCase(701).notes, 'Fake note one');
});

test('a stale or wrong job id changes nothing', async () => {
  await upload(backup());
  await waitReady();
  const r = await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: 'deadbeef' } });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(Object.keys(mod.store.allCases()).length, 0);
});

test('two equally good Open Dental cases: left for a person', async () => {
  const od = {
    labs: async () => [{ LaboratoryNum: 1, Description: 'Smile Lab' }],
    labCasesFor: async () => [
      { LabCaseNum: 1, PatNum: 5, LaboratoryNum: 1, DateTimeCreated: '2026-01-01 09:00:00' },
      { LabCaseNum: 2, PatNum: 5, LaboratoryNum: 1, DateTimeCreated: '2026-01-01 10:00:00' },
    ],
  };
  const b = IMP.parseBackup(JSON.stringify({ app: 'tdc-lab-cases', version: 1, cases: [{ id: 'q', patient: 'A, B', patNum: 5, lab: 'l1', state: 'open', createdAt: new Date('2026-01-01T12:00:00Z').getTime() }], labs: [{ id: 'l1', name: 'Smile Lab' }] }));
  const plan = await IMP.planImport(b, od);
  assert.strictEqual(plan.matched.length, 0);
  assert.strictEqual(plan.needsMatch.length, 1);
});

test('synced cases are matched by their key when the gateway can, even without a patient number', async () => {
  const b = backup();
  b.cases[0].patNum = null; b.cases[0].od.last = {}; // nothing else to match on
  gw.syncKeys = { 'od-aaaaaaaaaaaaaaaaaaaaaaaa': 701 };
  await upload(b);
  const r = await waitReady();
  assert.match(r.text, /1 by the Open Dental sync's own key, 1 by patient, lab and dates/);
  assert.strictEqual(gw.calls.find((c) => c.action === 'lab_sync_keys').count, 1);
  const jobId = /name="job" value="([0-9a-f]+)"/.exec(r.text)[1];
  await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: jobId } });
  assert.strictEqual(mod.store.getCase(701).notes, 'Fake note one');
});

test('without LAB_SYNC_SECRET on the gateway the import says so and matches by dates', async () => {
  await upload(backup());
  const r = await waitReady();
  assert.match(r.text, /needs LAB_SYNC_SECRET/);
  assert.match(r.text, /<strong>2<\/strong>/);
});

test('the import remembers which Hostinger case became which Open Dental case (ids only)', async () => {
  await upload(backup());
  const ready = await waitReady();
  const jobId = /name="job" value="([0-9a-f]+)"/.exec(ready.text)[1];
  await call(mod.port, 'POST', '/settings/import/apply', { roles: 'admin', form: { job: jobId } });
  assert.deepStrictEqual(mod.store.settings().importedIds, { 'od-aaaaaaaaaaaaaaaaaaaaaaaa': 701, x1: 703 });
  const page = await call(mod.port, 'GET', '/settings', { roles: 'admin' });
  assert.match(page.text, /Photos from the Hostinger app/);
});
