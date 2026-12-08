'use strict';
// The case page and the steps written to Open Dental (sent → received → checked):
// confirm first, then the shared tool writes and reads back. Invented data only.
const test = require('node:test');
const assert = require('node:assert');
const { startFakeGateway, startModule, call, close } = require('./helpers');
const { nowIn } = require('../lib/app');

let gw; let mod;
test.beforeEach(async () => { gw = await startFakeGateway(); mod = await startModule({ gateway: gw }); });
test.afterEach(async () => { await close(mod.app); await close(gw); });
const puts = () => gw.calls.filter((c) => c.method === 'PUT');

test('case page shows the case from Open Dental, the doctor by name, and the next step', async () => {
  const r = await call(mod.port, 'GET', '/case/701');
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Bea Sampleton/);
  assert.match(r.text, /<h3>Smile Lab<\/h3>/);
  assert.match(r.text, /Lab case 701 · made .* · Dr\. Example/);
  assert.match(r.text, /tel:5550100000/);
  assert.match(r.text, /Zirconia crown #3, shade A2/);
  // one checklist as in the Hostinger app: Open Dental's steps among the tracker's own
  assert.match(r.text, /checked disabled> <span>Shipped \/ uploaded<\/span><\/label><small class="tdc-help">Open Dental/);
  assert.match(r.text, /<li class="lab-nextup">.*\n.*Lab confirmed received/); // next: the first step not done after the last one done
  assert.match(r.text, /<li class="lab-od"><form class="lab-tick" method="post" action="\/m\/lab\/case\/701\/step"><input type="hidden" name="step" value="received">/);
  assert.match(r.text, /data-status="alert">Overdue<\/span>/);
  assert.match(r.text, /Delivery appointment:/);
  assert.match(r.text, /Mark delivered/);
  assert.doesNotMatch(r.text, /1970-01-01|Birthdate/); // nothing more about the patient than the name
  assert.doesNotMatch(r.text, /<script>|<script [^s]|onclick=/); // no inline scripts (CONTRACT §6)
});

test('unknown and malformed cases', async () => {
  assert.strictEqual((await call(mod.port, 'GET', '/case/999')).status, 404);
  assert.strictEqual((await call(mod.port, 'GET', '/case/0')).status, 404);
  assert.strictEqual((await call(mod.port, 'GET', '/case/abc')).status, 404);
});

test('a step asks to confirm first and changes nothing', async () => {
  const r = await call(mod.port, 'POST', '/case/701/step', { form: { step: 'received' } });
  assert.strictEqual(r.status, 200);
  assert.match(r.text, /Mark received from the lab\?/);
  assert.match(r.text, /name="confirm" value="yes"/);
  assert.strictEqual(puts().length, 0);
});

test('confirmed: written to Open Dental in office time, read back, then back to the case', async () => {
  const r = await call(mod.port, 'POST', '/case/701/step', { form: { step: 'received', confirm: 'yes' } });
  assert.strictEqual(r.status, 303);
  assert.strictEqual(r.headers.location, '/case/701?done=received');
  assert.deepStrictEqual(puts().map((p) => [p.path, p.body]), [['/labcases/701', { DateTimeRecd: '2026-11-16 10:00:00' }]]);
  // read back after the PUT
  const after = gw.calls.slice(gw.calls.indexOf(puts()[0]) + 1);
  assert.ok(after.some((c) => c.method === 'GET' && c.path === '/labcases/701'));
  const page = await call(mod.port, 'GET', '/case/701?done=received');
  assert.match(page.text, /Saved in Open Dental/);
  assert.match(page.text, /name="step" value="checked"/);
  assert.ok(mod.logs.some((l) => /"event":"step_saved"/.test(l)));
  assert.doesNotMatch(mod.logs.join('\n'), /Sampleton|Bea|Zirconia/);
});

