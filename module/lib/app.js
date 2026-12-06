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
/** Now in the office time zone, "yyyy-MM-dd HH:mm" (what Open Dental stores). */
function nowIn(tz, at = new Date()) {
  try {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(at).map((x) => [x.type, x.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
  } catch { return at.toISOString().slice(0, 16).replace('T', ' '); }
}
/** "2:30 pm" from "yyyy-MM-ddTHH:mm". */
function timeLabel(dt) {
  const m = /T(\d{2}):(\d{2})/.exec(String(dt || ''));
  if (!m) return '';
  const h = Number(m[1]);
  return `${((h + 11) % 12) + 1}:${m[2]} ${h < 12 ? 'am' : 'pm'}`;
}
/** "today", "tomorrow", "Thu" (this week), "Dec 9", or "Dec 9, 2025" in another year. */
function dayLabel(day, today) {
  if (!day) return '';
  if (day === today) return 'today';
  if (day === addDays(today, 1)) return 'tomorrow';
  if (day === addDays(today, -1)) return 'yesterday';
  const d = new Date(`${day}T12:00:00Z`);
  const diff = Math.round((d - new Date(`${today}T12:00:00Z`)) / 864e5);
  if (diff > 1 && diff < 7) return d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  return d.toLocaleDateString('en-US', day.slice(0, 4) === today.slice(0, 4) ? { month: 'short', day: 'numeric', timeZone: 'UTC' } : { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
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
  cases = [...cases].sort((a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999')) || a.lastName.localeCompare(b.lastName));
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

const STEPS = [
  { step: 'sent', field: 'sent', name: 'Sent', button: 'Mark sent to the lab', done: 'Marked sent to the lab.' },
  { step: 'received', field: 'received', name: 'Received', button: 'Mark received from the lab', done: 'Marked received from the lab.' },
  { step: 'checked', field: 'checked', name: 'Checked', button: 'Mark checked, ready to deliver', done: 'Marked checked: ready to deliver.' },
];
const nextStep = (c) => STEPS.find((s) => !c[s.field]) || null;
const when = (dt, today) => (dt ? `${dayLabel(dt.slice(0, 10), today)}${dt.length > 10 ? ', ' + timeLabel(dt) : ''}` : '');

function stepsBar(c, today) {
  const cur = nextStep(c);
  const items = STEPS.map((s, i) => {
    const done = Boolean(c[s.field]);
    const state = done ? ' data-state="done"' : s === cur ? ' aria-current="step"' : ' data-state="todo"';
    return `<li class="tdc-step"${state}><span class="tdc-step-n">${i + 1}</span><span class="tdc-step-name">${s.name}</span>${done ? `<small>${esc(dayLabel(c[s.field].slice(0, 10), today))}</small>` : ''}</li>`;
  }).join('');
  const n = cur ? STEPS.indexOf(cur) + 1 : STEPS.length;
  return `<ol class="tdc-steps" aria-label="Case progress">${items}</ol>
<div class="tdc-steps-now">${cur ? `Step ${n} of ${STEPS.length} · ${cur.name}` : 'Ready to deliver'} <div class="tdc-meter" style="--value:${Math.round(((cur ? n - 1 : n) / STEPS.length) * 100)}%"></div></div>`;
}

function casePage(who, c, today, flash) {
  const b = esc(who.base);
  const cur = nextStep(c);
  const late = !c.received && c.due && c.due < today;
  const row = (label, value) => (value ? `<div><dt>${label}</dt><dd>${value}</dd></div>` : '');
  const action = cur ? `<form class="lab-step" method="post" action="${b}/case/${c.labCaseNum}/step">
<input type="hidden" name="step" value="${cur.step}">
<button class="tdc-btn tdc-btn-primary" type="submit">${esc(cur.button)}</button>
<p class="tdc-help">You'll be asked to confirm. It's saved in Open Dental with today's date and time.</p>
</form>` : `<div class="tdc-callout" data-status="ok" role="status"><span data-icon="check"></span><div><strong>Ready to deliver.</strong>Checked ${esc(when(c.checked, today))}.</div></div>`;
  return page(who, c.patient, `${flash ? `<div class="tdc-callout" data-status="${flash.status}" role="status"><span data-icon="${flash.status === 'ok' ? 'check' : 'alert'}"></span><div>${flash.html}</div></div>` : ''}
<header class="tdc-pagehead"><h2><span data-icon="flask"></span>${esc(c.patient)}</h2>${late ? '<span class="tdc-badge-alert">Late</span>' : ''}<p class="tdc-help">${esc(c.lab || 'Lab case')}${c.doctor ? ' · ' + esc(c.doctor) : ''}</p></header>
<section class="tdc-card">
${stepsBar(c, today)}
${action}
</section>
<section class="tdc-card"><h3>Details</h3>
<dl class="tdc-details">
${row('Lab', esc(c.lab) + (c.labPhone ? ` · <a href="tel:${esc(c.labPhone.replace(/[^0-9+]/g, ''))}">${esc(c.labPhone)}</a>` : ''))}
${row('Doctor', esc(c.doctor))}
${row('Created', esc(dayLabel(c.created, today)))}
${row('Due back', c.due ? `<span${late ? ' class="tdc-text-alert"' : ''}>${esc(dayLabel(c.due, today))}</span>` : 'No due date')}
${row('Seat appointment', c.seat ? esc(when(c.seat, today)) + (c.seatStatus && c.seatStatus !== 'Scheduled' ? ` · ${esc(c.seatStatus)}` : '') : 'Not linked')}
${row('Sent', esc(when(c.sent, today)))}
${row('Received', esc(when(c.received, today)))}
${row('Checked', esc(when(c.checked, today)))}
</dl>
${c.instructions ? `<h4>Instructions</h4><p class="lab-instructions">${esc(c.instructions)}</p>` : ''}
</section>`);
}

function confirmPage(who, c, s, today) {
  const b = esc(who.base);
  return page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title">
<h2 id="lab-confirm-title" class="tdc-dtitle">${esc(s.button)}?</h2>
<p>${esc(c.patient)} · ${esc(c.lab || 'Lab case')}. Open Dental will show it ${esc(s.name.toLowerCase())} ${esc(dayLabel(today, today))}, now.</p>
<form method="post" action="${b}/case/${c.labCaseNum}/step">
<input type="hidden" name="step" value="${s.step}"><input type="hidden" name="confirm" value="yes">
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, ${esc(s.button.charAt(0).toLowerCase() + s.button.slice(1))}</button>
<a class="tdc-btn" href="${b}/case/${c.labCaseNum}">Cancel</a></div>
</form></section>`);
}

/** A small urlencoded form body (no files). */
function readForm(req, max = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= max) chunks.push(c); });
    req.on('end', () => (size > max ? reject(Object.assign(new Error('too big'), { code: 'too_big' })) : resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))));
    req.on('error', reject);
  });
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

    const cm = /^\/case\/([1-9][0-9]{0,9})(\/step)?$/.exec(p);
    if (cm) {
      const num = Number(cm[1]);
      const tz = officeFromHeaders(req).tz || process.env.OFFICE_TZ || 'America/Los_Angeles';
      const notFound = () => send(res, 404, page(who, 'Not found', `<div class="tdc-card"><h1>Case not found</h1><p>Open Dental has no lab case with that number.</p><p><a href="${esc(who.base)}/">All cases</a></p></div>`));
      try {
        if (!cm[2] && req.method === 'GET') {
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          const done = STEPS.find((x) => x.step === url.searchParams.get('done'));
          return send(res, 200, casePage(who, c, today, done ? { status: 'ok', html: `<strong>Saved in Open Dental.</strong>${esc(done.done)}` } : null));
        }
        if (cm[2] && req.method === 'POST') {
          const form = await readForm(req);
          const s = STEPS.find((x) => x.step === form.get('step'));
          if (!s) return send(res, 400, page(who, 'Not saved', '<div class="tdc-card"><h1>Not saved</h1><p>Unknown step.</p></div>'));
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          if (nextStep(c) !== s) {
            // Someone else already moved this case on (or the page was old): show it as it is now.
            return send(res, 409, casePage(who, c, today, { status: 'warn', html: `<strong>Not changed.</strong>This case is already past that step, or a step before it is missing. Here it is as Open Dental has it now.` }));
          }
          if (form.get('confirm') !== 'yes') return send(res, 200, confirmPage(who, c, s, today));
          try {
            await data.setStep(num, c.patNum, s.step, nowIn(tz, now()));
          } catch (e) {
            log(JSON.stringify({ time: new Date().toISOString(), event: 'step_failed', step: s.step, code: (e && e.code) || 'error' }));
            const fresh = await data.caseDetail(num).catch(() => c);
            return send(res, 502, casePage(who, fresh || c, today, { status: 'alert', html: `<strong>Not saved in Open Dental.</strong>${esc((e && e.message) || 'Try again in a moment.')}` }));
          }
          log(JSON.stringify({ time: new Date().toISOString(), event: 'step_saved', step: s.step, case: num }));
          res.writeHead(303, { Location: `/case/${num}?done=${s.step}`, 'Cache-Control': 'no-store' });
          return res.end();
        }
      } catch (e) {
        if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e));
        if (e && e.code === 'too_big') return send(res, 413, 'Too big', 'text/plain');
        throw e;
      }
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

module.exports = { createApp, MANIFEST, VERSION, tileFor, todayIn, nowIn, dayLabel, addDays, STEPS };
