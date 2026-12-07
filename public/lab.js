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
        // .tdc-gh is display:flex !important in the shared look, so [hidden] alone isn't enough.
        if (shown) head.style.removeProperty('display'); else head.style.setProperty('display', 'none', 'important');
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
