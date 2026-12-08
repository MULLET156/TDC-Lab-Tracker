'use strict';
// How often to ask the gateway (CONTRACT §1), Installer request lab-tracker #55:
// after start, and after any failure, ask every 5 seconds for 2 minutes, then
// every 5 minutes. A failure is logged only once it has lasted past those
// 2 minutes, so a suite restart (every part starting at once) stays quiet.
const FAST_MS = 5 * 1000;
const FAST_FOR_MS = 2 * 60 * 1000;
const SLOW_MS = 5 * 60 * 1000;

function watchGateway({ check, onOk, onFail, now = Date.now, setTimer = setTimeout }) {
  let failingSince = null;
  let reported = false;
  let wasOk = null;
  let fastUntil = now() + FAST_FOR_MS;
  let stopped = false;
  let timer = null;

  async function tick() {
    if (stopped) return;
    let g;
    try { g = await check(); } catch (e) { g = { ok: false, reason: String((e && e.message) || e) }; }
    if (stopped) return;
    const t = now();
    if (g && g.off) {
      failingSince = null; reported = false; wasOk = null;
    } else if (g && g.ok) {
      if (wasOk !== true && onOk) onOk(g);
      wasOk = true; failingSince = null; reported = false;
    } else {
      if (failingSince === null) { failingSince = t; if (wasOk === true) fastUntil = t + FAST_FOR_MS; }
      wasOk = false;
      if (!reported && t - failingSince >= FAST_FOR_MS) { reported = true; if (onFail) onFail(g || {}); }
    }
    const wait = (!(g && g.ok) && !(g && g.off) && t < fastUntil) ? FAST_MS : SLOW_MS;
    timer = setTimer(tick, wait);
    if (timer && timer.unref) timer.unref();
  }
  tick();
  return { stop() { stopped = true; if (timer) clearTimeout(timer); } };
}

module.exports = { watchGateway, FAST_MS, FAST_FOR_MS, SLOW_MS };
