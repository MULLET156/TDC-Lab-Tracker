'use strict';
// The Lab Tracker module's HTTP routes (CONTRACT §2–§6, §8).
//   GET /health        no signature
//   everything else    signed by the Dashboard (lib/tdc-verify.js), roles checked here
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { verifyTdcRequest, hasRole, officeFromHeaders } = require('./tdc-verify');

const VERSION = require('../package.json').version;
const ALL_ROLES = ['owner', 'admin', 'doctor', 'hygienist', 'assistant', 'front'];
const STAFF_ROLES = ALL_ROLES;

// CONTRACT §4. Paths are module-relative.
const MANIFEST = {
  contract: 1,
  id: 'lab',
  name: 'Lab Tracker',
  version: VERSION,
  description: 'Lab cases from Open Dental: sent, due back, late, received and ready to deliver',
  icon: 'flask',
  roles: ALL_ROLES,
  nav: [{ label: 'Cases', path: '/' }],
  tiles: [
    { id: 'due-week', title: 'Due back this week', path: '/tiles/due-week', roles: STAFF_ROLES, refreshSeconds: 300 },
    { id: 'late', title: 'Late', path: '/tiles/late', roles: STAFF_ROLES, refreshSeconds: 300 },
    { id: 'to-check', title: 'Received, not checked', path: '/tiles/to-check', roles: STAFF_ROLES, refreshSeconds: 300 },
  ],
  opendental: 'write',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Today in the office time zone, yyyy-MM-dd. */
function todayIn(tz, at = new Date()) {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at); }
  catch { return at.toISOString().slice(0, 10); }
}
function addDays(day, n) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** "today", "tomorrow", "Thu" (this week) or "Dec 9". */
function dayLabel(day, today) {
  if (!day) return '';
  if (day === today) return 'today';
  if (day === addDays(today, 1)) return 'tomorrow';
  if (day === addDays(today, -1)) return 'yesterday';
  const d = new Date(`${day}T12:00:00Z`);
  const diff = Math.round((d - new Date(`${today}T12:00:00Z`)) / 864e5);
  return d.toLocaleDateString('en-US', diff > 1 && diff < 7 ? { weekday: 'short', timeZone: 'UTC' } : { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** The three tiles (CONTRACT §5), from the open cases. */
function tileFor(id, cases, today) {
  const week = addDays(today, 6);
  const byDue = (a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999'));
  let title; let pick; let status; let label;
  if (id === 'due-week') {
    title = 'Due back this week';
    pick = cases.filter((c) => !c.received && c.due && c.due >= today && c.due <= week);
    status = pick.some((c) => c.due === today) ? 'warn' : 'ok';
    label = (c) => `${c.patient} · ${c.lab || 'Lab'} · due ${dayLabel(c.due, today)}`;
  } else if (id === 'late') {
    title = 'Late';
    pick = cases.filter((c) => !c.received && c.due && c.due < today);
    status = pick.length ? 'alert' : 'ok';
    label = (c) => `${c.patient} · ${c.lab || 'Lab'} · was due ${dayLabel(c.due, today)}`;
  } else {
    title = 'Received, not checked';
    pick = cases.filter((c) => c.received);
    status = pick.length ? 'warn' : 'ok';
    label = (c) => `${c.patient} · ${c.lab || 'Lab'}${c.seat ? ` · seat ${dayLabel(c.seat.slice(0, 10), today)}` : ''}`;
  }
  pick.sort(byDue);
  return {
    title,
    value: `${pick.length} ${pick.length === 1 ? 'case' : 'cases'}`,
    status,
    items: pick.slice(0, 8).map((c) => ({ text: label(c), href: `/case/${c.labCaseNum}` })),
    link: '/',
    updated: new Date().toISOString(),
  };
}

function send(res, status, body, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body);
}
const json = (res, status, obj) => send(res, status, JSON.stringify(obj), 'application/json; charset=utf-8');

// CONTRACT §6 + DESIGN.md: the shared look from the Dashboard; module/public/lab.css is layout only.
function page(who, title, inner) {
  const b = esc(who.base);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Lab Tracker</title>
<link rel="stylesheet" href="/shared/tdc.css">
<link rel="stylesheet" href="${b}/static/lab.css">
<script src="/shared/shell.js" defer></script>
<script src="${b}/static/lab.js" defer></script>
</head>
<body data-module="lab">
<main class="tdc-main">
<nav class="tdc-actions" aria-label="Page actions">
<a class="tdc-hbtn" data-kind="list" data-icon="list" href="${b}/" aria-current="page">All cases</a>
</nav>
${inner}
</main>
</body></html>`;
}

function pausedPage(who, err) {
  const off = err && err.code === 'off';
  return page(who, 'Lab Tracker', `<div class="tdc-callout" data-status="${off ? 'info' : 'warn'}" role="status"><span data-icon="alert"></span><div><strong>${off ? 'The Lab Tracker is switched off in the Dashboard.' : 'Paused'}</strong>${off ? 'An owner can switch it on in Dashboard → Settings → Modules.' : esc((err && err.message) || 'Open Dental is not available right now.')}</div></div>`);
}

function boardPage(who, cases, today) {
  const late = cases.filter((c) => !c.received && c.due && c.due < today);
  const groups = [
    { name: 'Late', status: 'alert', list: late },
    { name: 'Received, not checked', status: 'ok', list: cases.filter((c) => c.received) },
    { name: 'At the lab', status: 'info', list: cases.filter((c) => c.sent && !c.received && !late.includes(c)) },
    { name: 'Not sent yet', status: 'new', list: cases.filter((c) => !c.sent && !c.received && !late.includes(c)) },
  ];
  const row = (c) => `<a class="tdc-row" data-status="${c.received ? 'ok' : late.includes(c) ? 'alert' : c.sent ? 'info' : 'new'}" href="${esc(who.base)}/case/${c.labCaseNum}">
<div class="tdc-row-main"><p class="tdc-row-title">${esc(c.patient)}</p>
<div class="tdc-row-chips"><span class="tdc-chip">${esc(c.lab || 'Lab')}</span>${c.seatRisk ? '<span class="tdc-chip tdc-chip-911">911</span>' : ''}</div></div>
<div class="tdc-row-side">${c.due ? `<div${late.includes(c) ? ' class="tdc-urgent"' : ''}>Due ${esc(dayLabel(c.due, today))}</div>` : ''}${c.seat ? `<div>Seat ${esc(dayLabel(c.seat.slice(0, 10), today))}</div>` : ''}</div></a>`;
  const body = groups.filter((g) => g.list.length).map((g) => `<h3 class="tdc-gh" data-status="${g.status}"><span>${g.name}</span><span class="tdc-gcount">${g.list.length}</span></h3>${g.list.map(row).join('')}`).join('');
  return page(who, 'Cases', `<header class="tdc-pagehead"><h2><span data-icon="list"></span>Open cases</h2><span class="tdc-count">${cases.length} open</span><p class="tdc-help">Lab cases in Open Dental that aren't checked yet.</p></header>
${cases.length ? `<section class="tdc-list" aria-label="Cases">${body}</section>` : '<div class="tdc-empty"><p>No open lab cases</p>Lab cases you add in Open Dental show up here.</div>'}`);
}

function createApp({ secret, data, log = (l) => console.log(l), now = () => new Date() }) {
  const secretOf = typeof secret === 'function' ? secret : () => secret;
  if (typeof secret !== 'function' && (!secret || secret.length < 64)) throw new Error('MODULE_SECRET must be at least 64 hex characters (32 random bytes).');
  const pub = path.join(__dirname, '..', 'public');

  async function handle(req, res, who) {
    const url = new URL(req.url, 'http://module');
    const p = url.pathname;
    const today = todayIn(officeFromHeaders(req).tz || process.env.OFFICE_TZ || 'America/Los_Angeles', now());

    if (p === '/manifest.json' && req.method === 'GET') return json(res, 200, MANIFEST);

    const m = /^\/static\/(lab\.js|lab\.css)$/.exec(p);
    if (m && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': m[1].endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      return res.end(fs.readFileSync(path.join(pub, m[1])));
    }

    if (!hasRole(who, STAFF_ROLES)) return send(res, 403, page(who, 'Not allowed', '<div class="tdc-card"><h1>Not allowed</h1><p>Your role can\'t see lab cases.</p></div>'));

    const t = /^\/tiles\/(due-week|late|to-check)$/.exec(p);
    if (t && req.method === 'GET') {
      try {
        return json(res, 200, tileFor(t[1], await data.openCases(), today));
      } catch (e) {
        const off = e && e.code === 'off';
        return json(res, 200, { title: MANIFEST.tiles.find((x) => x.id === t[1]).title, value: off ? 'Switched off' : 'Paused', status: 'warn', items: [], link: '/', updated: new Date().toISOString() });
      }
    }

    if (p === '/' && req.method === 'GET') {
      try { return send(res, 200, boardPage(who, await data.openCases(), today)); }
      catch (e) { if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e)); throw e; }
    }

    return send(res, 404, page(who, 'Not found', '<div class="tdc-card"><h1>Not found</h1></div>'));
  }

  return http.createServer((req, res) => {
    const start = Date.now();
    let user = '-';
    res.on('finish', () => {
      // CONTRACT §8: one JSON line per request, path only (no query string, no bodies).
      log(JSON.stringify({ time: new Date().toISOString(), user, method: req.method, path: req.url.split('?')[0], status: res.statusCode, ms: Date.now() - start }));
    });
    if (req.url === '/health' && req.method === 'GET') return json(res, 200, { ok: true, version: VERSION, contract: 1 });
    const s = secretOf();
    if (!s || s.length < 64) { req.resume(); return send(res, 503, 'The Lab Tracker is waiting for its settings from the Dashboard (Settings → Modules).', 'text/plain; charset=utf-8'); }
    const who = verifyTdcRequest(s, req);
    if (!who) { req.resume(); return send(res, 401, 'Unauthorized', 'text/plain'); }
    user = who.user;
    handle(req, res, who).catch((err) => {
      if (!res.headersSent) send(res, 500, page(who, 'Error', '<div class="tdc-card"><h1>Something went wrong</h1><p>Try again in a moment.</p></div>')); else res.destroy();
      log(JSON.stringify({ time: new Date().toISOString(), event: 'error', code: (err && err.code) || 'error' }));
    });
    return undefined;
  });
}

module.exports = { createApp, MANIFEST, VERSION, tileFor, todayIn, dayLabel, addDays };
