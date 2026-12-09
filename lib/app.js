'use strict';
// The Lab Tracker module's HTTP routes (CONTRACT §2–§6, §8).
//   GET /health        no signature
//   everything else    signed by the Dashboard (lib/tdc-verify.js), roles checked here
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { verifyTdcRequest, hasRole, officeFromHeaders } = require('./tdc-verify');
const X = require('./extras');
const { odDay } = require('./data');
const IMP = require('./importer');
const { readMultipart } = require('./multipart');
const SET = require('./settings-edit');
const { slipPDF } = require('./slip');
const { FIELDS, GROUPS, SHADES } = require('./library');

const VERSION = require('../package.json').version;
const ALL_ROLES = ['owner', 'admin', 'doctor', 'hygienist', 'assistant', 'front'];
const STAFF_ROLES = ALL_ROLES;
const ADMIN_ROLES = ['owner', 'admin'];

// CONTRACT §4. Paths are module-relative.
const MANIFEST = {
  contract: 1,
  id: 'lab',
  name: 'Lab Tracker',
  version: VERSION,
  description: 'Lab cases from Open Dental: sent, due back, late, received and ready to deliver',
  icon: 'flask',
  roles: ALL_ROLES,
  nav: [{ label: 'Cases', path: '/' }, { label: 'Labs', path: '/labs' }],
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
function tileFor(id, cases, today, stateOf = () => null) {
  const week = addDays(today, 6);
  const byDue = (a, b) => String(a.due || '9999').localeCompare(String(b.due || '9999'));
  const st = (c) => stateOf(c) || { inHouse: false, ready: Boolean(c.checked), late: !c.received && Boolean(c.due) && c.due < today };
  let title; let pick; let status; let label;
  if (id === 'due-week') {
    title = 'Due back this week';
    pick = cases.filter((c) => !st(c).ready && !(!st(c).inHouse && c.received) && c.due && c.due >= today && c.due <= week);
    status = pick.some((c) => c.due === today) ? 'warn' : 'ok';
    label = (c) => `${c.patient} · ${c.lab || 'Lab'} · ${st(c).inHouse ? 'ready by' : 'due'} ${dayLabel(c.due, today)}`;
  } else if (id === 'late') {
    title = 'Late';
    pick = cases.filter((c) => st(c).late);
    status = pick.length ? 'alert' : 'ok';
    label = (c) => `${c.patient} · ${c.lab || 'Lab'} · was due ${dayLabel(c.due, today)}`;
  } else {
    title = 'Received, not checked';
    pick = cases.filter((c) => !st(c).inHouse && c.received && !c.checked);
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
function page(who, title, inner, head = '') {
  const b = esc(who.base);
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)} · Lab Tracker</title>
<link rel="stylesheet" href="/shared/tdc.css">
<link rel="stylesheet" href="${b}/static/lab.css">
<script src="/shared/shell.js" defer></script>
${head}<script src="${b}/static/lab.js" defer></script>
</head>
<body data-module="lab">
<main class="tdc-main">
<nav class="tdc-actions" aria-label="Page actions">
<a class="tdc-hbtn" data-kind="new" data-icon="plus" href="${b}/new">New case</a><a class="tdc-hbtn" data-kind="list" data-icon="list" href="${b}/">All cases</a><a class="tdc-hbtn" data-icon="truck" href="${b}/labs">Labs</a>${hasRole(who, ADMIN_ROLES) ? `<a class="tdc-hbtn" data-kind="setup" data-icon="settings" href="${b}/settings">Settings</a>` : ''}
</nav>
${inner}
</main>
</body></html>`;
}

function pausedPage(who, err) {
  const off = err && err.code === 'off';
  return page(who, 'Lab Tracker', `<div class="tdc-callout" data-status="${off ? 'info' : 'warn'}" role="status"><span data-icon="alert"></span><div><strong>${off ? 'The Lab Tracker is switched off in the Dashboard.' : 'Paused'}</strong>${off ? 'An owner can switch it on in Dashboard → Settings → Modules.' : esc((err && err.message) || 'Open Dental is not available right now.')}</div></div>`);
}

/** 911, as in the Hostinger app: not finished, and the patient is in within 2 days. */
const seatRisk = (c, today, st) => Boolean(!(st ? st.ready : c.checked) && c.seat && !c.seatDone && c.seat.slice(0, 10) >= today && c.seat.slice(0, 10) <= addDays(today, 2));
/** The delivery (seat) appointment passed and the case wasn't delivered: it needs a new date. */
const seatPassed = (c, today) => Boolean(c.seat && !c.seatDone && c.seat.slice(0, 10) < today);
/** Tight: an outside case due back a day or less before its delivery appointment. */
const isTight = (c, today, st) => Boolean(!st.inHouse && !st.ready && !st.late && c.due && c.seat && c.seat.slice(0, 10) >= today && c.seat.slice(0, 10) <= addDays(c.due, 1));

// Outside labs: the Hostinger app's one checklist. Three of its steps are kept by Open Dental
// (sent, received, checked); the rest are the tracker's own (Settings → Outside-lab steps).
const OD_STEPS = [
  { step: 'sent', l: 'Shipped / uploaded' },
  { step: 'received', l: 'Back in office' },
  { step: 'checked', l: 'Checked & ready to deliver' },
];
const AT_LAB = /lab confirmed|confirmed received|received by (the )?lab/i;
const OD_LIKE = /shipped|uploaded|back in office|received back|back from (the )?lab|checked & ready|ready to deliver/i;

/** The next step: the first one not done after the last one done (the Hostinger app's "Next"). */
const nextOf = (list) => { let k = -1; list.forEach((s, i) => { if (s.done) k = i; }); return list.slice(k + 1).find((s) => !s.done) || list.find((s) => !s.done) || null; };
/** One list of steps for a case, in order: { kind: 'own', i } ticks here; { kind: 'od', step } is Open Dental's. */
function stepList(c, e, st) {
  const own = e.steps.map((s, i) => ({ kind: 'own', i, l: s.l, done: Boolean(s.done), by: s.by, at: s.at }));
  if (st.inHouse) return own;
  const mine = own.filter((x) => !OD_LIKE.test(x.l));
  const od = OD_STEPS.map((s) => ({ kind: 'od', step: s.step, l: s.l, done: Boolean(c[s.step]), on: c[s.step] || '' }));
  return [...mine.filter((x) => !AT_LAB.test(x.l)), od[0], ...mine.filter((x) => AT_LAB.test(x.l)), od[1], od[2]];
}

/** Outside labs: where the case is (Not sent · Sent · At lab · Back), as the Hostinger app's pill. */
function sendPill(c, e, st, today) {
  if (st.inHouse || st.ready) return '';
  const atLab = e.steps.find((s) => s.done && AT_LAB.test(s.l));
  const [t, d, status] = c.received ? ['Back', c.received, 'ok'] : atLab ? ['At lab', '', 'info'] : c.sent ? ['Sent', c.sent, 'info'] : ['Not sent', '', 'new'];
  return `<span class="tdc-chip" data-status="${status}">${t}${d ? ' · ' + esc(dayLabel(d.slice(0, 10), today)) : ''}</span>`;
}

function rowChips(c, e, settings, today) {
  const t = X.typeOf(settings, e.type);
  const st = X.caseState(c, e, settings, today);
  return [
    `<span class="tdc-chip">${esc(t ? t.name : 'No case type')}</span>`,
    e.teeth.length ? `<span class="tdc-chip">${esc(X.teethLabel(e.teeth))}</span>` : '',
    `<span class="tdc-chip">${esc(c.lab || 'Lab')}</span>`,
    sendPill(c, e, st, today),
    e.rush ? '<span class="tdc-chip" data-status="warn">Rush</span>' : '',
    e.links && e.links.length ? '<span class="tdc-chip">Linked</span>' : '',
    seatRisk(c, today, st) ? '<span class="tdc-chip tdc-chip-911">911</span>' : '',
    seatPassed(c, today) ? '<span class="tdc-chip" data-status="warn">Needs new delivery date</span>' : '',
    isTight(c, today, st) ? '<span class="tdc-chip" data-status="warn">Tight: back right before delivery</span>' : '',
    e.remake ? '<span class="tdc-chip" data-status="warn">Remake</span>' : '',
    e.hold ? '<span class="tdc-chip" data-status="warn">On hold</span>' : '',
  ].join('');
}

/** "Next: Mill · Last: Scan (JT)" under the chips, like the Hostinger app. */
function rowNext(c, e, st) {
  const nx = nextOf(stepList(c, e, st));
  const last = e.steps.filter((s) => s.done && s.at).sort((a, b) => b.at - a.at)[0];
  const head = st.ready ? 'Ready to deliver' : nx ? `Next: <strong>${esc(nx.l)}</strong>` : '';
  const tail = last ? ` · Last: ${esc(last.l)}${last.by ? ` (${esc(initials(last.by))})` : ''}` : '';
  return head || tail ? `<p class="tdc-row-sub">${head}${tail}</p>` : '';
}
const initials = (name) => (/^[A-Z]{1,3}$/.test(name) ? name : String(name).split(/\s+/).filter(Boolean).map((w) => w[0].toUpperCase()).join('').slice(0, 3));

/** Due and delivery dates, then the step meter with "2/6 steps", as in the Hostinger app. */
function rowSide(c, e, today, st) {
  const list = stepList(c, e, st);
  const done = list.filter((s) => s.done).length;
  const late = st.late;
  const seatWarn = seatRisk(c, today, st) || seatPassed(c, today);
  return `<div class="tdc-row-side">${c.due ? `<div${late ? ' class="tdc-urgent"' : ''}>${late ? 'Late · ' : st.inHouse ? 'Ready by ' : 'Back '}${esc(dayLabel(c.due, today))}</div>` : '<div>No due date</div>'}${c.seat ? `<div${seatWarn ? ' class="tdc-urgent"' : ''}>Delivery ${esc(dayLabel(c.seat.slice(0, 10), today))}</div>` : ''}${list.length ? `<div><span class="tdc-meter" style="--value:${Math.round((done / list.length) * 100)}%"></span></div><div>${done}/${list.length} steps</div>` : ''}</div>`;
}

const GROUP_BY = [['status', 'Due date'], ['type', 'Case type'], ['lab', 'Lab']];
// The status tiles, as in the Hostinger app (DESIGN.md §5). They filter the list.
const TILES = [
  { id: 'active', label: 'Active', short: 'Active', icon: 'flask', status: 'accent', help: 'Being made here' },
  { id: 'out', label: 'Sent out', short: 'Sent', icon: 'box', status: 'info' },
  { id: 'overdue', label: 'Overdue', short: 'Overdue', icon: 'alert', status: 'alert' },
  { id: 'ready', label: 'Ready to deliver', short: 'Ready', icon: 'check', status: 'ok' },
  { id: 'hold', label: 'On hold', short: 'On hold', icon: 'pause', status: 'warn' },
];

function boardPage(who, all, today, store, query = {}) {
  const b = esc(who.base);
  const settings = store.settings();
  const groupBy = GROUP_BY.some(([k]) => k === query.group) ? query.group : 'status';
  const tile = TILES.find((t) => t.id === query.t) || null; // none pressed: every open case
  const q = String(query.q || '').trim().toLowerCase().slice(0, 80);
  const labFilter = String(query.lab || '');
  const labs = [...new Set(all.map((c) => c.lab || 'Lab'))].sort();
  const extrasOf = new Map(all.map((c) => [c.labCaseNum, X.view(store.getCase(c.labCaseNum), settings, X.isInHouse(c.lab, settings))]));
  const ex = (c) => extrasOf.get(c.labCaseNum);
  const typeName = (c) => { const t = X.typeOf(settings, ex(c).type); return t ? t.name : ''; };
  const stOf = new Map(all.map((c) => [c.labCaseNum, X.caseState(c, ex(c), settings, today)]));
  const st = (c) => stOf.get(c.labCaseNum);
  const late = (c) => st(c).late;
  const inTile = {
    all: () => true,
    active: (c) => st(c).inHouse && !st(c).ready && !ex(c).hold,
    out: (c) => !st(c).inHouse && c.sent && !c.received,
    overdue: (c) => late(c) || seatRisk(c, today, st(c)),
    ready: (c) => st(c).ready,
    hold: (c) => Boolean(ex(c).hold),
  };
  const tileHtml = TILES.map((t) => {
    const list = all.filter(inTile[t.id]);
    const n911 = t.id === 'overdue' ? list.filter((c) => seatRisk(c, today, st(c))).length : 0;
    // Zero overdue is a normal day: show it green, not red (DESIGN.md §5 tile colours).
    const status = t.id === 'overdue' && !list.length ? 'ok' : t.id === 'hold' && !list.length ? 'new' : t.status;
    return `<button class="tdc-stat" type="submit" name="t" value="${t.id}" data-status="${status}" aria-pressed="${t === tile}" aria-label="${esc(t.label)}: ${list.length}${n911 ? `, ${n911} of them 911` : ''}"><span class="tdc-stat-count">${list.length}</span><span data-icon="${t.icon}"></span><span class="tdc-stat-label" data-short="${esc(t.short)}">${esc(t.label)}</span>${n911 ? `<span class="tdc-stat-badge">${n911} 911</span>` : ''}</button>`;
  }).join('');
  const haystack = (c) => { const e = ex(c); return [c.patient, c.lastName, c.lab, typeName(c), X.teethLabel(e.teeth), e.labNo, e.tracking, e.notes, ...Object.values(e.fields || {})].join(' ').toLowerCase(); };
  // Rush first, then by date, as in the Hostinger app.
  const byDue = (a, c) => (Boolean(ex(c).rush) - Boolean(ex(a).rush)) || String(a.due || '9999').localeCompare(String(c.due || '9999')) || String(a.created || '').localeCompare(String(c.created || '')) || a.lastName.localeCompare(c.lastName);
  let cases = all.filter(inTile[tile ? tile.id : 'all']).sort(byDue);
  if (labFilter) cases = cases.filter((c) => (c.lab || 'Lab') === labFilter);
  if (q) cases = cases.filter((c) => haystack(c).includes(q));
  const statusOf = (c) => ({ ready: 'ok', late: 'alert', tocheck: 'warn', atlab: 'info', making: 'info' }[st(c).group] || 'new');
  let groups;
  if (groupBy === 'status') {
    // The Hostinger app's groups: what needs doing first, then by when it's due.
    const week = addDays(today, 7);
    const bucket = (c) => (seatRisk(c, today, st(c)) ? 'e911' : seatPassed(c, today) ? 'nnd' : late(c) ? 'late' : st(c).ready ? 'ready' : !c.due ? 'none' : c.due <= week ? 'week' : 'later');
    const of = (k) => cases.filter((c) => bucket(c) === k);
    groups = [
      { name: '911 · not finished, patient in within 2 days', status: 'alert', list: of('e911') },
      { name: 'Needs new delivery date', status: 'warn', list: of('nnd') },
      { name: 'Overdue', status: 'alert', list: of('late') },
      { name: 'Ready to deliver', status: 'ok', list: of('ready').sort((a, c) => String(a.seat || '9999').localeCompare(String(c.seat || '9999'))) },
      { name: 'Next 7 days', status: '', list: of('week') },
      { name: 'Later', status: '', list: of('later') },
      { name: 'No due date', status: '', list: of('none') },
    ];
  } else {
    const key = groupBy === 'type' ? (c) => typeName(c) || 'No case type' : (c) => c.lab || 'Lab';
    const names = [...new Set(cases.map(key))].sort((a, c) => (a === 'No case type') - (c === 'No case type') || a.localeCompare(c));
    groups = names.map((name) => ({ name, status: '', list: cases.filter((c) => key(c) === name) }));
  }
  const row = (c) => `<a class="tdc-row" data-status="${statusOf(c)}" data-find="${esc(haystack(c))}" href="${b}/case/${c.labCaseNum}">
<div class="tdc-row-main"><p class="tdc-row-title">${esc(c.patient)}</p>
<div class="tdc-row-chips">${rowChips(c, ex(c), settings, today)}</div>${rowNext(c, ex(c), st(c))}</div>
${rowSide(c, ex(c), today, st(c))}</a>`;
  const body = groups.filter((g) => g.list.length).map((g) => `<h3 class="tdc-gh"${g.status ? ` data-status="${g.status}"` : ''}><span>${esc(g.name)}</span><span class="tdc-gcount">${g.list.length}</span></h3><section class="tdc-list" aria-label="${esc(g.name)}">${g.list.map(row).join('')}</section>`).join('');
  const title = !tile ? 'Open cases' : tile.id === 'active' ? 'Being made here' : tile.label;
  const hidden = (names) => names.map(([k, v]) => (v ? `<input type="hidden" name="${k}" value="${esc(v)}">` : '')).join('');
  return page(who, 'Cases', `<form class="tdc-stats" method="get" action="${b}/" aria-label="Case status">${hidden([['group', groupBy === 'status' ? '' : groupBy]])}${tileHtml}</form>
<header class="tdc-pagehead"><h2><span data-icon="list"></span>${esc(title)}</h2><span class="tdc-count">${cases.length} ${cases.length === 1 ? 'case' : 'cases'}</span><p class="tdc-help">Lab cases from Open Dental that aren't delivered yet. A case leaves the board when its delivery appointment is set Complete in Open Dental, or when you mark it delivered. 911: not finished, and the patient is in within 2 days.</p></header>
<form class="tdc-find lab-find" method="get" action="${b}/" role="search">${hidden([['t', tile ? tile.id : ''], ['group', groupBy === 'status' ? '' : groupBy]])}
<input type="search" name="q" value="${esc(query.q || '')}" placeholder="Search patient, case type, teeth, notes…" aria-label="Search cases" maxlength="80" autocomplete="off">
<select name="lab" aria-label="Lab"><option value="">All labs</option>${labs.map((l) => `<option${l === labFilter ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
${q || labFilter ? `<a class="tdc-btn" href="${b}/${tile ? `?t=${tile.id}` : ''}">Clear search</a>` : ''}
</form>
<div class="tdc-groupby"><form class="lab-groupby" method="get" action="${b}/">${hidden([['t', tile ? tile.id : ''], ['q', query.q || ''], ['lab', labFilter]])}<span class="tdc-seg-label">Group by</span><div class="tdc-seg" role="group" aria-label="Group by">${GROUP_BY.map(([k, label]) => `<button type="submit" name="group" value="${k}" aria-pressed="${k === groupBy}">${label}</button>`).join('')}</div></form><a class="tdc-btn lab-new-phone" href="${b}/new"><span data-icon="plus"></span>New case</a></div>
<div class="lab-results">${cases.length ? body : ''}<div class="tdc-empty lab-nomatch"${cases.length ? ' hidden' : ''}>${all.length ? '<p>No cases match</p>Try fewer letters, another tile, or Clear search.' : '<p>No open lab cases</p>Lab cases you add in Open Dental show up here.'}</div></div>`);
}

const STEPS = [
  { step: 'sent', field: 'sent', name: 'Sent', button: 'Mark sent to the lab', done: 'Marked sent to the lab.' },
  { step: 'received', field: 'received', name: 'Received', button: 'Mark received from the lab', done: 'Marked received from the lab.' },
  { step: 'checked', field: 'checked', name: 'Checked', button: 'Mark checked, ready to deliver', done: 'Marked checked: ready to deliver.' },
];
const nextStep = (c) => STEPS.find((s) => !c[s.field]) || null;
const when = (dt, today) => (dt ? `${dayLabel(dt.slice(0, 10), today)}${dt.length > 10 ? ', ' + timeLabel(dt) : ''}` : '');


const fmtStamp = (ms, tz) => {
  if (!ms) return '';
  try { return new Date(ms).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch { return ''; }
};

function detailsCard(who, c, e, settings, inHouse) {
  const b = esc(who.base);
  const t = X.typeOf(settings, e.type);
  const groups = GROUPS.map((g) => {
    const list = X.types(settings).filter((x) => (x.group || 'Other') === g && (!x.off || x.id === e.type));
    return list.length ? `<optgroup label="${esc(g)}">${list.map((x) => `<option value="${esc(x.id)}"${x.id === e.type ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  const fieldIds = t ? t.fields : ['shade', 'material'];
  const lists = [];
  const fieldHtml = fieldIds.filter((k) => FIELDS[k]).map((k) => {
    const f = FIELDS[k]; const v = e.fields[k] || ''; const id = `lab-f-${k}`;
    if (f.opts) return `<div class="tdc-field"><label for="${id}">${esc(f.label)}</label><select id="${id}" name="f_${k}"><option value="">—</option>${f.opts.map((o) => `<option${o === v ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></div>`;
    let list = '';
    const items = k === 'material' ? materialsFor(settings, t) : k === 'shade' ? (Array.isArray(settings.shades) && settings.shades.length ? settings.shades : SHADES) : f.list;
    if (items && items.length) { list = ` list="${id}-list"`; lists.push(`<datalist id="${id}-list">${items.map((o) => `<option value="${esc(o)}">`).join('')}</datalist>`); }
    return `<div class="tdc-field"><label for="${id}">${esc(f.label)}</label><input id="${id}" name="f_${k}" value="${esc(v)}"${list}${f.num ? ' inputmode="decimal"' : ''}${f.ph ? ` placeholder="${esc(f.ph)}"` : ''} maxlength="120" autocomplete="off"></div>`;
  }).join('');
  return `<section class="tdc-card"><h3>Case details</h3>
<form class="tdc-form lab-details" method="post" action="${b}/case/${c.labCaseNum}/details">
<div class="lab-grid">
<div class="tdc-field"><label for="lab-type">Case type</label><select id="lab-type" name="type"><option value="">Not set</option>${groups}</select></div>
<div class="tdc-field"><label for="lab-teeth">Teeth</label><input id="lab-teeth" name="teeth" value="${esc(e.teeth.join(', '))}" placeholder="e.g. 3, 14-15" maxlength="120" autocomplete="off"></div>
${fieldHtml}
<div class="tdc-field"><label for="lab-labno">Lab case #</label><input id="lab-labno" name="labNo" value="${esc(e.labNo || '')}" maxlength="60" autocomplete="off"></div>
<div class="tdc-field"><label for="lab-track">Tracking #</label><input id="lab-track" name="tracking" value="${esc(e.tracking || '')}" maxlength="80" autocomplete="off"></div>
</div>
<div class="lab-checks"><label class="tdc-check"><input type="checkbox" name="rush"${e.rush ? ' checked' : ''}> Rush</label>
<label class="tdc-check"><input type="checkbox" name="hold"${e.hold ? ' checked' : ''}> On hold</label>
<label class="tdc-check"><input type="checkbox" name="remake"${e.remake ? ' checked' : ''}> Remake</label>
<div class="tdc-field"><label for="lab-remake">Remake reason</label><input id="lab-remake" name="remakeReason" value="${esc(e.remakeReason || '')}" maxlength="200" autocomplete="off"></div></div>
<div class="tdc-field"><label for="lab-notes">Notes</label><textarea id="lab-notes" name="notes" rows="3" maxlength="4000">${esc(e.notes || '')}</textarea></div>
${lists.join('')}
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary lab-details-save" type="submit">Save details</button><span class="tdc-help lab-details-status" role="status">${inHouse ? 'Changing the case type changes the steps.' : ''}</span></div>
</form></section>`;
}

function materialsFor(settings, t) {
  const { DEFAULT_MATCATS, DEF_MAT } = require('./library');
  const cats = Array.isArray(settings.matcats) && settings.matcats.length ? settings.matcats : DEFAULT_MATCATS;
  const want = t && DEF_MAT[t.id] ? DEF_MAT[t.id][0] : null;
  return cats.filter((cat) => !want || !want.length || want.includes(cat.id)).flatMap((cat) => cat.items);
}


function commsCard(who, c, e, tz) {
  const b = esc(who.base);
  return `<section class="tdc-card"><h3>Lab communication</h3>
${e.comms.length ? `<ul class="lab-comms">${e.comms.slice().reverse().map((m) => `<li><small class="tdc-help">${esc(m.by || '')} · ${esc(fmtStamp(m.at, tz))}</small><p>${esc(m.text)}</p></li>`).join('')}</ul>` : '<p class="tdc-help">Nothing logged yet. Note calls, emails and changes with the lab here.</p>'}
<form class="tdc-form lab-addstep" method="post" action="${b}/case/${c.labCaseNum}/comm"><div class="tdc-field"><label for="lab-comm">Add a note</label><textarea id="lab-comm" name="text" rows="2" maxlength="2000" required placeholder="e.g. Called lab, shade changed to A3. Talked to Sarah."></textarea></div><button class="tdc-btn" type="submit">Add note</button></form></section>`;
}

function photosCard(who, c, list, tz) {
  const b = esc(who.base);
  return `<section class="tdc-card"><h3>Photos <span class="tdc-gcount">${list.length}</span></h3>
${list.length ? `<ul class="lab-photos">${list.map((ph, i) => `<li><a href="${b}/case/${c.labCaseNum}/photo/${ph.id}" target="_blank" rel="noopener"><img src="${b}/case/${c.labCaseNum}/photo/${ph.id}" alt="Photo ${i + 1}" loading="lazy"></a>
<form method="post" action="${b}/case/${c.labCaseNum}/photo/${ph.id}/delete"><small class="tdc-help">${esc(fmtStamp(ph.at, tz))}</small> <button class="tdc-btn" type="submit">Delete</button></form></li>`).join('')}</ul>` : '<p class="tdc-help">Shade photos, the prep, the case when it comes back. They stay on the office server.</p>'}
<form class="tdc-form" method="post" action="${b}/case/${c.labCaseNum}/photos" enctype="multipart/form-data">
<div class="tdc-field"><label for="lab-photo">Add a photo (JPEG, PNG or WebP, up to 12 MB)</label><input id="lab-photo" type="file" name="photo" accept="image/jpeg,image/png,image/webp" required></div>
<div class="tdc-btn-row"><button class="tdc-btn" type="submit">Add photo</button></div></form></section>`;
}

function linksCard(who, c, e, others, settings, today) {
  const b = esc(who.base);
  const linked = (e.links || []).map((n) => others.find((o) => o.labCaseNum === n) || { labCaseNum: n, missing: true });
  const free = others.filter((o) => o.labCaseNum !== c.labCaseNum && !(e.links || []).includes(o.labCaseNum));
  const line = (o) => (o.missing ? `Case ${o.labCaseNum}` : [o.type || 'No case type', o.lab, o.created ? `made ${dayLabel(o.created, today)}` : ''].filter(Boolean).join(' · '));
  return `<section class="tdc-card"><h3>Linked cases</h3>
${linked.length ? `<ul class="lab-links">${linked.map((o) => `<li><a href="${b}/case/${o.labCaseNum}">${esc(line(o))}</a><form method="post" action="${b}/case/${c.labCaseNum}/link"><input type="hidden" name="other" value="${o.labCaseNum}"><input type="hidden" name="on" value="0"><button class="tdc-btn" type="submit">Unlink</button></form></li>`).join('')}</ul>` : '<p class="tdc-help">Cases that belong together, like a crown and its abutment, or upper and lower.</p>'}
${free.length ? `<form class="tdc-form lab-linkadd" method="post" action="${b}/case/${c.labCaseNum}/link"><input type="hidden" name="on" value="1"><div class="tdc-field"><label for="lab-link">Link another of this patient's cases</label><select id="lab-link" name="other" required><option value="">Choose…</option>${free.map((o) => `<option value="${o.labCaseNum}">${esc(line(o))}</option>`).join('')}</select></div><div class="tdc-btn-row"><button class="tdc-btn" type="submit">Link</button></div></form>` : ''}
</section>`;
}

function historyCard(e, tz) {
  if (!e.log || !e.log.length) return '';
  return `<details class="tdc-card lab-historybox"><summary><h3>History (${e.log.length})</h3></summary><ul class="lab-history">${e.log.slice(-20).reverse().map((h) => `<li><small class="tdc-help">${esc(fmtStamp(h.at, tz))} · ${esc(h.by || '')}</small> ${esc(h.what)}</li>`).join('')}</ul></details>`;
}


/** Steps, as in the Hostinger app: one checklist with a big meter. The tracker's own steps tick at
 * once; Open Dental's (outside labs: sent, received, checked) ask to confirm first. */
function stepsCard(who, c, e, st, tz, today) {
  const b = esc(who.base);
  const list = stepList(c, e, st);
  const done = list.filter((s) => s.done).length;
  const nx = nextOf(list);
  const open = !e.delivered && !e.cancelled;
  const line = (s) => {
    const next = s === nx && open ? ' lab-nextup' : '';
    if (!open) return `<li${s.done ? ' class="lab-done"' : ''}><label class="tdc-check"><input type="checkbox"${s.done ? ' checked' : ''} disabled> <span>${esc(s.l)}</span></label></li>`;
    if (s.kind === 'od') {
      if (s.done) return `<li class="lab-od lab-done${next}"><label class="tdc-check"><input type="checkbox" checked disabled> <span>${esc(s.l)}</span></label><small class="tdc-help">Open Dental · ${esc(when(s.on, today))}</small></li>`;
      return `<li class="lab-od${next}"><form class="lab-tick" method="post" action="${b}/case/${c.labCaseNum}/step"><input type="hidden" name="step" value="${s.step}"><label class="tdc-check"><input type="checkbox"> ${esc(s.l)}</label><button class="tdc-btn lab-tick-save" type="submit">Save</button><small class="tdc-help">Open Dental (asks first)</small></form></li>`;
    }
    return `<li class="${((s.done ? 'lab-done' : '') + next).trim()}"><form class="lab-tick" method="post" action="${b}/case/${c.labCaseNum}/check"><input type="hidden" name="i" value="${s.i}"><input type="hidden" name="l" value="${esc(s.l)}"><input type="hidden" name="done" value="${s.done ? '0' : '1'}">
<label class="tdc-check"><input type="checkbox"${s.done ? ' checked' : ''}> <span>${esc(s.l)}</span></label><button class="tdc-btn lab-tick-save" type="submit">Save</button>${s.done ? `<small class="tdc-help">${esc(s.by || '')}${s.at ? ' · ' + esc(fmtStamp(s.at, tz)) : ''}</small>` : ''}</form></li>`;
  };
  const ready = st.inHouse && st.allDone && !c.checked && open
    ? `<div class="tdc-callout" data-status="ok" role="status"><span data-icon="check"></span><div><strong>Every step is done.</strong>Tell Open Dental it's ready, so the schedule shows it.</div></div>
<form class="lab-step" method="post" action="${b}/case/${c.labCaseNum}/step"><input type="hidden" name="step" value="ready"><button class="tdc-btn tdc-btn-primary" type="submit">Mark it ready in Open Dental</button></form>` : '';
  const note = c.checked && open && noteAppt(c, today)
    ? `<form class="lab-step" method="post" action="${b}/case/${c.labCaseNum}/note"><button class="tdc-btn" type="submit">Add the ready note to the delivery appointment</button><p class="tdc-help">Adds "Lab case ready to deliver" to the appointment's note in Open Dental, once.</p></form>` : '';
  const empty = !list.length ? `<p class="tdc-help">${st.inHouse ? 'Pick a case type under Case details to get its steps.' : 'No steps yet.'}</p>` : '';
  return `<section class="tdc-card lab-steps"><h3>Steps</h3>
${list.length ? `<div class="lab-bigprog"><span class="tdc-meter" style="--value:${Math.round((done / list.length) * 100)}%"></span><span class="tdc-help">${done} of ${list.length} done${nx && open ? ` · Next: ${esc(nx.l)}` : ''}</span></div>` : ''}
${empty}${list.length ? `<ul class="lab-checklist">${list.map(line).join('')}</ul>` : ''}
${open ? `<form class="tdc-form lab-addstep" method="post" action="${b}/case/${c.labCaseNum}/addstep"><div class="tdc-field"><label for="lab-addstep">Add a check for this case</label><input id="lab-addstep" name="l" maxlength="120" required autocomplete="off" placeholder="e.g. Shade photo sent"></div><button class="tdc-btn" type="submit">Add</button></form>` : ''}
${ready}${note}</section>`;
}

/** The delivery appointment bar at the top of a case, as in the Hostinger app. */
function seatBar(c, st, today) {
  const due = c.due ? ` · ${st.inHouse ? 'Ready by' : 'Due back'} <span${st.late ? ' class="tdc-text-alert"' : ''}>${esc(dayLabel(c.due, today))}</span>` : '';
  if (!c.seat) return `<p class="lab-seatbar">Delivery appointment: <strong>not linked</strong>${due}. <span class="tdc-help">Link it in Open Dental (the lab case's Sched Appt).</span></p>`;
  const flag = seatRisk(c, today, st) ? `<div class="tdc-callout" data-status="alert" role="status"><span data-icon="alert"></span><div><strong>911.</strong>Not finished, and the patient is in ${esc(dayLabel(c.seat.slice(0, 10), today))}.</div></div>`
    : seatPassed(c, today) ? `<div class="tdc-callout" data-status="warn" role="status"><span data-icon="alert"></span><div><strong>Needs a new delivery date.</strong>The ${esc(dayLabel(c.seat.slice(0, 10), today))} appointment passed without delivery. Book the new one in Open Dental and link it to this lab case.</div></div>`
      : isTight(c, today, st) ? `<div class="tdc-callout" data-status="warn" role="status"><span data-icon="alert"></span><div><strong>Tight.</strong>Due back a day or less before the delivery appointment.</div></div>` : '';
  return `<p class="lab-seatbar">Delivery appointment: <strong>${esc(when(c.seat, today))}</strong>${c.seatStatus && c.seatStatus !== 'Scheduled' ? ` · ${esc(c.seatStatus)}` : ''}${due}</p>${flag}`;
}

function casePage(who, c, today, flash, extra = {}) {
  const b = esc(who.base);
  const settings = extra.settings || {};
  const e = extra.e || X.view(null, settings, false);
  const st = X.caseState(c, e, settings, today);
  const t = X.typeOf(settings, e.type);
  const cancelled = Boolean(e.cancelled || /^CANCELLED/i.test(c.instructions || ''));
  const n = c.labCaseNum;
  const chips = [
    `<span class="tdc-chip">${esc(t ? t.name : 'No case type')}</span>`,
    e.teeth.length ? `<span class="tdc-chip">${esc(X.teethLabel(e.teeth))}</span>` : '',
    `<span class="tdc-chip">${esc(c.lab || 'Lab')}</span>`,
    st.inHouse ? '<span class="tdc-chip" data-status="info">Made here</span>' : sendPill(c, e, st, today),
    st.ready ? '<span class="tdc-chip" data-status="ok">Ready to deliver</span>' : '',
    st.late ? '<span class="tdc-chip" data-status="alert">Overdue</span>' : '',
    e.rush ? '<span class="tdc-chip" data-status="warn">Rush</span>' : '',
    e.hold ? '<span class="tdc-chip" data-status="warn">On hold</span>' : '',
    e.remake ? '<span class="tdc-chip" data-status="warn">Remake</span>' : '',
  ].join('');
  const top = cancelled
    ? `<div class="tdc-callout" data-status="warn" role="status"><span data-icon="x"></span><div><strong>Cancelled.</strong>It's off the board. To bring it back, take "CANCELLED" out of its instructions in Open Dental.</div></div>`
    : e.delivered
      ? `<form class="lab-actions" method="post" action="${b}/case/${n}/delivered"><input type="hidden" name="on" value="0"><p><strong>Delivered</strong> ${esc(fmtStamp(e.delivered, extra.tz))}. It's off the board.</p><button class="tdc-btn" type="submit">Put it back on the board</button></form>`
      : `<div class="tdc-btn-row lab-actions">
<form method="post" action="${b}/case/${n}/delivered"><input type="hidden" name="on" value="1"><button class="tdc-btn tdc-btn-primary" type="submit">Mark delivered</button></form>
<form method="post" action="${b}/case/${n}/hold"><input type="hidden" name="on" value="${e.hold ? '0' : '1'}"><button class="tdc-btn" type="submit">${e.hold ? 'Take off hold' : 'Put on hold'}</button></form>
<form method="post" action="${b}/case/${n}/cancel"><button class="tdc-btn" type="submit">Cancel case</button></form></div>
<p class="tdc-help">Delivered and hold are kept here; Open Dental isn't changed.</p>`;
  const labCard = `<section class="tdc-card"><h3>${esc(c.lab || 'Lab')}</h3>
<dl class="tdc-details">
${c.labPhone ? `<div><dt>Phone</dt><dd><a href="tel:${esc(c.labPhone.replace(/[^0-9+]/g, ''))}">${esc(c.labPhone)}</a></dd></div>` : ''}
${c.doctor ? `<div><dt>Doctor</dt><dd>${esc(c.doctor)}</dd></div>` : ''}
${!st.inHouse && c.sent ? `<div><dt>Sent</dt><dd>${esc(when(c.sent, today))}${e.tracking ? ` · Tracking ${esc(e.tracking)}` : ''}</dd></div>` : ''}
</dl>
${c.instructions ? `<h4>Instructions (Open Dental)</h4><p class="lab-instructions">${esc(c.instructions)}</p>` : ''}
<p class="tdc-help"><a href="${b}/labs">Labs</a>: phone, email, address and turnarounds.</p></section>`;
  return page(who, c.patient, `${flash ? `<div class="tdc-callout" data-status="${flash.status}" role="status"><span data-icon="${flash.status === 'ok' ? 'check' : 'alert'}"></span><div>${flash.html}</div></div>` : ''}
<header class="tdc-pagehead"><h2><span data-icon="flask"></span>${esc(c.patient)}</h2><span class="tdc-count">Pt #${esc(c.patNum)}</span>
<div class="tdc-row-chips lab-headchips">${chips}</div>
<p class="tdc-help">Lab case ${n}${c.created ? ` · made ${esc(dayLabel(c.created, today))}` : ''}${c.doctor ? ' · ' + esc(c.doctor) : ''}</p></header>
<section class="tdc-card lab-top">${seatBar(c, st, today)}${top}</section>
${extra.e ? stepsCard(who, c, cancelled && !e.cancelled ? { ...e, cancelled: 1 } : e, st, extra.tz, today) : ''}
<div class="tdc-btn-row lab-tools"><a class="tdc-btn" href="${b}/case/${n}/label"><span data-icon="grid"></span>Print label</a><a class="tdc-btn" href="${b}/case/${n}/slip" target="_blank" rel="noopener"><span data-icon="list"></span>Lab slip (PDF)</a><a class="tdc-btn" href="${b}/new?pat=${esc(c.patNum)}"><span data-icon="plus"></span>New case for this patient</a></div>
${extra.e ? linksCard(who, c, e, extra.others || [], settings, today) : ''}
${labCard}
${extra.e ? commsCard(who, c, e, extra.tz) + detailsCard(who, c, e, settings, extra.inHouse) + historyCard(e, extra.tz) + photosCard(who, c, extra.photos || [], extra.tz) : ''}`);
}

/** Made here, every step done: Open Dental gets sent, received and checked at once. */
function readyConfirmPage(who, c, today) {
  const sNote = noteAppt(c, today) ? `<label class="tdc-check"><input type="checkbox" name="note" checked> Also add "Lab case ready to deliver" to the delivery appointment's note (${esc(dayLabel(c.seat.slice(0, 10), today))}, ${esc(timeLabel(c.seat))})</label>` : '';
  return page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title"><h2 id="lab-confirm-title" class="tdc-dtitle">Every step is done. Mark it ready in Open Dental?</h2><p>${esc(c.patient)} · ${esc(c.lab || 'Made here')}. Open Dental will show it sent, received and checked ${esc(dayLabel(today, today))}, now.</p>
<form method="post" action="${esc(who.base)}/case/${c.labCaseNum}/step"><input type="hidden" name="step" value="ready"><input type="hidden" name="confirm" value="yes">${sNote}<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, mark it ready</button> <a class="tdc-btn" href="${esc(who.base)}/case/${c.labCaseNum}">Not now</a></div></form></section>`);
}

/** A seat appointment that can take the "ready to deliver" note: linked, Scheduled, not past. */
const noteAppt = (c, today) => Boolean(c.aptNum && c.seat && c.seatStatus === 'Scheduled' && c.seat.slice(0, 10) >= today);

// Case labels for the box or bin, as in the Hostinger app (same printers and sizes).
const LABELS = [
  { id: 'd30252', name: 'DYMO 30252 Address (1⅛″ × 3½″)', w: 3.5, h: 1.125, tip: 'your DYMO LabelWriter, paper size 30252 Address' },
  { id: 'd30336', name: 'DYMO 30336 Small multipurpose (1″ × 2⅛″)', w: 2.125, h: 1, tip: 'your DYMO LabelWriter, paper size 30336 1 in x 2-1/8 in' },
  { id: 'd30334', name: 'DYMO 30334 Medium multipurpose (1¼″ × 2¼″)', w: 2.25, h: 1.25, tip: 'your DYMO LabelWriter, paper size 30334 2-1/4 in x 1-1/4 in' },
  { id: 'd30256', name: 'DYMO 30256 Shipping (2⁵⁄₁₆″ × 4″)', w: 4, h: 2.3125, tip: 'your DYMO LabelWriter, paper size 30256 Shipping' },
  { id: 'b1201', name: 'Brother DK-1201 Address (29 × 90 mm)', w: 3.5, h: 1.14, tip: 'your Brother QL printer, paper size 29mm x 90mm' },
  { id: 'z2x1', name: 'Zebra / Rollo 2″ × 1″', w: 2, h: 1, tip: 'your Zebra or Rollo printer, paper size 2 x 1 in' },
  { id: 'z4x6', name: 'Zebra / Rollo 4″ × 6″ shipping', w: 6, h: 4, tip: 'your Zebra or Rollo printer, paper size 4 x 6 in, landscape' },
];

function labelHtml(b, c, e, settings, L, today) {
  const t = X.typeOf(settings, e.type);
  const f = e.fields || {};
  const q = Math.min(L.h, L.w * 0.42) - 0.12;
  const pt = Math.max(6, Math.min(L.h * 7.6, L.w * 3.4, (L.w - q - 0.3) * 6.2, 16));
  const small = L.w < 2.5;
  const det = [e.teeth.length ? X.teethLabel(e.teeth) : '', f.shade ? 'Shade ' + f.shade : '', small ? '' : f.material || ''].filter(Boolean).join(' · ');
  const inHouse = X.isInHouse(c.lab, settings);
  const when = [c.due ? `${inHouse ? 'Ready' : 'Back'} ${dayLabel(c.due, today)}` : '', c.seat && !small ? `Seat ${dayLabel(c.seat.slice(0, 10), today)}` : ''].filter(Boolean).join(' · ');
  const flags = [e.rush ? 'RUSH' : '', e.remake ? 'REMAKE' : ''].filter(Boolean).map((x) => `<span class="lab-label-flag">${x}</span>`).join('');
  return `<div class="lab-label" style="width:${L.w}in;height:${L.h}in">
<div class="lab-label-text"><div class="lab-label-name" style="font-size:${(pt * 1.25).toFixed(1)}pt">${flags}${esc(c.patient)} <span style="font-weight:400;font-size:${pt.toFixed(1)}pt">Pt #${c.patNum}</span></div>
<div style="font-size:${pt.toFixed(1)}pt">${esc(t ? t.name : 'Lab case')}</div>
${det ? `<div style="font-size:${(pt * 0.9).toFixed(1)}pt">${esc(det)}</div>` : ''}
${when ? `<div style="font-size:${(pt * 0.9).toFixed(1)}pt">${esc(when)}</div>` : ''}
${L.h >= 1.1 ? `<div style="font-size:${(pt * 0.8).toFixed(1)}pt">${esc(c.lab || '')}${c.doctor ? ' · ' + esc(c.doctor) : ''}</div>` : ''}</div>
<div class="lab-qr" style="width:${q.toFixed(2)}in;height:${q.toFixed(2)}in" data-qr="${b}/case/${c.labCaseNum}"></div></div>`;
}

function labelPage(who, c, e, settings, L, today) {
  const b = esc(who.base);
  // The label alone on the paper when printing; size from the chosen printer.
  const head = `<script src="${b}/static/qr.js" defer></script>
<style>@media print{@page{size:${L.w}in ${L.h}in;margin:0}body *{visibility:hidden!important}.lab-label,.lab-label *{visibility:visible!important}.lab-label{position:fixed;left:0;top:0;box-shadow:none!important;border:0!important;border-radius:0!important}}</style>`;
  return page(who, 'Case label', `<header class="tdc-pagehead"><h2><span data-icon="grid"></span>Case label</h2><p class="tdc-help"><a href="${b}/case/${c.labCaseNum}">Back to the case</a></p></header>
<section class="tdc-card">
<form class="tdc-form lab-label-size" method="get" action="${b}/case/${c.labCaseNum}/label"><div class="tdc-field"><label for="lab-lsize">Label printer and size</label><select id="lab-lsize" name="size">${LABELS.map((l) => `<option value="${l.id}"${l === L ? ' selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div><noscript><button class="tdc-btn" type="submit">Show</button></noscript></form>
<div class="lab-label-preview">${labelHtml(b, c, e, settings, L, today)}</div>
<p class="tdc-help">In the print window choose ${esc(L.tip)}, scale <strong>100%</strong> (or "Actual size"), margins <strong>None</strong>, and turn off headers and footers. Scanning the QR code with a phone camera opens this case.</p>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary lab-print" type="button">Print label</button></div>
</section>`, head);
}

function labsPage(who, labs, open, settings) {
  const b = esc(who.base);
  const card = (l) => {
    const mine = open.filter((c) => c.lab === l.name);
    const out = mine.filter((c) => c.sent && !c.received).length;
    return `<section class="tdc-card"><h3>${esc(l.name)}${X.isInHouse(l.name, settings) ? ' <span class="tdc-chip">In-house</span>' : ''}</h3>
<dl class="tdc-details">
${l.phone ? `<div><dt>Phone</dt><dd><a href="tel:${esc(l.phone.replace(/[^0-9+]/g, ''))}">${esc(l.phone)}</a></dd></div>` : ''}
${l.fax ? `<div><dt>Fax</dt><dd>${esc(l.fax)}</dd></div>` : ''}
${l.email ? `<div><dt>Email</dt><dd><a href="mailto:${esc(l.email)}">${esc(l.email)}</a></dd></div>` : ''}
${l.address ? `<div><dt>Address</dt><dd>${esc(l.address)}</dd></div>` : ''}
<div><dt>Open cases</dt><dd><a href="${b}/?lab=${encodeURIComponent(l.name)}">${mine.length}</a>${out ? ` · ${out} at the lab` : ''}</dd></div>
${l.services.length ? `<div><dt>Turnaround</dt><dd>${l.services.map((t) => `${esc(t.name)}${t.days ? `: ${t.days} days` : ''}`).join('<br>')}</dd></div>` : ''}
${l.year && l.year.cases ? `<div><dt>Last 12 months</dt><dd>${l.year.cases} cases back, ${l.year.avg ?? '?'} days on average (longest ${l.year.max})${l.year.late ? `, <span class="tdc-urgent">${l.year.late} late</span>` : ''}</dd></div>` : ''}
</dl></section>`;
  };
  return page(who, 'Labs', `<header class="tdc-pagehead"><h2><span data-icon="truck"></span>Labs</h2><span class="tdc-count">${labs.length}</span><p class="tdc-help">From Open Dental's lab list (Lists → Laboratories). Contact details and turnarounds are changed there.</p></header>
${labs.length ? labs.map(card).join('') : '<div class="tdc-empty"><p>No labs in Open Dental</p>Add them in Open Dental under Lists → Laboratories.</div>'}`);
}

/** "sent and received": the steps a confirm records (a later step records the missing ones before it). */
const also = (c, s) => {
  const cur = nextStep(c) || s;
  const names = STEPS.slice(STEPS.indexOf(cur), STEPS.indexOf(s) + 1).map((x) => x.name.toLowerCase());
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
};
function confirmPage(who, c, s, today) {
  const b = esc(who.base);
  const note = s.step === 'checked' && noteAppt(c, today)
    ? `<label class="tdc-check"><input type="checkbox" name="note" checked> Also add "Lab case ready to deliver" to the seat appointment's note (${esc(dayLabel(c.seat.slice(0, 10), today))}, ${esc(timeLabel(c.seat))})</label>` : '';
  return page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title">
<h2 id="lab-confirm-title" class="tdc-dtitle">${esc(s.button)}?</h2>
<p>${esc(c.patient)} · ${esc(c.lab || 'Lab case')}. Open Dental will show it ${esc(also(c, s))} ${esc(dayLabel(today, today))}, now.</p>
<form method="post" action="${b}/case/${c.labCaseNum}/step">
<input type="hidden" name="step" value="${s.step}"><input type="hidden" name="confirm" value="yes">
${note}
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, ${esc(s.button.charAt(0).toLowerCase() + s.button.slice(1))}</button>
<a class="tdc-btn" href="${b}/case/${c.labCaseNum}">Cancel</a></div>
</form></section>`);
}

// ---------- New case: made in Open Dental, the tracker's fields here ----------

function newSearchPage(who, q, found, today) {
  const b = esc(who.base);
  const born = (d) => (d ? ` · born ${new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}` : '');
  return page(who, 'New case', `<header class="tdc-pagehead"><h2><span data-icon="plus"></span>New case</h2><p class="tdc-help">The case is made in Open Dental, so it shows there and in the Daysheet too.</p></header>
<section class="tdc-card"><form class="tdc-form" method="get" action="${b}/new" role="search">
<div class="tdc-field"><label for="lab-q">Patient (last name, or last, first)</label><input id="lab-q" name="q" value="${esc(q)}" minlength="2" maxlength="80" autocomplete="off" autofocus required placeholder="e.g. smi or smith, j"></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Find</button></div></form></section>
${q ? (found.length ? `<section class="tdc-list" aria-label="Patients">${found.map((p) => `<a class="tdc-row" data-status="info" href="${b}/new?pat=${p.patNum}"><div class="tdc-row-main"><p class="tdc-row-title">${esc(p.name)}</p><div class="tdc-row-chips"><span class="tdc-chip">${esc(born(p.born).slice(3))}</span></div></div></a>`).join('')}</section>` : '<div class="tdc-empty"><p>No patients found</p>Check the spelling, or type fewer letters.</div>') : ''}`);
}

function newFormPage(who, pat, labs, docs, appts, settings, values, today, problem) {
  const b = esc(who.base);
  const v = values || {};
  const sel = (a, b2) => (String(a) === String(b2) ? ' selected' : '');
  const inHouseFirst = [...labs].sort((a, b2) => Number(X.isInHouse(b2.Description, settings)) - Number(X.isInHouse(a.Description, settings)) || String(a.Description).localeCompare(String(b2.Description)));
  const typeOpts = GROUPS.map((g) => {
    const list = X.types(settings).filter((x) => (x.group || 'Other') === g && (!x.off || x.id === v.type));
    return list.length ? `<optgroup label="${esc(g)}">${list.map((x) => `<option value="${esc(x.id)}"${sel(x.id, v.type)}>${esc(x.name)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  return page(who, 'New case', `${problem ? `<div class="tdc-callout" data-status="warn" role="alert"><span data-icon="alert"></span><div><strong>Not made yet.</strong>${esc(problem)}</div></div>` : ''}
<header class="tdc-pagehead"><h2><span data-icon="plus"></span>New case for ${esc(pat.name)}</h2><p class="tdc-help"><a href="${b}/new">Pick a different patient</a></p></header>
<form class="tdc-form" method="post" action="${b}/new">
<input type="hidden" name="pat" value="${pat.patNum}">
<section class="tdc-card"><h3>In Open Dental</h3><div class="lab-grid">
<div class="tdc-field"><label for="lab-lab">Made by</label><select id="lab-lab" name="lab" required><option value="">Choose…</option>${inHouseFirst.map((l) => `<option value="${Number(l.LaboratoryNum)}"${sel(l.LaboratoryNum, v.lab)}>${esc(l.Description)}</option>`).join('')}</select></div>
<div class="tdc-field"><label for="lab-doc">Doctor</label><select id="lab-doc" name="prov" required><option value="">Choose…</option>${docs.map((d) => `<option value="${d.provNum}"${sel(d.provNum, v.prov || settings.defaultDoctor)}>${esc(d.name)}</option>`).join('')}</select></div>
<div class="tdc-field"><label for="lab-due">Due back, or ready by (made here)</label><input id="lab-due" type="date" name="due" value="${esc(v.due || '')}" min="${today}"></div>
<div class="tdc-field"><label for="lab-seat">Seat appointment</label><select id="lab-seat" name="apt"><option value="">None yet</option>${appts.map((a) => `<option value="${a.aptNum}"${sel(a.aptNum, v.apt)}>${esc(dayLabel(a.at.slice(0, 10), today))}, ${esc(timeLabel(a.at))}${a.what ? ' · ' + esc(a.what) : ''}</option>`).join('')}</select></div>
</div>
<div class="tdc-field"><label for="lab-instr">Instructions for the lab</label><textarea id="lab-instr" name="instructions" rows="3" maxlength="2000">${esc(v.instructions || '')}</textarea></div>
<label class="tdc-check"><input type="checkbox" name="sent"${v.sent ? ' checked' : ''}> Sent to the lab today (outside labs only)</label>
</section>
<section class="tdc-card"><h3>In the tracker</h3><div class="lab-grid">
<div class="tdc-field"><label for="lab-type">Case type</label><select id="lab-type" name="type"><option value="">Not set</option>${typeOpts}</select></div>
<div class="tdc-field"><label for="lab-teeth">Teeth</label><input id="lab-teeth" name="teeth" value="${esc(v.teeth || '')}" placeholder="e.g. 3, 14-15" maxlength="120" autocomplete="off"></div>
</div>
<label class="tdc-check"><input type="checkbox" name="rush"${v.rush ? ' checked' : ''}> Rush</label>
<p class="tdc-help">Shade, material and the other details go on the case page after it's made.</p>
</section>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Next: check and make it</button> <a class="tdc-btn" href="${b}/">Cancel</a></div>
</form>`);
}

function newConfirmPage(who, pat, form, labName, docName, appt, typeName, today) {
  const b = esc(who.base);
  const hidden = [...form.entries()].filter(([k]) => k !== 'confirm').map(([k, val]) => `<input type="hidden" name="${esc(k)}" value="${esc(val)}">`).join('');
  const row = (label, value) => (value ? `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>` : '');
  return page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title">
<h2 id="lab-confirm-title" class="tdc-dtitle">Make this lab case in Open Dental?</h2>
<dl class="tdc-details">${row('Patient', pat.name)}${row('Made by', labName)}${row('Doctor', docName)}${row('Due back', form.get('due') ? dayLabel(form.get('due'), today) : 'No due date')}${row('Seat appointment', appt ? `${dayLabel(appt.at.slice(0, 10), today)}, ${timeLabel(appt.at)}` : 'None yet')}${row('Sent', form.get('sent') === 'on' ? 'Today' : 'Not yet')}${row('Case type', typeName)}${row('Teeth', form.get('teeth'))}${row('Instructions', form.get('instructions'))}</dl>
<form method="post" action="${b}/new">${hidden}<input type="hidden" name="confirm" value="yes">
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, make the case</button> <a class="tdc-btn" href="${b}/new?pat=${pat.patNum}">Go back</a></div></form></section>`);
}

// ---------- Settings → Import from the Hostinger app (owner and admin) ----------

function typeForm(b, t, add) {
  const fieldBoxes = Object.entries(FIELDS).map(([k, f]) => `<label class="tdc-check"><input type="checkbox" name="f_${k}"${t && t.fields.includes(k) ? ' checked' : ''}> ${esc(f.label)}</label>`).join('');
  return `<form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="${add ? 'addtype' : 'type'}">${t && !add ? `<input type="hidden" name="id" value="${esc(t.id)}">` : ''}
<div class="lab-grid"><div class="tdc-field"><label>Name<input name="name" value="${esc(t ? t.name : '')}" maxlength="80" required autocomplete="off"></label></div>
<div class="tdc-field"><label>Group<select name="group">${GROUPS.map((g) => `<option${t && t.group === g ? ' selected' : ''}>${esc(g)}</option>`).join('')}</select></label></div></div>
<div class="tdc-field"><label>Steps, one per line (in-house cases)<textarea name="steps" rows="${Math.max(3, Math.min(10, ((t && t.steps.length) || 3) + 1))}" maxlength="5000">${esc(t ? t.steps.join('\n') : '')}</textarea></label></div>
<fieldset class="lab-fields"><legend>Details asked for</legend>${fieldBoxes}</fieldset>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">${add ? 'Add case type' : 'Save'}</button></div></form>${t && !add ? `<form method="post" action="${b}/settings/save"><input type="hidden" name="what" value="deltype"><input type="hidden" name="id" value="${esc(t.id)}"><button class="tdc-btn" type="submit" data-status="alert">Remove ${esc(t.name)}</button></form>` : ''}`;
}

function listsCards(who, st, doctors, odLabs) {
  const b = esc(who.base);
  const cur = SET.current(st);
  const reset = (part, on) => (on ? `<form method="post" action="${b}/settings/save" class="lab-inline-form"><input type="hidden" name="what" value="reset"><input type="hidden" name="part" value="${part}"><button class="tdc-btn" type="submit">Back to the standard list</button></form>` : '');
  return `<h3 class="tdc-gh"><span>Labs made here</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="inhouse">
<p>Cases for these Open Dental labs are made in the office: they follow their case type's steps and show "Ready by", like the Hostinger app's in-house cases. Every other lab is an outside lab (sent, back, checked).</p>
<fieldset class="lab-fields"><legend>Made here</legend>${(odLabs || []).map((l) => `<label class="tdc-check"><input type="checkbox" name="lab" value="${esc(l)}"${X.isInHouse(l, st) ? ' checked' : ''}> ${esc(l)}</label>`).join('') || '<p class="tdc-help">Open Dental\'s labs can\'t be read right now.</p>'}</fieldset>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form>${reset('inhouse', Array.isArray(st.inHouseLabs))}</section>
<h3 class="tdc-gh"><span>Clean up</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/cleanup"><p>Cases whose seat appointment is Complete in Open Dental leave the board by themselves. Old cases that were never seated (or never linked to an appointment) stay until someone marks them delivered: this finds them all at once, and shows the list before anything changes.</p>
<div class="tdc-field"><label for="lab-months">Made more than</label><select id="lab-months" name="months"><option value="3">3 months ago</option><option value="6" selected>6 months ago</option><option value="12">12 months ago</option></select></div>
<div class="tdc-btn-row"><button class="tdc-btn" type="submit">Find old cases</button></div></form>
<form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="donebefore">
<div class="tdc-field"><label for="lab-doneb">Cases made here and received in Open Dental count as delivered when made before</label><input id="lab-doneb" type="date" name="date" value="${esc(cur.inHouseDoneBefore || '')}"></div>
<div class="tdc-btn-row"><button class="tdc-btn" type="submit">Save</button></div></form></section>
<h3 class="tdc-gh"><span>Case types</span><span class="tdc-gcount">${cur.types.filter((t) => !t.off).length} on${cur.types.some((t) => t.off) ? ` · ${cur.types.filter((t) => t.off).length} off` : ''}</span></h3>
<section class="tdc-card"><p class="tdc-help">Turn off the case types the office doesn't make: they're not offered for new cases, and cases that already have one keep it. The case types staff pick from, their steps (the checklist for in-house cases) and the details each one asks for. Changing a type's steps changes the checklist on cases that pick it from now on; cases already made keep theirs.</p>
${GROUPS.map((g) => {
    const list = cur.types.filter((t) => (t.group || 'Other') === g);
    if (!list.length) return '';
    const allOff = list.every((t) => t.off);
    const sw = (fields, on, label) => `<form class="tdc-mod-switch" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="typeon">${fields}<input type="hidden" name="on" value="${on ? '1' : '0'}"><button class="tdc-btn${on ? ' tdc-btn-primary' : ''}" type="submit" aria-label="${label}">${on ? 'Turn on' : 'Turn off'}</button></form>`;
    return `<div class="lab-typegroup"><h4>${esc(g)}</h4>${sw(`<input type="hidden" name="group" value="${esc(g)}">`, allOff, `${allOff ? 'Turn on' : 'Turn off'} every ${esc(g)} type`).replace(/>Turn (on|off)</, '>Turn $1 all<')}</div>
${list.map((t) => `<div class="lab-typerow${t.off ? ' lab-off' : ''}"><details class="lab-type"><summary><strong>${esc(t.name)}</strong> ${t.off ? '<span class="tdc-chip" data-status="new">Off</span> ' : ''}<span class="tdc-help">${t.steps.length} steps</span></summary>${typeForm(b, t)}</details>${sw(`<input type="hidden" name="id" value="${esc(t.id)}">`, Boolean(t.off), `${t.off ? 'Turn on' : 'Turn off'} ${esc(t.name)}`)}</div>`).join('')}`;
  }).join('')}
<details class="lab-type"><summary><strong>Add a case type</strong></summary>${typeForm(b, null, true)}</details>
${reset('types', Array.isArray(st.types))}</section>
<h3 class="tdc-gh"><span>Outside-lab steps</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="outsteps">
<div class="tdc-field"><label>Checklist for cases at an outside lab, one per line<textarea name="steps" rows="4" maxlength="3000">${esc(cur.outSteps.join('\n'))}</textarea></label><p class="tdc-help">Sent, received and checked are kept in Open Dental (the steps at the top of each case), so they aren't needed here.</p></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form>${reset('outsteps', Array.isArray(st.outSteps))}</section>
<h3 class="tdc-gh"><span>Materials</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="materials">
<div class="lab-grid">${cur.matcats.map((c) => `<div class="tdc-field"><label>${esc(c.name)}, one per line<textarea name="m_${esc(c.id)}" rows="6" maxlength="10000">${esc(c.items.join('\n'))}</textarea></label></div>`).join('')}</div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form>${reset('materials', Array.isArray(st.matcats))}</section>
<h3 class="tdc-gh"><span>Shades</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="shades">
<div class="tdc-field"><label>Shades, one per line<textarea name="shades" rows="5" maxlength="2000">${esc(cur.shades.join('\n'))}</textarea></label></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form>${reset('shades', Array.isArray(st.shades))}</section>
<h3 class="tdc-gh"><span>Lab slip</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="office">
<div class="tdc-field"><label>Office name at the top of lab slips<input name="officeName" value="${esc(st.officeName || '')}" maxlength="80" autocomplete="organization" placeholder="e.g. Toledo Dental Care"></label></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form></section>
<h3 class="tdc-gh"><span>Default doctor</span></h3>
<section class="tdc-card"><form class="tdc-form" method="post" action="${b}/settings/save"><input type="hidden" name="what" value="doctor">
<div class="tdc-field"><label>Picked first on New case<select name="doctor"><option value="">None</option>${doctors.map((d) => `<option value="${d.provNum}"${d.provNum === cur.defaultDoctor ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Save</button></div></form></section>`;
}

function settingsPage(who, store, job, doctors = [], flash = null, odLabs = []) {
  const b = esc(who.base);
  const st = store.settings();
  const n = Object.keys(store.allCases()).length;
  return page(who, 'Settings', `${flash ? `<div class="tdc-callout" data-status="${flash.status}" role="status"><span data-icon="${flash.status === 'ok' ? 'check' : 'alert'}"></span><div>${flash.html}</div></div>` : ''}<header class="tdc-pagehead"><h2><span data-icon="settings"></span>Settings</h2></header>
<section class="tdc-card"><h3>Import from the Hostinger app</h3>
<p>Brings the Hostinger Lab Tracker's own fields (case type, teeth, details, checklist, notes, lab messages and history) into this module, matched to Open Dental's lab cases. Names and other patient details aren't copied: they come from Open Dental. Lab website logins aren't copied.</p>
<dl class="tdc-details"><div><dt>Cases with tracker fields here</dt><dd>${n}</dd></div><div><dt>Case types</dt><dd>${st.types ? `${st.types.length} (imported)` : 'The standard list'}</dd></div>${st.importedAt ? `<div><dt>Last import</dt><dd>${esc(new Date(st.importedAt).toISOString().slice(0, 10))}</dd></div>` : ''}</dl>
${job && job.state !== 'done' ? `<p><a class="tdc-btn tdc-btn-primary" href="${b}/settings/import">See the import in progress</a></p>` : `<ol class="lab-steps-list"><li>In the Hostinger Lab Tracker: <strong>Setup → Backup, import &amp; export → Full backup (.json)</strong>.</li><li>Choose that file here. You'll see what matches before anything is saved.</li></ol>
<form class="tdc-form" method="post" action="${b}/settings/import" enctype="multipart/form-data">
<div class="tdc-field"><label for="lab-backup">Backup file (.json)</label><input id="lab-backup" type="file" name="backup" accept=".json,application/json" required></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Check the file</button></div></form>`}
</section>
${st.importedIds ? `<section class="tdc-card"><h3>Photos from the Hostinger app</h3>
<p>After the cases: in the Hostinger Lab Tracker, <strong>Setup → Backup, import &amp; export → Photos for the new Lab Tracker (.json)</strong>. It may make several files of about 20 MB; import each one here. Importing a file twice adds nothing.</p>
<form class="tdc-form" method="post" action="${b}/settings/photos" enctype="multipart/form-data"><div class="tdc-field"><label for="lab-phfile">Photos file (.json)</label><input id="lab-phfile" type="file" name="photos" accept=".json,application/json" required></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Import the photos</button></div></form></section>` : ''}
${listsCards(who, st, doctors, odLabs)}`);
}

function importPage(who, job, today) {
  const b = esc(who.base);
  if (!job) return page(who, 'Import', `<div class="tdc-card"><h1>No import in progress</h1><p><a href="${b}/settings">Settings</a></p></div>`);
  if (job.state === 'planning') {
    return page(who, 'Import', `<section class="tdc-card" data-tdc-pending="import"><h3>Matching cases to Open Dental…</h3><p>${job.done} of ${job.total || '…'} patients checked. This page updates by itself.</p><div class="tdc-meter" style="--value:${job.total ? Math.round((job.done / job.total) * 100) : 0}%"></div></section>`);
  }
  if (job.state === 'failed') {
    return page(who, 'Import', `<div class="tdc-callout" data-status="alert" role="alert"><span data-icon="alert"></span><div><strong>The import stopped.</strong>${esc(job.error)}</div></div><p><a class="tdc-btn" href="${b}/settings">Back to Settings</a></p>`);
  }
  const p = job.plan;
  if (job.state === 'done') {
    return page(who, 'Import', `<div class="tdc-callout" data-status="ok" role="status"><span data-icon="check"></span><div><strong>Imported ${job.result.saved} cases.</strong>${job.result.skipped ? `${job.result.skipped} already had tracker fields here and were kept as they were. ` : ''}${p.settings.types ? 'The case types, steps and lists came along too.' : ''}</div></div>
${p.needsMatch.length ? `<p>${p.needsMatch.length} open cases had no match in Open Dental and weren't imported (listed on the previous page).</p>` : ''}
<p><a class="tdc-btn tdc-btn-primary" href="${b}/">See the cases</a> <a class="tdc-btn" href="${b}/settings">Settings</a></p>`);
  }
  const already = p.matched.filter((m) => m.already).length;
  const row = (x) => `<div class="tdc-row" data-status="warn"><div class="tdc-row-main"><p class="tdc-row-title">${esc(IMP.shortPatient(x.tc.patient))}</p><div class="tdc-row-chips"><span class="tdc-chip">${esc(x.why)}</span>${x.tc.due ? `<span class="tdc-chip">Due ${esc(dayLabel(String(x.tc.due).slice(0, 10), today))}</span>` : ''}</div></div></div>`;
  return page(who, 'Import', `<header class="tdc-pagehead"><h2><span data-icon="database"></span>Check the import</h2><p class="tdc-help">From ${esc(job.filename)}. Nothing is saved until you click Import.</p></header>
<section class="tdc-card"><dl class="tdc-details">
<div><dt>Cases in the file</dt><dd>${p.total}</dd></div>
<div><dt>Matched to an Open Dental lab case</dt><dd><strong>${p.matched.length}</strong>${already ? ` (${already} already have tracker fields here)` : ''}</dd></div>
<div><dt>How they were matched</dt><dd>${p.keys === 'used' ? `${p.matched.filter((m) => m.by === 'key').length} by the Open Dental sync's own key, ${p.matched.filter((m) => m.by !== 'key').length} by patient, lab and dates` : p.keys === 'not_available' ? 'By patient, lab and dates. (The gateway can\'t read the old sync\'s keys: it needs LAB_SYNC_SECRET, see the Connector\'s docs/lab-tracker-sync.md.)' : 'By patient, lab and dates'}</dd></div>
<div><dt>Open cases with no match</dt><dd>${p.needsMatch.length}</dd></div>
<div><dt>Delivered or cancelled with no match</dt><dd>${p.leftBehind} (stay on Hostinger)</dd></div>
<div><dt>Case types and lists</dt><dd>${p.settings.types ? `${p.settings.types.length} case types, with their steps and lists` : 'None in the file (the standard list stays)'}</dd></div>
</dl>
<form method="post" action="${b}/settings/import/apply" class="tdc-form">
<input type="hidden" name="job" value="${esc(job.id)}">
${already ? '<label class="tdc-check"><input type="checkbox" name="replace"> Replace the tracker fields already here with the ones in the file</label>' : ''}
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Import ${p.matched.length} cases</button></div></form>
<form method="post" action="${b}/settings/import/cancel"><input type="hidden" name="job" value="${esc(job.id)}"><button class="tdc-btn" type="submit">Start over</button></form>
</section>
${p.needsMatch.length ? `<h3 class="tdc-gh" data-status="warn"><span>Open cases with no match</span><span class="tdc-gcount">${p.needsMatch.length}</span></h3><p class="tdc-help">Check these in Open Dental: add the lab case there if it's missing, then run the import again.</p><section class="tdc-list">${p.needsMatch.slice(0, 300).map(row).join('')}</section>` : ''}`);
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

function createApp({ secret, data, store, photos, log = (l) => console.log(l), now = () => new Date() }) {
  if (!store) throw new Error('createApp needs a store (lib/store.js).');
  if (!photos) throw new Error('createApp needs photos (lib/photos.js).');
  // Marked delivered in the tracker (a checked case with no seat appointment to complete): off the board.
  // Also done: cases made here, received in Open Dental and made before the cut-off date
  // (Ryan, 2026-12-07: older in-house cases marked received were finished long ago).
  const notDelivered = (cases) => {
    const st = store.settings();
    const before = SET.current(st).inHouseDoneBefore;
    return cases.filter((c) => {
      const e = store.getCase(c.labCaseNum) || {};
      if (e.cancelled || e.delivered) return false;
      return !(before && c.received && c.created && c.created < before && X.isInHouse(c.lab, st));
    });
  };
  let job = null; // the import being checked (Settings → Import), in memory only
  const lastSaved = new Map(); // user → the last Settings message, shown once after the redirect
  const secretOf = typeof secret === 'function' ? secret : () => secret;
  if (typeof secret !== 'function' && (!secret || secret.length < 64)) throw new Error('MODULE_SECRET must be at least 64 hex characters (32 random bytes).');
  const pub = path.join(__dirname, '..', 'public');

  async function handle(req, res, who) {
    const url = new URL(req.url, 'http://module');
    const p = url.pathname;
    const today = todayIn(officeFromHeaders(req).tz || process.env.OFFICE_TZ || 'America/Los_Angeles', now());

    if (p === '/manifest.json' && req.method === 'GET') return json(res, 200, MANIFEST);

    const m = /^\/static\/(lab\.js|lab\.css|qr\.js)$/.exec(p);
    if (m && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': m[1].endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=300' });
      return res.end(fs.readFileSync(path.join(pub, m[1])));
    }

    if (!hasRole(who, STAFF_ROLES)) return send(res, 403, page(who, 'Not allowed', '<div class="tdc-card"><h1>Not allowed</h1><p>Your role can\'t see lab cases.</p></div>'));

    const t = /^\/tiles\/(due-week|late|to-check)$/.exec(p);
    if (t && req.method === 'GET') {
      try {
        const st0 = store.settings();
        return json(res, 200, tileFor(t[1], notDelivered(await data.openCases()), today, (c) => X.caseState(c, X.view(store.getCase(c.labCaseNum), st0, X.isInHouse(c.lab, st0)), st0, today)));
      } catch (e) {
        const off = e && e.code === 'off';
        return json(res, 200, { title: MANIFEST.tiles.find((x) => x.id === t[1]).title, value: off ? 'Switched off' : 'Paused', status: 'warn', items: [], link: '/', updated: new Date().toISOString() });
      }
    }

    if (p === '/' && req.method === 'GET') {
      try { return send(res, 200, boardPage(who, notDelivered(await data.openCases()), today, store, Object.fromEntries(url.searchParams))); }
      catch (e) { if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e)); throw e; }
    }

    if (p === '/labs' && req.method === 'GET') {
      try {
        const [labs, open] = await Promise.all([data.labsOverview(today), data.openCases()]);
        return send(res, 200, labsPage(who, labs, open, store.settings()));
      } catch (e) {
        if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e));
        throw e;
      }
    }

    if (p === '/new') {
      try {
        const settings = store.settings();
        const form = req.method === 'POST' ? await readForm(req, 16384) : url.searchParams;
        const patNum = Number(form.get('pat'));
        if (req.method === 'GET' && !patNum) {
          const q = String(url.searchParams.get('q') || '').trim().slice(0, 80);
          return send(res, 200, newSearchPage(who, q, q ? await data.searchPatients(q) : [], today));
        }
        if (!Number.isInteger(patNum) || patNum < 1) return send(res, 400, page(who, 'New case', '<div class="tdc-card"><h1>Pick a patient first</h1></div>'));
        const pat = await data.patientName(patNum);
        if (!pat) return send(res, 404, page(who, 'New case', '<div class="tdc-card"><h1>Patient not found</h1></div>'));
        const [labs, docs, appts] = await Promise.all([data.labs(), data.doctors(), data.upcomingAppointments(patNum, today)]);
        const values = Object.fromEntries([...form.entries()]);
        const again = (problem, status = 400) => send(res, status, newFormPage(who, pat, labs, docs, appts, settings, values, today, problem));
        if (req.method === 'GET') return send(res, 200, newFormPage(who, pat, labs, docs, appts, settings, null, today));
        if (req.method !== 'POST') return send(res, 405, 'Method not allowed', 'text/plain');

        // Check everything before anything is made.
        const lab = labs.find((l) => Number(l.LaboratoryNum) === Number(form.get('lab')));
        const doc = docs.find((d) => d.provNum === Number(form.get('prov')));
        const appt = form.get('apt') ? appts.find((a) => a.aptNum === Number(form.get('apt'))) : null;
        const due = String(form.get('due') || '');
        if (!lab) return again('Choose who makes it.');
        if (!doc) return again('Choose the doctor.');
        if (form.get('apt') && !appt) return again('That seat appointment is no longer scheduled. Choose it again.');
        if (due && (!/^\d{4}-\d{2}-\d{2}$/.test(due) || due < today)) return again('The due date must be today or later.');
        if (appt && due && due > appt.at.slice(0, 10)) return again(`It would be due back after the seat appointment (${dayLabel(appt.at.slice(0, 10), today)}). Change the due date or the appointment.`);
        const typeId = String(form.get('type') || '');
        const type = typeId ? X.typeOf(settings, typeId) : null;
        if (typeId && !type) return again('Unknown case type.');
        const teeth = X.parseTeeth(form.get('teeth'));
        if (teeth === null) return again('Teeth: use tooth numbers 1–32 or letters A–T, like "3, 14-15".');
        if (form.get('confirm') !== 'yes') return send(res, 200, newConfirmPage(who, pat, form, lab.Description, doc.name, appt, type && type.name, today));

        let num;
        try {
          num = await data.createCase({
            pat_num: patNum, lab_num: Number(lab.LaboratoryNum), prov_num: doc.provNum,
            instructions: String(form.get('instructions') || '').trim().slice(0, 2000) || undefined,
            due: due || undefined, apt_num: appt ? appt.aptNum : undefined, mark_sent: form.get('sent') === 'on' && !X.isInHouse(lab.Description, settings),
          });
        } catch (e) {
          log(JSON.stringify({ time: new Date().toISOString(), event: 'create_failed', code: (e && e.code) || 'error' }));
          if (e && (e.code === 'off' || e.code === 'paused')) throw e;
          return again(`Open Dental didn't make it: ${(e && e.message) || 'try again in a moment.'}`, 502);
        }
        const by = who.name || who.user; const at = now().getTime();
        const inHouse = X.isInHouse(lab.Description, settings);
        store.updateCase(num, () => {
          const e = { type: typeId || undefined, teeth, rush: form.get('rush') === 'on' || undefined, log: [{ at, by, what: 'Case made in Open Dental' }] };
          if (type && type.fields.includes('material')) {
            const { DEF_MAT } = require('./library');
            if (DEF_MAT[type.id] && DEF_MAT[type.id][1]) e.fields = { material: DEF_MAT[type.id][1] };
          }
          e.steps = X.stepsFor(e, settings, inHouse);
          return e;
        });
        log(JSON.stringify({ time: new Date().toISOString(), event: 'case_created', case: num }));
        res.writeHead(303, { Location: `/case/${num}?saved=new`, 'Cache-Control': 'no-store' });
        return res.end();
      } catch (e) {
        if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e));
        if (e && e.code === 'too_big') return send(res, 413, 'Too big', 'text/plain');
        throw e;
      }
    }

    if (p === '/settings' || p.startsWith('/settings/')) {
      if (!hasRole(who, ADMIN_ROLES)) return send(res, 403, page(who, 'Not allowed', '<div class="tdc-card"><h1>Not allowed</h1><p>Only owners and admins can change the Lab Tracker\'s settings.</p></div>'));
      if (job && Date.now() - job.startedAt > 60 * 60 * 1000) job = null; // the file is kept in memory for an hour at most
      const doctorsSafe = () => data.doctors().catch(() => []);
      const labNamesSafe = () => data.labs().then((l) => l.filter((x) => String(x.IsHidden) !== 'true' && x.IsHidden !== true).map((x) => String(x.Description || '').trim()).filter(Boolean)).catch(() => []);
      if (p === '/settings' && req.method === 'GET') {
        const msg = url.searchParams.get('saved') && lastSaved.get(who.user);
        return send(res, 200, settingsPage(who, store, job, await doctorsSafe(), msg ? { status: 'ok', html: `<strong>${esc(msg)}</strong>` } : null, await labNamesSafe()));
      }
      if (p === '/settings/cleanup' && req.method === 'POST') {
        // Old cases still on the board (never seated in Open Dental, never marked here): mark them
        // delivered in the tracker, after a list to check. Open Dental isn't changed.
        const form = await readForm(req);
        const months = [3, 6, 12].includes(Number(form.get('months'))) ? Number(form.get('months')) : 6;
        const cutoff = addDays(today, -Math.round(months * 30.4));
        let open;
        try { open = notDelivered(await data.openCases()); } catch (e) { if (e && (e.code === 'off' || e.code === 'paused')) return send(res, 200, pausedPage(who, e)); throw e; }
        const old = open.filter((c) => c.created && c.created < cutoff).sort((a, z) => a.created.localeCompare(z.created));
        if (form.get('confirm') !== 'yes') {
          const st = store.settings();
          const row = (c) => { const t = X.typeOf(st, (store.getCase(c.labCaseNum) || {}).type); return `<a class="tdc-row" data-status="new" href="${esc(who.base)}/case/${c.labCaseNum}"><div class="tdc-row-main"><p class="tdc-row-title">${esc(c.patient)}</p><div class="tdc-row-chips"><span class="tdc-chip">${esc(t ? t.name : 'No case type')}</span><span class="tdc-chip">${esc(c.lab || 'Lab')}</span></div></div><div class="tdc-row-side"><div>Made ${esc(dayLabel(c.created, today))}</div>${c.received ? '<div>Received</div>' : c.sent ? '<div>Sent</div>' : '<div>Not sent</div>'}</div></a>`; };
          return send(res, 200, page(who, 'Clean up', `<header class="tdc-pagehead"><h2><span data-icon="check"></span>Old cases still on the board</h2><span class="tdc-count">${old.length}</span><p class="tdc-help">Made more than ${months} months ago, never seated in Open Dental and not marked delivered here.</p></header>
${old.length ? `<section class="tdc-card"><p>Marking them <strong>delivered</strong> takes them off the board. Open Dental isn't changed, and each one can be put back from its page. Check the list first: open any that may still be at the lab.</p>
<form method="post" action="${esc(who.base)}/settings/cleanup"><input type="hidden" name="months" value="${months}"><input type="hidden" name="confirm" value="yes"><div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Mark these ${old.length} delivered</button> <a class="tdc-btn" href="${esc(who.base)}/settings">Cancel</a></div></form></section>
<section class="tdc-list" aria-label="Old cases">${old.map(row).join('')}</section>` : '<div class="tdc-empty"><p>Nothing to clean up</p>No case that old is still on the board.</div>'}`));
        }
        const by = who.name || who.user; const at = now().getTime();
        for (const c of old) store.updateCase(c.labCaseNum, (cur) => ({ ...cur, delivered: at, log: [...(cur.log || []), { at, by, what: `Marked delivered (clean-up of cases older than ${months} months)` }].slice(-200) }));
        log(JSON.stringify({ time: new Date().toISOString(), event: 'cleanup', months, count: old.length }));
        lastSaved.set(who.user, `Marked ${old.length} old ${old.length === 1 ? 'case' : 'cases'} delivered. They're off the board.`);
        res.writeHead(303, { Location: '/settings?saved=1', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (p === '/settings/save' && req.method === 'POST') {
        const form = await readForm(req, 65536);
        if (form.get('what') === 'deltype' && form.get('confirm') !== 'yes') {
          const t = SET.current(store.settings()).types.find((x) => x.id === form.get('id'));
          if (t) {
            return send(res, 200, page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title"><h2 id="lab-confirm-title" class="tdc-dtitle">Remove ${esc(t.name)}?</h2><p>Staff won't be able to pick it any more. Cases that have it keep their checklist.</p>
<form method="post" action="${esc(who.base)}/settings/save"><input type="hidden" name="what" value="deltype"><input type="hidden" name="id" value="${esc(t.id)}"><input type="hidden" name="confirm" value="yes"><div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, remove it</button> <a class="tdc-btn" href="${esc(who.base)}/settings">Cancel</a></div></form></section>`));
          }
        }
        let r;
        try { r = SET.applySettings(store.settings(), String(form.get('what') || ''), form, { doctors: await doctorsSafe(), labs: await labNamesSafe() }); } catch (e) {
          if (e && e.code === 'bad_input') return send(res, 400, settingsPage(who, store, job, await doctorsSafe(), { status: 'warn', html: `<strong>Not saved.</strong>${esc(e.message)}` }, await labNamesSafe()));
          throw e;
        }
        store.setSettings(() => r.settings);
        log(JSON.stringify({ time: new Date().toISOString(), event: 'settings_saved', what: String(form.get('what')) }));
        lastSaved.set(who.user, r.message);
        res.writeHead(303, { Location: '/settings?saved=1', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if (p === '/settings/import' && req.method === 'GET') return send(res, 200, importPage(who, job, today));
      if (p === '/settings/import' && req.method === 'POST') {
        let up;
        try { up = await readMultipart(req, 24 * 1024 * 1024); } catch (e) { if (e && e.code === 'too_big') return send(res, 413, page(who, 'Too big', '<div class="tdc-card"><h1>That file is too big</h1><p>The limit is 24 MB.</p></div>')); throw e; }
        if (job && job.state === 'planning') { res.writeHead(303, { Location: '/settings/import' }); return res.end(); }
        const f = up.files.backup;
        let backup;
        try { backup = IMP.parseBackup(f ? f.data : ''); } catch (e) {
          if (e && e.code === 'bad_input') return send(res, 400, page(who, 'Import', `<div class="tdc-callout" data-status="warn" role="alert"><span data-icon="alert"></span><div><strong>Not imported.</strong>${esc(e.message)}</div></div><p><a class="tdc-btn" href="${esc(who.base)}/settings">Back to Settings</a></p>`));
          throw e;
        }
        job = { id: crypto.randomBytes(12).toString('hex'), state: 'planning', done: 0, total: 0, startedAt: Date.now(), filename: String((f && f.filename) || 'backup.json').slice(0, 120) };
        const mine = job;
        log(JSON.stringify({ time: new Date().toISOString(), event: 'import_started', cases: backup.cases.length }));
        IMP.planImport(backup, data, { has: (n) => Boolean(store.getCase(n)), progress: (d, t) => { mine.done = d; mine.total = t; } })
          .then((plan) => { mine.plan = plan; mine.state = 'ready'; log(JSON.stringify({ time: new Date().toISOString(), event: 'import_planned', matched: plan.matched.length, unmatched: plan.needsMatch.length })); })
          .catch((e) => { mine.state = 'failed'; mine.error = e && (e.code === 'off' || e.code === 'paused') ? 'Open Dental is not available right now. Try again in a few minutes.' : 'Open Dental could not be read. Try again in a few minutes.'; log(JSON.stringify({ time: new Date().toISOString(), event: 'import_failed', code: (e && e.code) || 'error' })); });
        res.writeHead(303, { Location: '/settings/import' });
        return res.end();
      }
      if (p === '/settings/photos' && req.method === 'POST') {
        let up;
        try { up = await readMultipart(req, 24 * 1024 * 1024); } catch (e) { if (e && e.code === 'too_big') return send(res, 413, settingsPage(who, store, job, [], { status: 'warn', html: '<strong>That file is too big.</strong>The limit is 24 MB. The Hostinger app makes files of about 20 MB; import them one at a time.' })); throw e; }
        const map = store.settings().importedIds || {};
        let d;
        try { d = JSON.parse(up.files.photos ? up.files.photos.data.toString('utf8') : ''); } catch { d = null; }
        if (!d || d.app !== 'tdc-lab-photos' || d.version !== 1 || !Array.isArray(d.photos)) {
          return send(res, 400, settingsPage(who, store, job, [], { status: 'warn', html: '<strong>Not imported.</strong>That isn\'t a Lab Tracker photos file. In the Hostinger app: Setup → Backup, import &amp; export → Photos for the new Lab Tracker.' }));
        }
        if (!Object.keys(map).length) return send(res, 400, settingsPage(who, store, job, [], { status: 'warn', html: '<strong>Import the cases first.</strong>Photos go onto the cases the case import matched.' }));
        let added = 0; let there = 0; let noCase = 0; let refused = 0;
        for (const ph of d.photos) {
          const num = map[String(ph && ph.caseId)];
          const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String((ph && ph.src) || ''));
          if (!num) { noCase++; continue; }
          if (!m) { refused++; continue; }
          try { (photos.add(num, Buffer.from(m[1], 'base64'), String(ph.id)) ? added++ : there++); } catch (e) { if (e && e.code === 'bad_input') refused++; else throw e; }
        }
        log(JSON.stringify({ time: new Date().toISOString(), event: 'photos_imported', added, there, noCase, refused }));
        lastSaved.set(who.user, `Photos: ${added} added${there ? `, ${there} were already here` : ''}${noCase ? `, ${noCase} belong to cases that weren't imported` : ''}${refused ? `, ${refused} couldn't be used` : ''}.${d.parts > 1 ? ` This was file ${Number(d.part) || '?'} of ${Number(d.parts)}.` : ''}`);
        res.writeHead(303, { Location: '/settings?saved=1', 'Cache-Control': 'no-store' });
        return res.end();
      }
      if ((p === '/settings/import/apply' || p === '/settings/import/cancel') && req.method === 'POST') {
        const form = await readForm(req);
        if (!job || form.get('job') !== job.id) { res.writeHead(303, { Location: '/settings' }); return res.end(); }
        if (p.endsWith('/cancel')) { job = null; res.writeHead(303, { Location: '/settings' }); return res.end(); }
        if (job.state !== 'ready') { res.writeHead(303, { Location: '/settings/import' }); return res.end(); }
        const replace = form.get('replace') === 'on';
        const at = now().getTime(); const by = who.name || who.user;
        let saved = 0; let skipped = 0;
        const toNum = new Map(job.plan.matched.filter((m) => m.tc.id).map((m) => [String(m.tc.id), m.labCaseNum]));
        for (const m of job.plan.matched) {
          if (m.already && !replace) { skipped++; continue; }
          // Linked cases come along when both sides were matched.
          const links = (Array.isArray(m.tc.links) ? m.tc.links : []).map((id) => toNum.get(String(id))).filter((n) => n && n !== m.labCaseNum);
          store.updateCase(m.labCaseNum, () => ({ ...IMP.extrasFrom(m.tc, { by, at }), ...(links.length ? { links: [...new Set(links)] } : {}) }));
          saved++;
        }
        const imported = job.plan.settings;
        // Which Hostinger case became which Open Dental case: the photos import uses it. Ids only.
        const ids = {};
        for (const m of job.plan.matched) if (m.tc.id) ids[String(m.tc.id).slice(0, 80)] = m.labCaseNum;
        store.setSettings((cur) => ({ ...cur, ...imported, importedAt: at, importedIds: { ...(cur.importedIds || {}), ...ids } }));
        job.state = 'done'; job.result = { saved, skipped };
        job.plan.matched = []; // drop the file's contents from memory
        log(JSON.stringify({ time: new Date().toISOString(), event: 'import_saved', saved, skipped }));
        res.writeHead(303, { Location: '/settings/import' });
        return res.end();
      }
      return send(res, 404, page(who, 'Not found', '<div class="tdc-card"><h1>Not found</h1></div>'));
    }

    const cm = /^\/case\/([1-9][0-9]{0,9})(?:\/(step|details|check|comm|note|photos|label|slip|link|delivered|cancel|hold|addstep)|\/photo\/([0-9a-f]{16})(\/delete)?)?$/.exec(p);
    if (cm) {
      const num = Number(cm[1]);
      const action = cm[3] ? (cm[4] ? 'photodel' : 'photo') : cm[2] || '';
      const photoId = cm[3] || '';
      const tz = officeFromHeaders(req).tz || process.env.OFFICE_TZ || 'America/Los_Angeles';
      const notFound = () => send(res, 404, page(who, 'Not found', `<div class="tdc-card"><h1>Case not found</h1><p>Open Dental has no lab case with that number.</p><p><a href="${esc(who.base)}/">All cases</a></p></div>`));
      const settings = store.settings();
      const extraFor = (c) => {
        const inHouse = X.isInHouse(c.lab, settings);
        return { e: X.view(store.getCase(c.labCaseNum), settings, inHouse), settings, inHouse, tz, photos: photos.list(c.labCaseNum) };
      };
      // This patient's other lab cases, for Linked cases (one Open Dental read; empty if it fails).
      const othersOf = async (c) => {
        try {
          const [rows, labs] = await Promise.all([data.labCasesFor(c.patNum), data.labs()]);
          const labName = new Map(labs.map((l) => [Number(l.LaboratoryNum), String(l.Description || '')]));
          return rows.map((r) => {
            const t = X.typeOf(settings, (store.getCase(r.LabCaseNum) || {}).type);
            return { labCaseNum: Number(r.LabCaseNum), lab: labName.get(Number(r.LaboratoryNum)) || '', created: odDay(r.DateTimeCreated), type: t ? t.name : '' };
          });
        } catch (e) { if (e && (e.code === 'off' || e.code === 'paused')) throw e; return []; }
      };
      const show = async (status, c, flash) => send(res, status, casePage(who, c, today, flash, { ...extraFor(c), others: await othersOf(c) }));
      const back = (what) => { res.writeHead(303, { Location: `/case/${num}?saved=${what}`, 'Cache-Control': 'no-store' }); return res.end(); };
      const ctx = (c) => ({ settings, inHouse: X.isInHouse(c.lab, settings), by: who.name || who.user, at: now().getTime() });
      // The seat appointment note: 'added', 'there' (already had it) or 'failed'. Never throws.
      const addNote = async (c) => {
        try {
          const r = await data.readyNote(num, c.patNum, c.aptNum);
          log(JSON.stringify({ time: new Date().toISOString(), event: 'ready_note', case: num, added: r.added }));
          return r.added ? 'added' : 'there';
        } catch (e) {
          if (e && (e.code === 'off' || e.code === 'paused')) throw e;
          log(JSON.stringify({ time: new Date().toISOString(), event: 'ready_note_failed', case: num, code: (e && e.code) || (e && e.status) || 'error' }));
          return 'failed';
        }
      };
      try {
        if (action === 'photo' && req.method === 'GET') {
          // Photos are only kept for cases Open Dental has; the request is signed like every other.
          const ph = photos.get(num, photoId);
          if (!ph) return send(res, 404, 'Not found', 'text/plain');
          res.writeHead(200, { 'Content-Type': ph.type, 'Content-Length': ph.data.length, 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff', 'Content-Disposition': 'inline' });
          return res.end(ph.data);
        }
        if (action === 'slip' && req.method === 'GET') {
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          const e = extraFor(c).e;
          const t = X.typeOf(settings, e.type);
          const f = e.fields || {};
          const inHouse = X.isInHouse(c.lab, settings);
          const fmt = (d) => (d ? new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) + (d.length > 10 ? ', ' + timeLabel(d) : '') : '');
          const rows = [
            ['Patient', `${c.patient}, Pt #${c.patNum}`], ['Case type', t ? t.name : ''], ['Teeth', X.teethLabel(e.teeth)], ['Made by', c.lab + (c.labPhone ? ', ' + c.labPhone : '')],
            ...((t && t.fields) || Object.keys(f)).filter((k) => FIELDS[k] && f[k]).map((k) => [FIELDS[k].label, f[k]]),
            [inHouse ? 'Ready by' : 'Due back', fmt(c.due)], ['Delivery appointment', fmt(c.seat)], ['Doctor', c.doctor], ["Lab's case #", e.labNo], ['Tracking #', e.tracking],
            ['Rush', e.rush ? 'YES' : ''], ['Remake', e.remake ? 'Yes' + (e.remakeReason ? ` (${e.remakeReason})` : '') : ''], ['Instructions', c.instructions], ['Notes', e.notes],
          ];
          const steps = e.steps.map((x) => ({ l: x.l, done: x.done, by: x.by, when: x.at ? fmtStamp(x.at, tz) : '' }));
          const pdf = slipPDF({ title: `${settings.officeName ? settings.officeName + ' - ' : ''}Lab slip`, printed: fmtStamp(now().getTime(), tz), rows, steps });
          log(JSON.stringify({ time: new Date().toISOString(), event: 'slip', case: num }));
          res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length, 'Content-Disposition': `inline; filename="Lab slip ${num} ${today}.pdf"`, 'Cache-Control': 'no-store' });
          return res.end(pdf);
        }
        if (action === 'label' && req.method === 'GET') {
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          const L = LABELS.find((l) => l.id === url.searchParams.get('size')) || LABELS[0];
          return send(res, 200, labelPage(who, c, extraFor(c).e, settings, L, today));
        }
        if (!action && req.method === 'GET') {
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          const done = STEPS.find((x) => x.step === url.searchParams.get('done'));
          const saved = { details: 'Details saved.', comm: 'Note added.', new: 'Case made in Open Dental.', photo: 'Photo added.', photodel: 'Photo deleted.', link: 'Cases linked.', unlink: 'Cases unlinked.', delivered: 'Marked delivered. It\'s off the board.', undelivered: 'Back on the board.', cancel: 'Cancelled in Open Dental. It\'s off the board.', hold: 'Put on hold.', unhold: 'Taken off hold.', addstep: 'Check added.' }[url.searchParams.get('saved')];
          const nr = url.searchParams.get('note');
          const noteMsg = { added: ' The seat appointment\'s note now says it\'s ready to deliver.', there: ' The seat appointment\'s note already said it was ready.', failed: '' }[nr] ?? '';
          if (nr === 'failed') return show(200, c, { status: 'warn', html: `<strong>${done ? 'Saved in Open Dental, but the appointment note was not added.' : 'The appointment note was not added.'}</strong>${done ? esc(done.done) + ' ' : ''}Try "Add the ready note" below, or add it in Open Dental.` });
          if (!done && (nr === 'added' || nr === 'there')) return show(200, c, { status: 'ok', html: `<strong>Saved in Open Dental.</strong>${esc(noteMsg.trim())}` });
          return show(200, c, done ? { status: 'ok', html: `<strong>Saved in Open Dental.</strong>${esc(done.done + noteMsg)}` } : saved ? { status: 'ok', html: `<strong>${saved}</strong>` } : null);
        }
        if (action === 'photos' && req.method === 'POST') {
          let up;
          try { up = await readMultipart(req, 13 * 1024 * 1024); } catch (e) { if (e && e.code === 'too_big') return send(res, 413, page(who, 'Too big', `<div class="tdc-card"><h1>That photo is too big</h1><p>The limit is 12 MB. <a href="${esc(who.base)}/case/${num}">Back to the case</a></p></div>`)); throw e; }
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          try { photos.add(num, up.files.photo && up.files.photo.data); } catch (e) {
            if (e && e.code === 'bad_input') return show(400, c, { status: 'warn', html: `<strong>Not added.</strong>${esc(e.message)}` });
            throw e;
          }
          store.updateCase(num, (cur) => ({ ...cur, log: [...(cur.log || []), { at: now().getTime(), by: who.name || who.user, what: 'Added a photo' }].slice(-200) }));
          log(JSON.stringify({ time: new Date().toISOString(), event: 'photo_added', case: num }));
          return back('photo');
        }
        if (action === 'photodel' && req.method === 'POST') {
          const form = await readForm(req);
          const c = await data.caseDetail(num);
          if (!c) return notFound();
          if (!photos.get(num, photoId)) return back('photodel');
          if (form.get('confirm') !== 'yes') {
            return send(res, 200, page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title"><h2 id="lab-confirm-title" class="tdc-dtitle">Delete this photo?</h2><p><img class="lab-photo-big" src="${esc(who.base)}/case/${num}/photo/${photoId}" alt="The photo to delete"></p><p>It can't be brought back.</p>
<form method="post" action="${esc(who.base)}/case/${num}/photo/${photoId}/delete"><input type="hidden" name="confirm" value="yes"><div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, delete it</button> <a class="tdc-btn" href="${esc(who.base)}/case/${num}">Cancel</a></div></form></section>`));
          }
          photos.remove(num, photoId);
          store.updateCase(num, (cur) => ({ ...cur, log: [...(cur.log || []), { at: now().getTime(), by: who.name || who.user, what: 'Deleted a photo' }].slice(-200) }));
          log(JSON.stringify({ time: new Date().toISOString(), event: 'photo_deleted', case: num }));
          return back('photodel');
        }
        if (action && action !== 'photo' && req.method === 'POST') {
          const form = await readForm(req, action === 'details' || action === 'comm' ? 16384 : 4096);
          const c = await data.caseDetail(num);
          if (!c) return notFound();

          if (action === 'cancel') {
            const cancelled = (store.getCase(num) || {}).cancelled || /^CANCELLED/i.test(c.instructions);
            if (cancelled) return back('cancel');
            const why = String(form.get('why') || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200);
            if (form.get('confirm') !== 'yes') {
              return send(res, 200, page(who, 'Confirm', `<section class="tdc-card tdc-dialog lab-confirm" role="alertdialog" aria-labelledby="lab-confirm-title">
<h2 id="lab-confirm-title" class="tdc-dtitle">Cancel this lab case?</h2>
<p>${esc(c.patient)} · ${esc(c.lab || 'Lab case')}. Open Dental keeps the case (lab cases are never deleted); "CANCELLED" goes at the top of its instructions, and it leaves the board. Call the lab if it's already there.</p>
<form class="tdc-form" method="post" action="${esc(who.base)}/case/${num}/cancel"><input type="hidden" name="confirm" value="yes">
<div class="tdc-field"><label for="lab-why">Why (optional)</label><input id="lab-why" name="why" value="${esc(why)}" maxlength="200" autocomplete="off" placeholder="e.g. treatment changed"></div>
<div class="tdc-btn-row"><button class="tdc-btn tdc-btn-primary" type="submit">Yes, cancel the case</button> <a class="tdc-btn" href="${esc(who.base)}/case/${num}">Keep it</a></div></form></section>`));
            }
            const by = who.name || who.user; const at = now().getTime();
            const line = `CANCELLED – ${why ? why + ' ' : ''}(${nowIn(tz, now()).slice(0, 10)}, ${by})`;
            try { await data.cancelCase(num, c.patNum, line); } catch (e) {
              if (e && (e.code === 'off' || e.code === 'paused')) throw e;
              log(JSON.stringify({ time: new Date().toISOString(), event: 'cancel_failed', code: (e && e.code) || 'error' }));
              return show(502, c, { status: 'alert', html: `<strong>Not cancelled in Open Dental.</strong>${esc((e && e.message) || 'Try again in a moment.')}` });
            }
            store.updateCase(num, (cur) => ({ ...cur, cancelled: at, log: [...(cur.log || []), { at, by, what: 'Cancelled' }].slice(-200) }));
            log(JSON.stringify({ time: new Date().toISOString(), event: 'cancelled', case: num }));
            return back('cancel');
          }

          if (action === 'delivered') {
            const on = form.get('on') === '1';
            const by = who.name || who.user; const at = now().getTime();
            store.updateCase(num, (cur) => ({ ...cur, delivered: on ? at : undefined, log: [...(cur.log || []), { at, by, what: on ? 'Marked delivered' : 'Back on the board (not delivered)' }].slice(-200) }));
            log(JSON.stringify({ time: new Date().toISOString(), event: on ? 'delivered' : 'undelivered', case: num }));
            return back(on ? 'delivered' : 'undelivered');
          }

          if (action === 'hold') {
            const on = form.get('on') === '1';
            const by = who.name || who.user; const at = now().getTime();
            store.updateCase(num, (cur) => ({ ...cur, hold: on || undefined, log: [...(cur.log || []), { at, by, what: on ? 'Put on hold' : 'Taken off hold' }].slice(-200) }));
            log(JSON.stringify({ time: new Date().toISOString(), event: on ? 'hold' : 'unhold', case: num }));
            return back(on ? 'hold' : 'unhold');
          }

          if (action === 'addstep') {
            const l = String(form.get('l') || '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120);
            if (!l) return show(400, c, { status: 'warn', html: '<strong>Not added.</strong>Write the check first.' });
            const x = ctx(c);
            store.updateCase(num, (cur) => {
              const v = X.view(cur, settings, x.inHouse);
              return { ...cur, steps: [...v.steps, { l, done: false }].slice(0, 60), log: [...(cur.log || []), { at: x.at, by: x.by, what: `Added the check "${l}"` }].slice(-200) };
            });
            log(JSON.stringify({ time: new Date().toISOString(), event: 'case_saved', what: 'addstep', case: num }));
            return back('addstep');
          }

          if (action === 'link') {
            const other = Number(form.get('other'));
            const on = form.get('on') === '1';
            const mine = await othersOf(c);
            if (on && (!mine.some((o) => o.labCaseNum === other) || other === num)) return show(400, c, { status: 'warn', html: '<strong>Not linked.</strong>Pick another lab case of this patient.' });
            const by = who.name || who.user; const at = now().getTime();
            const flip = (a, bNum) => store.updateCase(a, (cur) => {
              const l = (cur.links || []).filter((x) => x !== bNum);
              if (on) l.push(bNum);
              return { ...cur, links: l.length ? l : undefined, log: [...(cur.log || []), { at, by, what: `${on ? 'Linked to' : 'Unlinked from'} case ${bNum}` }].slice(-200) };
            });
            flip(num, other);
            // Two-way, like the Hostinger app; the other side only if it's still this patient's case.
            if (mine.some((o) => o.labCaseNum === other)) flip(other, num);
            log(JSON.stringify({ time: new Date().toISOString(), event: on ? 'linked' : 'unlinked', case: num }));
            return back(on ? 'link' : 'unlink');
          }

          if (action === 'note') {
            if (!c.checked || !noteAppt(c, today)) return show(409, c, { status: 'warn', html: '<strong>Not added.</strong>The case must be checked and linked to a scheduled seat appointment that hasn\'t happened yet.' });
            const r = await addNote(c);
            res.writeHead(303, { Location: `/case/${num}?note=${r}`, 'Cache-Control': 'no-store' });
            return res.end();
          }

          if (action === 'details' || action === 'check' || action === 'comm') {
            // The tracker's own fields: saved here (lib/store.js), not in Open Dental.
            try {
              store.updateCase(num, (cur) => {
                const x = ctx(c);
                if (action === 'details') return X.applyDetails(cur, form, x).extras;
                if (action === 'comm') return X.addComm(cur, form.get('text'), x);
                const v = X.view(cur, settings, x.inHouse);
                const i = Number(form.get('i'));
                if (!Number.isInteger(i) || !v.steps[i] || v.steps[i].l !== form.get('l')) throw Object.assign(new Error('The checklist changed. Here it is now.'), { code: 'bad_input' });
                return X.setChecked({ ...cur, steps: v.steps }, i, form.get('done') === '1', x).extras;
              });
            } catch (e) {
              if (e && e.code === 'bad_input') return show(400, c, { status: 'warn', html: `<strong>Not saved.</strong>${esc(e.message)}` });
              throw e;
            }
            log(JSON.stringify({ time: new Date().toISOString(), event: 'case_saved', what: action, case: num }));
            if (action === 'check' && form.get('done') === '1' && !c.checked) {
              // The last step made here: offer to tell Open Dental, as the Hostinger app did (asks first).
              const st1 = X.caseState(c, extraFor(c).e, settings, today);
              if (st1.inHouse && st1.allDone) return send(res, 200, readyConfirmPage(who, c, today));
            }
            return back(action);
          }

          if (form.get('step') === 'ready') {
            // Made here and every step done: sent, received and checked in Open Dental at once.
            const e0 = extraFor(c).e;
            const st0 = X.caseState(c, e0, settings, today);
            if (!st0.inHouse || !st0.allDone || c.checked) return show(409, c, { status: 'warn', html: '<strong>Not changed.</strong>Only a case made here with every step done can be marked ready this way.' });
            if (form.get('confirm') !== 'yes') return send(res, 200, readyConfirmPage(who, c, today));
            const t0 = nowIn(tz, now());
            try {
              for (const step of ['sent', 'received', 'checked']) if (!c[step]) await data.setStep(num, c.patNum, step, t0);
            } catch (e) {
              if (e && (e.code === 'off' || e.code === 'paused')) throw e;
              log(JSON.stringify({ time: new Date().toISOString(), event: 'step_failed', step: 'ready', code: (e && e.code) || 'error' }));
              const fresh = await data.caseDetail(num).catch(() => c);
              return show(502, fresh || c, { status: 'alert', html: `<strong>Not all saved in Open Dental.</strong>${esc((e && e.message) || 'Try again in a moment.')}` });
            }
            log(JSON.stringify({ time: new Date().toISOString(), event: 'step_saved', step: 'ready', case: num }));
            let nr = '';
            if (form.get('note') === 'on' && noteAppt(c, today)) nr = await addNote({ ...c, checked: t0 });
            res.writeHead(303, { Location: `/case/${num}?done=checked${nr ? `&note=${nr}` : ''}`, 'Cache-Control': 'no-store' });
            return res.end();
          }
          const s = STEPS.find((x) => x.step === form.get('step'));
          if (!s) return send(res, 400, page(who, 'Not saved', '<div class="tdc-card"><h1>Not saved</h1><p>Unknown step.</p></div>'));
          const cur = nextStep(c);
          if (!cur || STEPS.indexOf(s) < STEPS.indexOf(cur)) {
            // Someone else already moved this case on (or the page was old): show it as it is now.
            return show(409, c, { status: 'warn', html: `<strong>Not changed.</strong>This case is already past that step, or a step before it is missing. Here it is as Open Dental has it now.` });
          }
          if (form.get('confirm') !== 'yes') return send(res, 200, confirmPage(who, c, s, today));
          try {
            // A later step records the ones before it too (Open Dental needs them in order).
            const t1 = nowIn(tz, now());
            for (const x of STEPS.slice(STEPS.indexOf(cur), STEPS.indexOf(s) + 1)) await data.setStep(num, c.patNum, x.step, t1);
          } catch (e) {
            log(JSON.stringify({ time: new Date().toISOString(), event: 'step_failed', step: s.step, code: (e && e.code) || 'error' }));
            const fresh = await data.caseDetail(num).catch(() => c);
            return show(502, fresh || c, { status: 'alert', html: `<strong>Not saved in Open Dental.</strong>${esc((e && e.message) || 'Try again in a moment.')}` });
          }
          log(JSON.stringify({ time: new Date().toISOString(), event: 'step_saved', step: s.step, case: num }));
          let noteResult = '';
          if (s.step === 'checked' && form.get('note') === 'on' && noteAppt(c, today)) noteResult = await addNote(c);
          res.writeHead(303, { Location: `/case/${num}?done=${s.step}${noteResult ? `&note=${noteResult}` : ''}`, 'Cache-Control': 'no-store' });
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