test('steps keep their order: a step already done is refused; a later one records the missing ones first', async () => {
  const again = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'sent', confirm: 'yes' } });
  assert.strictEqual(again.status, 409);
  assert.match(again.text, /Not changed/);
  assert.strictEqual(puts().length, 0);
  const ask = await call(mod.port, 'POST', '/case/704/step', { form: { step: 'received' } });
  assert.match(ask.text, /Open Dental will show it sent and received/);
  const r = await call(mod.port, 'POST', '/case/704/step', { form: { step: 'received', confirm: 'yes' } });
  assert.strictEqual(r.status, 303);
  assert.deepStrictEqual(puts().map((p) => Object.keys(p.body)[0]), ['DateTimeSent', 'DateTimeRecd']);
});

test('when Open Dental does not apply the change, staff are told it was NOT saved', async () => {
  gw.api.ignorePut = true;
  const r = await call(mod.port, 'POST', '/case/702/step', { form: { step: 'received', confirm: 'yes' } });
  assert.strictEqual(r.status, 502);
  assert.match(r.text, /Not saved in Open Dental/);
  assert.match(r.text, /name="step" value="received"/);
  assert.ok(mod.logs.some((l) => /"event":"step_failed".*"code":"not_applied"/.test(l)));
});

test('a gateway error is shown, not hidden', async () => {
  gw.api.failPut = true;
  const r = await call(mod.port, 'POST', '/case/704/step', { form: { step: 'sent', confirm: 'yes' } });
  assert.strictEqual(r.status, 502);
  assert.match(r.text, /Not saved in Open Dental/);
});

test('checked: the case shows ready to deliver', async () => {
  await call(mod.port, 'POST', '/case/703/step', { form: { step: 'checked', confirm: 'yes' } });
  const page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /Ready to deliver/);
  assert.doesNotMatch(page.text, /name="step"/);
  assert.match(page.text, /Add the ready note to the delivery appointment/);
});

test('unknown step, big bodies, and a role that may not see cases', async () => {
  assert.strictEqual((await call(mod.port, 'POST', '/case/701/step', { form: { step: 'delete' } })).status, 400);
  assert.strictEqual((await call(mod.port, 'POST', '/case/701/step', { form: { step: 'sent', pad: 'x'.repeat(5000) } })).status, 413);
  assert.strictEqual((await call(mod.port, 'POST', '/case/701/step', { roles: 'system', form: { step: 'received', confirm: 'yes' } })).status, 403);
  assert.strictEqual(puts().length, 0);
});

test('paused on a real Open Dental in demo-only mode: no reads, no writes', async () => {
  gw.opendental = 'real';
  await mod.data.recheck();
  const r = await call(mod.port, 'POST', '/case/701/step', { form: { step: 'received', confirm: 'yes' } });
  assert.match(r.text, /Paused/);
  assert.strictEqual(gw.calls.filter((c) => c.method).length, 0);
});

test('nowIn gives office time', () => {
  assert.strictEqual(nowIn('America/Los_Angeles', new Date('2026-07-01T19:05:00Z')), '2026-07-01 12:05');
  assert.strictEqual(nowIn('America/New_York', new Date('2026-01-01T04:30:00Z')), '2025-12-31 23:30');
});

test('dates from another year show the year', () => {
  const { dayLabel } = require('../lib/app');
  assert.strictEqual(dayLabel('2025-12-22', '2026-12-05'), 'Dec 22, 2025');
  assert.strictEqual(dayLabel('2026-03-03', '2026-12-05'), 'Mar 3');
});

test('board: checked cases wait under Ready to deliver until their seat appointment is done', async () => {
  const r = await call(mod.port, 'GET', '/');
  assert.match(r.text, /<span>Ready to deliver<\/span><span class="tdc-gcount">1<\/span>/);
  assert.match(r.text, /P\. Placeholder/);
  assert.doesNotMatch(r.text, /G\. Gone/);
  assert.match(r.text, /<span class="tdc-count">5 cases<\/span>/);
  const q = gw.calls.find((c) => c.report === 'lab_cases_for_sync');
  assert.deepStrictEqual(Object.keys(q.params).sort(), ['keep_days', 'limit', 'since']);
  // the late case with its seat appointment tomorrow is flagged 911
  assert.match(r.text, /B\. Sampleton[\s\S]*?tdc-chip-911/);
});

