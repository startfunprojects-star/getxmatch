// My Resume print view (/resume/print). A standalone page that deliberately
// does not load protect.js, so the owner can always print their own resume.
(function () {
  'use strict';
  const print = document.getElementById('rsPrint');
  if (print) print.addEventListener('click', () => window.print());
  // Opened from the app's Print button: show the print dialog straight away.
  if (document.body.dataset.autoprint) {
    window.addEventListener('load', () => setTimeout(() => window.print(), 250));
  }
  // "Back" returns to the tab that opened this one when there is one.
  const back = document.getElementById('rsBack');
  if (back && window.opener) back.addEventListener('click', (e) => { e.preventDefault(); window.close(); });
})();
