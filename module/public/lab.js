'use strict';
// Lab Tracker module pages. No inline scripts (CONTRACT §6): page behaviour lives here.

// Group by is remembered on this device (DESIGN.md "Group by").
(function () {
  var KEY = 'tdc-lab-groupby';
  var form = document.querySelector('form.tdc-groupby');
  if (!form) return;
  var params = new URLSearchParams(location.search);
  var chosen = params.get('group');
  try {
    if (chosen) localStorage.setItem(KEY, chosen);
    else {
      var saved = localStorage.getItem(KEY);
      if (saved && saved !== 'status' && /^(type|lab)$/.test(saved)) {
        params.set('group', saved);
        location.replace(location.pathname + '?' + params.toString());
      }
    }
  } catch (e) { /* storage off: the default grouping */ }
})();