test('board: status tiles count and filter, as in the Hostinger app', async () => {
  let r = await call(mod.port, 'GET', '/');
  assert.match(r.text, /<form class="tdc-stats"/);
  // Active = being made here (in-house, not ready); no tile pressed shows every open case
  assert.match(r.text, /value="active" data-status="accent" aria-pressed="false" aria-label="Active: 1"/);
  assert.match(r.text, /<h2><span data-icon="list"><\/span>Open cases<\/h2><span class="tdc-count">5 cases<\/span>/);
  assert.match(r.text, /value="out" data-status="info" aria-pressed="false" aria-label="Sent out: 2"/);
  assert.match(r.text, /value="overdue" data-status="alert" aria-pressed="false" aria-label="Overdue: 2, 2 of them 911"><span class="tdc-stat-count">2<\/span>/);
  assert.match(r.text, /<span class="tdc-stat-badge">2 911<\/span>/);
  assert.match(r.text, /value="ready" data-status="ok" aria-pressed="false" aria-label="Ready to deliver: 1"/);
  assert.match(r.text, /value="hold" data-status="new" aria-pressed="false" aria-label="On hold: 0"/);
  assert.match(r.text, /data-short="Ready"/);
  r = await call(mod.port, 'GET', '/?t=ready');
  assert.match(r.text, /<h2><span data-icon="list"><\/span>Ready to deliver<\/h2><span class="tdc-count">1 case<\/span>/);
  assert.match(r.text, /P\. Placeholder/);
  assert.doesNotMatch(r.text, /B\. Sampleton/);
  await call(mod.port, 'POST', '/case/704/details', { form: { hold: 'on' } });
  r = await call(mod.port, 'GET', '/?t=hold');
  assert.match(r.text, /aria-label="On hold: 1"/);
  assert.match(r.text, /D\. Dummer[\s\S]*?data-status="warn">On hold</);
});

test('checked: the confirm offers the seat appointment note, and it is added through the gateway', async () => {
  let r = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'checked' } });
  assert.match(r.text, /name="note" checked> Also add &quot;Lab case ready to deliver&quot; to the seat appointment&#39;s note|name="note" checked> Also add "Lab case ready to deliver"/);
  r = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'checked', confirm: 'yes', note: 'on' } });
  assert.strictEqual(r.headers.location, '/case/703?done=checked&note=added');
  const a = gw.calls.find((c) => c.action === 'lab_ready_note');
  assert.deepStrictEqual(a.body, { PatNum: 9003, AptNum: 503, LabCaseNum: 703 });
  const page = await call(mod.port, 'GET', r.headers.location);
  assert.match(page.text, /now says it&#39;s ready to deliver/);
  // the button adds it again only once ("already said")
  r = await call(mod.port, 'POST', '/case/703/note', { form: {} });
  assert.strictEqual(r.headers.location, '/case/703?note=there');
});

test('checked without the note box: no appointment note', async () => {
  await call(mod.port, 'POST', '/case/703/step', { form: { step: 'checked', confirm: 'yes' } });
  assert.ok(!gw.calls.some((c) => c.action === 'lab_ready_note'));
});

test('the note failing does not undo the checked step, and says so', async () => {
  gw.noteFails = true;
  const r = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'checked', confirm: 'yes', note: 'on' } });
  assert.strictEqual(r.headers.location, '/case/703?done=checked&note=failed');
  const page = await call(mod.port, 'GET', r.headers.location);
  assert.match(page.text, /the appointment note was not added/);
  assert.match(page.text, /Add the ready note to the delivery appointment/);
  assert.ok(mod.logs.some((l) => /"event":"ready_note_failed"/.test(l)));
});

test('no note offered without a scheduled seat appointment', async () => {
  // 705 is already checked and its appointment is scheduled: the button shows; 704 has none
  const r = await call(mod.port, 'POST', '/case/704/note', { form: {} });
  assert.strictEqual(r.status, 409);
});

test('already delivered: any open case can leave the board (no Open Dental change)', async () => {
  let page = await call(mod.port, 'GET', '/case/701');
  assert.match(page.text, /Mark delivered/);
  const r = await call(mod.port, 'POST', '/case/701/delivered', { form: { on: '1' } });
  assert.strictEqual(r.headers.location, '/case/701?saved=delivered');
  assert.doesNotMatch((await call(mod.port, 'GET', '/')).text, /B\. Sampleton/);
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT' || c.method === 'POST').length, 0);
  page = await call(mod.port, 'GET', '/case/701');
  assert.match(page.text, /Put it back on the board/);
});

