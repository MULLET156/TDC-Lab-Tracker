'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { watchGateway, FAST_MS, SLOW_MS } = require('../lib/gatewaywatch');

// Fake clock: setTimer records the wait; run() fires the next tick.
function harness(answers) {
  let t = 0; const waits = []; let next = null; const events = [];
  const w = watchGateway({
    check: async () => answers(t),
    onOk: () => events.push(['ok', t]),
    onFail: () => events.push(['fail', t]),
    now: () => t,
    setTimer: (fn, ms) => { waits.push(ms); next = () => { t += ms; return fn(); }; return null; },
  });
  const settle = () => new Promise((r) => setImmediate(r));
  return { waits, events, async run(n) { await settle(); for (let i = 0; i < n; i++) { await next(); await settle(); } }, stop: () => w.stop() };
}

test('gateway late at start: retried every 5 seconds, no failure logged (#55)', async () => {
  const h = harness((t) => ({ ok: t >= 15000, reason: 'down', gateway: {} }));
  await h.run(4);
  assert.deepStrictEqual(h.waits.slice(0, 4), [FAST_MS, FAST_MS, FAST_MS, SLOW_MS]);
  assert.deepStrictEqual(h.events, [['ok', 15000]]);
  h.stop();
});

test('gateway down for over 2 minutes: logged once, then every 5 minutes', async () => {
  const h = harness(() => ({ ok: false, reason: 'down' }));
  await h.run(30);
  assert.strictEqual(h.events.filter((e) => e[0] === 'fail').length, 1);
  assert.strictEqual(h.events[0][1], 120000);
  assert.strictEqual(h.waits[h.waits.length - 1], SLOW_MS);
  h.stop();
});

test('a failure after running fine gets 2 fast minutes again', async () => {
  const h = harness((t) => ({ ok: t < 300000 || t >= 310000, reason: 'down', gateway: {} }));
  await h.run(3);
  assert.deepStrictEqual(h.waits.slice(0, 3), [SLOW_MS, FAST_MS, FAST_MS]);
  assert.deepStrictEqual(h.events, [['ok', 0], ['ok', 310000]]);
  h.stop();
});
