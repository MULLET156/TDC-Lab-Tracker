'use strict';
// New case: made in Open Dental (confirm first, read back), the tracker's fields here. Invented data only.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close } = require('./helpers');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });
const posts = () => gw.calls.filter((c) => c.method === 'POST');
const good = { pat: '9001', lab: '2', prov: '1', due: '2026-11-17', apt: '501', instructions: 'Shade A2', type: 'crown', teeth: '3', rush: 'on' };

test('find a patient, then the form lists labs, doctors and the seat appointments', async () => {
  let r = await call(mod.port, 'GET', '/new?q=samp');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /href="\/m\/lab\/new\?pat=9001"/);
  assert.match(r.text, /Bea Sampleton/);
  r = await call(mod.port, 'GET', '/new?pat=9001');
  assert.match(r.text, /New case for Bea Sampleton/);
  assert.match(r.text, /<option value="2">In-house<\/option><option value="1">Smile Lab<\/option>/); // in-house first
  assert.match(r.text, /<option value="1">Dr\. Example<\/option>/);
  assert.match(r.text, /<option value="501">tomorrow, 9:00 am/);
  assert.strictEqual(posts().length, 0);
});

test('confirm first; then made in Open Dental, read back, tracker fields saved', async () => {
  let r = await call(mod.port, 'POST', '/new', { form: good });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Make this lab case in Open Dental\?/);
  assert.strictEqual(posts().length, 0);
  r = await call(mod.port, 'POST', '/new', { form: { ...good, confirm: 'yes' } });
  assert.strictEqual(r.status, 303);
  const num = Number(/\/case\/(\d+)\?saved=new/.exec(r.headers.location)[1]);
  const post = posts()[0];
  assert.strictEqual(post.path, '/labcases');
  assert.strictEqual(post.body.PatNum, 9001);
  assert.strictEqual(post.body.LaboratoryNum, 2);
  assert.strictEqual(post.body.AptNum, 501);
  assert.strictEqual(post.body.DateTimeDue, '2026-11-17 00:00:00');
  assert.strictEqual(post.body.Instructions, 'Shade A2');
  assert.ok(!post.body.DateTimeSent);
  assert.ok(gw.calls.some((c) => c.method === 'GET' && c.path === `/labcases/${num}`)); // read back
  const e = mod.store.getCase(num);
  assert.strictEqual(e.type, 'crown');
  assert.deepStrictEqual(e.teeth, [3]);
  assert.strictEqual(e.rush, true);
  assert.strictEqual(e.fields.material, 'IPS e.max CAD HT');
  assert.strictEqual(e.steps.length, 6);
  const page = await call(mod.port, 'GET', r.headers.location);
  assert.match(page.text, /Case made in Open Dental/);
  assert.ok(mod.logs.some((l) => /"event":"case_created"/.test(l)));
  assert.doesNotMatch(mod.logs.join('\n'), /Sampleton|Shade A2/);
});

test('checked before anything is made', async () => {
  const bad = async (form, re) => {
    const r = await call(mod.port, 'POST', '/new', { form: { ...good, ...form, confirm: 'yes' } });
    assert.strictEqual(r.status, 400, JSON.stringify(form));
    assert.match(r.text, re);
  };
  await bad({ lab: '99' }, /Choose who makes it/);
  await bad({ prov: '' }, /Choose the doctor/);
  await bad({ apt: '503' }, /no longer scheduled/); // someone else's appointment
  await bad({ due: '2026-11-01' }, /today or later/);
  await bad({ due: '2026-11-20' }, /due back after the seat appointment/);
  await bad({ teeth: '40' }, /Teeth/);
  await bad({ type: 'rocket' }, /Unknown case type/);
  assert.strictEqual(posts().length, 0);
});

test('Open Dental refuses: staff are told and nothing is saved here', async () => {
  gw.api.failPost = true;
  const r = await call(mod.port, 'POST', '/new', { form: { ...good, confirm: 'yes' } });
  assert.strictEqual(r.status, 502);
  assert.match(r.text, /Open Dental didn&#39;t make it|Open Dental didn't make it/);
  assert.strictEqual(Object.keys(mod.store.allCases()).length, 0);
});

test('mark sent today: outside labs only (a case made here is never "sent")', async () => {
  await call(mod.port, 'POST', '/new', { form: { ...good, lab: '1', sent: 'on', confirm: 'yes' } });
  assert.match(posts()[0].body.DateTimeSent, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  await call(mod.port, 'POST', '/new', { form: { ...good, lab: '2', sent: 'on', confirm: 'yes' } });
  assert.ok(!posts()[1].body.DateTimeSent);
});