test('seated cases (seat appointment Complete) are off the board even if never marked received or checked', async () => {
  gw.reportRows = null;
  const r = await call(mod.port, 'GET', '/');
  assert.doesNotMatch(r.text, /G\. Gone/);
});

test('mark delivered: off the board and the tiles, and back again', async () => {
  let page = await call(mod.port, 'GET', '/case/705');
  assert.match(page.text, /Mark delivered/);
  let r = await call(mod.port, 'POST', '/case/705/delivered', { form: { on: '1' } });
  assert.strictEqual(r.headers.location, '/case/705?saved=delivered');
  assert.ok(mod.store.getCase(705).delivered);
  assert.doesNotMatch((await call(mod.port, 'GET', '/')).text, /P\. Placeholder/);
  page = await call(mod.port, 'GET', '/case/705?saved=delivered');
  assert.match(page.text, /Put it back on the board/);
  r = await call(mod.port, 'POST', '/case/705/delivered', { form: { on: '0' } });
  assert.strictEqual(mod.store.getCase(705).delivered, undefined);
  assert.match((await call(mod.port, 'GET', '/')).text, /P\. Placeholder/);
});

test('cancel: asks first, writes CANCELLED at the top of the instructions in Open Dental, off the board', async () => {
  let r = await call(mod.port, 'POST', '/case/701/cancel', { form: { why: 'treatment changed' } });
  assert.match(r.text, /Cancel this lab case\?/);
  assert.match(r.text, /value="treatment changed"/);
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT').length, 0);
  r = await call(mod.port, 'POST', '/case/701/cancel', { form: { why: 'treatment changed', confirm: 'yes' } });
  assert.strictEqual(r.headers.location, '/case/701?saved=cancel');
  const put = gw.calls.find((c) => c.method === 'PUT');
  assert.strictEqual(put.path, '/labcases/701');
  assert.strictEqual(put.body.Instructions, 'CANCELLED – treatment changed (2026-11-16, Jo Tester)\nZirconia crown #3, shade A2');
  assert.ok(mod.store.getCase(701).cancelled);
  assert.doesNotMatch((await call(mod.port, 'GET', '/')).text, /B\. Sampleton/);
  const page = await call(mod.port, 'GET', '/case/701?saved=cancel');
  assert.match(page.text, /Cancelled in Open Dental/);
  assert.doesNotMatch(page.text, /name="step"|Cancel case/);
  // a second cancel changes nothing
  await call(mod.port, 'POST', '/case/701/cancel', { form: { confirm: 'yes' } });
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT').length, 1);
  assert.doesNotMatch(mod.logs.join('\n'), /treatment changed|Sampleton/);
});

test('cancel: a case already cancelled in Open Dental shows as cancelled', async () => {
  gw.api.cases[704].Instructions = 'CANCELLED – TEST CASE';
  const page = await call(mod.port, 'GET', '/case/704');
  assert.match(page.text, /<strong>Cancelled\.<\/strong>/);
});

test('cancel: when Open Dental does not keep it, nothing is marked here', async () => {
  gw.api.ignorePut = true;
  const r = await call(mod.port, 'POST', '/case/702/cancel', { form: { confirm: 'yes' } });
  assert.strictEqual(r.status, 502);
  assert.match(r.text, /Not cancelled in Open Dental/);
  assert.strictEqual((mod.store.getCase(702) || {}).cancelled, undefined);
});

test('cases cancelled in Open Dental (Cancelled column) are off the board and the tiles', async () => {
  const r = await call(mod.port, 'GET', '/');
  assert.doesNotMatch(r.text, /V\. Voided/);
  const t = JSON.parse((await call(mod.port, 'GET', '/tiles/late')).text);
  assert.ok(!JSON.stringify(t).includes('Voided'));
});

