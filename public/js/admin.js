/* getxmatch admin dashboard — a tiny self-contained SPA served at /admin. */
(function () {
  'use strict';

  const root = document.getElementById('admin');
  let pollTimer = null;

  /* ---- helpers ---- */
  function el(html) {
    const t = document.createElement('template');
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }
  async function req(method, url, body, isForm) {
    const opts = { method, headers: {}, credentials: 'same-origin' };
    if (body != null) {
      if (isForm) { opts.body = body; }
      else { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    }
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch (_e) {}
    if (!res.ok) { const e = new Error((data && data.error) || `Request failed (${res.status})`); e.status = res.status; throw e; }
    return data;
  }
  const api = {
    get: (u) => req('GET', u),
    post: (u, b) => req('POST', u, b),
    put: (u, b) => req('PUT', u, b),
    del: (u) => req('DELETE', u),
    postForm: (u, fd) => req('POST', u, fd, true),
    putForm: (u, fd) => req('PUT', u, fd, true),
  };
  function stopPolling() { if (pollTimer) { clearInterval(pollTimer); pollTimer = null; } }
  function fmtDate(ms) {
    try { return new Date(ms).toLocaleString(); } catch (_e) { return ''; }
  }

  /* ---- pagination (10 per page, client-side) ---- */
  const PAGE_SIZE = 10;
  const pageState = Object.create(null); // key -> current page index

  // Slice `items` to the current page for `key` and, when there's more than one
  // page, build a Prev / "Page x of y" / Next control. `rerender` is called
  // (no args) after the page changes so the caller repaints from cached data.
  function pageFor(key, items, rerender) {
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    let cur = pageState[key] || 0;
    if (cur > pages - 1) cur = pages - 1;
    if (cur < 0) cur = 0;
    pageState[key] = cur;
    const start = cur * PAGE_SIZE;
    const slice = items.slice(start, start + PAGE_SIZE);
    let pager = null;
    if (pages > 1) {
      pager = el(`
        <div class="pager">
          <button class="ghost small" data-prev${cur === 0 ? ' disabled' : ''}>‹ Prev</button>
          <span class="pager-info">Page ${cur + 1} of ${pages} · ${items.length} total</span>
          <button class="ghost small" data-next${cur >= pages - 1 ? ' disabled' : ''}>Next ›</button>
        </div>
      `);
      pager.querySelector('[data-prev]').addEventListener('click', () => { pageState[key] = cur - 1; rerender(); });
      pager.querySelector('[data-next]').addEventListener('click', () => { pageState[key] = cur + 1; rerender(); });
    }
    return { slice, pager };
  }

  /* ---- profile field option lists (mirror src/profileFields.js) ---- */
  const OPT = {
    gender: ['Male', 'Female', 'Non-binary', 'Other', 'Prefer not to say'],
    yesNo: ['Yes', 'No', 'Occasionally', 'Prefer not to say'],
    education: ['School', 'Graduate', 'Masters', 'PhD', 'Post Doc'],
    educationStream: [
      'Arts (General)', 'Arts (English)', 'Arts (Hindi)', 'Arts (Other Languages)',
      'Arts (History)', 'Arts (Political Science)', 'Arts (Economics)',
      'Arts (Geography)', 'Arts (Psychology)', 'Arts (Sociology)', 'Arts (Philosophy)',
      'Arts (Fine Arts)', 'Arts (Music)', 'Arts (Performing Arts)',
      'Arts (Journalism & Mass Communication)', 'Commerce (General)',
      'Commerce (Accounting & Finance)', 'Commerce (Banking & Insurance)',
      'Commerce (Economics)', 'Commerce (Business Studies)',
      'Commerce (Chartered Accountancy)', 'Commerce (Company Secretary)',
      'Commerce (Marketing)', 'Science (Math)', 'Science (Biology)', 'Science (Physics)',
      'Science (Chemistry)', 'Science (Statistics)', 'Science (Computer Science)',
      'Science (Information Technology)', 'Science (Data Science)',
      'Science (Biotechnology)', 'Science (Microbiology)',
      'Science (Environmental Science)', 'Science (Agriculture)',
      'Science (Home Science)', 'Science (Forensic Science)', 'Science (Engineering)',
      'Science (Computer Science Engineering)',
      'Science (Artificial Intelligence & Machine Learning)',
      'Science (Electronics & Communication Engineering)',
      'Science (Electrical Engineering)', 'Science (Mechanical Engineering)',
      'Science (Civil Engineering)', 'Science (Chemical Engineering)',
      'Science (Aerospace Engineering)', 'Science (Biomedical Engineering)',
      'Medical (MBBS)', 'Medical (Dental)', 'Medical (Nursing)', 'Medical (Pharmacy)',
      'Medical (Physiotherapy)', 'Medical (AYUSH)', 'Medical (Allied Health Sciences)',
      'Medical (Veterinary)', 'Management (Business Administration)',
      'Management (Hotel Management)', 'Management (Tourism & Hospitality)',
      'Law (General)', 'Law (Corporate Law)', 'Law (Criminal Law)',
      'Design (Fashion Design)', 'Design (Interior Design)',
      'Design (Graphic & Communication Design)', 'Design (Product Design)',
      'Architecture (General)', 'Education (Teaching)', 'Vocational (ITI / Diploma)',
      'Vocational (Polytechnic)', 'Other (Other)',
    ],
    workStatus: ['Student', 'Working', 'Working Student'],
    // Mirrors INTEREST_GROUPS in src/profileFields.js.
    interestGroups: [
      { group: "Arts & culture", items: ['Art', 'Music', 'Movies', 'Photography', 'Dancing', 'Theatre', 'Poetry', 'Painting', 'Design', 'Architecture', 'Museums', 'Classical music'] },
      { group: "Reading & ideas", items: ['Reading', 'Writing', 'Literature', 'Philosophy', 'History', 'Languages', 'Journalism', 'Blogging', 'Debating', 'Mythology'] },
      { group: "Science & technology", items: ['Technology', 'Science', 'Mathematics', 'Physics', 'Astronomy', 'Biology', 'Chemistry', 'Programming', 'Artificial intelligence', 'Robotics', 'Electronics', 'Medicine'] },
      { group: "Society & work", items: ['Politics', 'Economics', 'Psychology', 'Sociology', 'Law', 'Education', 'Environment', 'Volunteering', 'Entrepreneurship', 'Finance', 'Public speaking', 'Social causes'] },
      { group: "Lifestyle", items: ['Travel', 'Cooking', 'Fashion', 'Fitness', 'Yoga', 'Meditation', 'Gardening', 'Pets', 'Food & dining', 'Coffee & tea', 'DIY & crafts', 'Spirituality'] },
      { group: "Sports & outdoors", items: ['Sports', 'Nature', 'Hiking', 'Cycling', 'Running', 'Swimming', 'Cricket', 'Football', 'Badminton', 'Chess', 'Camping', 'Wildlife'] },
      { group: "Entertainment", items: ['Gaming', 'Podcasts', 'Stand-up comedy', 'Anime', 'TV series', 'Board games', 'Puzzles', 'Quizzes'] },
    ],
  };
  const COUNTRIES = ['Afghanistan', 'Albania', 'Algeria', 'Argentina', 'Australia', 'Austria',
    'Bangladesh', 'Belgium', 'Brazil', 'Bulgaria', 'Canada', 'Chile', 'China', 'Colombia',
    'Croatia', 'Czechia', 'Denmark', 'Egypt', 'Finland', 'France', 'Germany', 'Ghana', 'Greece',
    'Hungary', 'Iceland', 'India', 'Indonesia', 'Iran', 'Iraq', 'Ireland', 'Israel', 'Italy',
    'Japan', 'Jordan', 'Kenya', 'Malaysia', 'Mexico', 'Nepal', 'Netherlands', 'New Zealand',
    'Nigeria', 'Norway', 'Pakistan', 'Peru', 'Philippines', 'Poland', 'Portugal', 'Qatar',
    'Romania', 'Russia', 'Saudi Arabia', 'Singapore', 'South Africa', 'South Korea', 'Spain',
    'Sri Lanka', 'Sweden', 'Switzerland', 'Thailand', 'Turkey', 'Ukraine', 'United Arab Emirates',
    'United Kingdom', 'United States', 'Vietnam', 'Other'];

  // Build a <select> with a placeholder first option. `current` is preselected.
  function selectHtml(id, options, current, placeholder) {
    const opts = ['<option value="">' + esc(placeholder || 'Select…') + '</option>']
      .concat(options.map((o) => `<option value="${esc(o)}"${o === current ? ' selected' : ''}>${esc(o)}</option>`));
    return `<select id="${id}">${opts.join('')}</select>`;
  }

  /* ==================================================================
     Reusable On-page SEO fieldset (shared by quizzes, polls, blogs)
  ================================================================== */
  const SEO_TEXT_KEYS = [
    'metaTitle', 'metaDescription', 'slug', 'focusKeyword', 'metaKeywords',
    'canonicalUrl', 'ogTitle', 'ogDescription', 'ogImage', 'ogType',
    'twitterCard', 'twitterTitle', 'twitterDescription', 'twitterImage',
  ];
  const seoId = (k) => 'seo_' + k;

  // Build the collapsible SEO panel. `seo` is the saved object (or empty).
  function seoFieldsHtml(seo) {
    seo = seo || {};
    const v = (k) => esc(seo[k] || '');
    const twCard = seo.twitterCard || 'summary_large_image';
    return `
      <details class="seo-block">
        <summary>On-page SEO <span class="count">— search snippet, social cards & indexing</span></summary>

        <label>Meta title <span class="seo-count" data-for="${seoId('metaTitle')}"></span></label>
        <input id="${seoId('metaTitle')}" maxlength="70" value="${v('metaTitle')}" placeholder="≤ 60 chars — shown as the clickable title in Google" />

        <label>Meta description <span class="seo-count" data-for="${seoId('metaDescription')}"></span></label>
        <textarea id="${seoId('metaDescription')}" maxlength="320" placeholder="≤ 160 chars — the grey summary under the title in search results">${v('metaDescription')}</textarea>

        <div class="seo-grid">
          <div>
            <label>URL slug</label>
            <div class="seo-row">
              <input id="${seoId('slug')}" value="${v('slug')}" placeholder="my-page-title" />
              <button type="button" class="ghost small" data-seo-slug>From title</button>
            </div>
          </div>
          <div>
            <label>Focus keyword</label>
            <input id="${seoId('focusKeyword')}" value="${v('focusKeyword')}" placeholder="primary keyword" />
          </div>
        </div>

        <label>Meta keywords (comma-separated)</label>
        <input id="${seoId('metaKeywords')}" value="${v('metaKeywords')}" placeholder="compatibility, quiz, community" />

        <label>Canonical URL</label>
        <input id="${seoId('canonicalUrl')}" value="${v('canonicalUrl')}" placeholder="https://getxmatch.com/…" />

        <div class="seo-row seo-robots">
          <label class="seo-check"><input type="checkbox" id="${seoId('noindex')}"${seo.noindex ? ' checked' : ''}/> noindex (hide from search engines)</label>
          <label class="seo-check"><input type="checkbox" id="${seoId('nofollow')}"${seo.nofollow ? ' checked' : ''}/> nofollow (don't pass link equity)</label>
        </div>

        <h4 class="seo-h">Open Graph — Facebook, WhatsApp, LinkedIn</h4>
        <label>OG title</label>
        <input id="${seoId('ogTitle')}" value="${v('ogTitle')}" placeholder="Defaults to meta title" />
        <label>OG description</label>
        <textarea id="${seoId('ogDescription')}" placeholder="Defaults to meta description">${v('ogDescription')}</textarea>
        <div class="seo-grid">
          <div>
            <label>OG image URL</label>
            <input id="${seoId('ogImage')}" value="${v('ogImage')}" placeholder="https://…/share.jpg (1200×630)" />
          </div>
          <div>
            <label>OG type</label>
            <input id="${seoId('ogType')}" value="${v('ogType') || 'article'}" placeholder="article / website" />
          </div>
        </div>

        <h4 class="seo-h">Twitter / X Card</h4>
        <div class="seo-grid">
          <div>
            <label>Card type</label>
            <select id="${seoId('twitterCard')}">
              <option value="summary_large_image"${twCard === 'summary_large_image' ? ' selected' : ''}>summary_large_image</option>
              <option value="summary"${twCard === 'summary' ? ' selected' : ''}>summary</option>
            </select>
          </div>
          <div>
            <label>Twitter image URL</label>
            <input id="${seoId('twitterImage')}" value="${v('twitterImage')}" placeholder="Defaults to OG image" />
          </div>
        </div>
        <label>Twitter title</label>
        <input id="${seoId('twitterTitle')}" value="${v('twitterTitle')}" placeholder="Defaults to meta title" />
        <label>Twitter description</label>
        <textarea id="${seoId('twitterDescription')}" placeholder="Defaults to meta description">${v('twitterDescription')}</textarea>
      </details>
    `;
  }

  // Read the SEO panel back into a plain object for the API payload.
  function collectSeo(host) {
    const o = {};
    SEO_TEXT_KEYS.forEach((k) => {
      const node = host.querySelector('#' + seoId(k));
      o[k] = node ? node.value.trim() : '';
    });
    const ni = host.querySelector('#' + seoId('noindex'));
    const nf = host.querySelector('#' + seoId('nofollow'));
    o.noindex = !!(ni && ni.checked);
    o.nofollow = !!(nf && nf.checked);
    return o;
  }

  // Wire live character counters + the "slug from title" button. `getTitle`
  // returns the current title/question text for slug generation.
  function wireSeo(host, getTitle) {
    const slugify = (s) => String(s || '').toLowerCase().trim()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
    const slugBtn = host.querySelector('[data-seo-slug]');
    if (slugBtn) slugBtn.addEventListener('click', () => {
      const slugEl = host.querySelector('#' + seoId('slug'));
      if (slugEl) slugEl.value = slugify(getTitle ? getTitle() : '');
    });
    host.querySelectorAll('.seo-count').forEach((span) => {
      const input = host.querySelector('#' + span.dataset.for);
      if (!input) return;
      const rec = input.id === seoId('metaTitle') ? 60 : 160;
      const update = () => {
        const n = input.value.length;
        span.textContent = `${n} chars` + (n > rec ? ` (over ${rec})` : '');
        span.classList.toggle('over', n > rec);
      };
      input.addEventListener('input', update);
      update();
    });
  }

  /* ---- boot: decide which screen ---- */
  async function boot() {
    const path = location.pathname;
    const params = new URLSearchParams(location.search);
    if (path.indexOf('/admin/reset') === 0) {
      return renderReset(params.get('token') || '');
    }
    let me;
    try { me = await api.get('/api/admin/me'); } catch (_e) { me = { authenticated: false, hasPassword: false }; }
    if (me.authenticated) return renderDashboard();
    return renderLogin(me.hasPassword);
  }

  /* ---- login ---- */
  function renderLogin(hasPassword) {
    stopPolling();
    root.innerHTML = '';
    const card = el(`
      <div class="auth-wrap"><div class="auth-card">
        <h1 class="brand">get<span class="x">x</span>match <span style="font-size:14px;color:var(--muted)">admin</span></h1>
        <p class="auth-sub">${hasPassword ? 'Sign in to the admin dashboard.' : 'No admin password is set yet. Send yourself a link to create one.'}</p>
        ${hasPassword ? `
          <form id="loginForm">
            <label>Admin password</label>
            <input name="password" type="password" autocomplete="current-password" required />
            <div class="msg" id="m"></div>
            <button class="primary" type="submit" style="width:100%;margin-top:18px">Log in</button>
          </form>
          <div class="auth-toggle"><a href="#" id="forgot">Set / reset password by email</a></div>
        ` : `
          <div class="msg" id="m"></div>
          <button class="primary" id="sendLink" style="width:100%">Email me a set-password link</button>
        `}
      </div></div>
    `);
    root.appendChild(card);
    const m = card.querySelector('#m');

    const form = card.querySelector('#loginForm');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        m.className = 'msg';
        try {
          await api.post('/api/admin/login', { password: new FormData(form).get('password') });
          renderDashboard();
        } catch (err) { m.textContent = err.message; m.className = 'msg error'; }
      });
      card.querySelector('#forgot').addEventListener('click', (e) => { e.preventDefault(); requestReset(m); });
    }
    const sendBtn = card.querySelector('#sendLink');
    if (sendBtn) sendBtn.addEventListener('click', () => requestReset(m, sendBtn));
  }

  async function requestReset(m, btn) {
    m.className = 'msg';
    if (btn) btn.disabled = true;
    try {
      const out = await api.post('/api/admin/request-reset', {});
      if (out && out.emailed === false) {
        // Development without SMTP: nothing was emailed.
        m.textContent = 'Email isn’t set up on this server, so the link was printed in the server console instead of being emailed.';
        m.className = 'msg error';
      } else {
        m.textContent = 'A one-time link has been sent — you know where. 🙂';
        m.className = 'msg ok';
      }
    } catch (err) { m.textContent = err.message; m.className = 'msg error'; }
    finally { if (btn) btn.disabled = false; }
  }

  /* ---- set/reset password (from emailed link) ---- */
  async function renderReset(token) {
    stopPolling();
    root.innerHTML = '';
    let valid = false;
    try { valid = (await api.get('/api/admin/reset/valid?token=' + encodeURIComponent(token))).valid; } catch (_e) {}

    const card = el(`
      <div class="auth-wrap"><div class="auth-card">
        <h1 class="brand">get<span class="x">x</span>match <span style="font-size:14px;color:var(--muted)">admin</span></h1>
        ${valid ? `
          <p class="auth-sub">Set a new admin password.</p>
          <form id="resetForm">
            <label>New password</label>
            <input name="password" type="password" autocomplete="new-password" placeholder="At least 8 characters" required />
            <label>Confirm password</label>
            <input name="confirm" type="password" autocomplete="new-password" required />
            <div class="msg" id="m"></div>
            <button class="primary" type="submit" style="width:100%;margin-top:18px">Set password</button>
          </form>
        ` : `
          <p class="auth-sub">This link is invalid or has expired.</p>
          <div class="msg error" style="display:block">Request a fresh link from the admin login page.</div>
          <div class="auth-toggle"><a href="/admin">Go to admin login</a></div>
        `}
      </div></div>
    `);
    root.appendChild(card);
    const form = card.querySelector('#resetForm');
    if (!form) return;
    const m = card.querySelector('#m');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      m.className = 'msg';
      const fd = new FormData(form);
      if (fd.get('password') !== fd.get('confirm')) {
        m.textContent = 'Passwords do not match.'; m.className = 'msg error'; return;
      }
      try {
        await api.post('/api/admin/reset', { token, password: fd.get('password') });
        m.textContent = 'Password set. Redirecting to login…'; m.className = 'msg ok';
        setTimeout(() => { location.href = '/admin'; }, 1200);
      } catch (err) { m.textContent = err.message; m.className = 'msg error'; }
    });
  }

  /* ---- dashboard (tabbed) ---- */
  const TABS = [
    ['users', 'Users'],
    ['quizzes', 'Quizzes'],
    ['contests', 'Events'],
    ['polls', 'Polls'],
    ['blogs', 'Blogs'],
    ['events', 'Announcements'],
    ['activity', 'Activity'],
    ['news', 'News'],
    ['ads', 'Ads'],
    ['highway', 'Highway'],
    ['seo', 'Site SEO'],
    ['referrals', 'Referrals'],
    ['screenshots', 'Screenshots'],
    ['leaderboard', 'Leaderboard'],
    ['orgs', 'Organizations'],
    ['suggestions', 'Suggestions'],
  ];

  async function renderDashboard() {
    stopPolling();
    root.innerHTML = '';
    const wrap = el(`
      <div class="admin-wrap">
        <div class="admin-top">
          <h1 class="brand">get<span class="x">x</span>match <span style="font-size:14px;color:var(--muted)">admin</span></h1>
          <div class="admin-actions">
            <button class="ghost small" id="logout">Log out</button>
          </div>
        </div>
        <div class="admin-tabs" id="adminTabs">
          ${TABS.map(([id, label], i) => `<button data-tab="${id}"${i === 0 ? ' class="active"' : ''}>${esc(label)}</button>`).join('')}
        </div>
        <div id="tabContent"></div>
      </div>
    `);
    root.appendChild(wrap);

    wrap.querySelector('#logout').addEventListener('click', async () => {
      stopPolling();
      await api.post('/api/admin/logout', {});
      renderLogin(true);
    });

    wrap.querySelectorAll('#adminTabs button').forEach((b) => {
      b.addEventListener('click', () => {
        wrap.querySelectorAll('#adminTabs button').forEach((x) => x.classList.toggle('active', x === b));
        selectTab(b.dataset.tab);
      });
    });

    selectTab('users');
  }

  function selectTab(tab) {
    stopPolling();
    if (tab === 'users') return renderUsersTab();
    if (tab === 'quizzes') return renderQuizzesTab();
    if (tab === 'contests') return renderContestsTab();
    if (tab === 'polls') return renderPollsTab();
    if (tab === 'blogs') return renderBlogsTab();
    if (tab === 'events') return renderEventsTab();
    if (tab === 'activity') return renderActivityTab();
    if (tab === 'news') return renderNewsTab();
    if (tab === 'ads') return renderAdsTab();
    if (tab === 'highway') return renderHighwayTab();
    if (tab === 'seo') return renderSeoTab();
    if (tab === 'leaderboard') return renderLeaderboardTab();
    if (tab === 'orgs') return renderOrgsTab();
    if (tab === 'referrals') return renderReferralsTab();
    if (tab === 'screenshots') return renderScreenshotsTab();
    if (tab === 'suggestions') return renderSuggestionsTab();
  }

  /* ---- Suggestions tab: ideas and problem reports sent by members ---- */
  let sgData = null;
  let sgFilter = 'open';
  const SG_LABELS = { new: 'New', reviewing: 'Reviewing', planned: 'Planned', done: 'Done', declined: 'Declined' };

  async function renderSuggestionsTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card">
        <h2>Suggestions <span class="count" id="sgSummary"></span></h2>
        <p class="count">Ideas and problem reports sent by members from the 💡 Suggestions page, with who sent each one. Set a status or write a reply — the member sees both on their Suggestions page and gets a notice.</p>
        <div class="sg-filters" id="sgFilters"></div>
        <div id="sgList" class="count">Loading…</div>
        <div id="sgPager"></div>
      </div>`;
    try { sgData = await api.get('/api/admin/suggestions'); }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      document.getElementById('sgList').textContent = e.message;
      return;
    }
    paintSuggestions();
  }

  function paintSuggestions() {
    const list = document.getElementById('sgList');
    if (!list || !sgData) return;
    const all = sgData.suggestions;
    const counts = {};
    all.forEach((x) => { counts[x.status] = (counts[x.status] || 0) + 1; });
    document.getElementById('sgSummary').textContent = `(${all.length} total · ${counts.new || 0} new)`;
    const filters = document.getElementById('sgFilters');
    const opts = [['open', 'Open', all.filter((x) => x.status !== 'done' && x.status !== 'declined').length], ['all', 'All', all.length]]
      .concat(sgData.statuses.map((st) => [st, SG_LABELS[st] || st, counts[st] || 0]));
    filters.innerHTML = '';
    opts.forEach(([key, label, n]) => {
      const b = el(`<button type="button" class="${sgFilter === key ? 'primary' : 'ghost'} small">${esc(label)} (${n})</button>`);
      b.addEventListener('click', () => { sgFilter = key; pageState.suggestions = 0; paintSuggestions(); });
      filters.appendChild(b);
    });
    const items = all.filter((x) => sgFilter === 'all' || (sgFilter === 'open' ? x.status !== 'done' && x.status !== 'declined' : x.status === sgFilter));
    if (!items.length) { list.innerHTML = '<div class="count">No suggestions here.</div>'; document.getElementById('sgPager').innerHTML = ''; return; }
    const { slice, pager } = pageFor('suggestions', items, paintSuggestions);
    list.innerHTML = '';
    slice.forEach((x) => {
      const item = el(`
        <div class="admin-item sg-item sg-${esc(x.status)}">
          <div class="sg-who">
            <img class="avatar sm" alt="" />
            <div>
              <a class="sg-name" target="_blank" rel="noopener"></a>
              <div class="count"><span class="sg-handle"></span><span class="sg-email"></span> · ${esc(fmtDate(x.createdAt))}</div>
            </div>
            <span class="pill">${esc(x.category)}</span>
          </div>
          <p class="sg-body"></p>
          <div class="sg-controls">
            <label>Status <select class="sg-status-select">${sgData.statuses.map((st) => `<option value="${st}"${st === x.status ? ' selected' : ''}>${esc(SG_LABELS[st] || st)}</option>`).join('')}</select></label>
            <label class="sg-reply-label">Reply to the member <span class="count">(optional, they see it on their Suggestions page)</span>
              <textarea class="sg-reply" rows="2" maxlength="1000"></textarea></label>
            <div class="admin-item-actions">
              <button type="button" class="primary small sg-save">Save</button>
              <button type="button" class="danger small sg-del">Delete</button>
              <span class="count sg-saved"></span>
            </div>
          </div>
        </div>`);
      item.querySelector('img').src = x.user.avatar || '/favicon.svg';
      const name = item.querySelector('.sg-name');
      name.textContent = x.user.displayName;
      name.href = '/u/' + encodeURIComponent(x.user.username);
      name.title = 'Open their public profile';
      item.querySelector('.sg-handle').textContent = '@' + x.user.username;
      item.querySelector('.sg-email').textContent = x.user.email ? ' · ' + x.user.email : '';
      item.querySelector('.sg-body').textContent = x.body;
      const reply = item.querySelector('.sg-reply');
      reply.value = x.reply || '';
      const saved = item.querySelector('.sg-saved');
      item.querySelector('.sg-save').addEventListener('click', async (e) => {
        e.target.disabled = true;
        try {
          const r = await api.put('/api/admin/suggestions/' + x.id, { status: item.querySelector('.sg-status-select').value, reply: reply.value });
          Object.assign(x, { status: r.status, reply: r.reply, repliedAt: r.repliedAt });
          saved.textContent = 'Saved ✓';
          setTimeout(paintSuggestions, 700);
        } catch (err) { alert(err.message); }
        e.target.disabled = false;
      });
      item.querySelector('.sg-del').addEventListener('click', async () => {
        if (!confirm('Delete this suggestion?')) return;
        try {
          await api.del('/api/admin/suggestions/' + x.id);
          sgData.suggestions = sgData.suggestions.filter((y) => y.id !== x.id);
          paintSuggestions();
        } catch (err) { alert(err.message); }
      });
      list.appendChild(item);
    });
    const ph = document.getElementById('sgPager');
    ph.innerHTML = '';
    if (pager) ph.appendChild(pager);
  }

  function tabHost() { return document.getElementById('tabContent'); }

  /* ---- Users tab ---- */
  async function renderUsersTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card">
        <h2>Create user (no email)</h2>
        <form id="createForm" class="form-grid">
          <div><label>Username</label><input name="username" placeholder="3-20 letters/numbers/_" required /></div>
          <div><label>Display name (optional)</label><input name="displayName" placeholder="Shown to others" /></div>
          <div><label>Password</label><input name="password" type="password" placeholder="At least 8 characters" required /></div>
          <div><button class="primary" type="submit">Create user</button></div>
        </form>
        <div class="msg" id="createMsg"></div>
      </div>
      <div class="admin-card">
        <h2>Users <span class="count" id="userCount"></span></h2>
        <div class="table-scroll">
          <table class="users">
            <thead><tr><th>Status</th><th>User</th><th>Email</th><th>Profile</th><th>Joined</th><th></th><th></th></tr></thead>
            <tbody id="userRows"><tr><td colspan="7" class="count">Loading…</td></tr></tbody>
          </table>
        </div>
        <div id="userPager"></div>
      </div>
    `;
    const createForm = host.querySelector('#createForm');
    const createMsg = host.querySelector('#createMsg');
    createForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      createMsg.className = 'msg';
      const fd = new FormData(createForm);
      try {
        await api.post('/api/admin/users', {
          username: fd.get('username'), displayName: fd.get('displayName'), password: fd.get('password'),
        });
        createMsg.textContent = `User "${fd.get('username')}" created.`;
        createMsg.className = 'msg ok';
        createForm.reset();
        loadUsers();
      } catch (err) { createMsg.textContent = err.message; createMsg.className = 'msg error'; }
    });

    await loadUsers();
    pollTimer = setInterval(loadUsers, 5000);
  }

  let usersCache = [];

  async function loadUsers() {
    const rowsEl = document.getElementById('userRows');
    if (!rowsEl) return; // navigated away
    let data;
    try { data = await api.get('/api/admin/users'); }
    catch (err) {
      if (err.status === 401) { stopPolling(); return renderLogin(true); }
      rowsEl.innerHTML = `<tr><td colspan="7" class="count">${esc(err.message)}</td></tr>`;
      return;
    }
    usersCache = data.users || [];
    paintUsers();
  }

  function paintUsers() {
    const rowsEl = document.getElementById('userRows');
    if (!rowsEl) return;
    const users = usersCache;
    const online = users.filter((u) => u.online).length;
    const countEl = document.getElementById('userCount');
    if (countEl) countEl.textContent = `· ${users.length} total, ${online} online`;

    if (!users.length) { rowsEl.innerHTML = `<tr><td colspan="7" class="count">No users yet.</td></tr>`; return; }

    const { slice, pager } = pageFor('users', users, paintUsers);
    rowsEl.innerHTML = '';
    slice.forEach((u) => {
      const tr = el(`
        <tr>
          <td><span class="dot ${u.online ? 'online' : ''}"></span>${u.online ? 'Online' : 'Offline'}</td>
          <td><strong>${esc(u.displayName || u.username)}</strong><div class="pill">@${esc(u.username)}</div></td>
          <td>${u.email ? esc(u.email) : '<span class="pill">— no email —</span>'}</td>
          <td>${u.hasProfile ? 'Yes' : '<span class="pill">No</span>'}</td>
          <td class="pill">${esc(fmtDate(u.createdAt))}</td>
          <td><button class="ghost small" data-profile>${u.hasProfile ? 'Edit profile' : 'Create profile'}</button></td>
          <td><button class="danger small" data-del="${u.id}">Delete</button></td>
        </tr>
      `);
      tr.querySelector('[data-profile]').addEventListener('click', () => renderUserProfileForm(u));
      tr.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm(`Delete user @${u.username}? This removes their profile, photos and messages.`)) return;
        try { await api.del('/api/admin/users/' + u.id); loadUsers(); }
        catch (err) { alert(err.message); }
      });
      rowsEl.appendChild(tr);
    });
    const pagerHost = document.getElementById('userPager');
    if (pagerHost) { pagerHost.innerHTML = ''; if (pager) pagerHost.appendChild(pager); }
  }

  /* ---- Admin-side profile editor (create/edit a user's profile) ---- */
  async function renderUserProfileForm(user) {
    stopPolling();
    const host = tabHost();
    host.innerHTML = '<div class="admin-card"><div class="count">Loading profile…</div></div>';
    let existing = null;
    try { existing = (await api.get('/api/admin/users/' + user.id + '/profile')).profile; }
    catch (err) { if (err.status === 401) return renderLogin(true); }
    const e = existing || {};
    const selected = new Set(e.interests || []);

    host.innerHTML = `
      <div class="admin-card editor">
        <div class="admin-item-actions" style="margin:0 0 10px">
          <button class="ghost small" id="pfBack">‹ Back to users</button>
        </div>
        <h2>${e.displayName ? 'Edit' : 'Create'} profile for <span class="pill">@${esc(user.username)}</span></h2>
        <p class="count">This account has no email — you're filling in the same profile a member would. Fields marked <span class="req">*</span> are required.</p>

        <div class="avatar-picker">
          <img class="avatar lg" id="pfAvPreview" src="${e.avatar ? esc(e.avatar) : avatarPlaceholder()}" alt="avatar" />
          <div>
            <button class="ghost small" id="pfPickAvatar" type="button">Choose display picture</button>
            <div class="hint">JPG, PNG, WEBP or GIF</div>
          </div>
        </div>
        <input type="file" id="pfAvatar" accept="image/*" style="display:none" />

        <label>Display name <span class="req">*</span></label>
        <input id="pfDisplayName" maxlength="50" value="${esc(e.displayName || '')}" placeholder="Shown to others" />

        <div class="field-grid">
          <div><label>Gender <span class="req">*</span></label>${selectHtml('pfGender', OPT.gender, e.gender, 'Select gender')}</div>
          <div><label>Date of birth <span class="req">*</span></label><input type="date" id="pfDob" value="${esc(e.dateOfBirth || '')}" max="9999-12-31" /></div>
          <div><label>Country <span class="req">*</span></label>${selectHtml('pfCountry', COUNTRIES, e.country, 'Select country')}</div>
          <div><label>Minimum education <span class="req">*</span></label>${selectHtml('pfEducation', OPT.education, e.education, 'Select…')}</div>
          <div><label>Education stream <span class="req">*</span></label>${selectHtml('pfStream', OPT.educationStream, e.educationStream, 'Select…')}</div>
          <div><label>Working status <span class="req">*</span></label>${selectHtml('pfWork', OPT.workStatus, e.workStatus, 'Select…')}</div>
        </div>

        <label>About</label>
        <textarea id="pfAbout" maxlength="500" placeholder="A bit about this person">${esc(e.about || '')}</textarea>

        <label>Interests</label>
        <div class="chip-picker" id="pfInterests">
          ${OPT.interestGroups.flatMap((g) => g.items).map((i) =>
            `<label class="chip${selected.has(i) ? ' on' : ''}"><input type="checkbox" value="${esc(i)}"${selected.has(i) ? ' checked' : ''}/>${esc(i)}</label>`
          ).join('')}
        </div>

        <div class="msg" id="pfMsg"></div>
        <div class="admin-item-actions">
          <button class="primary" id="pfSave" type="button">${e.displayName ? 'Save profile' : 'Create profile'}</button>
          <button class="ghost" id="pfCancel" type="button">Cancel</button>
        </div>
      </div>
    `;

    host.querySelector('#pfBack').addEventListener('click', () => renderUsersTab());
    host.querySelector('#pfCancel').addEventListener('click', () => renderUsersTab());

    let avatarFile = null;
    const avInput = host.querySelector('#pfAvatar');
    host.querySelector('#pfPickAvatar').addEventListener('click', () => avInput.click());
    avInput.addEventListener('change', () => {
      avatarFile = avInput.files[0] || null;
      if (avatarFile) host.querySelector('#pfAvPreview').src = URL.createObjectURL(avatarFile);
    });
    host.querySelectorAll('#pfInterests .chip').forEach((chip) => {
      const cb = chip.querySelector('input');
      cb.addEventListener('change', () => chip.classList.toggle('on', cb.checked));
    });

    host.querySelector('#pfSave').addEventListener('click', async () => {
      const msg = host.querySelector('#pfMsg');
      msg.className = 'msg';
      const val = (id) => host.querySelector('#' + id).value;
      const interests = Array.from(host.querySelectorAll('#pfInterests input:checked')).map((c) => c.value);
      const fd = new FormData();
      fd.append('displayName', val('pfDisplayName'));
      fd.append('gender', val('pfGender'));
      fd.append('dateOfBirth', val('pfDob'));
      fd.append('country', val('pfCountry'));
      fd.append('education', val('pfEducation'));
      fd.append('educationStream', val('pfStream'));
      fd.append('workStatus', val('pfWork'));
      fd.append('about', val('pfAbout'));
      fd.append('interests', JSON.stringify(interests));
      if (avatarFile) fd.append('avatar', avatarFile);
      try {
        await api.putForm('/api/admin/users/' + user.id + '/profile', fd);
        renderUsersTab();
      } catch (err) { msg.textContent = err.message; msg.className = 'msg error'; }
    });
  }

  function avatarPlaceholder() {
    return "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Crect width='80' height='80' fill='%231f2430'/%3E%3Ctext x='50%25' y='54%25' font-size='34' text-anchor='middle' fill='%239aa2b1'%3E%F0%9F%91%A4%3C/text%3E%3C/svg%3E";
  }

  /* ==================================================================
     Quizzes tab
  ================================================================== */
  async function renderQuizzesTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-split">
        <div class="admin-main"><div class="admin-card" id="quizEditor"></div></div>
        <aside class="admin-side"><div class="admin-card"><h2>Existing quizzes</h2><div id="quizList" class="count">Loading…</div></div></aside>
      </div>`;
    renderQuizEditor(null);
    await loadQuizList();
  }

  // Standard quizzes mark one option of each question as correct (the radio is
  // hidden for compatibility quizzes, which have no right answers).
  let qbSeq = 0;
  function optionRowHtml(value, group, correct) {
    return `
      <div class="qb-option-row">
        <label class="qb-correct" title="Correct answer"><input type="radio" name="${group}"${correct ? ' checked' : ''} /> Correct</label>
        <input type="text" class="qb-opt" value="${esc(value || '')}" placeholder="Option text" />
        <button type="button" class="danger small qb-rm-opt">✕</button>
      </div>`;
  }

  function questionBlock(qIdx, q) {
    // New questions default to 10 points and 30 seconds; older questions saved
    // before these settings existed are worth 0 points and untimed.
    q = q || { prompt: '', options: ['', ''], points: 10, seconds: 30 };
    const block = el(`
      <div class="qb-question" data-q="${qIdx}">
        <label>Question ${qIdx + 1}</label>
        <input type="text" class="qb-prompt" value="${esc(q.prompt)}" placeholder="Question prompt" />
        <div class="qb-settings">
          <label class="qb-setting">Points
            <input type="number" class="qb-points" min="0" max="1000" step="1" value="${Number(q.points) || 0}" />
          </label>
          <label class="qb-setting">Time (seconds, 0 = no limit)
            <input type="number" class="qb-seconds" min="0" max="3600" step="1" value="${Number(q.seconds) || 0}" />
          </label>
        </div>
        <div class="qb-options"></div>
        <div class="admin-item-actions">
          <button type="button" class="ghost small qb-add-opt">+ Add option</button>
          <button type="button" class="danger small qb-rm-q">Remove question</button>
        </div>
      </div>
    `);
    const optsBox = block.querySelector('.qb-options');
    const group = 'qbCorrect' + (qbSeq += 1);
    const removeOpt = (row) => {
      if (optsBox.children.length <= 2) return alert('At least two options are required.');
      row.remove();
    };
    const addOptRow = (value, correct) => {
      const row = el(optionRowHtml(value, group, correct));
      row.querySelector('.qb-rm-opt').addEventListener('click', () => removeOpt(row));
      optsBox.appendChild(row);
    };
    (q.options && q.options.length ? q.options : ['', '']).forEach((opt, i) => addOptRow(opt, q.answer === i));
    block.querySelector('.qb-add-opt').addEventListener('click', () => addOptRow(''));
    block.querySelector('.qb-rm-q').addEventListener('click', () => block.remove());
    return block;
  }

  // A question-pool entry (standard quizzes): prompt, options and the correct
  // option. It takes the points and time of the question it replaces.
  function poolBlock(p) {
    p = p || { prompt: '', options: ['', ''], answer: null };
    const block = el(`
      <div class="qb-question qb-pool-q">
        <label class="qb-pool-label"></label>
        <input type="text" class="qb-prompt" value="${esc(p.prompt)}" placeholder="Pool question prompt" />
        <div class="qb-options"></div>
        <div class="admin-item-actions">
          <button type="button" class="ghost small qb-add-opt">+ Add option</button>
          <button type="button" class="danger small qb-rm-q">Remove from pool</button>
        </div>
      </div>
    `);
    const optsBox = block.querySelector('.qb-options');
    const group = 'qbCorrect' + (qbSeq += 1);
    const addOptRow = (value, correct) => {
      const row = el(optionRowHtml(value, group, correct));
      row.querySelector('.qb-rm-opt').addEventListener('click', () => {
        if (optsBox.children.length <= 2) return alert('At least two options are required.');
        row.remove();
      });
      optsBox.appendChild(row);
    };
    (p.options && p.options.length ? p.options : ['', '']).forEach((opt, i) => addOptRow(opt, p.answer === i));
    block.querySelector('.qb-add-opt').addEventListener('click', () => addOptRow(''));
    return block;
  }

  // Read question blocks back: empty option rows are dropped, so the correct
  // answer's index is counted among the filled-in ones.
  function readOptions(block) {
    const rows = Array.from(block.querySelectorAll('.qb-option-row'))
      .map((r) => ({ text: r.querySelector('.qb-opt').value.trim(), correct: r.querySelector('.qb-correct input').checked }))
      .filter((r) => r.text);
    const answer = rows.findIndex((r) => r.correct);
    return { options: rows.map((r) => r.text), answer: answer >= 0 ? answer : null };
  }

  const POOL_MIN_ACTIVE = 20; // mirrors src/quizPool.js

  // Mirrors QUIZ_CATEGORIES in src/quizCategories.js.
  const QUIZ_CATEGORIES = [
    { id: 'polymath', label: 'The Grand Polymath' },
    { id: 'think_tank', label: 'The Think Tank' },
    { id: 'wordsmith', label: 'The Wordsmith' },
    { id: 'knowledge_vault', label: 'The Knowledge Vault' },
    { id: 'others', label: 'Others (overall points only, no leaderboard of its own)' },
  ];
  const categoryName = (id) => (QUIZ_CATEGORIES.find((c) => c.id === id) || {}).label || null;

  function renderQuizEditor(quiz) {
    const host = document.getElementById('quizEditor');
    host.innerHTML = `
      <h2>${quiz ? 'Edit quiz' : 'Create quiz'}</h2>
      <label>Title</label><input id="quizTitle" value="${esc(quiz ? quiz.title : '')}" />
      <label>Description</label><input id="quizDesc" value="${esc(quiz ? quiz.description : '')}" />
      <label>Category <span class="req">*</span></label>
      <select id="quizCategory">
        <option value="">Choose a category…</option>
        ${QUIZ_CATEGORIES.map((c) => `<option value="${c.id}"${quiz && quiz.category === c.id ? ' selected' : ''}>${esc(c.label)}</option>`).join('')}
      </select>
      <p class="count">Every quiz belongs to one category. Points earned in it count toward the overall Kings &amp; Queens board and, except for Others, that category's own leaderboard.</p>
      <label>Quiz type</label>
      <select id="quizType">
        <option value="standard"${!quiz || quiz.type === 'standard' ? ' selected' : ''}>Standard Quiz — right answers score; challenge one member, winner takes the points</option>
        <option value="compatibility"${quiz && quiz.type === 'compatibility' ? ' selected' : ''}>Compatibility Quiz — share a link after attempting</option>
        <option value="open_compatibility"${quiz && quiz.type === 'open_compatibility' ? ' selected' : ''}>Open Compatibility Quiz — share a link anyone registered can answer</option>
      </select>
      <p class="count">Standard: mark the correct answer of every question. Only a correct answer given in time earns that question's points. After their first attempt, the member gets a challenge link (active for 24 hours); reattempts cost 30 points and give no link. One member who has never attempted the quiz can accept it and plays it in full screen with the same timers; whoever scores more points wins and takes the loser's points for that quiz (a tie moves no points). Members see a badge only on compatibility and open compatibility quizzes.</p>
      <p class="count">Open Compatibility: after attempting, the member shares a link (active for 24 hours) that any registered member can answer. The sharer sees their compatibility with every responder; each responder sees only their own compatibility with the sharer. The sharer earns 3 points and the responder 1 for each response (once per quiz for each pair).</p>
      <p class="count">Compatibility: after attempting, the member shares a link (active for 24 hours). When a signed-in member answers it, both see their compatibility results; the sharer earns 10 points and the responder 5 (once per quiz for each pair).</p>
      <label>Questions</label>
      <p class="count" id="quizQHint"></p>
      <div id="quizQuestions"></div>
      <div id="quizPoolSection">
        <label>Question pool</label>
        <p class="count">Extra questions with their correct answers. Once the pool has at least ${POOL_MIN_ACTIVE} questions it becomes active: every attempt then swaps at least 30% of the quiz’s questions (3 of 10), and up to all of them, for random pool questions. A pool question takes the points and time limit of the question it replaces, and never appears twice in one attempt. Pool questions can’t repeat each other or the quiz’s own questions.</p>
        <p class="count" id="quizPoolStatus"></p>
        <div id="quizPool" class="qb-graded"></div>
        <div class="admin-item-actions"><button type="button" class="ghost small" id="addPoolQuestion">+ Add pool question</button></div>
      </div>
      <label>Negative marking (points deducted per unanswered question)</label>
      <input id="quizNegative" type="number" min="0" max="1000" step="1" value="${quiz ? Number(quiz.negativeMarks) || 0 : 0}" />
      <p class="count">0 = no negative marking. Otherwise, each question a member leaves unanswered when its time runs out costs this many points.</p>
      ${seoFieldsHtml(quiz && quiz.seo)}
      <div class="admin-item-actions">
        <button type="button" class="ghost small" id="addQuestion">+ Add question</button>
        <button type="button" class="primary" id="saveQuiz">${quiz ? 'Save changes' : 'Create quiz'}</button>
        ${quiz ? '<button type="button" class="ghost" id="cancelEdit">Cancel</button>' : ''}
      </div>
      <div class="msg" id="quizMsg"></div>
    `;
    const qBox = host.querySelector('#quizQuestions');
    const questions = quiz && quiz.questions && quiz.questions.length ? quiz.questions : [null];
    questions.forEach((q, i) => qBox.appendChild(questionBlock(i, q)));
    const poolBox = host.querySelector('#quizPool');
    const poolStatus = host.querySelector('#quizPoolStatus');
    const syncPool = () => {
      const blocks = poolBox.querySelectorAll('.qb-pool-q');
      blocks.forEach((b, i) => { b.querySelector('.qb-pool-label').textContent = 'Pool question ' + (i + 1); });
      const n = blocks.length;
      poolStatus.innerHTML = n >= POOL_MIN_ACTIVE
        ? '<strong>Active</strong> — ' + n + ' questions in the pool.'
        : n + ' question' + (n === 1 ? '' : 's') + ' in the pool — <strong>not active yet</strong> (needs ' + POOL_MIN_ACTIVE + '; add ' + (POOL_MIN_ACTIVE - n) + ' more).';
    };
    const addPool = (p) => {
      const b = poolBlock(p);
      b.querySelector('.qb-rm-q').addEventListener('click', () => { b.remove(); syncPool(); });
      poolBox.appendChild(b);
    };
    ((quiz && quiz.pool) || []).forEach(addPool);
    syncPool();
    host.querySelector('#addPoolQuestion').addEventListener('click', () => { addPool(null); syncPool(); });
    const typeSel = host.querySelector('#quizType');
    const syncGraded = () => {
      const graded = typeSel.value === 'standard';
      qBox.classList.toggle('qb-graded', graded);
      host.querySelector('#quizPoolSection').hidden = !graded;
      host.querySelector('#quizQHint').textContent = graded
        ? 'Tick the correct option of every question. Set how many points each question is worth and how long members have to answer it: a correct answer given in time earns that question’s points toward the leaderboard; a wrong answer, or none before time runs out, earns none.'
        : 'There are no right or wrong answers. In a compatibility quiz, two people answer the same questions and get a score based on how many answers they pick in common. Set how many points each question is worth and how long members have to answer it: answering in time earns that question’s points toward the leaderboard, and a question left unanswered when time runs out earns none.';
    };
    typeSel.addEventListener('change', syncGraded);
    syncGraded();
    wireSeo(host, () => host.querySelector('#quizTitle').value);

    host.querySelector('#addQuestion').addEventListener('click', () => {
      qBox.appendChild(questionBlock(qBox.children.length, null));
    });
    if (host.querySelector('#cancelEdit')) host.querySelector('#cancelEdit').addEventListener('click', () => renderQuizEditor(null));

    host.querySelector('#saveQuiz').addEventListener('click', async () => {
      const msg = host.querySelector('#quizMsg');
      msg.className = 'msg';
      const title = host.querySelector('#quizTitle').value.trim();
      const description = host.querySelector('#quizDesc').value.trim();
      const questionsOut = [];
      qBox.querySelectorAll('.qb-question').forEach((block) => {
        const prompt = block.querySelector('.qb-prompt').value.trim();
        const { options, answer } = readOptions(block);
        const points = Number(block.querySelector('.qb-points').value || 0);
        const seconds = Number(block.querySelector('.qb-seconds').value || 0);
        questionsOut.push({ prompt, options, points, seconds, answer });
      });
      // Blank pool entries (no prompt, no options) are skipped.
      const poolOut = [];
      poolBox.querySelectorAll('.qb-pool-q').forEach((block) => {
        const prompt = block.querySelector('.qb-prompt').value.trim();
        const { options, answer } = readOptions(block);
        if (!prompt && !options.length) return;
        poolOut.push({ prompt, options, answer });
      });
      try {
        const negativeMarks = Number(host.querySelector('#quizNegative').value || 0);
        const type = host.querySelector('#quizType').value;
        const category = host.querySelector('#quizCategory').value;
        const payload = { title, description, type, category, questions: questionsOut, pool: type === 'standard' ? poolOut : [], negativeMarks, seo: collectSeo(host) };
        if (quiz) await api.put('/api/admin/quizzes/' + quiz.id, payload);
        else await api.post('/api/admin/quizzes', payload);
        msg.className = 'msg ok'; msg.textContent = 'Saved.';
        renderQuizEditor(null);
        loadQuizList();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  let quizzesCache = [];
  async function loadQuizList() {
    const box = document.getElementById('quizList');
    if (!box) return;
    try { quizzesCache = (await api.get('/api/admin/quizzes')).quizzes; }
    catch (e) { if (e.status === 401) return renderLogin(true); box.textContent = e.message; return; }
    paintQuizList();
  }

  function paintQuizList() {
    const box = document.getElementById('quizList');
    if (!box) return;
    const quizzes = quizzesCache;
    if (!quizzes.length) { box.innerHTML = '<div class="count">No quizzes yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('quizzes', quizzes, paintQuizList);
    slice.forEach((q) => {
      const item = el(`
        <div class="admin-item">
          <h3>${esc(q.title)}</h3>
          <div class="count">${q.category ? esc(categoryName(q.category)) : '<strong style="color:var(--danger,#c0392b)">⚠ No category — edit to classify</strong>'} · ${({ compatibility: 'Compatibility', open_compatibility: 'Open Compatibility' })[q.type] || 'Standard'} · ${q.questions.length} questions${q.type === 'standard' || !q.type ? ` · pool ${(q.pool || []).length}${(q.pool || []).length >= POOL_MIN_ACTIVE ? ' (active)' : ''}` : ''} · ${q.questions.reduce((n, x) => n + (Number(x.points) || 0), 0)} points · ${q.negativeMarks ? `−${q.negativeMarks} per unanswered` : 'no negative marking'} · ${q.attempts} attempts</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('[data-edit]').addEventListener('click', () => { renderQuizEditor(q); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this quiz and all its attempts?')) return;
        try { await api.del('/api/admin/quizzes/' + q.id); loadQuizList(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  /* ==================================================================
     Events tab: prize quizzes drawn from a question pool (src/contests.js)
  ================================================================== */
  const CT_PHASE = { draft: 'Draft', upcoming: 'Coming up', live: 'Live now', ended: 'Ended' };
  let contestsCache = [];

  async function renderContestsTab() {
    tabHost().innerHTML = `
      <div class="admin-split">
        <div class="admin-main"><div class="admin-card" id="ctMain"></div></div>
        <aside class="admin-side"><div class="admin-card"><h2>All events</h2><div id="ctList" class="count">Loading…</div></div></aside>
      </div>`;
    renderContestEditor(null);
    await loadContestList();
  }

  async function loadContestList() {
    try { contestsCache = (await api.get('/api/admin/contests')).events; }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      const box = document.getElementById('ctList');
      if (box) box.textContent = e.message;
      return;
    }
    paintContestList();
  }

  function paintContestList() {
    const box = document.getElementById('ctList');
    if (!box) return;
    if (!contestsCache.length) { box.innerHTML = '<div class="count">No events yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('contests', contestsCache, paintContestList);
    slice.forEach((c) => {
      const item = el(`
        <div class="admin-item">
          <h3>${esc(c.title)}</h3>
          <div class="count"><strong>${CT_PHASE[c.phase]}</strong>${c.phase === 'ended' ? (c.announced ? ' · results announced' : ' · <strong>results not announced</strong>') : ''}<br>
            ${esc(fmtDate(c.startsAt))} to ${esc(fmtDate(c.endsAt))}<br>
            ${c.entries} ${c.entries === 1 ? 'entry' : 'entries'} · pool of ${c.pool.length}${c.sponsor ? ` · sponsor: ${esc(c.sponsor.name)}` : ''}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-entries>Entries</button>
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>`);
      item.querySelector('[data-entries]').addEventListener('click', () => { renderContestEntries(c.id); window.scrollTo(0, 0); });
      item.querySelector('[data-edit]').addEventListener('click', () => { renderContestEditor(c); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm(`Delete “${c.title}”${c.entries ? `, its leaderboard and all ${c.entries} entries` : ''}? This can’t be undone.`)) return;
        try { await api.del('/api/admin/contests/' + c.id); renderContestEditor(null); loadContestList(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  // A timestamp as a datetime-local value in the admin's own time zone.
  function toLocalInput(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return new Date(ms - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }

  // Pasted questions, one per line: Question | option | *correct option | option
  function parsePastedQuestions(raw) {
    const out = [];
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    lines.forEach((line, i) => {
      const [prompt, ...opts] = line.split('|').map((x) => x.trim()).filter(Boolean);
      const marked = opts.filter((o) => o.startsWith('*'));
      if (!prompt || opts.length < 2) throw new Error(`Line ${i + 1} needs a question and at least two options, separated by |`);
      if (marked.length !== 1) throw new Error(`Line ${i + 1} needs exactly one correct option, marked with *`);
      out.push({ prompt, options: opts.map((o) => o.replace(/^\*\s*/, '')), answer: opts.indexOf(marked[0]) });
    });
    return out;
  }

  function renderContestEditor(c) {
    const host = document.getElementById('ctMain');
    const sp = (c && c.sponsor) || {};
    const locked = !!(c && c.entries); // scoring is fixed once someone has entered
    const num = (id, label, value, min, max) => `<label class="qb-setting">${label}
      <input type="number" id="${id}" min="${min}" max="${max}" step="1" value="${value}"${locked ? ' disabled' : ''} /></label>`;
    host.innerHTML = `
      <h2>${c ? 'Edit event' : 'Create event'}</h2>
      <p class="count">An event is a quiz with prizes. Each member gets one entry, with questions drawn at random from the pool, and the event has its own leaderboard. Event points don’t count toward Kings &amp; Queens.</p>
      ${locked ? '<p class="count"><strong>Members have already entered,</strong> so the start time and scoring are locked.</p>' : ''}
      <label for="ctTitle">Title</label><input id="ctTitle" maxlength="150" value="${esc(c ? c.title : '')}" />
      <label for="ctDesc">Description</label><textarea id="ctDesc" maxlength="1000">${esc(c ? c.description : '')}</textarea>
      <div class="qb-settings">
        <label class="qb-setting">Starts (your time)<input type="datetime-local" id="ctStart" value="${toLocalInput(c && c.startsAt)}"${locked ? ' disabled' : ''} /></label>
        <label class="qb-setting">Ends (your time)<input type="datetime-local" id="ctEnd" value="${toLocalInput(c && c.endsAt)}"${c && c.announced ? ' disabled' : ''} /></label>
      </div>

      <h3>Prizes</h3>
      <label for="ctHeadline">Prize headline</label><input id="ctHeadline" maxlength="120" value="${esc(c ? c.prizeHeadline : '')}" placeholder="₹10,000 in prizes" />
      <label for="ctPrizes">Prizes by rank, one per line</label>
      <textarea id="ctPrizes" rows="4" placeholder="₹5,000&#10;₹3,000&#10;₹2,000">${esc(c ? c.prizes.join('\n') : '')}</textarea>
      <p class="count">The first line goes to 1st place, the second to 2nd, and so on. You send prizes to the winners yourself.</p>

      <h3>Sponsor</h3>
      <label for="ctSpName">Sponsor name (leave empty for none)</label><input id="ctSpName" maxlength="120" value="${esc(sp.name || '')}" />
      <label for="ctSpAbout">About the sponsor</label><textarea id="ctSpAbout" maxlength="1000">${esc(sp.about || '')}</textarea>
      <label for="ctSpUrl">Sponsor website</label><input id="ctSpUrl" type="url" maxlength="500" value="${esc(sp.url || '')}" placeholder="https://" />
      <label for="ctLogo">Sponsor logo</label>
      ${sp.logo ? `<p><img src="${esc(sp.logo)}" alt="Current logo" style="max-width:120px;max-height:80px;background:#fff;border-radius:8px" /> <label class="qb-correct" style="display:inline-flex"><input type="checkbox" id="ctLogoRm" /> Remove logo</label></p>` : ''}
      <input id="ctLogo" type="file" accept="image/jpeg,image/png,image/webp,image/gif" />

      <h3>Questions</h3>
      <div class="qb-settings">
        ${num('ctCount', 'Questions per member', c ? c.questionCount : 10, 1, 100)}
        ${num('ctPoints', 'Points per question', c ? c.pointsEach : 10, 1, 1000)}
        ${num('ctSeconds', 'Seconds per question', c ? c.secondsEach : 30, 5, 3600)}
        ${num('ctNeg', 'Points off per unanswered question', c ? c.negativeMarks : 0, 0, 1000)}
      </div>
      <p class="count" id="ctPoolStatus"></p>
      <details class="qb-question"><summary>Paste many questions at once</summary>
        <label for="ctPaste">One question per line. Separate the options with | and put * before the correct one.</label>
        <textarea id="ctPaste" rows="5" placeholder="What is the capital of Japan? | Seoul | *Tokyo | Beijing | Osaka"></textarea>
        <div class="admin-item-actions"><button type="button" class="ghost small" id="ctPasteAdd">Add to pool</button></div>
        <div class="msg" id="ctPasteMsg"></div>
      </details>
      <div id="ctPool" class="qb-graded"></div>
      <div class="admin-item-actions"><button type="button" class="ghost small" id="ctAddQ">+ Add question</button></div>

      <label for="ctRules">Extra rules (optional)</label>
      <textarea id="ctRules" maxlength="4000" placeholder="Who can enter, how prizes are sent, by when…">${esc(c ? c.rules : '')}</textarea>
      <div class="admin-item-actions">
        ${locked ? '' : '<button type="button" class="ghost" id="ctDraft">Save as draft</button>'}
        <button type="button" class="primary" id="ctPublish">${c && c.status === 'published' ? 'Save changes' : 'Publish event'}</button>
        ${c ? '<button type="button" class="ghost" id="ctCancel">Cancel</button>' : ''}
      </div>
      <div class="msg" id="ctMsg"></div>`;
    const $ = (id) => host.querySelector('#' + id);
    const poolBox = $('ctPool');
    const sync = () => {
      const blocks = poolBox.querySelectorAll('.qb-pool-q');
      blocks.forEach((b, i) => { b.querySelector('.qb-pool-label').textContent = 'Question ' + (i + 1); });
      const need = Number($('ctCount').value) || 0;
      $('ctPoolStatus').textContent = `${blocks.length} in the pool, ${need} drawn for each member. ` + (blocks.length < need
        ? `Add ${need - blocks.length} more to publish.`
        : blocks.length < need * 3 ? `A pool of ${need * 3} or more makes it harder for members to share answers.` : '');
    };
    const add = (q) => {
      const b = poolBlock(q);
      b.querySelector('.qb-rm-q').addEventListener('click', () => { b.remove(); sync(); });
      poolBox.appendChild(b);
    };
    (c && c.pool.length ? c.pool : [null]).forEach(add);
    sync();
    $('ctCount').addEventListener('input', sync);
    $('ctAddQ').addEventListener('click', () => { add(null); sync(); });
    $('ctPasteAdd').addEventListener('click', () => {
      const msg = $('ctPasteMsg');
      try {
        const qs = parsePastedQuestions($('ctPaste').value);
        if (!qs.length) throw new Error('Paste at least one question first.');
        // Drop untouched blank questions so they don't block publishing.
        poolBox.querySelectorAll('.qb-pool-q').forEach((b) => { if (!b.querySelector('.qb-prompt').value.trim() && !readOptions(b).options.length) b.remove(); });
        qs.forEach(add);
        sync();
        $('ctPaste').value = '';
        msg.className = 'msg ok'; msg.textContent = `Added ${qs.length} question${qs.length === 1 ? '' : 's'}.`;
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
    if ($('ctCancel')) $('ctCancel').addEventListener('click', () => renderContestEditor(null));

    const save = async (status) => {
      const msg = $('ctMsg');
      msg.className = 'msg'; msg.textContent = '';
      const pool = [];
      poolBox.querySelectorAll('.qb-pool-q').forEach((b) => {
        const prompt = b.querySelector('.qb-prompt').value.trim();
        const { options, answer } = readOptions(b);
        if (prompt || options.length) pool.push({ prompt, options, answer });
      });
      // Locked times go back exactly as they were (the inputs drop seconds).
      const at = (id, was) => ($(id).value === toLocalInput(was) ? was : new Date($(id).value).getTime());
      const data = {
        status, pool,
        title: $('ctTitle').value, description: $('ctDesc').value, rules: $('ctRules').value,
        startsAt: at('ctStart', c && c.startsAt), endsAt: at('ctEnd', c && c.endsAt),
        prizeHeadline: $('ctHeadline').value, prizes: $('ctPrizes').value.split('\n'),
        sponsorName: $('ctSpName').value, sponsorAbout: $('ctSpAbout').value, sponsorUrl: $('ctSpUrl').value,
        questionCount: $('ctCount').value, pointsEach: $('ctPoints').value, secondsEach: $('ctSeconds').value, negativeMarks: $('ctNeg').value,
        removeLogo: !!($('ctLogoRm') && $('ctLogoRm').checked),
      };
      const fd = new FormData();
      fd.append('data', JSON.stringify(data));
      if ($('ctLogo').files[0]) fd.append('logo', $('ctLogo').files[0]);
      const buttons = host.querySelectorAll('#ctDraft, #ctPublish');
      buttons.forEach((b) => { b.disabled = true; });
      try {
        if (c) await api.putForm('/api/admin/contests/' + c.id, fd);
        else await api.postForm('/api/admin/contests', fd);
        renderContestEditor(null);
        const done = host.querySelector('#ctMsg');
        done.className = 'msg ok'; done.textContent = status === 'draft' ? 'Draft saved.' : 'Event saved and visible to members.';
        loadContestList();
      } catch (e) {
        buttons.forEach((b) => { b.disabled = false; });
        msg.className = 'msg error'; msg.textContent = e.message;
      }
    };
    if ($('ctDraft')) $('ctDraft').addEventListener('click', () => save('draft'));
    $('ctPublish').addEventListener('click', () => save('published'));
  }

  // One event's entries: its leaderboard plus everyone unranked, with contact
  // details for sending prizes and the signs worth checking first.
  async function renderContestEntries(id) {
    const host = document.getElementById('ctMain');
    host.innerHTML = '<div class="count">Loading…</div>';
    let event; let entries;
    try { ({ event, entries } = await api.get(`/api/admin/contests/${id}/entries`)); }
    catch (e) { if (e.status === 401) return renderLogin(true); host.textContent = e.message; return; }
    const s = event.stats;
    host.innerHTML = `
      <h2>${esc(event.title)}</h2>
      <p class="count"><strong>${CT_PHASE[event.phase]}</strong> · ${s.entries} ${s.entries === 1 ? 'entry' : 'entries'}: ${s.ranked} ranked, ${s.playing} still playing, ${s.stopped} stopped, ${s.disqualified} disqualified${event.status === 'published' ? ` · <a href="/events/${event.id}" target="_blank" rel="noopener">View event page</a>` : ''}</p>
      <p class="count">${event.announced ? `Results announced ${esc(fmtDate(event.announcedAt))}.`
    : event.phase === 'ended' ? 'Check the winners, disqualify anyone who broke the rules, then announce. Announcing notifies the winners, posts the results on Recent Activity and can’t be undone.'
      : 'You can announce the results once the event has ended.'}</p>
      ${event.phase === 'ended' && !event.announced ? '<div class="admin-item-actions"><button type="button" class="primary" id="ctAnnounce">Announce results</button></div>' : ''}
      <div class="msg" id="ctMsg"></div>
      <div id="ctEntries"></div>`;
    const msg = host.querySelector('#ctMsg');
    const fail = (e) => { msg.className = 'msg error'; msg.textContent = e.message; };
    if (host.querySelector('#ctAnnounce')) host.querySelector('#ctAnnounce').addEventListener('click', async () => {
      const winners = entries.filter((x) => x.prize).map((x) => `#${x.rank} ${x.displayName}: ${x.prize}`).join('\n') || 'No one won a prize.';
      if (!confirm(`Announce these results?\n\n${winners}`)) return;
      try { await api.post(`/api/admin/contests/${id}/announce`, {}); await renderContestEntries(id); loadContestList(); } catch (e) { fail(e); }
    });

    const paint = () => {
      const box = host.querySelector('#ctEntries');
      if (!entries.length) { box.innerHTML = '<div class="count">No one has entered yet.</div>'; return; }
      const { slice, pager } = pageFor('contestEntries' + id, entries, paint);
      box.innerHTML = `<div class="table-scroll"><table class="users"><thead><tr><th>Rank</th><th>Member</th><th>Score</th><th>Time</th><th>Prize</th><th>Checks</th><th></th></tr></thead><tbody></tbody></table></div>`;
      const tbody = box.querySelector('tbody');
      slice.forEach((x) => {
        const state = x.disqualified ? 'Disqualified' : x.status === 'stopped' ? 'Stopped' : x.status === 'active' ? 'Playing' : '#' + x.rank;
        const checks = [
          x.stopReason,
          x.strikes && x.status !== 'stopped' ? `Left full screen ${x.strikes}×` : '',
          x.phoneStrikes && x.status !== 'stopped' ? `Phone seen ${x.phoneStrikes}×` : '',
          x.linkedTo.length ? `Same device as @${x.linkedTo.join(', @')}` : '',
        ].filter(Boolean);
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td><strong>${state}</strong></td>
          <td><strong>${esc(x.displayName)}</strong><div class="count">@${esc(x.username)}<br>${esc(x.email)}<br>${esc([x.country, x.dob && 'born ' + x.dob].filter(Boolean).join(' · '))}</div></td>
          <td>${x.points}<div class="count">${x.correct} of ${event.questionCount} correct</div></td>
          <td>${x.durationMs == null ? '' : (x.durationMs / 1000).toFixed(1) + ' s'}</td>
          <td>${esc(x.prize || '')}</td>
          <td>${checks.length ? checks.map(esc).join('<br>') : 'None'}</td>
          <td>${event.announced || x.status !== 'completed' ? '' : `<button class="${x.disqualified ? 'ghost' : 'danger'} small">${x.disqualified ? 'Reinstate' : 'Disqualify'}</button>`}</td>`;
        const btn = tr.querySelector('button');
        if (btn) btn.addEventListener('click', async () => {
          if (!x.disqualified && !confirm(`Disqualify ${x.displayName}? They leave the leaderboard and everyone below moves up. You can reinstate them until the results are announced.`)) return;
          try { await api.put(`/api/admin/contests/${id}/entries/${x.id}`, { disqualified: !x.disqualified }); renderContestEntries(id); } catch (e) { fail(e); }
        });
        tbody.appendChild(tr);
      });
      if (pager) box.appendChild(pager);
    };
    paint();
  }

  /* ==================================================================
     Polls tab
  ================================================================== */
  async function renderPollsTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-split">
        <div class="admin-main"><div class="admin-card" id="pollEditor"></div></div>
        <aside class="admin-side"><div class="admin-card"><h2>Existing polls</h2><div id="pollList" class="count">Loading…</div></div></aside>
      </div>`;
    renderPollEditor(null);
    await loadPollList();
  }

  function renderPollEditor(poll) {
    const host = document.getElementById('pollEditor');
    const opts = poll && poll.options.length ? poll.options : ['', ''];
    host.innerHTML = `
      <h2>${poll ? 'Edit poll' : 'Create poll'}</h2>
      <label>Question</label><input id="pollQ" value="${esc(poll ? poll.question : '')}" />
      <label>Options</label>
      <div id="pollOpts"></div>
      ${seoFieldsHtml(poll && poll.seo)}
      <div class="admin-item-actions">
        <button type="button" class="ghost small" id="addOpt">+ Add option</button>
        ${poll ? `<label style="display:flex;align-items:center;gap:6px;margin:0"><input type="checkbox" id="pollClosed" style="width:auto"${poll.closed ? ' checked' : ''}/> Closed</label>` : ''}
        <button type="button" class="primary" id="savePoll">${poll ? 'Save changes' : 'Create poll'}</button>
        ${poll ? '<button type="button" class="ghost" id="cancelPoll">Cancel</button>' : ''}
      </div>
      <div class="msg" id="pollMsg"></div>
    `;
    const optsBox = host.querySelector('#pollOpts');
    const addOptRow = (v) => {
      const row = el(`<div class="qb-option-row"><input type="text" class="poll-opt-in" value="${esc(v || '')}" placeholder="Option text" /><button type="button" class="danger small">✕</button></div>`);
      row.querySelector('button').addEventListener('click', () => { if (optsBox.children.length <= 2) return alert('At least two options are required.'); row.remove(); });
      optsBox.appendChild(row);
    };
    opts.forEach(addOptRow);
    host.querySelector('#addOpt').addEventListener('click', () => addOptRow(''));
    wireSeo(host, () => host.querySelector('#pollQ').value);
    if (host.querySelector('#cancelPoll')) host.querySelector('#cancelPoll').addEventListener('click', () => renderPollEditor(null));

    host.querySelector('#savePoll').addEventListener('click', async () => {
      const msg = host.querySelector('#pollMsg');
      msg.className = 'msg';
      const question = host.querySelector('#pollQ').value.trim();
      const options = Array.from(host.querySelectorAll('.poll-opt-in')).map((i) => i.value.trim()).filter(Boolean);
      const closedEl = host.querySelector('#pollClosed');
      try {
        const payload = { question, options, seo: collectSeo(host) };
        if (poll) { payload.closed = !!(closedEl && closedEl.checked); await api.put('/api/admin/polls/' + poll.id, payload); }
        else await api.post('/api/admin/polls', payload);
        msg.className = 'msg ok'; msg.textContent = 'Saved.';
        renderPollEditor(null);
        loadPollList();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  let pollsCache = [];
  async function loadPollList() {
    const box = document.getElementById('pollList');
    if (!box) return;
    try { pollsCache = (await api.get('/api/admin/polls')).polls; }
    catch (e) { if (e.status === 401) return renderLogin(true); box.textContent = e.message; return; }
    paintPollList();
  }

  function paintPollList() {
    const box = document.getElementById('pollList');
    if (!box) return;
    const polls = pollsCache;
    if (!polls.length) { box.innerHTML = '<div class="count">No polls yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('polls', polls, paintPollList);
    slice.forEach((p) => {
      const item = el(`
        <div class="admin-item">
          <h3>${esc(p.question)}</h3>
          <div class="count">${p.options.length} options · ${p.votes} votes${p.closed ? ' · CLOSED' : ''}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('[data-edit]').addEventListener('click', () => { renderPollEditor(p); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this poll and all its votes?')) return;
        try { await api.del('/api/admin/polls/' + p.id); loadPollList(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  /* ==================================================================
     Blogs tab
  ================================================================== */
  async function renderBlogsTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-split">
        <div class="admin-main"><div class="admin-card" id="blogEditor"></div></div>
        <aside class="admin-side"><div class="admin-card"><h2>Existing posts</h2><div id="blogList" class="count">Loading…</div></div></aside>
      </div>`;
    renderBlogEditor(null);
    await loadBlogList();
  }

  function renderBlogEditor(blog) {
    const host = document.getElementById('blogEditor');
    host.innerHTML = `
      <h2>${blog ? 'Edit blog post' : 'Create blog post'}</h2>
      <label>Title</label><input id="blogTitle" value="${esc(blog ? blog.title : '')}" />
      <label>Author</label><input id="blogAuthor" value="${esc(blog ? blog.author : 'getxmatch')}" />
      <label>Excerpt (optional)</label><input id="blogExcerpt" value="${esc(blog ? blog.excerpt : '')}" />
      <label>Body</label><textarea id="blogBody" style="min-height:160px">${esc(blog ? blog.body : '')}</textarea>
      <label>Cover image (optional)</label><input type="file" id="blogCover" accept="image/*" />
      ${seoFieldsHtml(blog && blog.seo)}
      <div class="admin-item-actions">
        <button type="button" class="primary" id="saveBlog">${blog ? 'Save changes' : 'Publish'}</button>
        ${blog ? '<button type="button" class="ghost" id="cancelBlog">Cancel</button>' : ''}
      </div>
      <div class="msg" id="blogMsg"></div>
    `;
    if (host.querySelector('#cancelBlog')) host.querySelector('#cancelBlog').addEventListener('click', () => renderBlogEditor(null));
    wireSeo(host, () => host.querySelector('#blogTitle').value);
    host.querySelector('#saveBlog').addEventListener('click', async () => {
      const msg = host.querySelector('#blogMsg');
      msg.className = 'msg';
      const fd = new FormData();
      fd.append('title', host.querySelector('#blogTitle').value.trim());
      fd.append('author', host.querySelector('#blogAuthor').value.trim());
      fd.append('excerpt', host.querySelector('#blogExcerpt').value.trim());
      fd.append('body', host.querySelector('#blogBody').value.trim());
      fd.append('seo', JSON.stringify(collectSeo(host)));
      const coverEl = host.querySelector('#blogCover');
      if (coverEl.files[0]) fd.append('cover', coverEl.files[0]);
      try {
        if (blog) await api.putForm('/api/admin/blogs/' + blog.id, fd);
        else await api.postForm('/api/admin/blogs', fd);
        msg.className = 'msg ok'; msg.textContent = 'Saved.';
        renderBlogEditor(null);
        loadBlogList();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  let blogsCache = [];
  async function loadBlogList() {
    const box = document.getElementById('blogList');
    if (!box) return;
    try { blogsCache = (await api.get('/api/admin/blogs')).blogs; }
    catch (e) { if (e.status === 401) return renderLogin(true); box.textContent = e.message; return; }
    paintBlogList();
  }

  function paintBlogList() {
    const box = document.getElementById('blogList');
    if (!box) return;
    const blogs = blogsCache;
    if (!blogs.length) { box.innerHTML = '<div class="count">No blog posts yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('blogs', blogs, paintBlogList);
    slice.forEach((b) => {
      const item = el(`
        <div class="admin-item">
          <h3>${esc(b.title)}</h3>
          <div class="count">By ${esc(b.author)} · ${esc(fmtDate(b.createdAt))}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('[data-edit]').addEventListener('click', () => { renderBlogEditor(b); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this blog post?')) return;
        try { await api.del('/api/admin/blogs/' + b.id); loadBlogList(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  /* ==================================================================
     Ads tab — create/manage advertisements + click analytics.
  ================================================================== */
  let adsCache = [], adPlacements = [], adStats = null;

  async function renderAdsTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-split">
        <div class="admin-main">
          <div class="admin-card" id="adEditor"></div>
          <div class="admin-card" id="adStats"><h2>Ad clicks by location</h2><div class="count">Loading…</div></div>
        </div>
        <aside class="admin-side"><div class="admin-card"><h2>Existing ads</h2><div id="adList" class="count">Loading…</div></div></aside>
      </div>`;
    await loadAdsData();
    renderAdEditor(null);
    paintAdList();
    paintAdStats();
  }

  async function loadAdsData() {
    try {
      const r = await api.get('/api/admin/ads');
      adsCache = r.ads; adPlacements = r.placements; adStats = r.stats;
    } catch (e) { if (e.status === 401) return renderLogin(true); }
  }

  function placementLabel(key) {
    const p = adPlacements.find((x) => x.key === key);
    return p ? p.label : key;
  }

  function renderAdEditor(ad) {
    const host = document.getElementById('adEditor');
    if (!host) return;
    const placementOpts = adPlacements.map((p) =>
      `<option value="${esc(p.key)}"${ad && ad.placement === p.key ? ' selected' : ''}>${esc(p.label)}</option>`).join('');
    const type = ad ? ad.type : 'image';
    host.innerHTML = `
      <h2>${ad ? 'Edit ad' : 'Create ad'}</h2>
      <label>Name (internal reference)</label><input id="adName" value="${esc(ad ? ad.name : '')}" />
      <label>Placement</label><select id="adPlacement">${placementOpts}</select>
      <label>Type</label>
      <select id="adType">
        <option value="image"${type === 'image' ? ' selected' : ''}>Image banner (click-tracked)</option>
        <option value="script"${type === 'script' ? ' selected' : ''}>Script / HTML (ad network)</option>
      </select>
      <div id="adImageFields">
        <label>Image ${ad && ad.image ? '(leave empty to keep current)' : ''}</label>
        <input type="file" id="adImage" accept="image/*" />
        ${ad && ad.image ? `<div class="count"><img src="${esc(ad.image)}" alt="" style="max-height:64px;border-radius:8px;margin-top:6px" /></div>` : ''}
        <label>Click-through URL</label><input id="adLink" placeholder="https://advertiser.example.com" value="${esc(ad ? ad.link : '')}" />
      </div>
      <div id="adScriptFields" class="hidden">
        <label>Ad code (HTML / &lt;script&gt;)</label>
        <textarea id="adScript" style="min-height:150px;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:13px">${esc(ad ? ad.script : '')}</textarea>
        <p class="hint">Paste the snippet from your ad network. It runs isolated in a sandboxed frame — its clicks are counted by the network, not here.</p>
      </div>
      <div class="form-grid" style="margin-top:10px">
        <div><label>Width px (optional)</label><input id="adWidth" type="number" min="1" value="${ad && ad.width ? ad.width : ''}" /></div>
        <div><label>Height px (optional)</label><input id="adHeight" type="number" min="1" value="${ad && ad.height ? ad.height : ''}" /></div>
      </div>
      <label class="seo-check" style="margin-top:12px"><input type="checkbox" id="adActive" ${!ad || ad.active ? 'checked' : ''} /> Active (show this ad)</label>
      <div class="admin-item-actions">
        <button type="button" class="primary" id="saveAd">${ad ? 'Save changes' : 'Create ad'}</button>
        ${ad ? '<button type="button" class="ghost" id="cancelAd">Cancel</button>' : ''}
      </div>
      <div class="msg" id="adMsg"></div>
    `;
    const typeSel = host.querySelector('#adType');
    const toggle = () => {
      const isScript = typeSel.value === 'script';
      host.querySelector('#adImageFields').classList.toggle('hidden', isScript);
      host.querySelector('#adScriptFields').classList.toggle('hidden', !isScript);
    };
    typeSel.addEventListener('change', toggle); toggle();
    const cancel = host.querySelector('#cancelAd');
    if (cancel) cancel.addEventListener('click', () => renderAdEditor(null));
    host.querySelector('#saveAd').addEventListener('click', async () => {
      const msg = host.querySelector('#adMsg'); msg.className = 'msg';
      const fd = new FormData();
      fd.append('name', host.querySelector('#adName').value.trim());
      fd.append('placement', host.querySelector('#adPlacement').value);
      fd.append('type', typeSel.value);
      fd.append('link', host.querySelector('#adLink').value.trim());
      fd.append('script', host.querySelector('#adScript').value);
      fd.append('width', host.querySelector('#adWidth').value);
      fd.append('height', host.querySelector('#adHeight').value);
      fd.append('active', host.querySelector('#adActive').checked ? 'true' : 'false');
      const imgEl = host.querySelector('#adImage');
      if (imgEl.files[0]) fd.append('image', imgEl.files[0]);
      try {
        if (ad) await api.putForm('/api/admin/ads/' + ad.id, fd);
        else await api.postForm('/api/admin/ads', fd);
        msg.className = 'msg ok'; msg.textContent = 'Saved.';
        renderAdEditor(null);
        await loadAdsData(); paintAdList(); paintAdStats();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  function paintAdList() {
    const box = document.getElementById('adList');
    if (!box) return;
    if (!adsCache.length) { box.innerHTML = '<div class="count">No ads yet.</div>'; return; }
    box.innerHTML = '';
    adsCache.forEach((a) => {
      const clicks = (adStats && adStats.byAd[a.id] && adStats.byAd[a.id].all) || 0;
      const item = el(`
        <div class="admin-item">
          <h3>${esc(a.name)} ${a.active ? '' : '<span class="pill">paused</span>'}</h3>
          <div class="count">${esc(placementLabel(a.placement))}</div>
          <div class="count">${esc(a.type === 'script' ? 'Script/HTML' : 'Image')} · ${clicks} click${clicks === 1 ? '' : 's'}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('[data-edit]').addEventListener('click', () => { renderAdEditor(a); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this ad? Its click history is also removed.')) return;
        try { await api.del('/api/admin/ads/' + a.id); await loadAdsData(); paintAdList(); paintAdStats(); }
        catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
  }

  function paintAdStats() {
    const box = document.getElementById('adStats');
    if (!box) return;
    const s = adStats || { byPlacement: {}, byAd: {}, total: 0 };
    const wl = [['today', 'Today'], ['week', '7 days'], ['month', '30 days'], ['all', 'All time']];
    const rows = adPlacements.map((p) => {
      const d = s.byPlacement[p.key] || {};
      return `<tr><td>${esc(p.label)}</td>${wl.map(([k]) => `<td>${d[k] || 0}</td>`).join('')}</tr>`;
    }).join('');
    box.innerHTML = `
      <h2>Ad clicks by location</h2>
      <div class="table-scroll">
        <table class="users">
          <thead><tr><th>Placement</th>${wl.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="count" style="margin-top:12px">Total clicks — all locations, all time: <strong>${s.total || 0}</strong></p>
      <p class="hint">Clicks are tracked for image ads via a redirect. Script / ad-network ads report their own clicks in the network's dashboard.</p>
    `;
  }

  /* ==================================================================
     Site SEO tab — control the site-wide on-page SEO: what Google,
     Facebook, Instagram, Reddit, WhatsApp and Twitter/X show when a
     getxmatch.com link is shared. All these platforms read three standard
     tag families — page title + description (Google), Open Graph (Facebook,
     Instagram, Reddit, WhatsApp, LinkedIn) and Twitter Cards (Twitter/X) —
     so this one form drives every share preview, with a live preview panel.
  ================================================================== */
  let seoOgFile = null;        // pending OG image upload (File), or null
  let seoOgFilePreview = null; // object URL for the pending upload

  async function renderSeoTab() {
    const host = tabHost();
    host.innerHTML = '<div class="admin-card"><div class="count">Loading…</div></div>';
    seoOgFile = null; seoOgFilePreview = null;
    let data;
    try { data = await api.get('/api/admin/site-seo'); }
    catch (e) { if (e.status === 401) return renderLogin(true); host.innerHTML = `<div class="admin-card"><div class="msg error" style="display:block">${esc(e.message)}</div></div>`; return; }

    const s = data.seo || {};
    const defaults = data.defaults || {};
    const publicUrl = (data.publicUrl || '').replace(/\/+$/, '');
    const v = (k) => esc(s[k] || '');
    const twCard = s.twitterCard || 'summary_large_image';
    const socialText = Array.isArray(s.socialLinks) ? s.socialLinks.join('\n') : '';

    host.innerHTML = `
      <div class="admin-split">
        <div class="admin-main">
          <div class="admin-card">
            <h2>Site-wide on-page SEO</h2>
            <p class="count">Control what appears when a <b>getxmatch.com</b> link is shared. Google, Facebook, Instagram, Reddit, WhatsApp and LinkedIn read the same <b>Open Graph</b> tags; Twitter/X reads its own <b>card</b>. Fill these once and every share preview updates. Blank fields fall back to the brand defaults shown as placeholders.</p>

            <h4 class="seo-h">Search result — Google</h4>
            <label>Site name</label>
            <input id="ss_siteName" maxlength="60" value="${v('siteName')}" placeholder="${esc(defaults.siteName || 'getxmatch')}" />
            <label>Meta title <span class="seo-count" data-for="ss_metaTitle"></span></label>
            <input id="ss_metaTitle" maxlength="70" value="${v('metaTitle')}" placeholder="${esc(defaults.metaTitle || '')}" />
            <label>Meta description <span class="seo-count" data-for="ss_metaDescription"></span></label>
            <textarea id="ss_metaDescription" maxlength="320" placeholder="${esc(defaults.metaDescription || '')}">${v('metaDescription')}</textarea>
            <label>Meta keywords (comma-separated)</label>
            <input id="ss_metaKeywords" maxlength="300" value="${v('metaKeywords')}" placeholder="compatibility quiz, social chat" />

            <h4 class="seo-h">Social card — Facebook · Instagram · Reddit · WhatsApp · LinkedIn</h4>
            <p class="hint" style="margin-top:0">These Open Graph tags drive the rich preview on every one of these platforms.</p>
            <label>OG title</label>
            <input id="ss_ogTitle" maxlength="100" value="${v('ogTitle')}" placeholder="Defaults to the meta title" />
            <label>OG description</label>
            <textarea id="ss_ogDescription" maxlength="320" placeholder="Defaults to the meta description">${v('ogDescription')}</textarea>
            <div class="seo-grid">
              <div>
                <label>Share image URL</label>
                <input id="ss_ogImage" maxlength="500" value="${v('ogImage')}" placeholder="${esc(defaults.ogImage || 'https://…/share.jpg')}" />
              </div>
              <div>
                <label>OG type</label>
                <input id="ss_ogType" maxlength="40" value="${v('ogType')}" placeholder="${esc(defaults.ogType || 'website')}" />
              </div>
            </div>
            <label>…or upload a share image <span class="count">(1200×630 recommended — JPG or PNG; SVG isn't supported by most platforms)</span></label>
            <input type="file" id="ss_ogImageFile" accept="image/png,image/jpeg,image/webp,image/gif" />

            <h4 class="seo-h">Card — Twitter / X</h4>
            <div class="seo-grid">
              <div>
                <label>Card type</label>
                <select id="ss_twitterCard">
                  <option value="summary_large_image"${twCard === 'summary_large_image' ? ' selected' : ''}>summary_large_image (big image)</option>
                  <option value="summary"${twCard === 'summary' ? ' selected' : ''}>summary (small image)</option>
                </select>
              </div>
              <div>
                <label>Twitter image URL</label>
                <input id="ss_twitterImage" maxlength="500" value="${v('twitterImage')}" placeholder="Defaults to the share image" />
              </div>
            </div>
            <div class="seo-grid">
              <div>
                <label>Site @handle</label>
                <input id="ss_twitterSite" maxlength="40" value="${v('twitterSite')}" placeholder="@getxmatch" />
              </div>
              <div>
                <label>Creator @handle</label>
                <input id="ss_twitterCreator" maxlength="40" value="${v('twitterCreator')}" placeholder="@getxmatch" />
              </div>
            </div>
            <label>Twitter title</label>
            <input id="ss_twitterTitle" maxlength="100" value="${v('twitterTitle')}" placeholder="Defaults to the OG / meta title" />
            <label>Twitter description</label>
            <textarea id="ss_twitterDescription" maxlength="320" placeholder="Defaults to the OG / meta description">${v('twitterDescription')}</textarea>

            <details class="seo-block" style="margin-top:18px">
              <summary>Advanced <span class="count">— canonical, indexing, brand colour & social profiles</span></summary>
              <label>Canonical base URL</label>
              <input id="ss_canonicalUrl" maxlength="500" value="${v('canonicalUrl')}" placeholder="${esc(publicUrl || 'https://getxmatch.com')}" />
              <div class="seo-grid">
                <div>
                  <label>Facebook App ID (optional)</label>
                  <input id="ss_facebookAppId" maxlength="40" value="${v('facebookAppId')}" placeholder="numeric fb:app_id" />
                </div>
                <div>
                  <label>Theme / brand colour</label>
                  <input id="ss_themeColor" maxlength="24" value="${v('themeColor')}" placeholder="${esc(defaults.themeColor || '#0f1117')}" />
                </div>
              </div>
              <label>Social profile links <span class="count">(one per line — Facebook, Instagram, Twitter, Reddit… used for the Organization knowledge panel)</span></label>
              <textarea id="ss_socialLinks" placeholder="https://facebook.com/getxmatch&#10;https://instagram.com/getxmatch&#10;https://twitter.com/getxmatch">${esc(socialText)}</textarea>
              <div class="seo-row seo-robots">
                <label class="seo-check"><input type="checkbox" id="ss_noindex"${s.noindex ? ' checked' : ''}/> noindex — hide the whole site from search engines</label>
                <label class="seo-check"><input type="checkbox" id="ss_nofollow"${s.nofollow ? ' checked' : ''}/> nofollow</label>
              </div>
              <p class="hint">⚠️ noindex removes getxmatch from Google. Leave unchecked in production.</p>
            </details>

            <div class="admin-item-actions" style="margin-top:16px">
              <button type="button" class="primary" id="ss_save">Save SEO settings</button>
            </div>
            <div class="msg" id="ss_msg"></div>
          </div>
        </div>
        <aside class="admin-side">
          <div class="admin-card">
            <h2>Live share preview</h2>
            <p class="count">How your link looks when shared.</p>
            <div class="seo-preview">
              <div class="seo-pv-label">Google</div>
              <div class="seo-pv-google">
                <div class="seo-pv-url" id="pv_g_url"></div>
                <div class="seo-pv-gtitle" id="pv_g_title"></div>
                <div class="seo-pv-gdesc" id="pv_g_desc"></div>
              </div>

              <div class="seo-pv-label">Facebook · WhatsApp · Reddit · LinkedIn</div>
              <div class="seo-pv-card">
                <div class="seo-pv-img" id="pv_og_img"></div>
                <div class="seo-pv-body">
                  <div class="seo-pv-domain" id="pv_og_domain"></div>
                  <div class="seo-pv-title" id="pv_og_title"></div>
                  <div class="seo-pv-desc" id="pv_og_desc"></div>
                </div>
              </div>

              <div class="seo-pv-label">Twitter / X</div>
              <div class="seo-pv-card seo-pv-tw" id="pv_tw_card">
                <div class="seo-pv-img" id="pv_tw_img"></div>
                <div class="seo-pv-body">
                  <div class="seo-pv-title" id="pv_tw_title"></div>
                  <div class="seo-pv-desc" id="pv_tw_desc"></div>
                  <div class="seo-pv-domain" id="pv_tw_domain"></div>
                </div>
              </div>
            </div>
          </div>
        </aside>
      </div>
    `;

    // Live character counters (reuse the shared .seo-count wiring).
    host.querySelectorAll('.seo-count').forEach((span) => {
      const input = host.querySelector('#' + span.dataset.for);
      if (!input) return;
      const rec = input.id === 'ss_metaTitle' ? 60 : 160;
      const update = () => {
        const n = input.value.length;
        span.textContent = `${n} chars` + (n > rec ? ` (over ${rec})` : '');
        span.classList.toggle('over', n > rec);
      };
      input.addEventListener('input', update); update();
    });

    // Build an absolute URL for a share image value (URL, /uploads path, or blank).
    const absImg = (val) => {
      const t = String(val || '').trim();
      if (!t) return '';
      if (/^https?:\/\//i.test(t) || t.startsWith('data:') || t.startsWith('blob:')) return t;
      if (t.startsWith('/')) return publicUrl + t;
      return publicUrl + '/' + t;
    };
    const domainOf = (url) => {
      try { return new URL(url).hostname.replace(/^www\./, ''); }
      catch (_e) { return (url || '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0]; }
    };
    const val = (id) => host.querySelector('#' + id).value.trim();

    function refreshPreview() {
      const siteName = val('ss_siteName') || defaults.siteName || 'getxmatch';
      const gTitle = val('ss_metaTitle') || defaults.metaTitle || siteName;
      const gDesc = val('ss_metaDescription') || defaults.metaDescription || '';
      const ogTitle = val('ss_ogTitle') || gTitle;
      const ogDesc = val('ss_ogDescription') || gDesc;
      const ogImg = seoOgFilePreview || absImg(val('ss_ogImage')) || absImg(defaults.ogImage);
      const twTitle = val('ss_twitterTitle') || ogTitle;
      const twDesc = val('ss_twitterDescription') || ogDesc;
      const twImg = absImg(val('ss_twitterImage')) || ogImg;
      const twCardType = host.querySelector('#ss_twitterCard').value;
      const base = val('ss_canonicalUrl') || publicUrl || 'https://getxmatch.com';
      const domain = domainOf(base) || 'getxmatch.com';

      host.querySelector('#pv_g_url').textContent = base.replace(/^https?:\/\//, '').replace(/\/+$/, '');
      host.querySelector('#pv_g_title').textContent = gTitle;
      host.querySelector('#pv_g_desc').textContent = gDesc;

      const setImg = (node, url) => {
        node.style.backgroundImage = url ? `url("${url.replace(/"/g, '\\"')}")` : '';
        node.classList.toggle('empty', !url);
        node.textContent = url ? '' : 'No image';
      };
      setImg(host.querySelector('#pv_og_img'), ogImg);
      host.querySelector('#pv_og_domain').textContent = domain.toUpperCase();
      host.querySelector('#pv_og_title').textContent = ogTitle;
      host.querySelector('#pv_og_desc').textContent = ogDesc;

      const twCardEl = host.querySelector('#pv_tw_card');
      twCardEl.classList.toggle('small', twCardType === 'summary');
      setImg(host.querySelector('#pv_tw_img'), twImg);
      host.querySelector('#pv_tw_title').textContent = twTitle;
      host.querySelector('#pv_tw_desc').textContent = twDesc;
      host.querySelector('#pv_tw_domain').textContent = domain;
    }

    host.querySelectorAll('input, textarea, select').forEach((node) => {
      if (node.type === 'file') return;
      node.addEventListener('input', refreshPreview);
      node.addEventListener('change', refreshPreview);
    });

    const fileInput = host.querySelector('#ss_ogImageFile');
    fileInput.addEventListener('change', () => {
      seoOgFile = fileInput.files[0] || null;
      if (seoOgFilePreview) { URL.revokeObjectURL(seoOgFilePreview); seoOgFilePreview = null; }
      if (seoOgFile) seoOgFilePreview = URL.createObjectURL(seoOgFile);
      refreshPreview();
    });

    refreshPreview();

    host.querySelector('#ss_save').addEventListener('click', async () => {
      const msg = host.querySelector('#ss_msg');
      msg.className = 'msg';
      const payload = {};
      [
        'siteName', 'metaTitle', 'metaDescription', 'metaKeywords', 'canonicalUrl',
        'themeColor', 'ogTitle', 'ogDescription', 'ogImage', 'ogType',
        'twitterCard', 'twitterSite', 'twitterCreator', 'twitterTitle',
        'twitterDescription', 'twitterImage', 'facebookAppId',
      ].forEach((k) => { payload[k] = val('ss_' + k); });
      payload.noindex = host.querySelector('#ss_noindex').checked;
      payload.nofollow = host.querySelector('#ss_nofollow').checked;
      payload.socialLinks = val('ss_socialLinks').split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);

      const fd = new FormData();
      fd.append('seo', JSON.stringify(payload));
      if (seoOgFile) fd.append('ogImageFile', seoOgFile);
      try {
        const r = await api.putForm('/api/admin/site-seo', fd);
        msg.className = 'msg ok'; msg.textContent = 'Saved. Share previews across getxmatch will use these settings.';
        // Reflect a freshly-uploaded image as the saved URL and clear the pending file.
        if (r && r.seo && r.seo.ogImage) host.querySelector('#ss_ogImage').value = r.seo.ogImage;
        seoOgFile = null;
        if (seoOgFilePreview) { URL.revokeObjectURL(seoOgFilePreview); seoOgFilePreview = null; }
        fileInput.value = '';
        refreshPreview();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  /* ==================================================================
     Highway tab — moderate the shared post pool: delete any post, pin
     any post to positions 1–10.
  ================================================================== */
  let highwayCache = [];

  async function renderHighwayTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card">
        <h2>Highway posts</h2>
        <p class="count">The newest 100 posts. Delete any post, or pin one to a fixed position 1–10 — pinned posts show first on every member's Highway.</p>
        <div id="hwAdminList" class="count">Loading…</div>
      </div>`;
    await loadHighwayAdmin();
  }

  async function loadHighwayAdmin() {
    const box = document.getElementById('hwAdminList');
    if (!box) return;
    try { highwayCache = (await api.get('/api/admin/highway')).posts; }
    catch (e) { if (e.status === 401) return renderLogin(true); box.textContent = e.message; return; }
    paintHighwayAdmin();
  }

  function paintHighwayAdmin() {
    const box = document.getElementById('hwAdminList');
    if (!box) return;
    if (!highwayCache.length) { box.innerHTML = '<div class="count">No posts yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('highway', highwayCache, paintHighwayAdmin);
    slice.forEach((p) => {
      const snippet = (p.body || '').slice(0, 140) || (p.image ? '[image]' : '');
      const pinOpts = ['<option value="0">Not pinned</option>']
        .concat(Array.from({ length: 10 }, (_, i) => {
          const r = i + 1;
          return `<option value="${r}"${p.pinned && p.pinRank === r ? ' selected' : ''}>Pin at #${r}</option>`;
        })).join('');
      const item = el(`
        <div class="admin-item">
          <h3>${esc(p.author.displayName)} <span class="pill">@${esc(p.author.username)}</span>${p.pinned ? ` <span class="pill">📌 #${p.pinRank || '?'}</span>` : ''}</h3>
          <div class="count">${esc(fmtDate(p.createdAt))}</div>
          <div style="margin:6px 0;white-space:pre-wrap;overflow-wrap:anywhere">${esc(snippet)}</div>
          ${p.image ? `<img src="${esc(p.image)}" alt="" style="max-height:80px;border-radius:8px;margin:4px 0" />` : ''}
          <div class="admin-item-actions" style="align-items:center">
            <select class="hw-pin-select" style="width:auto">${pinOpts}</select>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('.hw-pin-select').addEventListener('change', async (e) => {
        try { await api.post('/api/admin/highway/' + p.id + '/pin', { rank: Number(e.target.value) }); await loadHighwayAdmin(); }
        catch (err) { alert(err.message); }
      });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this post permanently?')) return;
        try { await api.del('/api/admin/highway/' + p.id); await loadHighwayAdmin(); }
        catch (err) { alert(err.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  /* ==================================================================
     Recent Events tab (admin-curated announcements)
  ================================================================== */
  /* ---------- Activity: moderate the Recent Activity feed ---------- */
  let activityData = { events: [], blocked: [] };

  async function renderActivityTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card" id="alertsCard"><h2>Alerts</h2><p class="count">Loading…</p></div>
      <div class="admin-card" id="jobsCard"><h2>Job alerts</h2><p class="count">Loading…</p></div>
      <div class="admin-card" id="blockedCard"></div>
      <div class="admin-card">
        <h2>Recent Activity</h2>
        <p class="count">Everything members see on the Recent Activity feed. <strong>Delete</strong> removes an item: a shared image or announcement is deleted for good; other items (friendships, chats, quiz attempts…) are only taken off the feed — the underlying friendship, chat or attempt is kept, and a chat or status shows up again if it continues. <strong>Block</strong> suspends a member for the hours or days you choose: they're signed out of the app straight away and can't use it until the block ends.</p>
        <div id="activityList" class="count">Loading…</div>
        <div id="activityPager"></div>
      </div>`;
    loadAlerts();
    loadJobsAdmin();
    await loadActivity();
  }

  /* ---- Job alerts: job-board feeds shown in the members' Alerts panel ---- */
  let jobsData = null;

  async function loadJobsAdmin() {
    try { jobsData = await api.get('/api/admin/jobs'); }
    catch (e) {
      const box = document.getElementById('jobsCard');
      if (box) box.innerHTML = `<h2>Job alerts</h2><p class="count">${esc(e.message)}</p>`;
      return;
    }
    paintJobs();
  }

  const jobCountryOptions = () => [{ value: '', label: 'Anywhere (all countries)' }]
    .concat(COUNTRIES.filter((c) => c !== 'Other').map((c) => ({ value: c, label: c })));
  function jobCountrySelect(current) {
    return `<select data-country>${jobCountryOptions().map((o) =>
      `<option value="${esc(o.value)}"${o.value === (current || '') ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  }

  function paintJobs() {
    const box = document.getElementById('jobsCard');
    if (!box) return;
    box.innerHTML = `
      <h2>Job alerts</h2>
      <p class="count">Members see the latest jobs from these job-board feeds in a <strong>💼 Jobs</strong> section of the Alerts panel — jobs for the country they picked, plus feeds marked <em>Anywhere</em>. Only the job title, source and a link are shown; members apply on the job board. Feeds are checked every 30 minutes. Only sites that publish an RSS/Atom jobs feed can be added (Indeed has closed its feeds and Naukri doesn't publish one for job listings).</p>
      <label>Only show jobs mentioning <span class="count">(comma-separated, up to ${jobsData.maxKeywords}; leave empty to show every job)</span>
        <textarea id="jbKeywords" rows="2" placeholder="e.g. fresher, intern, developer, teacher">${esc(jobsData.keywords.join(', '))}</textarea></label>
      <div class="row-actions"><button class="primary small" id="jbSaveKw">Save keywords</button></div>
      <h3 style="margin:14px 0 6px">Job feeds</h3>
      <div id="jbFeeds"></div>
      <div class="news-edit">
        <label>Add a job feed (RSS or Atom)<input type="url" id="jbUrl" placeholder="https://example.com/jobs/feed" /></label>
        <label>Name <span class="count">(optional)</span><input type="text" id="jbTitle" maxlength="120" /></label>
        <label>Jobs in ${jobCountrySelect('India')}</label>
        <div class="row-actions"><button class="primary small" id="jbAdd">Add feed</button></div>
        <div class="msg" id="jbMsg"></div>
      </div>
      <h3 style="margin:14px 0 6px">Latest jobs <span class="count">(${jobsData.items.length})</span></h3>
      <div id="jbItems"></div>
      <div id="jbPager"></div>`;

    box.querySelector('#jbSaveKw').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { await api.put('/api/admin/jobs/keywords', { keywords: box.querySelector('#jbKeywords').value }); await loadJobsAdmin(); }
      catch (err) { alert(err.message); e.target.disabled = false; }
    });
    box.querySelector('#jbAdd').addEventListener('click', async (e) => {
      const msg = box.querySelector('#jbMsg');
      msg.className = 'msg';
      e.target.disabled = true;
      try {
        const out = await api.post('/api/admin/jobs/feeds', {
          url: box.querySelector('#jbUrl').value.trim(),
          title: box.querySelector('#jbTitle').value.trim(),
          country: box.querySelector('.news-edit [data-country]').value,
        });
        await loadJobsAdmin();
        if (!out.result.ok) alert('Added, but the first fetch failed: ' + out.result.error);
      } catch (err) { msg.className = 'msg error'; msg.textContent = err.message; e.target.disabled = false; }
    });

    const feedsBox = box.querySelector('#jbFeeds');
    if (!jobsData.feeds.length) feedsBox.innerHTML = '<p class="count">No job feeds yet.</p>';
    jobsData.feeds.forEach((f) => {
      const item = el(`
        <div class="admin-item news-feed${f.enabled ? '' : ' news-off'}">
          <div><strong>${esc(f.title || f.url)}</strong>
            <span class="pill">🌍 ${esc(f.country || 'Anywhere')}</span>
            ${f.enabled ? '' : '<span class="pill">paused</span>'}</div>
          <div class="count news-url">${esc(f.url)}</div>
          <div class="count">${f.items} job${f.items === 1 ? '' : 's'} · ${f.lastFetchedAt ? 'checked ' + esc(fmtDate(f.lastFetchedAt)) : 'not checked yet'}
            ${f.lastError ? `<span class="news-err">· ⚠ ${esc(f.lastError)}</span>` : ''}</div>
          <div class="admin-item-actions" style="align-items:center">
            ${jobCountrySelect(f.country)}
            <button class="ghost small" data-fetch>↻ Fetch now</button>
            <button class="ghost small" data-toggle>${f.enabled ? 'Pause' : 'Resume'}</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>`);
      item.querySelector('[data-country]').addEventListener('change', async (e) => {
        try { await api.put('/api/admin/jobs/feeds/' + f.id, { country: e.target.value }); await loadJobsAdmin(); }
        catch (err) { alert(err.message); }
      });
      item.querySelector('[data-fetch]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        try {
          const { result } = await api.post('/api/admin/jobs/feeds/' + f.id + '/fetch', {});
          if (!result.ok) alert('Fetch failed: ' + result.error);
          await loadJobsAdmin();
        } catch (err) { alert(err.message); e.target.disabled = false; }
      });
      item.querySelector('[data-toggle]').addEventListener('click', async () => {
        try { await api.put('/api/admin/jobs/feeds/' + f.id, { enabled: !f.enabled }); await loadJobsAdmin(); }
        catch (err) { alert(err.message); }
      });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm(`Delete this job feed and its jobs?\n${f.url}`)) return;
        try { await api.del('/api/admin/jobs/feeds/' + f.id); await loadJobsAdmin(); }
        catch (err) { alert(err.message); }
      });
      feedsBox.appendChild(item);
    });
    paintJobItems();
  }

  function paintJobItems() {
    const list = document.getElementById('jbItems');
    if (!list) return;
    const items = jobsData.items || [];
    if (!items.length) { list.innerHTML = '<p class="count">No jobs yet — feeds are fetched shortly after the server starts, then every 30 minutes.</p>'; return; }
    const { slice, pager } = pageFor('jobs', items, paintJobItems);
    list.innerHTML = '';
    slice.forEach((j) => {
      const item = el(`
        <div class="admin-item news-item${j.hidden ? ' news-off' : ''}">
          <div class="act-main">
            <a target="_blank" rel="noopener noreferrer nofollow"></a>
            <div class="count">${esc(j.source)} · 🌍 ${esc(j.country || 'Anywhere')} · ${esc(fmtDate(j.at))}${j.hidden ? ' · hidden' : ''}</div>
          </div>
          <button class="${j.hidden ? 'ghost' : 'danger'} small">${j.hidden ? 'Show' : 'Hide'}</button>
        </div>`);
      const a = item.querySelector('a');
      a.href = /^https?:\/\//i.test(j.link) ? j.link : '#';
      a.textContent = j.title;
      item.querySelector('button').addEventListener('click', async () => {
        try { await api.post('/api/admin/jobs/items/' + j.id + '/hide', { hidden: !j.hidden }); await loadJobsAdmin(); }
        catch (err) { alert(err.message); }
      });
      list.appendChild(item);
    });
    const ph = document.getElementById('jbPager');
    if (ph) { ph.innerHTML = ''; if (pager) ph.appendChild(pager); }
  }

  /* ---- Alerts: latest news for admin keywords, from admin-chosen websites ---- */
  let alertsData = null;

  async function loadAlerts() {
    try { alertsData = await api.get('/api/admin/alerts'); }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      const box = document.getElementById('alertsCard');
      if (box) box.innerHTML = `<h2>Alerts</h2><p class="count">${esc(e.message)}</p>`;
      return;
    }
    paintAlerts();
  }

  function alertsStatus() {
    const lf = alertsData.lastFetch;
    if (!lf) return 'Not fetched yet.';
    return `Last checked ${esc(fmtDate(lf.at))} · ${lf.added} new` +
      (lf.countries && lf.countries.length ? ` · ${esc(lf.countries.join(', '))}` : '') +
      (lf.errors && lf.errors.length ? ` · <span class="news-err">⚠ ${esc(lf.errors.join('; '))}</span>` : '');
  }

  function paintAlerts() {
    const box = document.getElementById('alertsCard');
    if (!box) return;
    box.innerHTML = `
      <h2>Alerts</h2>
      <p class="count">Members see the latest news about these keywords in an <strong>Alerts</strong> panel at the top of Recent Activity. Alerts come from a Google News search for each keyword and from your <strong>News</strong> tab feeds, and are checked every 30 minutes. Only the headline, source and a link are shown.</p>
      <p class="count">Each member picks the <strong>country</strong> they want alerts and news for (their profile country until they change it); Google News is searched in that country’s edition. Ads for the panel go in the <strong>Alerts</strong> placement on the Ads tab.</p>
      <label>Keywords <span class="count">(comma-separated, up to ${alertsData.maxKeywords})</span>
        <textarea id="alKeywords" rows="2" placeholder="e.g. Dehradun, Uttarakhand weather, board exams, ISRO">${esc(alertsData.keywords.join(', '))}</textarea></label>
      <label>Websites <span class="count">(comma-separated, up to ${alertsData.maxSites}; leave empty to allow any website)</span>
        <textarea id="alSites" rows="2" placeholder="e.g. thehindu.com, hindustantimes.com, bbc.com">${esc(alertsData.sites.join(', '))}</textarea></label>
      <div class="row-actions">
        <button class="primary" id="alSave">Save &amp; fetch</button>
        <button class="ghost small" id="alFetch">↻ Fetch now</button>
      </div>
      <p class="count" id="alStatus">${alertsStatus()}</p>
      <h3 style="margin:14px 0 6px">Current alerts <span class="count">(${alertsData.items.length})</span></h3>
      <div id="alItems"></div>
      <div id="alPager"></div>`;
    const status = box.querySelector('#alStatus');
    const busy = (on, text) => {
      box.querySelectorAll('#alSave, #alFetch').forEach((b) => { b.disabled = on; });
      if (text) status.textContent = text;
    };
    box.querySelector('#alSave').addEventListener('click', async () => {
      busy(true, 'Saving and fetching alerts…');
      try {
        await api.put('/api/admin/alerts', {
          keywords: box.querySelector('#alKeywords').value,
          sites: box.querySelector('#alSites').value,
        });
        await loadAlerts();
      } catch (e) { busy(false); alert(e.message); }
    });
    box.querySelector('#alFetch').addEventListener('click', async () => {
      busy(true, 'Fetching alerts…');
      try { await api.post('/api/admin/alerts/fetch', {}); await loadAlerts(); }
      catch (e) { busy(false); alert(e.message); }
    });
    paintAlertItems();
  }

  function paintAlertItems() {
    const list = document.getElementById('alItems');
    if (!list) return;
    const items = alertsData.items || [];
    if (!items.length) {
      list.innerHTML = `<p class="count">${alertsData.keywords.length ? 'No alerts found yet for these keywords and websites.' : 'Add keywords to start collecting alerts.'}</p>`;
      return;
    }
    const { slice, pager } = pageFor('alerts', items, paintAlertItems);
    list.innerHTML = '';
    slice.forEach((a) => {
      const item = el(`
        <div class="admin-item news-item${a.hidden ? ' news-off' : ''}">
          <div class="act-main">
            <a target="_blank" rel="noopener noreferrer nofollow"></a>
            <div class="count">${esc(a.source)} · <span class="pill">${esc(a.keyword)}</span>${a.country ? ' · 🌍 ' + esc(a.country) : ''} · ${esc(fmtDate(a.at))}${a.hidden ? ' · hidden' : ''}</div>
          </div>
          <button class="${a.hidden ? 'ghost' : 'danger'} small">${a.hidden ? 'Show' : 'Hide'}</button>
        </div>`);
      const link = item.querySelector('a');
      link.href = /^https?:\/\//i.test(a.link) ? a.link : '#';
      link.textContent = a.title;
      item.querySelector('button').addEventListener('click', async () => {
        try { await api.post('/api/admin/alerts/items/' + a.id + '/hide', { hidden: !a.hidden }); await loadAlerts(); }
        catch (e) { alert(e.message); }
      });
      list.appendChild(item);
    });
    const ph = document.getElementById('alPager');
    if (ph) { ph.innerHTML = ''; if (pager) ph.appendChild(pager); }
  }

  async function loadActivity() {
    try { activityData = await api.get('/api/admin/activity'); }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      const box = document.getElementById('activityList');
      if (box) box.textContent = e.message;
      return;
    }
    paintBlocked();
    paintActivity();
  }

  function paintBlocked() {
    const box = document.getElementById('blockedCard');
    if (!box) return;
    const rows = activityData.blocked || [];
    box.innerHTML = `<h2>Blocked members</h2>${rows.length ? '' : '<p class="count">No one is blocked right now.</p>'}`;
    rows.forEach((u) => {
      const item = el(`
        <div class="admin-item act-blocked">
          <div><strong>${esc(u.displayName)}</strong> <span class="pill">@${esc(u.username)}</span>
            <div class="count">Blocked until ${esc(fmtDate(u.blockedUntil))}${u.blockedReason ? ` · ${esc(u.blockedReason)}` : ''}</div></div>
          <button class="ghost small">Unblock</button>
        </div>`);
      item.querySelector('button').addEventListener('click', async () => {
        if (!confirm(`Unblock @${u.username} now?`)) return;
        try { await api.del('/api/admin/users/' + u.id + '/block'); loadActivity(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
  }

  // "@user" chip with a Block / Unblock control and an inline duration form.
  function participantEl(u) {
    const blocked = !!u.blockedUntil;
    const wrap = el(`
      <div class="act-user">
        <span class="pill">@${esc(u.username)}</span>
        ${blocked ? `<span class="act-badge" title="${esc(u.blockedReason || '')}">⛔ blocked until ${esc(fmtDate(u.blockedUntil))}</span>` : ''}
        <button class="${blocked ? 'ghost' : 'danger'} small" data-toggle>${blocked ? 'Unblock' : 'Block'}</button>
      </div>`);
    wrap.querySelector('[data-toggle]').addEventListener('click', async () => {
      if (blocked) {
        if (!confirm(`Unblock @${u.username} now?`)) return;
        try { await api.del('/api/admin/users/' + u.id + '/block'); loadActivity(); } catch (e) { alert(e.message); }
        return;
      }
      if (wrap.querySelector('.act-block-form')) return;
      const form = el(`
        <div class="act-block-form">
          <span>Block @${esc(u.username)} for</span>
          <input type="number" min="1" step="1" value="1" data-amount />
          <select data-unit><option value="hours">hours</option><option value="days" selected>days</option></select>
          <input type="text" maxlength="200" placeholder="Reason (shown to them)" data-reason />
          <button class="danger small" data-go>Block</button>
          <button class="ghost small" data-cancel>Cancel</button>
        </div>`);
      form.querySelector('[data-cancel]').addEventListener('click', () => form.remove());
      form.querySelector('[data-go]').addEventListener('click', async () => {
        const amount = Number(form.querySelector('[data-amount]').value);
        const unit = form.querySelector('[data-unit]').value;
        const reason = form.querySelector('[data-reason]').value.trim();
        try { await api.post('/api/admin/users/' + u.id + '/block', { amount, unit, reason }); loadActivity(); }
        catch (e) { alert(e.message); }
      });
      wrap.appendChild(form);
      form.querySelector('[data-amount]').focus();
    });
    return wrap;
  }

  function paintActivity() {
    const box = document.getElementById('activityList');
    if (!box) return;
    const events = activityData.events || [];
    if (!events.length) { box.innerHTML = 'No activity yet.'; return; }
    const { slice, pager } = pageFor('activity', events, paintActivity);
    box.innerHTML = '';
    slice.forEach((ev) => {
      const item = el(`
        <div class="admin-item act-item">
          <div class="act-icon">${ev.icon || '•'}</div>
          <div class="act-main">
            ${ev.title ? `<strong>${esc(ev.title)}</strong>` : ''}
            <div>${esc(ev.text)}</div>
            ${ev.image ? `<a href="${esc(ev.image)}" target="_blank" rel="noopener"><img class="act-thumb" src="${esc(ev.image)}" alt="shared image" loading="lazy" /></a>` : ''}
            <div class="count">${esc(fmtDate(ev.at))}</div>
            <div class="act-users"></div>
          </div>
          <button class="danger small" data-del>Delete</button>
        </div>`);
      const users = item.querySelector('.act-users');
      [ev.actor, ev.target].filter(Boolean).forEach((u) => users.appendChild(participantEl(u)));
      item.querySelector('[data-del]').addEventListener('click', async () => {
        const hard = /^(post|admin)-/.test(ev.id);
        if (!confirm(hard ? 'Delete this item permanently?' : 'Remove this item from Recent Activity? (The underlying friendship, chat or quiz attempt is kept.)')) return;
        try { await api.del('/api/admin/activity/' + encodeURIComponent(ev.id)); loadActivity(); }
        catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    const ph = document.getElementById('activityPager');
    if (ph) { ph.innerHTML = ''; if (pager) ph.appendChild(pager); }
  }

  /* ---- News tab: RSS / Atom feeds shown on Recent Activity by interest ---- */
  let newsData = null;

  async function renderNewsTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card" id="newsAdd"></div>
      <div class="admin-card">
        <h2>News feeds</h2>
        <p class="count">Headlines from these feeds appear on members’ Recent Activity when they match the members’ areas of interest. Only the headline, a short snippet and a link are shown; members read the article on the source’s site. Members under 18 only see feeds marked family-safe. Feeds are checked every 30 minutes.</p>
        <div class="row-actions" style="margin-bottom:10px"><button class="ghost small" id="newsFetchAll">↻ Fetch all now</button></div>
        <div id="newsFeeds" class="count">Loading…</div>
        <div id="newsFeedsPager"></div>
      </div>
      <div class="admin-card">
        <h2>Latest headlines</h2>
        <p class="count"><strong>Hide</strong> takes a headline off every member’s feed.</p>
        <div id="newsItems" class="count">Loading…</div>
        <div id="newsItemsPager"></div>
      </div>`;
    host.querySelector('#newsFetchAll').addEventListener('click', async (e) => {
      e.target.disabled = true;
      try { await api.post('/api/admin/news/fetch', {}); alert('Fetching every feed in the background. Refresh this tab in a minute.'); }
      catch (err) { alert(err.message); }
      e.target.disabled = false;
    });
    await loadNews();
  }

  async function loadNews() {
    try { newsData = await api.get('/api/admin/news'); }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      const box = document.getElementById('newsFeeds');
      if (box) box.textContent = e.message;
      return;
    }
    paintNewsAdd();
    paintNewsFeeds();
    paintNewsItems();
  }

  // Interest checkboxes for a feed.
  function interestPicker(selected) {
    const sel = new Set(selected || []);
    return `<div class="news-interests">${newsData.interests.map((i) =>
      `<label class="news-int"><input type="checkbox" value="${esc(i)}"${sel.has(i) ? ' checked' : ''} /> ${esc(i)}</label>`).join('')}</div>`;
  }
  const pickedInterests = (box) => Array.from(box.querySelectorAll('.news-interests input:checked')).map((c) => c.value);

  function paintNewsAdd() {
    const box = document.getElementById('newsAdd');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1';
    box.innerHTML = `
      <h2>Add a feed</h2>
      <label>Feed address (RSS or Atom)<input type="url" id="nfUrl" placeholder="https://example.com/feed.xml" /></label>
      <label>Name <span class="count">(optional — taken from the feed if left empty)</span><input type="text" id="nfTitle" maxlength="120" /></label>
      <label class="checkbox-row"><input type="checkbox" id="nfSafe" checked /> Family-safe (also shown to members under 18)</label>
      <div class="count" style="margin:8px 0 4px">Show it to members interested in:</div>
      ${interestPicker([])}
      <div class="row-actions" style="margin-top:10px"><button class="primary" id="nfAdd">Add feed</button></div>
      <div class="msg" id="nfMsg"></div>`;
    box.querySelector('#nfAdd').addEventListener('click', async (e) => {
      const msg = box.querySelector('#nfMsg');
      msg.className = 'msg';
      e.target.disabled = true;
      try {
        const out = await api.post('/api/admin/news/feeds', {
          url: box.querySelector('#nfUrl').value.trim(),
          title: box.querySelector('#nfTitle').value.trim(),
          familySafe: box.querySelector('#nfSafe').checked,
          interests: pickedInterests(box),
        });
        msg.className = out.result.ok ? 'msg ok' : 'msg error';
        msg.textContent = out.result.ok
          ? `Added — ${out.result.found} headline${out.result.found === 1 ? '' : 's'} found.`
          : `Added, but the first fetch failed: ${out.result.error}`;
        box.querySelector('#nfUrl').value = '';
        box.querySelector('#nfTitle').value = '';
        box.querySelectorAll('.news-interests input').forEach((c) => { c.checked = false; });
        await loadNews();
      } catch (err) { msg.className = 'msg error'; msg.textContent = err.message; }
      e.target.disabled = false;
    });
  }

  function paintNewsFeeds() {
    const box = document.getElementById('newsFeeds');
    if (!box) return;
    const feeds = newsData.feeds || [];
    if (!feeds.length) { box.innerHTML = 'No feeds yet.'; return; }
    const { slice, pager } = pageFor('newsFeeds', feeds, paintNewsFeeds);
    box.innerHTML = '';
    slice.forEach((f) => {
      const item = el(`
        <div class="admin-item news-feed${f.enabled ? '' : ' news-off'}">
          <div><strong>${esc(f.title || f.url)}</strong>
            ${f.familySafe ? '<span class="pill">family-safe</span>' : '<span class="pill">18+ only</span>'}
            ${f.enabled ? '' : '<span class="pill">paused</span>'}${f.country ? `<span class="pill">🌍 ${esc(f.country)}</span>` : ''}</div>
          <div class="count news-url">${esc(f.url)}</div>
          <div class="count">For: ${f.interests.length ? f.interests.map(esc).join(', ') : 'everyone in ' + esc(f.country) + ' (top stories)'}${f.country ? ' · members who chose ' + esc(f.country) : ''}</div>
          <div class="count">${f.items} headline${f.items === 1 ? '' : 's'} · ${f.lastFetchedAt ? 'checked ' + esc(fmtDate(f.lastFetchedAt)) : 'not checked yet'}
            ${f.lastError ? `<span class="news-err">· ⚠ ${esc(f.lastError)}</span>` : ''}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-fetch>↻ Fetch now</button>
            <button class="ghost small" data-edit>Edit</button>
            <button class="ghost small" data-toggle>${f.enabled ? 'Pause' : 'Resume'}</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>`);
      item.querySelector('[data-fetch]').addEventListener('click', async (e) => {
        e.target.disabled = true;
        try {
          const { result } = await api.post('/api/admin/news/feeds/' + f.id + '/fetch', {});
          if (!result.ok) alert('Fetch failed: ' + result.error);
          await loadNews();
        } catch (err) { alert(err.message); e.target.disabled = false; }
      });
      item.querySelector('[data-toggle]').addEventListener('click', async () => {
        try { await api.put('/api/admin/news/feeds/' + f.id, { enabled: !f.enabled }); await loadNews(); }
        catch (err) { alert(err.message); }
      });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm(`Delete this feed and its headlines?\n${f.url}`)) return;
        try { await api.del('/api/admin/news/feeds/' + f.id); await loadNews(); }
        catch (err) { alert(err.message); }
      });
      item.querySelector('[data-edit]').addEventListener('click', () => {
        if (item.querySelector('.news-edit')) return;
        const form = el(`
          <div class="news-edit">
            <label>Name<input type="text" maxlength="120" data-title value="${esc(f.title)}" /></label>
            <label class="checkbox-row"><input type="checkbox" data-safe${f.familySafe ? ' checked' : ''} /> Family-safe</label>
            ${interestPicker(f.interests)}
            <div class="row-actions"><button class="primary small" data-save>Save</button><button class="ghost small" data-cancel>Cancel</button></div>
          </div>`);
        form.querySelector('[data-cancel]').addEventListener('click', () => form.remove());
        form.querySelector('[data-save]').addEventListener('click', async () => {
          try {
            await api.put('/api/admin/news/feeds/' + f.id, {
              title: form.querySelector('[data-title]').value,
              familySafe: form.querySelector('[data-safe]').checked,
              interests: pickedInterests(form),
            });
            await loadNews();
          } catch (err) { alert(err.message); }
        });
        item.appendChild(form);
      });
      box.appendChild(item);
    });
    const ph = document.getElementById('newsFeedsPager');
    if (ph) { ph.innerHTML = ''; if (pager) ph.appendChild(pager); }
  }

  function paintNewsItems() {
    const box = document.getElementById('newsItems');
    if (!box) return;
    const items = newsData.items || [];
    if (!items.length) { box.innerHTML = 'No headlines yet — feeds are fetched shortly after the server starts, then every 30 minutes.'; return; }
    const { slice, pager } = pageFor('newsItems', items, paintNewsItems);
    box.innerHTML = '';
    slice.forEach((n) => {
      const item = el(`
        <div class="admin-item news-item${n.hidden ? ' news-off' : ''}">
          <div class="act-main">
            <a target="_blank" rel="noopener noreferrer nofollow"></a>
            <div class="count">${esc(n.source)} · ${esc(fmtDate(n.at))}${n.hidden ? ' · hidden' : ''}</div>
          </div>
          <button class="${n.hidden ? 'ghost' : 'danger'} small">${n.hidden ? 'Show' : 'Hide'}</button>
        </div>`);
      const a = item.querySelector('a');
      a.href = /^https?:\/\//i.test(n.link) ? n.link : '#';
      a.textContent = n.title;
      item.querySelector('button').addEventListener('click', async () => {
        try { await api.post('/api/admin/news/items/' + n.id + '/hide', { hidden: !n.hidden }); await loadNews(); }
        catch (err) { alert(err.message); }
      });
      box.appendChild(item);
    });
    const ph = document.getElementById('newsItemsPager');
    if (ph) { ph.innerHTML = ''; if (pager) ph.appendChild(pager); }
  }

  async function renderEventsTab() {
    const host = tabHost();
    host.innerHTML = '<div class="admin-card" id="eventEditor"></div><div class="admin-card"><h2>Announcements</h2><p class="count">These appear on the Recent Events feed alongside automatic activity (friendships, chats, discussions, quiz attempts).</p><div id="eventList" class="count">Loading…</div></div>';
    renderEventEditor(null);
    await loadEventList();
  }

  function renderEventEditor(ev) {
    const host = document.getElementById('eventEditor');
    host.innerHTML = `
      <h2>${ev ? 'Edit announcement' : 'Create announcement'}</h2>
      <label>Title</label><input id="evTitle" value="${esc(ev ? ev.title : '')}" />
      <label>Body</label><textarea id="evBody">${esc(ev ? ev.body : '')}</textarea>
      <div class="admin-item-actions">
        <button type="button" class="primary" id="saveEvent">${ev ? 'Save changes' : 'Publish'}</button>
        ${ev ? '<button type="button" class="ghost" id="cancelEvent">Cancel</button>' : ''}
      </div>
      <div class="msg" id="evMsg"></div>
    `;
    if (host.querySelector('#cancelEvent')) host.querySelector('#cancelEvent').addEventListener('click', () => renderEventEditor(null));
    host.querySelector('#saveEvent').addEventListener('click', async () => {
      const msg = host.querySelector('#evMsg');
      msg.className = 'msg';
      const payload = { title: host.querySelector('#evTitle').value.trim(), body: host.querySelector('#evBody').value.trim() };
      try {
        if (ev) await api.put('/api/admin/events/' + ev.id, payload);
        else await api.post('/api/admin/events', payload);
        msg.className = 'msg ok'; msg.textContent = 'Saved.';
        renderEventEditor(null);
        loadEventList();
      } catch (e) { msg.className = 'msg error'; msg.textContent = e.message; }
    });
  }

  let eventsCache = [];
  async function loadEventList() {
    const box = document.getElementById('eventList');
    if (!box) return;
    try { eventsCache = (await api.get('/api/admin/events')).events; }
    catch (e) { if (e.status === 401) return renderLogin(true); box.textContent = e.message; return; }
    paintEventList();
  }

  function paintEventList() {
    const box = document.getElementById('eventList');
    if (!box) return;
    const events = eventsCache;
    if (!events.length) { box.innerHTML = '<div class="count">No announcements yet.</div>'; return; }
    box.innerHTML = '';
    const { slice, pager } = pageFor('events', events, paintEventList);
    slice.forEach((ev) => {
      const item = el(`
        <div class="admin-item">
          <h3>${esc(ev.title)}</h3>
          <div class="count">${esc(fmtDate(ev.createdAt))}</div>
          <div class="admin-item-actions">
            <button class="ghost small" data-edit>Edit</button>
            <button class="danger small" data-del>Delete</button>
          </div>
        </div>
      `);
      item.querySelector('[data-edit]').addEventListener('click', () => { renderEventEditor(ev); window.scrollTo(0, 0); });
      item.querySelector('[data-del]').addEventListener('click', async () => {
        if (!confirm('Delete this event?')) return;
        try { await api.del('/api/admin/events/' + ev.id); loadEventList(); } catch (e) { alert(e.message); }
      });
      box.appendChild(item);
    });
    if (pager) box.appendChild(pager);
  }

  /* ==================================================================
     Leaderboard tab (read-only oversight)
  ================================================================== */
  async function renderReferralsTab() {
    const host = tabHost();
    host.innerHTML = '<div class="admin-card"><h2>Referrals</h2><p class="count">Loading…</p></div>';
    let data;
    try { data = await api.get('/api/admin/referrals'); }
    catch (e) { if (e.status === 401) return renderLogin(true); host.innerHTML = `<div class="admin-card"><p class="msg error">${esc(e.message)}</p></div>`; return; }
    const paint = (d) => {
      host.innerHTML = `
        <div class="admin-card">
          <h2>Referrals</h2>
          <p class="count">Each member has a fixed referral code. Whoever refers a new member earns <b>4 points</b>; the new member earns <b>2 points</b>.
            Switching referrals off hides every Refer button and referral code, stops referral links from filling in the code and ignores codes at sign-up. Points already earned are kept.</p>
          <label class="switch-row"><input type="checkbox" id="refEnabled"${d.enabled ? ' checked' : ''} /> <span>Referrals are <b>${d.enabled ? 'ON' : 'OFF'}</b></span></label>
          <div class="msg" id="refMsg"></div>
          <p class="count">${d.totalReferred} member(s) joined with a referral code.</p>
          <div class="table-scroll"><table class="users"><thead><tr><th>User</th><th>Code</th><th>Referred</th></tr></thead><tbody>
            ${d.top.length ? d.top.map((r) => `<tr><td><strong>${esc(r.display_name || r.username)}</strong><div class="pill">@${esc(r.username)}</div></td><td><code>${esc(r.referral_code || '')}</code></td><td>${r.referrals}</td></tr>`).join('')
              : '<tr><td colspan="3" class="count">No referrals yet.</td></tr>'}
          </tbody></table></div>
        </div>`;
      host.querySelector('#refEnabled').addEventListener('change', async (ev) => {
        try { paint(await api.put('/api/admin/referrals', { enabled: ev.target.checked })); }
        catch (e) { const m = host.querySelector('#refMsg'); m.textContent = e.message; m.className = 'msg error'; ev.target.checked = !ev.target.checked; }
      });
    };
    paint(data);
  }

  /* ---- Screenshots tab: allow or restrict screen capture on the member site ---- */
  async function renderScreenshotsTab() {
    const host = tabHost();
    host.innerHTML = '<div class="admin-card"><h2>Screenshots</h2><p class="count">Loading…</p></div>';
    let data;
    try { data = await api.get('/api/admin/screenshots'); }
    catch (e) { if (e.status === 401) return renderLogin(true); host.innerHTML = `<div class="admin-card"><p class="msg error">${esc(e.message)}</p></div>`; return; }
    const paint = (d) => {
      host.innerHTML = `
        <div class="admin-card">
          <h2>Screenshots</h2>
          <p class="count">When screenshots are <b>restricted</b>, Print Screen wipes the clipboard, the page blurs while a screenshot shortcut is pressed or a capture tool / another app has focus, and printing shows a blank page.
            When they're <b>allowed</b>, none of that happens. Saving pictures by right-click or drag stays blocked either way.
            No website can fully stop screenshots (phone buttons and cameras work outside the browser) — this is a deterrent. Changes apply the next time a member opens or reloads a page.</p>
          <label class="switch-row"><input type="checkbox" id="ssAllowed"${d.allowed ? ' checked' : ''} /> <span>Screenshots are <b>${d.allowed ? 'ALLOWED' : 'RESTRICTED'}</b></span></label>
          <div class="msg" id="ssMsg"></div>
        </div>`;
      host.querySelector('#ssAllowed').addEventListener('change', async (ev) => {
        try { paint(await api.put('/api/admin/screenshots', { allowed: ev.target.checked })); }
        catch (e) { const m = host.querySelector('#ssMsg'); m.textContent = e.message; m.className = 'msg error'; ev.target.checked = !ev.target.checked; }
      });
    };
    paint(data);
  }

  let leaderboardBoards = [];
  let leaderboardBoardId = 'kings_queens';

  async function renderLeaderboardTab() {
    const host = tabHost();
    host.innerHTML = `
      <div class="admin-card">
        <h2>Leaderboards</h2>
        <p class="count"><strong>Kings &amp; Queens</strong> ranks members by overall points (highest first; equal points share a rank). Points come from ratings, Highway likes, friends, quiz points, polls (5 per poll voted in), completed compatibility links (10 to the sharer, 5 to the responder), referrals (4 to the referrer, 2 to the new member) accepted friend requests (the addressee earns double their friend fee; the requester pays it) and followers (1 point each; following is free), minus deductions for stopped quizzes (10 each) and reattempts (30 for a standard quiz, 10 for a compatibility quiz). Points can go below zero.</p>
        <p class="count">Each quiz category board ranks members by their latest attempt at each of that category’s quizzes, minus the penalties taken on them. “Others” quizzes count toward Kings &amp; Queens only.</p>
        <div class="lb-tabs" id="lbTabs"></div>
      </div>
      <div class="admin-card" id="lbBoard"><div class="count">Loading…</div></div>`;
    try { leaderboardBoards = (await api.get('/api/admin/leaderboard')).boards; }
    catch (e) {
      if (e.status === 401) return renderLogin(true);
      host.querySelector('#lbBoard').innerHTML = `<div class="count">${esc(e.message)}</div>`;
      return;
    }
    if (!leaderboardBoards.some((b) => b.id === leaderboardBoardId)) leaderboardBoardId = leaderboardBoards[0].id;
    const tabs = host.querySelector('#lbTabs');
    leaderboardBoards.forEach((b) => {
      const t = el(`<button type="button" class="lb-tab${b.id === 'kings_queens' ? ' lb-tab-kq' : ''}" data-board="${esc(b.id)}">${b.emoji} ${esc(b.label)} <span class="count">(${b.rows.length})</span></button>`);
      t.addEventListener('click', () => { leaderboardBoardId = b.id; paintLeaderboard(); });
      tabs.appendChild(t);
    });
    paintLeaderboard();
  }

  function paintLeaderboard() {
    const box = document.getElementById('lbBoard');
    if (!box) return;
    const board = leaderboardBoards.find((b) => b.id === leaderboardBoardId);
    if (!board) return;
    const kq = board.id === 'kings_queens';
    document.querySelectorAll('#lbTabs .lb-tab').forEach((t) => t.classList.toggle('on', t.dataset.board === board.id));
    box.className = 'admin-card' + (kq ? ' lb-board lb-kq' : '');
    const head = kq
      ? '<th>Rank</th><th>User</th><th>Rating</th><th>Friends</th><th>Quizzes</th><th>Likes</th><th>Polls</th><th>Points</th>'
      : `<th>Rank</th><th>User</th><th>${esc(board.label)} points</th><th>Overall points</th>`;
    const cols = kq ? 8 : 4;
    box.innerHTML = `
      <h3 style="margin:0 0 4px">${board.emoji} ${esc(board.label)}</h3>
      <p class="count">${esc(board.description || '')}</p>
      <div class="table-scroll"><table class="users"><thead><tr>${head}</tr></thead><tbody id="lbRows"></tbody></table></div>
      <div id="lbPager"></div>`;
    const rowsEl = box.querySelector('#lbRows');
    if (!board.rows.length) {
      rowsEl.innerHTML = `<tr><td colspan="${cols}" class="count">${kq ? 'No ranked users yet.' : 'No one has points in this category yet.'}</td></tr>`;
      return;
    }
    const { slice, pager } = pageFor('leaderboard:' + board.id, board.rows, paintLeaderboard);
    const pts = (n) => `<strong${n < 0 ? ' style="color:var(--danger)"' : ''}>${n}</strong>`;
    slice.forEach((r) => {
      const user = `<td><strong>${esc(r.displayName)}</strong><div class="pill">@${esc(r.username)}</div></td>`;
      rowsEl.appendChild(el(kq ? `
        <tr>
          <td><strong>${r.rank === 1 ? '👑 ' : ''}#${r.rank}</strong></td>
          ${user}
          <td>${r.ratingAvg || '—'} (${r.ratingCount})</td>
          <td>${r.friends}</td>
          <td>${r.quizzes}</td>
          <td>${r.likes}</td>
          <td>${r.polls}</td>
          <td>${pts(r.points)}${r.penalty ? `<div class="pill" title="Deducted for stopped quizzes and reattempts">−${r.penalty}</div>` : ''}</td>
        </tr>` : `
        <tr>
          <td><strong>#${r.rank}</strong></td>
          ${user}
          <td>${pts(r.points)}</td>
          <td>${pts(r.totalPoints)}</td>
        </tr>`));
    });
    if (pager) box.querySelector('#lbPager').appendChild(pager);
  }

  /* ---- Organizations tab: colleges / universities / companies with their own
     dashboard page (getxmatch.com/<slug>) and private leaderboard (src/orgs.js) ---- */
  let orgData = null;

  async function renderOrgsTab() {
    const host = tabHost();
    host.innerHTML = '<div class="admin-card"><h2>Organizations</h2><p class="count">Loading…</p></div>';
    try { orgData = await api.get('/api/admin/orgs'); }
    catch (e) { if (e.status === 401) return renderLogin(true); host.innerHTML = `<div class="admin-card"><p class="msg error">${esc(e.message)}</p></div>`; return; }
    paintOrgs();
  }

  function orgKindLabel(k) { return { college: 'College', university: 'University', company: 'Company' }[k] || k; }

  function paintOrgs() {
    const host = tabHost();
    const list = orgData.orgs;
    host.innerHTML = `
      <div class="admin-card">
        <h2>Organizations <span class="count">(${list.length})</span></h2>
        <p class="count">Add a college, university or company to give it a private leaderboard dashboard at its own page address
          (<code>${esc(String(orgData.baseUrl || location.origin).replace(/^https?:\/\//, ''))}/name</code>). Members join it by typing the organization's <b>member code</b> in
          Edit profile (only they can see it). The organization's staff register on that page with the <b>signup key</b> shown here — send it to them.</p>
        <button class="primary small" id="orgAdd">+ Add organization</button>
      </div>
      <div id="orgEditor"></div>
      <div class="admin-card">
        <div class="table-scroll"><table class="users"><thead><tr>
          <th>Organization</th><th>Dashboard</th><th>Member code</th><th>Signup key</th><th>Members</th><th>Staff</th><th>Status</th><th></th>
        </tr></thead><tbody id="orgRows"></tbody></table></div>
        <div id="orgPager"></div>
      </div>`;
    host.querySelector('#orgAdd').addEventListener('click', () => renderOrgEditor(null));
    const rows = host.querySelector('#orgRows');
    if (!list.length) { rows.innerHTML = '<tr><td colspan="8" class="count">No organizations yet. Add the first one above.</td></tr>'; return; }
    const { slice, pager } = pageFor('orgs', list, paintOrgs);
    slice.forEach((o) => {
      const tr = el(`
        <tr>
          <td><strong>${esc(o.name)}</strong><div class="pill">${esc(orgKindLabel(o.kind))}</div></td>
          <td><a href="${esc(o.portalUrl)}" target="_blank" rel="noopener">${esc(o.portalUrl.replace(/^https?:\/\//, ''))}</a></td>
          <td><code>${esc(o.memberCode)}</code></td>
          <td><code>${esc(o.signupKey)}</code></td>
          <td>${o.members}</td>
          <td>${o.clients} / ${o.maxClients}</td>
          <td>${o.active ? '<span class="pill">Active</span>' : '<span class="pill danger-pill">Disabled</span>'}${o.signupOpen ? '' : '<div class="pill">Sign-up closed</div>'}</td>
          <td style="white-space:nowrap">
            <button class="ghost small" data-act="view">View</button>
            <button class="ghost small" data-act="edit">Edit</button>
          </td>
        </tr>`);
      tr.querySelector('[data-act="view"]').addEventListener('click', () => renderOrgDetail(o.id));
      tr.querySelector('[data-act="edit"]').addEventListener('click', () => renderOrgEditor(o));
      rows.appendChild(tr);
    });
    if (pager) host.querySelector('#orgPager').appendChild(pager);
  }

  function renderOrgEditor(o) {
    const box = document.getElementById('orgEditor');
    const isNew = !o;
    o = o || { kind: 'college', maxClients: 5, signupOpen: true, active: true };
    box.innerHTML = `
      <div class="admin-card">
        <h3 style="margin-top:0">${isNew ? 'Add organization' : 'Edit ' + esc(o.name)}</h3>
        <form id="orgForm">
          <div class="field-grid">
            <div><label>Name *</label><input name="name" maxlength="120" required value="${esc(o.name || '')}" placeholder="Swami Rama Himalayan University" /></div>
            <div><label>Type *</label><select name="kind" style="width:100%">${orgData.kinds.map((k) => `<option value="${k}"${k === o.kind ? ' selected' : ''}>${orgKindLabel(k)}</option>`).join('')}</select></div>
            <div><label>Page address *</label>
              <div style="display:flex;align-items:center;gap:6px"><span class="count">${esc(String(orgData.baseUrl || location.origin).replace(/^https?:\/\//, ''))}/</span><input name="slug" maxlength="30" required value="${esc(o.slug || '')}" placeholder="srhu" style="flex:1" /></div></div>
            <div><label>Member code <span class="count">(members type this; blank = page address in capitals)</span></label><input name="memberCode" maxlength="20" value="${esc(o.memberCode || '')}" placeholder="SRHU" style="text-transform:uppercase" /></div>
            <div><label>Contact email</label><input name="contactEmail" type="email" maxlength="200" value="${esc(o.contactEmail || '')}" placeholder="registrar@srhu.edu.in" /></div>
            <div><label>Staff email domains <span class="count">(optional, comma separated)</span></label><input name="allowedDomains" maxlength="300" value="${esc(o.allowedDomains || '')}" placeholder="srhu.edu.in" /></div>
            <div><label>Staff accounts allowed</label><input name="maxClients" type="number" min="1" max="500" value="${esc(o.maxClients)}" /></div>
          </div>
          <label>Internal notes <span class="count">(only admins see these)</span></label>
          <textarea name="notes" maxlength="2000" rows="2">${esc(o.notes || '')}</textarea>
          <label class="switch-row"><input type="checkbox" name="signupOpen"${o.signupOpen ? ' checked' : ''} /> <span>Staff sign-up open</span></label>
          <label class="switch-row"><input type="checkbox" name="active"${o.active ? ' checked' : ''} /> <span>Active (dashboard reachable, code accepted)</span></label>
          <div class="msg" id="orgMsg"></div>
          <div class="admin-item-actions">
            <button class="primary small" type="submit">${isNew ? 'Add organization' : 'Save changes'}</button>
            <button class="ghost small" type="button" id="orgCancel">Cancel</button>
            ${isNew ? '' : '<button class="ghost small" type="button" id="orgKey">New signup key</button><button class="danger small" type="button" id="orgDel">Delete</button>'}
          </div>
        </form>
      </div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const form = box.querySelector('#orgForm');
    const msg = box.querySelector('#orgMsg');
    const fail = (e) => { msg.textContent = e.message; msg.className = 'msg error'; };
    // Suggest the page address from the name while adding.
    if (isNew) {
      form.name.addEventListener('input', () => {
        if (form.slug.dataset.touched) return;
        const words = form.name.value.trim().split(/\s+/).filter(Boolean);
        form.slug.value = (words.length > 1 ? words.map((w) => w[0]).join('') : words[0] || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 30);
      });
      form.slug.addEventListener('input', () => { form.slug.dataset.touched = '1'; });
    }
    box.querySelector('#orgCancel').addEventListener('click', () => { box.innerHTML = ''; });
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const body = {
        name: form.name.value, kind: form.kind.value, slug: form.slug.value, memberCode: form.memberCode.value,
        contactEmail: form.contactEmail.value, allowedDomains: form.allowedDomains.value, maxClients: form.maxClients.value,
        notes: form.notes.value, signupOpen: form.signupOpen.checked, active: form.active.checked,
      };
      try {
        const out = isNew ? await api.post('/api/admin/orgs', body) : await api.put('/api/admin/orgs/' + o.id, body);
        orgData = await api.get('/api/admin/orgs');
        paintOrgs();
        renderOrgDetail(out.org.id);
      } catch (e) { fail(e); }
    });
    if (!isNew) {
      box.querySelector('#orgKey').addEventListener('click', async () => {
        if (!confirm('Create a new signup key? The current key stops working for new staff sign-ups. Existing staff accounts keep working.')) return;
        try { await api.post(`/api/admin/orgs/${o.id}/signup-key`, {}); orgData = await api.get('/api/admin/orgs'); paintOrgs(); renderOrgDetail(o.id); }
        catch (e) { fail(e); }
      });
      box.querySelector('#orgDel').addEventListener('click', async () => {
        if (!confirm(`Delete ${o.name}? Its dashboard and staff accounts are removed and its ${o.members} member(s) are unlinked (their profiles are kept). This cannot be undone.`)) return;
        try { await api.del('/api/admin/orgs/' + o.id); orgData = await api.get('/api/admin/orgs'); paintOrgs(); }
        catch (e) { fail(e); }
      });
    }
  }

  async function renderOrgDetail(id) {
    const box = document.getElementById('orgEditor');
    box.innerHTML = '<div class="admin-card"><p class="count">Loading…</p></div>';
    let d;
    try { d = await api.get('/api/admin/orgs/' + id); }
    catch (e) { box.innerHTML = `<div class="admin-card"><p class="msg error">${esc(e.message)}</p></div>`; return; }
    const o = d.org;
    const s = d.stats;
    const top = d.boards[0].rows.slice(0, 25);
    box.innerHTML = `
      <div class="admin-card">
        <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;align-items:flex-start">
          <div><h3 style="margin:0">${esc(o.name)} <span class="pill">${esc(o.kindLabel)}</span></h3>
            <p class="count" style="margin:4px 0">Dashboard: <a href="${esc(o.portalUrl)}" target="_blank" rel="noopener">${esc(o.portalUrl)}</a></p></div>
          <div class="admin-item-actions"><button class="ghost small" id="odEdit">Edit</button><button class="ghost small" id="odClose">Close</button></div>
        </div>
        <div class="org-kit">
          <div><div class="count">Member code — share with students / employees</div><code class="org-big">${esc(o.memberCode)}</code></div>
          <div><div class="count">Signup key — send only to the organization's staff</div><code class="org-big">${esc(o.signupKey)}</code></div>
          <div><button class="ghost small" id="odCopy">Copy onboarding message</button></div>
        </div>
        <p class="count">${s.members} linked member(s) · ${s.activeWeek} active this week · ${s.newThisMonth} joined in 30 days · average ${s.averagePoints} points · ${d.clients.length}/${o.maxClients} staff account(s)</p>

        <h4>Staff accounts</h4>
        <div class="table-scroll"><table class="users"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Last login</th><th></th></tr></thead><tbody id="odClients"></tbody></table></div>

        <h4>Leaderboard (top 25 of ${s.members})</h4>
        <div class="table-scroll"><table class="users"><thead><tr><th>Rank</th><th>Member</th><th>Points</th><th>Site rank</th><th>Quizzes</th><th>Joined</th></tr></thead><tbody>
          ${top.length ? top.map((r) => `<tr><td><strong>#${r.rank}</strong></td><td><strong>${esc(r.displayName)}</strong><div class="pill">@${esc(r.username)}</div></td><td><strong>${r.points}</strong></td><td>#${r.globalRank}</td><td>${r.quizzes}</td><td>${r.joinedAt ? esc(new Date(r.joinedAt).toLocaleDateString()) : '—'}</td></tr>`).join('')
            : '<tr><td colspan="6" class="count">No members have entered this code yet.</td></tr>'}
        </tbody></table></div>

        ${d.blocked.length ? `<h4>Removed by the organization</h4><div id="odBlocked"></div>` : ''}
        <div class="msg" id="odMsg"></div>
      </div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const msg = box.querySelector('#odMsg');
    const fail = (e) => { msg.textContent = e.message; msg.className = 'msg error'; };
    box.querySelector('#odClose').addEventListener('click', () => { box.innerHTML = ''; });
    box.querySelector('#odEdit').addEventListener('click', () => renderOrgEditor(o));
    box.querySelector('#odCopy').addEventListener('click', async () => {
      const text = `Your getxmatch leaderboard dashboard is ready.\n\n` +
        `Dashboard: ${o.portalUrl}\nSignup key (for your staff only): ${o.signupKey}\n\n` +
        `Ask your ${o.kind === 'company' ? 'employees' : 'students'} to open getxmatch → Profile → Edit profile and enter the code ${o.memberCode} in "College / University / Company code". ` +
        `They will then appear on your leaderboard.`;
      try { await navigator.clipboard.writeText(text); msg.textContent = 'Onboarding message copied.'; msg.className = 'msg ok'; }
      catch (_e) { prompt('Copy this message:', text); }
    });
    const paintClients = (clients) => {
      const tb = box.querySelector('#odClients');
      tb.innerHTML = clients.length ? '' : '<tr><td colspan="5" class="count">Nobody has signed up yet. Send the dashboard link and signup key to the organization.</td></tr>';
      clients.forEach((c) => {
        const tr = el(`<tr${c.disabled ? ' style="opacity:.55"' : ''}>
          <td><strong>${esc(c.name)}</strong>${c.designation ? `<div class="count">${esc(c.designation)}${c.department ? ' · ' + esc(c.department) : ''}</div>` : ''}</td>
          <td>${esc(c.email)}${c.phone ? `<div class="count">${esc(c.phone)}</div>` : ''}</td>
          <td>${c.role === 'owner' ? '⭐ Owner' : 'Viewer'}${c.disabled ? ' <span class="pill danger-pill">Disabled</span>' : ''}</td>
          <td>${c.lastLoginAt ? esc(fmtDate(c.lastLoginAt)) : '—'}</td>
          <td style="white-space:nowrap">
            ${c.role === 'owner' ? '' : '<button class="ghost small" data-a="owner">Make owner</button>'}
            <button class="ghost small" data-a="pw">Set password</button>
            <button class="ghost small" data-a="toggle">${c.disabled ? 'Enable' : 'Disable'}</button>
            <button class="danger small" data-a="del">Remove</button>
          </td></tr>`);
        const put = async (body) => { try { paintClients((await api.put(`/api/admin/orgs/${o.id}/clients/${c.id}`, body)).clients); msg.textContent = 'Saved.'; msg.className = 'msg ok'; } catch (e) { fail(e); } };
        const ownerBtn = tr.querySelector('[data-a="owner"]');
        if (ownerBtn) ownerBtn.addEventListener('click', () => put({ role: 'owner' }));
        tr.querySelector('[data-a="pw"]').addEventListener('click', () => {
          const pw = prompt(`New password for ${c.email} (at least 8 characters). Tell them the new password yourself.`);
          if (pw) put({ newPassword: pw });
        });
        tr.querySelector('[data-a="toggle"]').addEventListener('click', () => put({ disabled: !c.disabled }));
        tr.querySelector('[data-a="del"]').addEventListener('click', async () => {
          if (!confirm(`Remove ${c.email}'s staff account? They can sign up again only with the signup key.`)) return;
          try { paintClients((await api.del(`/api/admin/orgs/${o.id}/clients/${c.id}`)).clients); } catch (e) { fail(e); }
        });
        tb.appendChild(tr);
      });
    };
    paintClients(d.clients);
    const bl = box.querySelector('#odBlocked');
    if (bl) {
      d.blocked.forEach((b) => {
        const row = el(`<div class="admin-item" style="display:flex;justify-content:space-between;align-items:center"><span><strong>${esc(b.displayName)}</strong> <span class="pill">@${esc(b.username)}</span></span><button class="ghost small">Allow again</button></div>`);
        row.querySelector('button').addEventListener('click', async () => {
          try { await api.post(`/api/admin/orgs/${o.id}/members/${encodeURIComponent(b.username)}/restore`, {}); row.remove(); } catch (e) { fail(e); }
        });
        bl.appendChild(row);
      });
    }
  }

  boot();
})();
