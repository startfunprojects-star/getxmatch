/* getxmatch organization dashboard — served on slug.getxmatch.com (and
   /org/<slug>). Staff of a college, university or company sign up with the
   signup key getxmatch gave them and see a leaderboard of only the members who
   entered their organization's code (src/orgs.js). */
(function () {
  'use strict';

  const root = document.getElementById('org');
  const slugMeta = document.querySelector('meta[name="gxm-org"]');
  const SLUG = slugMeta ? slugMeta.content : '';
  const API = '/api/org/' + encodeURIComponent(SLUG);
  const PAGE_SIZE = 25;

  const state = { org: null, me: null, data: null, board: 'overall', query: '', page: 0, sort: 'rank' };

  /* ---- helpers ---- */
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  async function req(method, url, body) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body != null) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch (_e) {}
    if (!res.ok) { const e = new Error((data && data.error) || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return data;
  }
  const api = {
    get: (u) => req('GET', API + u),
    post: (u, b) => req('POST', API + u, b || {}),
    put: (u, b) => req('PUT', API + u, b || {}),
    del: (u) => req('DELETE', API + u),
  };
  const fmtNum = (n) => Number(n || 0).toLocaleString();
  const fmtDate = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
  function ago(ms) {
    if (!ms) return 'Never';
    const d = Math.floor((Date.now() - ms) / 86400000);
    if (d <= 0) return 'Today';
    if (d === 1) return 'Yesterday';
    if (d < 30) return `${d} days ago`;
    return fmtDate(ms);
  }
  function brand() {
    return '<a class="brand org-brand" href="/" title="Dashboard">get<span class="x">x</span>match</a>';
  }
  const initials = (name) => String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();

  /* ---- boot ---- */
  async function boot() {
    try {
      const d = await api.get('');
      state.org = d.org;
      state.me = d.me;
      document.title = `${d.org.name} · Leaderboard · getxmatch`;
      if (d.me) return renderDashboard();
      renderAuth(d.org.signupOpen ? 'signup' : 'login');
    } catch (e) {
      root.innerHTML = `<div class="auth-wrap"><div class="auth-card">${brand()}<p class="msg error">${esc(e.message)}</p></div></div>`;
    }
  }

  /* ---- sign up / log in ---- */
  function renderAuth(mode) {
    const o = state.org;
    const people = o.kind === 'company' ? 'employees' : 'students';
    root.innerHTML = '';
    const wrap = el(`
      <div class="org-auth">
        <div class="org-auth-hero">
          ${brand()}
          <div class="org-crest">${esc(initials(o.name))}</div>
          <h1>${esc(o.name)}</h1>
          <p class="org-auth-kind">${esc(o.kindLabel)} leaderboard dashboard</p>
          <ul class="org-auth-points">
            <li>🏆 See how your ${people} rank on getxmatch — overall and by quiz category</li>
            <li>📈 Track members, weekly activity and quiz participation</li>
            <li>🔒 Private: only ${people} who enter your code appear, and only your staff can see it</li>
          </ul>
        </div>
        <div class="auth-card org-auth-card${mode === 'signup' ? ' wide' : ''}">
          <div class="org-auth-tabs">
            <button type="button" data-m="login" class="${mode === 'login' ? 'on' : ''}">Staff log in</button>
            ${o.signupOpen ? `<button type="button" data-m="signup" class="${mode === 'signup' ? 'on' : ''}">Register ${esc(o.kindLabel.toLowerCase())}</button>` : ''}
          </div>
          <form id="authForm" autocomplete="on">
            ${mode === 'signup' ? `
              <p class="auth-sub">Institutional registration for ${esc(o.name)} staff. This is not a member account: it gives your ${esc(o.kindLabel.toLowerCase())} access to its private leaderboard dashboard.</p>

              <fieldset class="org-reg">
                <legend><span class="org-step">1</span> ${esc(o.kindLabel)} details</legend>
                <div class="org-reg-fixed">
                  <div class="org-crest sm">${esc(initials(o.name))}</div>
                  <div><strong>${esc(o.name)}</strong><div class="hint">${esc(o.kindLabel)} · ${esc(location.host + '/' + o.slug)}</div></div>
                  <span class="pill">✓ Registered with getxmatch</span>
                </div>
                <label>${o.kind === 'company' ? 'Department / team' : 'Department / school / campus'} <span class="hint">(optional)</span></label>
                <input name="department" maxlength="80" placeholder="${o.kind === 'company' ? 'e.g. Human Resources' : 'e.g. Training &amp; Placement Cell'}" autocomplete="organization-title" />
              </fieldset>

              <fieldset class="org-reg">
                <legend><span class="org-step">2</span> Authorised representative</legend>
                <div class="org-reg-grid">
                  <div><label>Full name</label><input name="name" maxlength="80" required autocomplete="name" /></div>
                  <div><label>Designation</label><input name="designation" maxlength="80" required placeholder="${o.kind === 'company' ? 'e.g. HR Manager' : 'e.g. Placement Officer, Dean'}" autocomplete="organization-title" /></div>
                  <div><label>Official email</label><input name="email" type="email" maxlength="200" required autocomplete="email" placeholder="you@${esc(o.allowedDomains && o.allowedDomains[0] ? o.allowedDomains[0] : 'your-institution')}" /></div>
                  <div><label>Phone <span class="hint">(optional)</span></label><input name="phone" type="tel" maxlength="20" autocomplete="tel" placeholder="+91 98xxxxxxxx" /></div>
                </div>
                ${o.allowedDomains && o.allowedDomains.length ? `<p class="hint">Use your ${esc(o.allowedDomains.map((d) => '@' + d).join(' or '))} email address.</p>` : ''}
              </fieldset>

              <fieldset class="org-reg">
                <legend><span class="org-step">3</span> Verification &amp; access</legend>
                <label>Organization signup key <span class="hint">(sent to ${esc(o.name)} by getxmatch)</span></label>
                <input name="signupKey" maxlength="20" required autocomplete="off" placeholder="XXXX-XXXX" class="org-key-input" />
                <div class="org-reg-grid">
                  <div><label>Password <span class="hint">(8+ characters)</span></label><input name="password" type="password" minlength="8" required autocomplete="new-password" /></div>
                  <div><label>Confirm password</label><input name="confirmPassword" type="password" minlength="8" required autocomplete="new-password" /></div>
                </div>
                <label class="org-consent"><input type="checkbox" name="authorised" value="1" required />
                  <span>I confirm I am authorised by <b>${esc(o.name)}</b> to view its ${o.kind === 'company' ? 'employees’' : 'students’'} leaderboard, and I will use it only for official purposes.</span></label>
              </fieldset>
              <p class="hint">The first person to register becomes the dashboard <b>owner</b> and can manage colleagues’ access.</p>
            ` : `
              <p class="auth-sub">Welcome back. Log in to see ${esc(o.name)}'s leaderboard.</p>
              <label>Email</label><input name="email" type="email" required autocomplete="email" />
              <label>Password</label><input name="password" type="password" required autocomplete="current-password" />
            `}
            <div class="msg" id="authMsg"></div>
            <button class="primary" type="submit" style="width:100%;margin-top:12px">${mode === 'signup' ? 'Register &amp; open dashboard' : 'Log in'}</button>
            ${mode === 'login' ? '<p class="hint" style="margin-top:12px">Forgot your password? Ask your dashboard owner or getxmatch to set a new one.</p>' : ''}
          </form>
        </div>
      </div>`);
    root.appendChild(wrap);
    wrap.querySelectorAll('.org-auth-tabs button').forEach((b) => b.addEventListener('click', () => renderAuth(b.dataset.m)));
    const form = wrap.querySelector('#authForm');
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const msg = wrap.querySelector('#authMsg');
      msg.className = 'msg';
      msg.textContent = '';
      const body = Object.fromEntries(new FormData(form).entries());
      try {
        const out = await api.post(mode === 'signup' ? '/signup' : '/login', body);
        state.me = out.me;
        renderDashboard();
      } catch (e) { msg.textContent = e.message; msg.className = 'msg error'; }
    });
  }

  /* ---- dashboard ---- */
  async function loadData() {
    state.data = await api.get('/dashboard');
    state.me = state.data.me;
  }

  async function renderDashboard() {
    root.innerHTML = '<div class="loading">Loading dashboard…</div>';
    try { await loadData(); }
    catch (e) {
      if (e.status === 401) return renderAuth('login');
      root.innerHTML = `<div class="auth-wrap"><div class="auth-card"><p class="msg error">${esc(e.message)}</p></div></div>`;
      return;
    }
    const d = state.data;
    const o = d.org;
    const people = o.kind === 'company' ? 'employees' : 'students';
    root.innerHTML = '';
    const shell = el(`
      <div class="org-shell">
        <header class="org-top">
          <div class="org-top-left">
            <div class="org-crest sm">${esc(initials(o.name))}</div>
            <div><div class="org-name">${esc(o.name)}</div><div class="hint">${esc(o.kindLabel)} leaderboard · powered by ${brand()}</div></div>
          </div>
          <div class="org-top-right">
            <span class="hint">${esc(state.me.name)}${state.me.role === 'owner' ? ' · ⭐ Owner' : ''}</span>
            <button class="ghost small" id="refresh" title="Reload the latest points">↻ Refresh</button>
            <button class="ghost small" id="teamBtn">Team &amp; account</button>
            <button class="ghost small" id="logout">Log out</button>
          </div>
        </header>

        <section class="org-code-card">
          <div>
            <div class="hint">Your member code</div>
            <div class="org-code-row"><code class="org-code">${esc(o.memberCode)}</code><button class="ghost small" id="copyCode">Copy</button></div>
          </div>
          <p class="hint">Ask your ${people} to open <b>getxmatch → Profile → Edit profile</b> and enter <b>${esc(o.memberCode)}</b> in
            “College / University / Company code”. They appear here as soon as they save. The code is private on their profile — other members never see it.</p>
          <button class="ghost small" id="copyInvite">Copy invite message</button>
        </section>

        <section class="org-stats" id="stats"></section>
        <section class="org-podium" id="podium"></section>

        <section class="org-panel">
          <div class="org-board-tabs" id="boardTabs"></div>
          <div class="org-toolbar">
            <input id="search" type="search" placeholder="Search by name or @username" value="${esc(state.query)}" />
            <select id="sort" title="Sort">
              <option value="rank">Sort: rank</option>
              <option value="quizzes">Sort: quizzes taken</option>
              <option value="active">Sort: last active</option>
              <option value="joined">Sort: newest to join</option>
              <option value="name">Sort: name A–Z</option>
            </select>
            <button class="ghost small" id="csv">⬇ Download CSV</button>
          </div>
          <p class="hint" id="boardDesc"></p>
          <div class="table-scroll"><table class="users org-table"><thead id="thead"></thead><tbody id="rows"></tbody></table></div>
          <div class="org-pager" id="pager"></div>
          <p class="hint">Points use the same rules as the public getxmatch leaderboard (quizzes, challenges, polls, ratings, friends, likes, referrals and more, minus penalties).
            “Site rank” is the member's position among all getxmatch members. Updated ${esc(new Date(d.generatedAt).toLocaleString())}.</p>
        </section>
        <div id="teamPanel"></div>
        <div class="org-toast" id="toast"></div>
      </div>`);
    root.appendChild(shell);

    const toast = (t) => {
      const x = shell.querySelector('#toast');
      x.textContent = t;
      x.classList.add('on');
      clearTimeout(toast.t);
      toast.t = setTimeout(() => x.classList.remove('on'), 2400);
    };
    const copy = async (text, done) => {
      try { await navigator.clipboard.writeText(text); toast(done); } catch (_e) { prompt('Copy this:', text); }
    };
    shell.querySelector('#copyCode').addEventListener('click', () => copy(o.memberCode, 'Code copied.'));
    shell.querySelector('#copyInvite').addEventListener('click', () => copy(
      `Join the ${o.name} leaderboard on getxmatch!\n\n1. Sign up or log in at getxmatch.com\n2. Go to Profile → Edit profile\n` +
      `3. Enter the code ${o.memberCode} in “College / University / Company code” and save.\n\nThe code stays private on your profile.`,
      'Invite message copied.'));
    shell.querySelector('#logout').addEventListener('click', async () => {
      await api.post('/logout');
      state.me = null;
      renderAuth('login');
    });
    shell.querySelector('#refresh').addEventListener('click', () => renderDashboard());
    shell.querySelector('#teamBtn').addEventListener('click', () => renderTeam());
    shell.querySelector('#search').addEventListener('input', (ev) => { state.query = ev.target.value; state.page = 0; paintBoard(); });
    const sortSel = shell.querySelector('#sort');
    sortSel.value = state.sort;
    sortSel.addEventListener('change', () => { state.sort = sortSel.value; state.page = 0; paintBoard(); });
    shell.querySelector('#csv').addEventListener('click', downloadCsv);

    paintStats();
    paintTabs();
    paintBoard();
  }

  function paintStats() {
    const s = state.data.stats;
    const tiles = [
      ['Members linked', fmtNum(s.members), `${fmtNum(s.newThisMonth)} joined in the last 30 days`],
      ['Active this week', fmtNum(s.activeWeek), s.members ? `${Math.round((s.activeWeek / s.members) * 100)}% of members` : '—'],
      ['Average points', fmtNum(s.averagePoints), `${fmtNum(s.totalPoints)} points in total`],
      ['Quizzes taken', fmtNum(s.quizzesTaken), s.members ? `${(s.quizzesTaken / s.members).toFixed(1)} per member` : '—'],
    ];
    document.getElementById('stats').innerHTML = tiles.map(([k, v, sub]) => `
      <div class="org-stat"><div class="hint">${esc(k)}</div><div class="org-stat-v">${esc(v)}</div><div class="hint">${esc(sub)}</div></div>`).join('');
  }

  function currentBoard() {
    return state.data.boards.find((b) => b.id === state.board) || state.data.boards[0];
  }

  function paintTabs() {
    const tabs = document.getElementById('boardTabs');
    tabs.innerHTML = '';
    state.data.boards.forEach((b) => {
      const t = el(`<button type="button" class="${b.id === state.board ? 'on' : ''}">${b.emoji} ${esc(b.label)} <span class="hint">(${b.rows.length})</span></button>`);
      t.addEventListener('click', () => { state.board = b.id; state.page = 0; paintTabs(); paintBoard(); });
      tabs.appendChild(t);
    });
  }

  function filteredRows() {
    const board = currentBoard();
    const q = state.query.trim().toLowerCase().replace(/^@/, '');
    let rows = board.rows.filter((r) => !q || r.displayName.toLowerCase().includes(q) || r.username.toLowerCase().includes(q));
    const by = {
      rank: (a, b) => a.rank - b.rank,
      quizzes: (a, b) => b.quizzes - a.quizzes || a.rank - b.rank,
      active: (a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0),
      joined: (a, b) => (b.joinedAt || 0) - (a.joinedAt || 0),
      name: (a, b) => a.displayName.localeCompare(b.displayName),
    }[state.sort];
    rows = rows.slice().sort(by);
    return rows;
  }

  function avatar(r) {
    return r.avatar
      ? `<img class="avatar sm" src="${esc(r.avatar)}" alt="" loading="lazy" />`
      : `<span class="org-av">${esc(initials(r.displayName))}</span>`;
  }

  function paintPodium(board) {
    const box = document.getElementById('podium');
    const top = board.rows.slice(0, 3);
    if (!top.length) { box.innerHTML = ''; return; }
    const medal = ['🥇', '🥈', '🥉'];
    box.innerHTML = top.map((r, i) => `
      <div class="org-podium-card p${i + 1}">
        <div class="org-medal">${medal[i]}</div>
        ${avatar(r)}
        <div class="org-podium-name">${esc(r.displayName)}</div>
        <div class="hint">@${esc(r.username)}</div>
        <div class="org-podium-pts">${fmtNum(r.points)} <span class="hint">pts</span></div>
      </div>`).join('');
  }

  function paintBoard() {
    const board = currentBoard();
    const overall = board.id === 'overall';
    paintPodium(board);
    document.getElementById('boardDesc').textContent = board.description;
    document.getElementById('thead').innerHTML = `<tr>
      <th>Rank</th><th>Member</th><th>${overall ? 'Points' : esc(board.label) + ' points'}</th>
      ${overall ? '' : '<th>Overall points</th>'}
      <th>Site rank</th><th>Quizzes</th><th>Quiz pts</th><th>Friends</th><th>Likes</th><th>Polls</th><th>Last active</th><th>Joined board</th><th></th></tr>`;
    const rows = filteredRows();
    const tb = document.getElementById('rows');
    const cols = overall ? 12 : 13;
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="${cols}" class="hint org-empty">${board.rows.length
        ? 'No members match your search.'
        : overall ? 'No members yet. Share your member code with them — they appear here as soon as they enter it.' : 'No linked member has points in this category yet.'}</td></tr>`;
      document.getElementById('pager').innerHTML = '';
      return;
    }
    const pages = Math.ceil(rows.length / PAGE_SIZE);
    state.page = Math.min(state.page, pages - 1);
    const slice = rows.slice(state.page * PAGE_SIZE, state.page * PAGE_SIZE + PAGE_SIZE);
    const pts = (n) => `<strong class="${n < 0 ? 'neg' : ''}">${fmtNum(n)}</strong>`;
    tb.innerHTML = '';
    slice.forEach((r) => {
      const tr = el(`<tr>
        <td class="org-rank">${r.rank <= 3 ? ['🥇', '🥈', '🥉'][r.rank - 1] : '#' + r.rank}</td>
        <td><div class="org-member">${avatar(r)}<div><strong>${esc(r.displayName)}</strong><div class="hint">@${esc(r.username)}</div></div></div></td>
        <td>${pts(r.points)}${r.penalty ? `<div class="hint" title="Deducted for stopped quizzes and reattempts">−${fmtNum(r.penalty)} penalty</div>` : ''}</td>
        ${overall ? '' : `<td>${pts(r.totalPoints)}</td>`}
        <td>#${fmtNum(r.globalRank)}</td>
        <td>${fmtNum(r.quizzes)}</td>
        <td>${fmtNum(r.quizPoints)}</td>
        <td>${fmtNum(r.friends)}</td>
        <td>${fmtNum(r.likes)}</td>
        <td>${fmtNum(r.polls)}</td>
        <td>${esc(ago(r.lastActiveAt))}</td>
        <td>${esc(fmtDate(r.joinedAt))}</td>
        <td><button class="ghost small org-remove" title="Remove this member from your leaderboard">Remove</button></td>
      </tr>`);
      tr.querySelector('.org-remove').addEventListener('click', async () => {
        if (!confirm(`Remove ${r.displayName} (@${r.username}) from your leaderboard?\n\nUse this for someone who used your code but isn't one of yours. They won't be able to use the code again unless you allow them under Team & account.`)) return;
        try {
          await api.post(`/members/${encodeURIComponent(r.username)}/remove`);
          await loadData();
          paintStats(); paintTabs(); paintBoard();
        } catch (e) { alert(e.message); }
      });
      tb.appendChild(tr);
    });
    const pager = document.getElementById('pager');
    pager.innerHTML = pages > 1 ? `
      <button class="ghost small" id="prev"${state.page === 0 ? ' disabled' : ''}>‹ Prev</button>
      <span class="hint">Page ${state.page + 1} of ${pages} · ${rows.length} members</span>
      <button class="ghost small" id="next"${state.page >= pages - 1 ? ' disabled' : ''}>Next ›</button>` : `<span class="hint">${rows.length} member(s)</span>`;
    if (pages > 1) {
      pager.querySelector('#prev').addEventListener('click', () => { state.page--; paintBoard(); });
      pager.querySelector('#next').addEventListener('click', () => { state.page++; paintBoard(); });
    }
  }

  function downloadCsv() {
    const board = currentBoard();
    const rows = filteredRows();
    const head = ['Rank', 'Name', 'Username', board.id === 'overall' ? 'Points' : `${board.label} points`, 'Overall points', 'Site rank',
      'Quizzes', 'Quiz points', 'Challenge points', 'Friends', 'Followers', 'Highway likes', 'Blog likes', 'Polls', 'Penalty', 'Last active', 'Joined board'];
    const cell = (v) => {
      const s = String(v == null ? '' : v);
      // Neutralise spreadsheet formulas and quote every cell.
      return '"' + (/^[=+\-@]/.test(s) && isNaN(Number(s)) ? "'" + s : s).replace(/"/g, '""') + '"';
    };
    const iso = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
    const lines = [head.map(cell).join(',')].concat(rows.map((r) => [
      r.rank, r.displayName, r.username, r.points, r.totalPoints, r.globalRank, r.quizzes, r.quizPoints, r.challengePoints,
      r.friends, r.followers, r.likes, r.blogLikes, r.polls, r.penalty, iso(r.lastActiveAt), iso(r.joinedAt),
    ].map(cell).join(',')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${state.data.org.slug}-${board.id}-leaderboard-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  /* ---- team & account ---- */
  async function renderTeam() {
    const box = document.getElementById('teamPanel');
    box.innerHTML = '<section class="org-panel"><p class="hint">Loading…</p></section>';
    let t;
    try { t = await api.get('/team'); } catch (e) { box.innerHTML = `<section class="org-panel"><p class="msg error">${esc(e.message)}</p></section>`; return; }
    const owner = state.me.role === 'owner';
    box.innerHTML = `
      <section class="org-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px"><h2 style="margin:0">Team &amp; account</h2><button class="ghost small" id="closeTeam">Close</button></div>
        <h3>Staff accounts <span class="hint">(${t.clients.length} of ${t.maxClients})</span></h3>
        <p class="hint">Colleagues join by signing up on this page with the same signup key. ${owner ? 'As owner you can disable or remove their accounts.' : 'The owner can disable or remove accounts.'}</p>
        <div class="table-scroll"><table class="users"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last login</th>${owner ? '<th></th>' : ''}</tr></thead><tbody id="teamRows"></tbody></table></div>

        <h3>Removed members</h3>
        <div id="blockedList"></div>

        <h3>Change my password</h3>
        <form id="pwForm" class="org-pw">
          <input name="currentPassword" type="password" placeholder="Current password" required autocomplete="current-password" />
          <input name="newPassword" type="password" placeholder="New password (8+ characters)" minlength="8" required autocomplete="new-password" />
          <button class="primary small" type="submit">Update password</button>
        </form>
        <div class="msg" id="teamMsg"></div>
      </section>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const msg = box.querySelector('#teamMsg');
    const say = (text, ok) => { msg.textContent = text; msg.className = 'msg ' + (ok ? 'ok' : 'error'); };
    box.querySelector('#closeTeam').addEventListener('click', () => { box.innerHTML = ''; });
    const paintClients = (clients) => {
      const tb = box.querySelector('#teamRows');
      tb.innerHTML = '';
      clients.forEach((c) => {
        const self = c.id === state.me.id;
        const tr = el(`<tr${c.disabled ? ' style="opacity:.55"' : ''}>
          <td><strong>${esc(c.name)}</strong>${self ? ' <span class="hint">(you)</span>' : ''}${c.designation ? `<div class="hint">${esc(c.designation)}${c.department ? ' · ' + esc(c.department) : ''}</div>` : ''}</td><td>${esc(c.email)}</td>
          <td>${c.role === 'owner' ? '⭐ Owner' : 'Viewer'}${c.disabled ? ' · Disabled' : ''}</td><td>${esc(ago(c.lastLoginAt))}</td>
          ${owner ? `<td style="white-space:nowrap">${self ? '' : `<button class="ghost small" data-a="toggle">${c.disabled ? 'Enable' : 'Disable'}</button> <button class="danger small" data-a="del">Remove</button>`}</td>` : ''}
        </tr>`);
        const tog = tr.querySelector('[data-a="toggle"]');
        if (tog) tog.addEventListener('click', async () => {
          try { paintClients((await api.put('/team/' + c.id, { disabled: !c.disabled })).clients); } catch (e) { say(e.message); }
        });
        const del = tr.querySelector('[data-a="del"]');
        if (del) del.addEventListener('click', async () => {
          if (!confirm(`Remove ${c.email}'s account?`)) return;
          try { paintClients((await api.del('/team/' + c.id)).clients); } catch (e) { say(e.message); }
        });
        tb.appendChild(tr);
      });
    };
    paintClients(t.clients);
    const bl = box.querySelector('#blockedList');
    if (!t.blocked.length) bl.innerHTML = '<p class="hint">No one has been removed from your leaderboard.</p>';
    t.blocked.forEach((b) => {
      const row = el(`<div class="org-blocked"><span><strong>${esc(b.displayName)}</strong> <span class="hint">@${esc(b.username)} · removed ${esc(fmtDate(b.blockedAt))}</span></span><button class="ghost small">Allow again</button></div>`);
      row.querySelector('button').addEventListener('click', async () => {
        try { await api.post(`/members/${encodeURIComponent(b.username)}/restore`); row.remove(); say(`${b.displayName} can use your code again (they need to re-enter it).`, true); }
        catch (e) { say(e.message); }
      });
      bl.appendChild(row);
    });
    const pw = box.querySelector('#pwForm');
    pw.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try { await api.put('/password', Object.fromEntries(new FormData(pw).entries())); pw.reset(); say('Password updated.', true); }
      catch (e) { say(e.message); }
    });
  }

  boot();
})();