test('made here: steps are the progress, Ready by, and "mark it ready" sets sent/received/checked in Open Dental', async () => {
  // 704 is Smile Lab (outside); make a fresh in-house case from 703's lab with nothing recorded
  gw.api.cases[703].DateTimeRecd = '0001-01-01 00:00:00';
  gw.api.cases[703].DateTimeSent = '0001-01-01 00:00:00';
  let page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /data-status="info">Made here<\/span>/);
  assert.match(page.text, /Ready by <span/);
  assert.doesNotMatch(page.text, /Mark sent to the lab/);
  assert.match(page.text, /Pick a case type under Case details/);
  await call(mod.port, 'POST', '/case/703/details', { form: { type: 'crown' } });
  page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /0 of 6 done · Next: Scan \/ prep scan/);
  let last;
  for (const [i, l] of mod.store.getCase(703).steps.map((x, j) => [j, x.l])) last = await call(mod.port, 'POST', '/case/703/check', { form: { i: String(i), l, done: '1' } });
  // ticking the last step asks to tell Open Dental, as the Hostinger app did; nothing written yet
  assert.match(last.text, /Every step is done\. Mark it ready in Open Dental\?/);
  assert.strictEqual(puts().length, 0);
  page = await call(mod.port, 'GET', '/case/703');
  assert.match(page.text, /Every step is done/);
  let r = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'ready' } });
  assert.match(r.text, /Mark it ready in Open Dental\?/);
  r = await call(mod.port, 'POST', '/case/703/step', { form: { step: 'ready', confirm: 'yes' } });
  assert.strictEqual(r.status, 303);
  assert.deepStrictEqual(gw.calls.filter((c) => c.method === 'PUT').map((c) => Object.keys(c.body)[0]), ['DateTimeSent', 'DateTimeRecd', 'DateTimeChecked']);
  // on the board it's Ready to deliver, never "At the lab" / "Not sent yet"
  const board = await call(mod.port, 'GET', '/');
  assert.match(board.text, /<span>Ready to deliver<\/span><span class="tdc-gcount">2<\/span>/);
});

test('made here and received in Open Dental before the cut-off date: done (off the board)', async () => {
  const real = mod.data.openCases;
  mod.data.openCases = async () => (await real()).map((c) => (c.labCaseNum === 703 ? { ...c, created: '2026-09-15' } : c));
  assert.doesNotMatch((await call(mod.port, 'GET', '/')).text, /C\. Mockford/);
  await call(mod.port, 'POST', '/settings/save', { roles: 'admin', form: { what: 'donebefore', date: '' } });
  assert.match((await call(mod.port, 'GET', '/')).text, /C\. Mockford/);
});

test('Settings: which Open Dental labs are made here', async () => {
  let page = await call(mod.port, 'GET', '/settings', { roles: 'admin' });
  assert.match(page.text, /value="In-house" checked> In-house/);
  assert.match(page.text, /value="Smile Lab"> Smile Lab/);
  await call(mod.port, 'POST', '/settings/save', { roles: 'admin', form: { what: 'inhouse', lab: 'Smile Lab' } });
  assert.deepStrictEqual(mod.store.settings().inHouseLabs, ['Smile Lab']);
  page = await call(mod.port, 'GET', '/case/701');
  assert.match(page.text, /Made here/);
});

test('hold and an extra check for one case, as in the Hostinger app (no Open Dental change)', async () => {
  let r = await call(mod.port, 'POST', '/case/701/hold', { form: { on: '1' } });
  assert.strictEqual(r.headers.location, '/case/701?saved=hold');
  assert.strictEqual(mod.store.getCase(701).hold, true);
  let page = await call(mod.port, 'GET', '/case/701');
  assert.match(page.text, /Take off hold/);
  r = await call(mod.port, 'POST', '/case/701/addstep', { form: { l: 'Shade photo sent' } });
  assert.strictEqual(r.headers.location, '/case/701?saved=addstep');
  page = await call(mod.port, 'GET', '/case/701');
  assert.match(page.text, /Shade photo sent/);
  await call(mod.port, 'POST', '/case/701/hold', { form: { on: '0' } });
  assert.strictEqual(mod.store.getCase(701).hold, undefined);
  assert.strictEqual(gw.calls.filter((c) => c.method === 'PUT' || c.method === 'POST').length, 0);
});
