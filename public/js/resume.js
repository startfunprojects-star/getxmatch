// "My Resume" editor (server side: src/resume.js, src/routes/resume.js).
//
// window.gxResume.mountCard(el, { onBack })  — the "My Resume" card on the
//   member's own profile (status + Edit / Print / PDF);
// window.gxResume.open({ onBack })           — the full editor in #main: a
//   form on the left, a live A4/Letter preview on the right (the real print
//   view in an iframe), autosaved as the member types.
//
// Printing goes through /resume/print — a standalone page without protect.js,
// so it works for the owner even while printing is restricted on the site.
(function () {
  'use strict';

  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
  const toast = (msg) => window.alert(msg);

  /* ---------- field definitions for each list section ---------- */
  const T = 'text', M = 'month', A = 'area', C = 'check', S = 'select', U = 'url', E = 'email', L = 'lines';
  const PRESENT = { experience: 'I currently work here', education: 'I’m currently studying here', projects: 'Ongoing', volunteer: 'I currently volunteer here', memberships: 'Current member' };
  const LISTS = {
    experience: {
      add: 'Add position', icon: '💼', head: (it) => [it.title, it.company],
      fields: [['title', 'Job title', T, 'e.g. Senior Software Engineer'], ['company', 'Company / employer', T], ['location', 'Location', T, 'City, Country'],
        ['start', 'Start', M], ['end', 'End', M], ['current', PRESENT.experience, C],
        ['bullets', 'Key achievements', L, 'One per line — start with a verb and include results, e.g. “Cut page-load time by 40%…”']],
    },
    education: {
      add: 'Add education', icon: '🎓', head: (it) => [[it.degree, it.field].filter(Boolean).join(', '), it.institution],
      fields: [['degree', 'Degree / qualification', T, 'e.g. Master of Science'], ['field', 'Field of study', T, 'e.g. Computer Science'],
        ['institution', 'Institution', T], ['location', 'Location', T, 'City, Country'], ['start', 'Start', M], ['end', 'End (or expected)', M],
        ['current', PRESENT.education, C], ['grade', 'Grade / GPA', T, 'e.g. First Class Honours, GPA 3.8/4.0'],
        ['highlights', 'Highlights', L, 'Thesis, honours, relevant coursework — one per line']],
    },
    skills: {
      add: 'Add skill', icon: '🛠️', head: (it) => [it.name, it.group], compact: true,
      fields: [['name', 'Skill', T, 'e.g. Python'], ['group', 'Group', T, 'e.g. Technical, Soft skills, Tools'], ['level', 'Level (optional)', S, 'skillLevels']],
    },
    languages: {
      add: 'Add language', icon: '🌐', head: (it) => [it.name], compact: true,
      fields: [['name', 'Language', T, 'e.g. English'], ['level', 'Proficiency (CEFR)', S, 'languageLevels']],
    },
    certifications: {
      add: 'Add certification', icon: '📜', head: (it) => [it.name, it.issuer],
      fields: [['name', 'Certification', T, 'e.g. PMP, AWS Solutions Architect'], ['issuer', 'Issuing organisation', T], ['date', 'Issued', M],
        ['expires', 'Expires (optional)', M], ['credentialId', 'Credential ID', T], ['url', 'Credential URL', U, 'https://…']],
    },
    projects: {
      add: 'Add project', icon: '🚀', head: (it) => [it.name, it.role],
      fields: [['name', 'Project name', T], ['role', 'Your role', T], ['url', 'Link', U, 'https://…'], ['start', 'Start', M], ['end', 'End', M],
        ['current', PRESENT.projects, C], ['description', 'Short description', A], ['bullets', 'Highlights', L, 'One per line']],
    },
    awards: {
      add: 'Add award', icon: '🏅', head: (it) => [it.title, it.issuer],
      fields: [['title', 'Award / honour', T], ['issuer', 'Awarded by', T], ['date', 'Date', M], ['description', 'Description (optional)', A]],
    },
    publications: {
      add: 'Add publication', icon: '📚', head: (it) => [it.title, it.publisher],
      fields: [['title', 'Title', T], ['authors', 'Authors', T, 'e.g. A. Sharma, J. Doe'], ['publisher', 'Journal / publisher / conference', T],
        ['date', 'Date', M], ['url', 'Link / DOI', U, 'https://…'], ['description', 'Summary (optional)', A]],
    },
    volunteer: {
      add: 'Add volunteer role', icon: '🤝', head: (it) => [it.role, it.organization],
      fields: [['role', 'Role', T], ['organization', 'Organisation', T], ['location', 'Location', T], ['start', 'Start', M], ['end', 'End', M],
        ['current', PRESENT.volunteer, C], ['bullets', 'What you did', L, 'One per line']],
    },
    memberships: {
      add: 'Add membership', icon: '🏛️', head: (it) => [it.organization, it.role], compact: true,
      fields: [['organization', 'Organisation', T, 'e.g. IEEE'], ['role', 'Membership / role', T, 'e.g. Senior Member'], ['start', 'Since', M], ['end', 'Until', M], ['current', PRESENT.memberships, C]],
    },
    references: {
      add: 'Add reference', icon: '☎️', head: (it) => [it.name, [it.title, it.company].filter(Boolean).join(', ')],
      fields: [['name', 'Name', T], ['title', 'Job title', T], ['company', 'Company', T], ['relationship', 'Relationship', T, 'e.g. Former manager'],
        ['email', 'Email', E], ['phone', 'Phone', T]],
    },
  };
  const SECTION_ICONS = { summary: '📝', interests: '✨' };
  const ACCENT_NAMES = { navy: 'Navy', charcoal: 'Charcoal', burgundy: 'Burgundy', teal: 'Teal', forest: 'Forest', black: 'Black' };

  /* ---------- state ---------- */
  let data = null;      // the resume being edited
  let opts = null;      // server options (levels, accents, titles)
  let photo = null;     // photo URL
  let profileUrl = '';  // getxmatch profile link (always on the resume)
  let root = null;      // editor element
  let saveTimer = null;
  let saving = null;    // in-flight save promise
  let dirty = false;

  const getPath = (path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), data);
  function setPath(path, value) {
    const keys = path.split('.');
    let o = data;
    for (let i = 0; i < keys.length - 1; i++) {
      if (o[keys[i]] == null) o[keys[i]] = {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = value;
  }

  /* ---------- saving + preview ---------- */
  function setStatus(text, cls) {
    const s = root && root.querySelector('#rzStatus');
    if (s) { s.textContent = text; s.className = 'rz-status ' + (cls || ''); }
  }
  function changed() {
    dirty = true;
    setStatus('Unsaved changes…', 'pending');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 700);
  }
  async function save() {
    clearTimeout(saveTimer);
    if (!dirty) return saving || undefined;
    if (saving) { await saving.catch(() => {}); return save(); }
    dirty = false;
    setStatus('Saving…', 'pending');
    saving = window.api.put('/api/resume', { resume: data });
    try {
      await saving;
      setStatus('All changes saved', 'ok');
      refreshPreview();
    } catch (e) {
      dirty = true;
      setStatus('Not saved — ' + e.message, 'err');
      throw e;
    } finally { saving = null; }
  }
  async function flush() {
    try { await save(); return true; } catch (_e) { toast('Your resume could not be saved. Please try again.'); return false; }
  }

  function refreshPreview() {
    const frame = root && root.querySelector('#rzFrame');
    if (!frame) return;
    frame.src = '/resume/print?embed=1&t=' + Date.now();
  }
  function fitPreview() {
    const box = root && root.querySelector('#rzPaper');
    const frame = root && root.querySelector('#rzFrame');
    if (!box || !frame) return;
    const pageW = data.style.paper === 'Letter' ? 816 : 794; // CSS px at 96 dpi
    const avail = box.parentElement.clientWidth;
    const scale = Math.min(1, avail / pageW);
    let h = 1123;
    try { h = Math.max(frame.contentDocument.documentElement.scrollHeight, data.style.paper === 'Letter' ? 1056 : 1123); } catch (_e) { /* not loaded */ }
    frame.style.width = pageW + 'px';
    frame.style.height = h + 'px';
    frame.style.transform = `scale(${scale})`;
    box.style.width = pageW * scale + 'px';
    box.style.height = h * scale + 'px';
  }

  // Open the tab right away (still inside the click, so it isn't blocked as a
  // popup), then point it at the print view once pending edits are saved.
  function printResume() {
    const w = window.open('', '_blank');
    flush().then((ok) => {
      if (!w) return;
      if (ok) w.location.href = '/resume/print?print=1'; else w.close();
    });
  }
  function downloadPdf() {
    flush().then((ok) => {
      if (!ok) return;
      const a = document.createElement('a');
      a.href = '/api/resume/pdf';
      a.download = '';
      document.body.appendChild(a);
      a.click();
      a.remove();
    });
  }

  /* ---------- form building blocks ---------- */
  function input(path, label, type, extra) {
    const v = getPath(path);
    const id = 'rz_' + path.replace(/\./g, '_');
    if (type === C) {
      return `<label class="rz-check"><input type="checkbox" id="${id}" data-k="${path}"${v ? ' checked' : ''}> ${esc(label)}</label>`;
    }
    const ph = extra && type !== S ? ` placeholder="${esc(extra)}"` : '';
    let control;
    if (type === A || type === L) {
      const val = Array.isArray(v) ? v.join('\n') : (v || '');
      control = `<textarea id="${id}" data-k="${path}"${type === L ? ' data-lines="1"' : ''} rows="${type === L ? 4 : 3}"${ph}>${esc(val)}</textarea>`;
    } else if (type === S) {
      const list = opts[extra] || [];
      const labels = extra === 'languageLevels' ? opts.languageLabels : {};
      control = `<select id="${id}" data-k="${path}">${list.map((o) =>
        `<option value="${esc(o)}"${o === (v || '') ? ' selected' : ''}>${esc(o ? (labels[o] || o) : '—')}</option>`).join('')}</select>`;
    } else {
      const t = type === M ? 'month' : type === U ? 'url' : type === E ? 'email' : 'text';
      control = `<input type="${t}" id="${id}" data-k="${path}" value="${esc(v || '')}"${ph}${t === 'month' ? ' placeholder="YYYY-MM"' : ''}>`;
    }
    return `<div class="rz-field rz-f-${type}"><label for="${id}">${esc(label)}</label>${control}</div>`;
  }

  function itemHtml(kind, i, open) {
    const def = LISTS[kind];
    const it = data[kind][i];
    const [a, b] = def.head(it);
    const n = data[kind].length;
    const title = a || b ? `<b>${esc(a || b)}</b>${a && b ? ` <span>· ${esc(b)}</span>` : ''}` : '<span class="rz-untitled">New entry</span>';
    return `<details class="rz-item${def.compact ? ' compact' : ''}" data-kind="${kind}" data-i="${i}"${open ? ' open' : ''}>
      <summary><span class="rz-item-title">${title}</span>
        <span class="rz-item-tools">
          <button type="button" class="rz-icon" data-act="up" title="Move up" aria-label="Move up"${i === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" class="rz-icon" data-act="down" title="Move down" aria-label="Move down"${i === n - 1 ? ' disabled' : ''}>↓</button>
          <button type="button" class="rz-icon danger" data-act="remove" title="Remove" aria-label="Remove">✕</button>
        </span></summary>
      <div class="rz-grid">${def.fields.map(([f, label, type, extra]) => input(`${kind}.${i}.${f}`, label, type, extra)).join('')}</div>
    </details>`;
  }

  function sectionBody(key) {
    if (key === 'summary') {
      return `${input('summary', 'Professional summary', A, '3–5 lines: who you are, your years of experience, key strengths and what you’re looking for.')}
        <p class="hint rz-tip">Tip: lead with your title and years of experience, then two or three measurable achievements.</p>`;
    }
    if (key === 'interests') {
      return `<div class="rz-field"><label for="rz_interests">Interests</label>
        <input type="text" id="rz_interests" data-k="interests" data-csv="1" value="${esc((data.interests || []).join(', '))}" placeholder="Separate with commas — e.g. Marathon running, Chess, Photography"></div>`;
    }
    const def = LISTS[key];
    let extra = '';
    if (key === 'references') {
      extra = `<label class="rz-check rz-onrequest"><input type="checkbox" data-k="referencesOnRequest"${data.referencesOnRequest ? ' checked' : ''}> Show “References available on request” instead of listing them</label>`;
    }
    return `${extra}<div class="rz-items" data-list="${key}">${(data[key] || []).map((_, i) => itemHtml(key, i, false)).join('')}</div>
      <button type="button" class="ghost small rz-add" data-add="${key}">＋ ${esc(def.add)}</button>
      ${key === 'skills' ? '<datalist id="rzSkillGroups"><option value="Technical"><option value="Soft skills"><option value="Tools & software"><option value="Languages & frameworks"><option value="Management"></datalist>' : ''}`;
  }

  function countOf(key) {
    if (key === 'summary') return data.summary ? '' : 'empty';
    if (key === 'interests') return String((data.interests || []).length || '');
    const n = (data[key] || []).length;
    return n ? String(n) : '';
  }

  function sectionHtml(key, idx, total) {
    const icon = SECTION_ICONS[key] || LISTS[key].icon;
    const on = data.visible[key] !== false;
    const count = countOf(key);
    return `<details class="rz-sec${on ? '' : ' is-hidden'}" data-sec="${key}">
      <summary>
        <span class="rz-sec-title">${icon} ${esc(opts.sections[key])}${count && count !== 'empty' ? ` <span class="rz-count">${count}</span>` : ''}</span>
        <span class="rz-sec-tools">
          <label class="rz-switch" title="${on ? 'Shown on your resume' : 'Hidden from your resume'}"><input type="checkbox" data-vis="${key}"${on ? ' checked' : ''}><span></span><em>${on ? 'Shown' : 'Hidden'}</em></label>
          <button type="button" class="rz-icon" data-secmove="up" title="Move section up" aria-label="Move section up"${idx === 0 ? ' disabled' : ''}>↑</button>
          <button type="button" class="rz-icon" data-secmove="down" title="Move section down" aria-label="Move section down"${idx === total - 1 ? ' disabled' : ''}>↓</button>
        </span>
      </summary>
      <div class="rz-sec-body">${sectionBody(key)}</div>
    </details>`;
  }

  function headerBlock() {
    const p = data.personal;
    const accents = Object.keys(opts.accents).map((k) => `<label class="rz-swatch" title="${ACCENT_NAMES[k] || k}">
      <input type="radio" name="rzAccent" data-k="style.accent" value="${k}"${data.style.accent === k ? ' checked' : ''}>
      <span style="background:${opts.accents[k]}"></span></label>`).join('');
    return `<section class="rz-sec rz-fixed" data-sec="personal">
      <div class="rz-sec-head"><span class="rz-sec-title">👤 Personal &amp; contact details</span></div>
      <div class="rz-sec-body">
        <div class="rz-photo-row">
          <div class="rz-photo" id="rzPhoto">${photo ? `<img src="${esc(photo)}" alt="Resume photo">` : '<span>No photo</span>'}</div>
          <div class="rz-photo-actions">
            <div class="rz-photo-btns">
              <button type="button" class="ghost small" id="rzPhotoPick">${photo ? '🔄 Change photo' : '📷 Upload photo'}</button>
              ${photo ? '<button type="button" class="ghost small" id="rzPhotoRemove">Remove</button>' : ''}
              <input type="file" id="rzPhotoFile" accept="image/jpeg,image/png,image/webp" hidden>
            </div>
            <label class="rz-check"><input type="checkbox" data-k="personal.showPhoto"${p.showPhoto ? ' checked' : ''}> Show photo on my resume</label>
            <p class="hint">A professional head-and-shoulders photo. Common in Europe, Asia and the Middle East; usually left off in the US, UK and Canada.</p>
          </div>
        </div>
        <div class="rz-grid">
          ${input('personal.fullName', 'Full name', T, 'e.g. Priya Sharma')}
          ${input('personal.headline', 'Professional headline / title', T, 'e.g. Product Manager · B2B SaaS')}
          ${input('personal.email', 'Email', E, 'name@example.com')}
          ${input('personal.phone', 'Phone', T, '+91 98765 43210')}
          ${input('personal.location', 'City, Country', T, 'e.g. Dehradun, India')}
          ${input('personal.linkedin', 'LinkedIn', U, 'linkedin.com/in/your-name')}
          ${input('personal.website', 'Website / portfolio', U, 'your-site.com')}
          ${input('personal.github', 'GitHub / other profile', U, 'github.com/your-name')}
        </div>
        <div class="rz-links" id="rzLinks">${(p.links || []).map((l, i) => `<div class="rz-link-row">
            <input type="text" data-k="personal.links.${i}.label" value="${esc(l.label)}" placeholder="Label (e.g. Behance)" aria-label="Link label">
            <input type="url" data-k="personal.links.${i}.url" value="${esc(l.url)}" placeholder="https://…" aria-label="Link URL">
            <button type="button" class="rz-icon danger" data-rmlink="${i}" title="Remove link" aria-label="Remove link">✕</button></div>`).join('')}</div>
        ${(p.links || []).length < 6 ? '<button type="button" class="ghost small rz-add" id="rzAddLink">＋ Add another link</button>' : ''}
        <p class="hint rz-gx-note">🔳 Your getxmatch profile QR code and link${profileUrl ? ` (<b>${esc(profileUrl.replace(/^https?:\/\//, ''))}</b>)` : ''} are always printed on your resume.</p>
        <div class="rz-personal">
          <label class="rz-check"><input type="checkbox" data-k="personal.showPersonal" id="rzShowPersonal"${p.showPersonal ? ' checked' : ''}> Include personal details (date of birth, nationality)</label>
          <p class="hint">Off by default — expected in some countries (e.g. parts of Europe, the Middle East, South Asia) but best left out in the US, UK, Canada and Australia.</p>
          <div class="rz-grid${p.showPersonal ? '' : ' hidden'}" id="rzPersonalFields">
            <div class="rz-field"><label for="rz_dob">Date of birth</label><input type="date" id="rz_dob" data-k="personal.dob" value="${esc(p.dob)}"></div>
            ${input('personal.nationality', 'Nationality', T)}
          </div>
        </div>
      </div>
    </section>
    <section class="rz-sec rz-fixed" data-sec="style">
      <div class="rz-sec-head"><span class="rz-sec-title">🎨 Layout</span></div>
      <div class="rz-sec-body rz-style">
        <div class="rz-field"><label for="rz_paper">Paper size</label><select id="rz_paper" data-k="style.paper">
          <option value="A4"${data.style.paper === 'A4' ? ' selected' : ''}>A4 (international)</option>
          <option value="Letter"${data.style.paper === 'Letter' ? ' selected' : ''}>US Letter</option></select></div>
        <div class="rz-field"><label for="rz_font">Typeface</label><select id="rz_font" data-k="style.font">
          <option value="serif"${data.style.font === 'serif' ? ' selected' : ''}>Classic serif</option>
          <option value="sans"${data.style.font === 'sans' ? ' selected' : ''}>Modern sans-serif</option></select></div>
        <div class="rz-field"><span class="rz-label">Accent colour</span><div class="rz-swatches">${accents}</div></div>
      </div>
    </section>`;
  }

  function sectionsHtml() {
    return data.order.map((k, i) => sectionHtml(k, i, data.order.length)).join('');
  }

  function rerenderSections(openKeys) {
    const wrap = root.querySelector('#rzSections');
    const open = openKeys || [...wrap.querySelectorAll('.rz-sec[open]')].map((d) => d.dataset.sec);
    wrap.innerHTML = sectionsHtml();
    open.forEach((k) => { const d = wrap.querySelector(`.rz-sec[data-sec="${k}"]`); if (d) d.open = true; });
  }
  function rerenderList(kind, openIndex) {
    const box = root.querySelector(`.rz-items[data-list="${kind}"]`);
    if (!box) return;
    const open = new Set([...box.querySelectorAll('.rz-item[open]')].map((d) => +d.dataset.i));
    box.innerHTML = data[kind].map((_, i) => itemHtml(kind, i, i === openIndex || (openIndex == null && open.has(i)))).join('');
    const sec = box.closest('.rz-sec');
    const c = countOf(kind);
    const title = sec.querySelector('.rz-sec-title');
    let badge = title.querySelector('.rz-count');
    if (c && !badge) { badge = el('<span class="rz-count"></span>'); title.append(' ', badge); }
    if (badge) { if (c) badge.textContent = c; else badge.remove(); }
  }
  function rerenderHeader() {
    const wrap = root.querySelector('#rzHeader');
    wrap.innerHTML = headerBlock();
  }

  /* ---------- photo crop ---------- */
  function cropPhoto(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onerror = () => { URL.revokeObjectURL(url); toast('That file could not be opened as a photo.'); resolve(null); };
      img.onload = () => {
        const V = 280; // viewport (CSS px)
        const base = Math.max(V / img.width, V / img.height);
        let zoom = 1;
        let x = (V - img.width * base) / 2;
        let y = (V - img.height * base) / 2;
        const modal = el(`<div class="rz-modal" role="dialog" aria-modal="true" aria-label="Crop your photo">
          <div class="rz-modal-card">
            <h3>Position your photo</h3>
            <p class="hint">Drag to move, use the slider to zoom. Head and shoulders, centred, works best.</p>
            <div class="rz-crop" style="width:${V}px;height:${V}px"><canvas width="${V * 2}" height="${V * 2}" style="width:${V}px;height:${V}px"></canvas></div>
            <label class="rz-zoom">Zoom <input type="range" min="1" max="4" step="0.01" value="1"></label>
            <div class="rz-modal-actions"><button type="button" class="ghost" data-x="cancel">Cancel</button><button type="button" class="primary" data-x="ok">Use photo</button></div>
          </div></div>`);
        document.body.appendChild(modal);
        const cv = modal.querySelector('canvas');
        const ctx = cv.getContext('2d');
        const clamp = () => {
          const w = img.width * base * zoom, h = img.height * base * zoom;
          x = Math.min(0, Math.max(V - w, x));
          y = Math.min(0, Math.max(V - h, y));
        };
        const draw = () => {
          clamp();
          ctx.setTransform(2, 0, 0, 2, 0, 0);
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, V, V);
          ctx.drawImage(img, x, y, img.width * base * zoom, img.height * base * zoom);
        };
        draw();
        let drag = null;
        cv.addEventListener('pointerdown', (e) => { drag = { px: e.clientX, py: e.clientY, x, y }; cv.setPointerCapture(e.pointerId); });
        cv.addEventListener('pointermove', (e) => { if (!drag) return; x = drag.x + e.clientX - drag.px; y = drag.y + e.clientY - drag.py; draw(); });
        cv.addEventListener('pointerup', () => { drag = null; });
        const range = modal.querySelector('input[type=range]');
        range.addEventListener('input', () => {
          const z = parseFloat(range.value);
          const c = V / 2; // zoom around the centre
          x = c - (c - x) * (z / zoom); y = c - (c - y) * (z / zoom);
          zoom = z; draw();
        });
        const close = (out) => { modal.remove(); URL.revokeObjectURL(url); resolve(out); };
        modal.querySelector('[data-x=cancel]').addEventListener('click', () => close(null));
        modal.addEventListener('click', (e) => { if (e.target === modal) close(null); });
        modal.querySelector('[data-x=ok]').addEventListener('click', () => {
          const out = document.createElement('canvas');
          out.width = out.height = 600;
          const o = out.getContext('2d');
          const k = 600 / V;
          o.fillStyle = '#fff'; o.fillRect(0, 0, 600, 600);
          o.drawImage(img, x * k, y * k, img.width * base * zoom * k, img.height * base * zoom * k);
          out.toBlob((b) => close(b), 'image/jpeg', 0.92);
        });
      };
      img.src = url;
    });
  }

  async function uploadPhoto(file) {
    const blob = await cropPhoto(file);
    if (!blob) return;
    const fd = new FormData();
    fd.append('photo', blob, 'resume-photo.jpg');
    setStatus('Uploading photo…', 'pending');
    try {
      const r = await window.api.postForm('/api/resume/photo', fd);
      photo = r.photo;
      rerenderHeader();
      setStatus('Photo saved', 'ok');
      refreshPreview();
    } catch (e) {
      setStatus('Photo not saved', 'err');
      toast(e.message);
    }
  }

  /* ---------- events ---------- */
  function onInput(e) {
    const t = e.target;
    if (t.dataset.vis) return; // handled on change
    const k = t.dataset.k;
    if (!k) return;
    let v;
    if (t.type === 'checkbox') v = t.checked;
    else if (t.dataset.lines) v = t.value.split('\n');
    else if (t.dataset.csv) v = t.value.split(',').map((s) => s.trim()).filter(Boolean);
    else v = t.value;
    setPath(k, v);
    if (k === 'personal.showPersonal') root.querySelector('#rzPersonalFields').classList.toggle('hidden', !v);
    // "Current" ticks clear and lock the end date.
    const m = /^(\w+)\.(\d+)\.current$/.exec(k);
    if (m) {
      const end = root.querySelector(`[data-k="${m[1]}.${m[2]}.end"]`);
      if (end) { end.disabled = v; if (v) { end.value = ''; setPath(`${m[1]}.${m[2]}.end`, ''); } }
    }
    // Keep the collapsed item's title in sync.
    const item = t.closest('.rz-item');
    if (item) {
      const it = data[item.dataset.kind][+item.dataset.i];
      const [a, b] = LISTS[item.dataset.kind].head(it);
      item.querySelector('.rz-item-title').innerHTML = a || b
        ? `<b>${esc(a || b)}</b>${a && b ? ` <span>· ${esc(b)}</span>` : ''}` : '<span class="rz-untitled">New entry</span>';
    }
    if (k.startsWith('style.') && k === 'style.paper') fitPreview();
    changed();
  }

  function onClick(e) {
    const b = e.target.closest('button, [data-vis]');
    if (!b || !root.contains(b)) return;
    if (b.dataset.vis) return;
    const act = b.dataset.act;
    if (act) {
      e.preventDefault();
      const item = b.closest('.rz-item');
      const kind = item.dataset.kind;
      const i = +item.dataset.i;
      const list = data[kind];
      if (act === 'remove') {
        const [a, bb] = LISTS[kind].head(list[i]);
        if ((a || bb) && !confirm(`Remove “${a || bb}”?`)) return;
        list.splice(i, 1);
        rerenderList(kind, -1);
      } else {
        const j = act === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        rerenderList(kind, null);
      }
      changed();
      return;
    }
    if (b.dataset.add) {
      const kind = b.dataset.add;
      const blank = {};
      LISTS[kind].fields.forEach(([f, , type]) => { blank[f] = type === C ? false : type === L ? [] : ''; });
      data[kind].push(blank);
      rerenderList(kind, data[kind].length - 1);
      const first = root.querySelector(`.rz-item[data-kind="${kind}"][data-i="${data[kind].length - 1}"] input, .rz-item[data-kind="${kind}"][data-i="${data[kind].length - 1}"] select`);
      if (first) first.focus();
      if (kind === 'skills') root.querySelectorAll('[data-k$=".group"]').forEach((g) => { if (g.dataset.k.startsWith('skills.')) g.setAttribute('list', 'rzSkillGroups'); });
      return;
    }
    if (b.dataset.secmove) {
      e.preventDefault();
      const key = b.closest('.rz-sec').dataset.sec;
      const i = data.order.indexOf(key);
      const j = b.dataset.secmove === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= data.order.length) return;
      [data.order[i], data.order[j]] = [data.order[j], data.order[i]];
      rerenderSections();
      const moved = root.querySelector(`.rz-sec[data-sec="${key}"] [data-secmove="${b.dataset.secmove}"]`);
      if (moved && !moved.disabled) moved.focus();
      changed();
      return;
    }
    if (b.id === 'rzAddLink') {
      data.personal.links = data.personal.links || [];
      data.personal.links.push({ label: '', url: '' });
      rerenderHeader();
      const rows = root.querySelectorAll('.rz-link-row input');
      if (rows.length) rows[rows.length - 2].focus();
      return;
    }
    if (b.dataset.rmlink != null) {
      data.personal.links.splice(+b.dataset.rmlink, 1);
      rerenderHeader();
      changed();
      return;
    }
    if (b.id === 'rzPhotoPick') { root.querySelector('#rzPhotoFile').click(); return; }
    if (b.id === 'rzPhotoRemove') {
      if (!confirm('Remove your resume photo?')) return;
      window.api.del('/api/resume/photo').then(() => { photo = null; rerenderHeader(); refreshPreview(); }).catch((err) => toast(err.message));
    }
  }

  function onChange(e) {
    const t = e.target;
    if (t.id === 'rzPhotoFile' && t.files && t.files[0]) { uploadPhoto(t.files[0]); t.value = ''; return; }
    if (t.dataset.vis) {
      const key = t.dataset.vis;
      data.visible[key] = t.checked;
      const sec = t.closest('.rz-sec');
      sec.classList.toggle('is-hidden', !t.checked);
      const em = t.parentElement.querySelector('em');
      if (em) em.textContent = t.checked ? 'Shown' : 'Hidden';
      t.parentElement.title = t.checked ? 'Shown on your resume' : 'Hidden from your resume';
      changed();
      return;
    }
    // Radios + selects + date inputs report on change.
    if (t.type === 'radio' || t.tagName === 'SELECT' || t.type === 'date' || t.type === 'month') onInput(e);
  }

  /* ---------- the editor ---------- */
  async function open(options) {
    const o = options || {};
    const main = document.getElementById('main');
    const shell = document.getElementById('shell');
    if (shell) shell.classList.add('viewing-main');
    const mobileTitle = document.getElementById('mobileBarTitle');
    if (mobileTitle) mobileTitle.textContent = 'My Resume';
    main.innerHTML = '<div class="empty-main">Loading your resume…</div>';
    let r;
    try { r = await window.api.get('/api/resume'); } catch (e) { main.innerHTML = `<div class="empty-main">${esc(e.message)}</div>`; return; }
    data = r.resume; opts = r.options; photo = r.photo; profileUrl = r.profileUrl || ''; dirty = false;
    if (!r.saved) { dirty = true; } // first visit: save the prefill so the preview shows it
    root = el(`<div class="rz" id="rz">
      <div class="rz-bar">
        <button type="button" class="ghost small" id="rzBack">← Profile</button>
        <div class="rz-bar-title"><h2>📄 My Resume</h2><span class="rz-status ok" id="rzStatus">${r.saved ? 'All changes saved' : 'New resume'}</span></div>
        <div class="rz-bar-actions">
          <button type="button" class="ghost small rz-only-narrow" id="rzToggle">👁 Preview</button>
          <button type="button" class="ghost small" id="rzPrint" title="Open the print view and print">🖨 Print</button>
          <button type="button" class="primary small" id="rzPdf" title="Download your resume as a PDF file">⬇ Download PDF</button>
        </div>
      </div>
      <div class="rz-layout">
        <div class="rz-form">
          <p class="hint rz-intro">Fill in what applies — empty sections are left off automatically. Use the switches to hide a section, and the arrows to reorder sections and entries. Changes save as you type.</p>
          <div id="rzHeader">${headerBlock()}</div>
          <div id="rzSections">${sectionsHtml()}</div>
        </div>
        <div class="rz-preview">
          <div class="rz-preview-inner">
            <div class="rz-paper" id="rzPaper"><iframe id="rzFrame" title="Resume preview" src="/resume/print?embed=1" tabindex="-1"></iframe></div>
            <p class="hint rz-preview-note">Live preview — exactly what prints and what the PDF contains.</p>
          </div>
        </div>
      </div>
    </div>`);
    main.innerHTML = '';
    main.appendChild(root);
    // Open the sections that already have content (or the main ones on a new resume).
    const start = r.saved ? data.order.filter((k) => countOf(k) && countOf(k) !== 'empty').slice(0, 2) : ['summary', 'experience'];
    start.forEach((k) => { const d = root.querySelector(`.rz-sec[data-sec="${k}"]`); if (d) d.open = true; });

    root.addEventListener('input', onInput);
    root.addEventListener('change', onChange);
    root.addEventListener('click', onClick);
    root.querySelector('#rzBack').addEventListener('click', async () => { await flush(); if (o.onBack) o.onBack(); });
    root.querySelector('#rzPrint').addEventListener('click', printResume);
    root.querySelector('#rzPdf').addEventListener('click', downloadPdf);
    root.querySelector('#rzToggle').addEventListener('click', (e) => {
      const on = root.classList.toggle('show-preview');
      e.currentTarget.textContent = on ? '✎ Edit' : '👁 Preview';
      if (on) fitPreview();
    });
    // Skill group suggestions.
    root.querySelectorAll('[data-k^="skills."][data-k$=".group"]').forEach((g) => g.setAttribute('list', 'rzSkillGroups'));
    root.addEventListener('toggle', (e) => {
      if (e.target.matches && e.target.matches('.rz-sec[data-sec="skills"]')) {
        root.querySelectorAll('[data-k^="skills."][data-k$=".group"]').forEach((g) => g.setAttribute('list', 'rzSkillGroups'));
      }
    }, true);
    // "Current" ticks lock their end date.
    root.querySelectorAll('[data-k$=".current"]').forEach((c) => {
      const end = root.querySelector(`[data-k="${c.dataset.k.replace(/current$/, 'end')}"]`);
      if (end && c.checked) end.disabled = true;
    });

    const frame = root.querySelector('#rzFrame');
    frame.addEventListener('load', fitPreview);
    if (window.ResizeObserver) new ResizeObserver(() => fitPreview()).observe(root.querySelector('.rz-preview'));
    window.addEventListener('resize', fitPreview);
    if (dirty) save().catch(() => {});
  }

  /* ---------- the profile card ---------- */
  async function mountCard(card, options) {
    if (!card) return;
    const o = options || {};
    card.innerHTML = `<h3 class="card-title">📄 My Resume</h3><p class="hint">Loading…</p>`;
    let r = null;
    try { r = await window.api.get('/api/resume'); } catch (_e) { /* show the empty state */ }
    const saved = r && r.saved;
    const d = r && r.resume;
    const filled = saved ? ['experience', 'education', 'skills'].reduce((n, k) => n + (d[k] || []).length, 0) : 0;
    card.innerHTML = `<h3 class="card-title">📄 My Resume</h3>
      ${saved ? `<div class="rz-card-who"><b>${esc(d.personal.fullName || 'Untitled resume')}</b>${d.personal.headline ? `<span>${esc(d.personal.headline)}</span>` : ''}</div>
        <p class="hint">${filled} entr${filled === 1 ? 'y' : 'ies'} · updated ${new Date(r.updatedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}. Only you can see it.</p>`
        : '<p class="hint">Build a professional, print-ready resume (CV) — experience, education, skills, certifications and more. Only you can see it.</p>'}
      <div class="row-actions">
        <button type="button" class="${saved ? 'ghost' : 'primary'} small" data-r="edit">${saved ? '✎ Edit resume' : '＋ Create my resume'}</button>
        ${saved ? '<button type="button" class="ghost small" data-r="print">🖨 Print</button><button type="button" class="ghost small" data-r="pdf">⬇ PDF</button>' : ''}
      </div>`;
    card.querySelector('[data-r=edit]').addEventListener('click', () => open(o));
    const pr = card.querySelector('[data-r=print]');
    if (pr) pr.addEventListener('click', () => window.open('/resume/print?print=1', '_blank'));
    const pdf = card.querySelector('[data-r=pdf]');
    if (pdf) pdf.addEventListener('click', () => { const a = document.createElement('a'); a.href = '/api/resume/pdf'; a.download = ''; document.body.appendChild(a); a.click(); a.remove(); });
  }

  window.gxResume = { open, mountCard };
})();
