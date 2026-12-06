'use strict';
/**
 * The two settings the Dashboard manages (CONTRACT §8): MODULE_SECRET and GATEWAY_KEY.
 *
 * In the one-file install the Dashboard and the gateway write them to
 * /config/shared/module.env (read-only for us). We read it at startup and check it
 * every 30 seconds, so a new or changed key works without a restart.
 *
 * - The file exists: its GATEWAY_KEY is used (none = the module is switched off in the
 *   Dashboard), and its MODULE_SECRET wins over .env.
 * - No file (laptops, tests): both come from .env / the environment.
 *
 * Neither value is ever logged or printed. onChange gets the new values; callers log
 * only that something changed.
 */
const fs = require('node:fs');
const path = require('node:path');
const { parseEnv } = require('./env');

function createModuleSettings({ env = process.env, file = null, everyMs = 30000, onChange = () => {}, onRecheck = null } = {}) {
  const recheckFile = file ? path.join(path.dirname(file), 'recheck') : null;
  let rechecking = null;
  let lastText = null; // null = no file seen
  let current = compute(null);

  function compute(text) {
    if (text === null) {
      return { secret: String(env.MODULE_SECRET || '').trim(), gatewayKey: String(env.GATEWAY_KEY || '').trim(), fromFile: false };
    }
    const f = parseEnv(text);
    return {
      secret: String(f.MODULE_SECRET || env.MODULE_SECRET || '').trim(),
      gatewayKey: String(f.GATEWAY_KEY || '').trim(),
      fromFile: true,
    };
  }

  function read() {
    if (!file) return null;
    try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
  }

  /**
   * CONTRACT §8 (2026-12-01): after a database switch the Dashboard writes an empty
   * `recheck` file next to module.env. Clear the cache, check demo/real again, then delete it.
   */
  function checkRecheck() {
    if (!recheckFile || !onRecheck || rechecking || !fs.existsSync(recheckFile)) return rechecking;
    rechecking = Promise.resolve()
      .then(() => onRecheck())
      .catch(() => {})
      .then(() => { try { fs.unlinkSync(recheckFile); } catch { /* already gone */ } })
      .finally(() => { rechecking = null; });
    return rechecking;
  }

  /** Re-read the file. True if the secret or the key changed. */
  function refresh() {
    const text = read();
    checkRecheck();
    if (text === lastText) return false;
    lastText = text;
    const next = compute(text);
    const changed = next.secret !== current.secret || next.gatewayKey !== current.gatewayKey || next.fromFile !== current.fromFile;
    current = next;
    if (changed) onChange(current);
    return changed;
  }

  refresh();
  let timer = null;
  return {
    get: () => current,
    secret: () => current.secret,
    gatewayKey: () => current.gatewayKey,
    refresh,
    checkRecheck,
    start() { if (file && !timer) { timer = setInterval(refresh, everyMs); timer.unref(); } return this; },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

module.exports = { createModuleSettings };
