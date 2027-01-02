'use strict';

// Event pages (/events and /events/:id): times in the visitor's time zone, and
// the event's own leaderboard, refreshed while the event is live.
(function () {
  document.querySelectorAll('time[data-ts]').forEach(function (t) {
    try { t.textContent = new Date(Number(t.dataset.ts)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch (_e) {}
  });

  var host = document.getElementById('evBoard');
  if (!host) return;
  var REFRESH_MS = 30000;

  function el(tag, text, cls) {
    var n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  function clock(ms) {
    var s = ms / 1000;
    var m = Math.floor(s / 60);
    return (m ? m + ' min ' : '') + (s - m * 60).toFixed(1) + ' s';
  }
  function rowEl(r) {
    var tr = el('tr', null, r.isMe ? 'me' : '');
    tr.appendChild(el('td', ['🥇', '🥈', '🥉'][r.rank - 1] || '#' + r.rank));
    tr.appendChild(el('td', r.displayName + (r.isMe ? ' (you)' : '')));
    tr.appendChild(el('td', String(r.points), 'num'));
    tr.appendChild(el('td', clock(r.durationMs), 'num'));
    tr.appendChild(el('td', r.prize || ''));
    return tr;
  }

  function paint(d) {
    host.innerHTML = '';
    var status = d.phase === 'upcoming' ? 'The leaderboard opens when the event starts.'
      : d.phase === 'live' ? 'Live standings. Prizes go to the places held when the event ends.'
        : d.announced ? 'Final results.' : 'Provisional. We check entries before the results are final.';
    host.appendChild(el('p', status, 'gx-hint'));
    if (!d.rows.length) {
      if (d.phase !== 'upcoming') host.appendChild(el('p', d.phase === 'live' ? 'No finished entries yet. Be the first!' : 'Nobody finished this event.', 'empty'));
      return;
    }
    var wrap = el('div', null, 'ev-scroll');
    var table = el('table', null, 'ev-board');
    var head = el('tr');
    [['Rank'], ['Member'], ['Points', 'num'], ['Time', 'num'], ['Prize']].forEach(function (h) { head.appendChild(el('th', h[0], h[1])); });
    var thead = el('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    var body = el('tbody');
    d.rows.forEach(function (r) { body.appendChild(rowEl(r)); });
    if (d.me && d.me.rank > d.rows.length) body.appendChild(rowEl(d.me));
    table.appendChild(body);
    wrap.appendChild(table);
    host.appendChild(wrap);
  }

  function load() {
    return fetch('/api/contests/' + host.dataset.id + '/leaderboard', { credentials: 'same-origin' })
      .then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
      .then(paint)
      .catch(function () {
        if (!host.querySelector('table')) host.innerHTML = '<p class="empty">Couldn’t load the leaderboard. Reload the page to try again.</p>';
      });
  }

  load();
  document.addEventListener('gx:event-finished', load);
  if (host.dataset.phase === 'live') setInterval(function () { if (!document.hidden && !document.fullscreenElement) load(); }, REFRESH_MS);
  // Waiting for the start: reload into the entry screen when it opens.
  if (host.dataset.phase === 'upcoming') {
    var wait = setInterval(function () {
      if (Date.now() < Number(host.dataset.starts) + 1000) return;
      clearInterval(wait);
      location.reload();
    }, 1000);
  }
})();
