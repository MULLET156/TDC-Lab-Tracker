'use strict';
// Lab Tracker module pages. No inline scripts (CONTRACT §6): page behaviour lives here.

// Group by is remembered on this device (DESIGN.md "Group by").
(function () {
  var KEY = 'tdc-lab-groupby';
  if (!document.querySelector('form.lab-groupby')) return;
  var params = new URLSearchParams(location.search);
  var chosen = params.get('group');
  try {
    if (chosen) localStorage.setItem(KEY, chosen);
    else {
      var saved = localStorage.getItem(KEY);
      if (saved && /^(type|lab)$/.test(saved)) {
        params.set('group', saved);
        location.replace(location.pathname + '?' + params.toString());
      }
    }
  } catch (e) { /* storage off: the default grouping */ }
})();

// Search as you type, like the Hostinger app: hide rows that don't match, keep the
// group counts right, and hide groups with nothing left. Enter still searches on the server.
(function () {
  var form = document.querySelector('form.lab-find');
  if (!form) return;
  var input = form.querySelector('input[type="search"]');
  var lab = form.querySelector('select[name="lab"]');
  if (lab) lab.addEventListener('change', function () { form.submit(); });
  if (!input) return;
  var timer = null;
  function apply() {
    var q = input.value.trim().toLowerCase();
    var any = false;
    document.querySelectorAll('.lab-results .tdc-list').forEach(function (list) {
      var shown = 0;
      list.querySelectorAll('.tdc-row').forEach(function (row) {
        var hit = !q || (row.getAttribute('data-find') || '').indexOf(q) !== -1;
        row.hidden = !hit;
        if (hit) shown++;
      });
      list.hidden = !shown;
      var head = list.previousElementSibling;
      if (head && head.classList.contains('tdc-gh')) {
        head.hidden = !shown; // .tdc-gh[hidden] hides it (TDC-Office-Plan #372)
        var count = head.querySelector('.tdc-gcount');
        if (count) count.textContent = String(shown);
      }
      if (shown) any = true;
    });
    var none = document.querySelector('.lab-nomatch');
    if (none) none.hidden = any;
    var total = document.querySelector('.tdc-pagehead .tdc-count');
    if (total) {
      var n = document.querySelectorAll('.lab-results .tdc-row:not([hidden])').length;
      total.textContent = n + (n === 1 ? ' case' : ' cases');
    }
  }
  input.addEventListener('input', function () { clearTimeout(timer); timer = setTimeout(apply, 120); });
})();

// Case label: draw each QR code for this site's address of the case, remember the printer
// and size on this device, and print.
(function () {
  var KEY = 'tdc-lab-label';
  var form = document.querySelector('form.lab-label-size');
  if (form) {
    var sel = form.querySelector('select');
    var params = new URLSearchParams(location.search);
    try {
      if (params.get('size')) localStorage.setItem(KEY, params.get('size'));
      else {
        var saved = localStorage.getItem(KEY);
        if (saved && /^[a-z0-9]{2,10}$/.test(saved) && saved !== sel.value && sel.querySelector('option[value="' + saved + '"]')) { params.set('size', saved); location.replace(location.pathname + '?' + params.toString()); return; }
      }
    } catch (e) { /* storage off */ }
    sel.addEventListener('change', function () { form.submit(); });
  }
  if (window.TDCQR) {
    document.querySelectorAll('[data-qr]').forEach(function (el) {
      try { el.innerHTML = window.TDCQR.qrSvg(location.origin + el.getAttribute('data-qr'), { px: 100, label: 'QR code: opens this case' }); } catch (e) { /* no QR: the label still prints */ }
    });
  }
  var btn = document.querySelector('.lab-print');
  if (btn) btn.addEventListener('click', function () { window.print(); });
})();

// Case page, as in the Hostinger app: a step saves as soon as it's ticked, and Case details
// save when you leave a field. Without this script the Save buttons do the same.
(function () {
  var ticks = document.querySelectorAll('form.lab-tick');
  var details = document.querySelector('form.lab-details');
  if (!ticks.length && !details) return;
  document.documentElement.classList.add('lab-js');
  ticks.forEach(function (form) {
    var box = form.querySelector('input[type="checkbox"]');
    if (box) box.addEventListener('change', function () { form.querySelectorAll('input[type="checkbox"]').forEach(function (b) { b.disabled = true; }); form.submit(); });
  });
  if (!details) return;
  var status = details.querySelector('.lab-details-status');
  var busy = false; var again = false;
  function say(t) { if (status) status.textContent = t; }
  function save() {
    if (busy) { again = true; return; }
    busy = true; say('Saving…');
    fetch(details.action, { method: 'POST', credentials: 'same-origin', body: new URLSearchParams(new FormData(details)) })
      .then(function (r) { say(r.ok ? 'Saved.' : 'Not saved. Check the fields, then press Save details.'); if (!r.ok) document.documentElement.classList.remove('lab-js'); })
      .catch(function () { say('Not saved: no connection. Press Save details to try again.'); document.documentElement.classList.remove('lab-js'); })
      .then(function () { busy = false; if (again) { again = false; save(); } });
  }
  details.addEventListener('change', function (ev) {
    if (ev.target && ev.target.name === 'type') { details.submit(); return; } // new steps: show the page again
    save();
  });
})();
