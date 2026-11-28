'use strict';

// "My Resume": each member's professional resume / CV.
//
// One row per member in `resumes` (data = JSON, photo = an uploads/ file).
// Everything is cleaned by sanitize() before it is stored, so the renderers can
// trust the shape. The same data is rendered two ways:
//   - toHtml(): the print view (/resume/print) and the editor's live preview,
//     styled by public/css/resume.css — A4 or US Letter, single column,
//     ATS-friendly (real text, standard headings, no tables or graphics);
//   - toPdf(): a real PDF file (pdfkit) with the same layout, for "Download".

const fs = require('fs');
const path = require('path');
const db = require('./db');
const config = require('./config');

db.exec(`
  CREATE TABLE IF NOT EXISTS resumes (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data       TEXT NOT NULL DEFAULT '{}',
    photo      TEXT,
    updated_at INTEGER NOT NULL
  );
`);

/* ---------------------------------------------------------------------------
   Shape
--------------------------------------------------------------------------- */
const SECTION_KEYS = [
  'summary', 'experience', 'education', 'skills', 'languages', 'certifications',
  'projects', 'awards', 'publications', 'volunteer', 'memberships', 'interests', 'references',
];
const SECTION_TITLES = {
  summary: 'Professional Summary',
  experience: 'Work Experience',
  education: 'Education',
  skills: 'Skills',
  languages: 'Languages',
  certifications: 'Certifications',
  projects: 'Projects',
  awards: 'Awards & Honours',
  publications: 'Publications',
  volunteer: 'Volunteer Experience',
  memberships: 'Professional Memberships',
  interests: 'Interests',
  references: 'References',
};
const LIST_FIELDS = {
  experience: ['title', 'company', 'location', 'start', 'end', 'current', 'bullets'],
  education: ['degree', 'field', 'institution', 'location', 'start', 'end', 'current', 'grade', 'highlights'],
  skills: ['name', 'group', 'level'],
  languages: ['name', 'level'],
  certifications: ['name', 'issuer', 'date', 'expires', 'credentialId', 'url'],
  projects: ['name', 'role', 'start', 'end', 'current', 'url', 'description', 'bullets'],
  awards: ['title', 'issuer', 'date', 'description'],
  publications: ['title', 'authors', 'publisher', 'date', 'url', 'description'],
  volunteer: ['role', 'organization', 'location', 'start', 'end', 'current', 'bullets'],
  memberships: ['organization', 'role', 'start', 'end', 'current'],
  references: ['name', 'title', 'company', 'relationship', 'email', 'phone'],
};
const SKILL_LEVELS = ['', 'Beginner', 'Intermediate', 'Advanced', 'Expert'];
const LANGUAGE_LEVELS = ['', 'Native', 'C2', 'C1', 'B2', 'B1', 'A2', 'A1'];
const LANGUAGE_LABELS = {
  Native: 'Native / bilingual', C2: 'C2 · Proficient', C1: 'C1 · Advanced', B2: 'B2 · Upper intermediate',
  B1: 'B1 · Intermediate', A2: 'A2 · Elementary', A1: 'A1 · Beginner',
};
const ACCENTS = { navy: '#1f3a5f', charcoal: '#2b2f36', burgundy: '#7a2733', teal: '#1d5c63', forest: '#2f5233', black: '#000000' };
const PAPERS = ['A4', 'Letter'];
const FONTS = ['serif', 'sans'];
const MAX_ITEMS = 40;
const MAX_BULLETS = 20;

const BOOL_FIELDS = new Set(['current']);
const LONG_FIELDS = new Set(['description']);
const LINES_FIELDS = new Set(['bullets', 'highlights']);

function str(v, max = 200) {
  if (v == null) return '';
  return String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
function longStr(v, max = 3000) {
  if (v == null) return '';
  return String(v).replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}
function lines(v) {
  const arr = Array.isArray(v) ? v : String(v || '').split('\n');
  return arr.map((l) => str(String(l).replace(/^\s*[•·\-*–]\s*/, ''), 500)).filter(Boolean).slice(0, MAX_BULLETS);
}
// http(s) links only; a bare "linkedin.com/in/x" gets https:// in front.
function url(v) {
  let s = str(v, 300);
  if (!s) return '';
  if (/^mailto:/i.test(s)) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(s)) s = 'https://' + s.replace(/^\/+/, '');
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch (_e) { return ''; }
}

function emptyResume() {
  return {
    personal: {
      fullName: '', headline: '', email: '', phone: '', location: '',
      linkedin: '', website: '', github: '', links: [],
      dob: '', nationality: '', showPersonal: false, showPhoto: true,
    },
    summary: '',
    experience: [], education: [], skills: [], languages: [], certifications: [],
    projects: [], awards: [], publications: [], volunteer: [], memberships: [],
    interests: [],
    references: [], referencesOnRequest: true,
    order: SECTION_KEYS.slice(),
    visible: Object.fromEntries(SECTION_KEYS.map((k) => [k, true])),
    style: { paper: 'A4', font: 'serif', accent: 'navy' },
  };
}

function sanitizeItem(kind, raw) {
  const o = {};
  if (!raw || typeof raw !== 'object') return null;
  for (const f of LIST_FIELDS[kind]) {
    if (BOOL_FIELDS.has(f)) o[f] = !!raw[f];
    else if (LINES_FIELDS.has(f)) o[f] = lines(raw[f]);
    else if (LONG_FIELDS.has(f)) o[f] = longStr(raw[f], 1500);
    else if (f === 'url') o[f] = url(raw[f]);
    else if (f === 'start' || f === 'end' || f === 'date' || f === 'expires') o[f] = str(raw[f], 20);
    else o[f] = str(raw[f], f === 'email' ? 120 : 200);
  }
  if (kind === 'skills') o.level = SKILL_LEVELS.includes(o.level) ? o.level : '';
  if (kind === 'languages') o.level = LANGUAGE_LEVELS.includes(o.level) ? o.level : '';
  if (o.current) o.end = '';
  // Drop rows with nothing in them.
  const filled = Object.entries(o).some(([k, v]) => !BOOL_FIELDS.has(k) && (Array.isArray(v) ? v.length : v));
  return filled ? o : null;
}

function sanitize(input) {
  const d = input && typeof input === 'object' ? input : {};
  const out = emptyResume();
  const p = d.personal && typeof d.personal === 'object' ? d.personal : {};
  out.personal = {
    fullName: str(p.fullName, 120),
    headline: str(p.headline, 160),
    email: str(p.email, 120),
    phone: str(p.phone, 40),
    location: str(p.location, 120),
    linkedin: url(p.linkedin),
    website: url(p.website),
    github: url(p.github),
    links: (Array.isArray(p.links) ? p.links : []).slice(0, 6)
      .map((l) => ({ label: str(l && l.label, 40), url: url(l && l.url) })).filter((l) => l.url),
    dob: str(p.dob, 20),
    nationality: str(p.nationality, 80),
    showPersonal: !!p.showPersonal,
    showPhoto: p.showPhoto !== false,
  };
  out.summary = longStr(d.summary, 2000);
  for (const kind of Object.keys(LIST_FIELDS)) {
    out[kind] = (Array.isArray(d[kind]) ? d[kind] : []).slice(0, MAX_ITEMS)
      .map((it) => sanitizeItem(kind, it)).filter(Boolean);
  }
  out.interests = (Array.isArray(d.interests) ? d.interests : String(d.interests || '').split(/[,\n]/))
    .map((s) => str(s, 60)).filter(Boolean).slice(0, 30);
  out.referencesOnRequest = d.referencesOnRequest !== false;
  const order = (Array.isArray(d.order) ? d.order : []).filter((k) => SECTION_KEYS.includes(k));
  out.order = [...new Set(order), ...SECTION_KEYS.filter((k) => !order.includes(k))];
  const vis = d.visible && typeof d.visible === 'object' ? d.visible : {};
  out.visible = Object.fromEntries(SECTION_KEYS.map((k) => [k, vis[k] !== false]));
  const s = d.style && typeof d.style === 'object' ? d.style : {};
  out.style = {
    paper: PAPERS.includes(s.paper) ? s.paper : 'A4',
    font: FONTS.includes(s.font) ? s.font : 'serif',
    accent: Object.prototype.hasOwnProperty.call(ACCENTS, s.accent) ? s.accent : 'navy',
  };
  return out;
}

/* ---------------------------------------------------------------------------
   Storage
--------------------------------------------------------------------------- */
function getRow(userId) {
  return db.prepare('SELECT data, photo, updated_at FROM resumes WHERE user_id = ?').get(userId) || null;
}
function load(userId) {
  const row = getRow(userId);
  let data = null;
  if (row) { try { data = JSON.parse(row.data); } catch (_e) { data = null; } }
  return {
    data: sanitize(data || {}),
    photo: row && row.photo ? row.photo : null,
    updatedAt: row ? row.updated_at : null,
    exists: !!row,
  };
}
function save(userId, data) {
  const clean = sanitize(data);
  const now = Date.now();
  db.prepare(`INSERT INTO resumes (user_id, data, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`)
    .run(userId, JSON.stringify(clean), now);
  return { data: clean, updatedAt: now };
}
// Returns the previous photo filename (for the caller to delete).
function setPhoto(userId, filename) {
  const row = getRow(userId);
  const now = Date.now();
  if (row) db.prepare('UPDATE resumes SET photo = ?, updated_at = ? WHERE user_id = ?').run(filename, now, userId);
  else db.prepare("INSERT INTO resumes (user_id, data, photo, updated_at) VALUES (?, '{}', ?, ?)").run(userId, filename, now);
  return row ? row.photo : null;
}

// Prefill for a brand-new resume from the member's profile and account.
function prefill(user) {
  const d = emptyResume();
  try {
    const p = db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id) || {};
    d.personal.fullName = str(p.display_name || '', 120);
    d.personal.location = [p.city, p.country].filter(Boolean).join(', ');
  } catch (_e) { /* profile table shape differs — leave blank */ }
  if (user.email) d.personal.email = str(user.email, 120);
  return d;
}

/* ---------------------------------------------------------------------------
   Formatting helpers (shared by HTML + PDF)
--------------------------------------------------------------------------- */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(s) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s || '');
  if (!m) return s || '';
  const mo = MONTHS[parseInt(m[2], 10) - 1];
  if (!mo) return s;
  return m[3] ? `${parseInt(m[3], 10)} ${mo} ${m[1]}` : `${mo} ${m[1]}`;
}
function range(it) {
  const a = fmtDate(it.start);
  const b = it.current ? 'Present' : fmtDate(it.end);
  if (a && b) return `${a} – ${b}`;
  return a || b || '';
}
function prettyUrl(u) {
  return String(u || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
}
function joinParts(parts, sep = ' · ') { return parts.filter(Boolean).join(sep); }

// The contact items for the header, in order.
function contactItems(p) {
  const items = [];
  if (p.location) items.push({ text: p.location });
  if (p.email) items.push({ text: p.email, href: 'mailto:' + p.email });
  if (p.phone) items.push({ text: p.phone, href: 'tel:' + p.phone.replace(/[^\d+]/g, '') });
  if (p.linkedin) items.push({ text: prettyUrl(p.linkedin), href: p.linkedin });
  if (p.website) items.push({ text: prettyUrl(p.website), href: p.website });
  if (p.github) items.push({ text: prettyUrl(p.github), href: p.github });
  (p.links || []).forEach((l) => items.push({ text: l.label ? `${l.label}: ${prettyUrl(l.url)}` : prettyUrl(l.url), href: l.url }));
  return items;
}
function personalItems(p) {
  if (!p.showPersonal) return [];
  const out = [];
  if (p.dob) out.push(`Date of birth: ${fmtDate(p.dob)}`);
  if (p.nationality) out.push(`Nationality: ${p.nationality}`);
  return out;
}

// Skills grouped by their group name (first appearance order).
function skillGroups(skills) {
  const groups = [];
  const by = new Map();
  skills.forEach((s) => {
    const g = s.group || '';
    if (!by.has(g)) { by.set(g, []); groups.push(g); }
    by.get(g).push(s.level ? `${s.name} (${s.level})` : s.name);
  });
  return groups.map((g) => ({ group: g, items: by.get(g).filter(Boolean) }));
}

// Is there anything to print for this section?
function sectionHasContent(d, key) {
  if (key === 'summary') return !!d.summary;
  if (key === 'interests') return d.interests.length > 0;
  if (key === 'references') return d.referencesOnRequest || d.references.length > 0;
  return (d[key] || []).length > 0;
}
function sectionsToRender(d) {
  return d.order.filter((k) => d.visible[k] && sectionHasContent(d, k));
}

/* ---------------------------------------------------------------------------
   HTML
--------------------------------------------------------------------------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function link(text, href) {
  return href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text);
}
function bulletsHtml(list) {
  return list && list.length ? `<ul class="rs-bullets">${list.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>` : '';
}
function entry({ title, sub, date, meta, body }) {
  return `<div class="rs-entry">
    <div class="rs-row"><div class="rs-title">${title || ''}</div>${date ? `<div class="rs-date">${esc(date)}</div>` : ''}</div>
    ${sub || meta ? `<div class="rs-row rs-subrow"><div class="rs-sub">${sub || ''}</div>${meta ? `<div class="rs-meta">${esc(meta)}</div>` : ''}</div>` : ''}
    ${body || ''}
  </div>`;
}

const HTML_SECTIONS = {
  summary: (d) => `<p class="rs-summary">${esc(d.summary).replace(/\n/g, '<br>')}</p>`,
  experience: (d) => d.experience.map((e) => entry({
    title: esc(e.title || e.company),
    date: range(e),
    sub: e.title ? esc(e.company) : '',
    meta: e.location,
    body: bulletsHtml(e.bullets),
  })).join(''),
  education: (d) => d.education.map((e) => entry({
    title: esc(joinParts([e.degree, e.field], ', ') || e.institution),
    date: range(e),
    sub: joinParts([e.degree || e.field ? e.institution : '', e.grade ? `Grade: ${e.grade}` : ''].map(esc)),
    meta: e.location,
    body: bulletsHtml(e.highlights),
  })).join(''),
  skills: (d) => `<div class="rs-lines">${skillGroups(d.skills).map((g) =>
    `<p>${g.group ? `<b>${esc(g.group)}:</b> ` : ''}${esc(g.items.join(', '))}</p>`).join('')}</div>`,
  languages: (d) => `<p class="rs-inline">${d.languages.map((l) =>
    `<span><b>${esc(l.name)}</b>${l.level ? ` — ${esc(LANGUAGE_LABELS[l.level] || l.level)}` : ''}</span>`).join('<span class="rs-sep"> · </span>')}</p>`,
  certifications: (d) => d.certifications.map((c) => entry({
    title: esc(c.name),
    date: fmtDate(c.date),
    sub: esc(joinParts([c.issuer, c.expires ? `Valid until ${fmtDate(c.expires)}` : ''])),
    body: c.credentialId || c.url ? `<div class="rs-small">${joinParts([
      c.credentialId ? `Credential ID: ${esc(c.credentialId)}` : '',
      c.url ? link(prettyUrl(c.url), c.url) : '',
    ])}</div>` : '',
  })).join(''),
  projects: (d) => d.projects.map((p) => entry({
    title: esc(p.name) + (p.role ? ` <span class="rs-role">— ${esc(p.role)}</span>` : ''),
    date: range(p),
    sub: p.url ? link(prettyUrl(p.url), p.url) : '',
    body: (p.description ? `<p class="rs-desc">${esc(p.description).replace(/\n/g, '<br>')}</p>` : '') + bulletsHtml(p.bullets),
  })).join(''),
  awards: (d) => d.awards.map((a) => entry({
    title: esc(a.title),
    date: fmtDate(a.date),
    sub: esc(a.issuer),
    body: a.description ? `<p class="rs-desc">${esc(a.description).replace(/\n/g, '<br>')}</p>` : '',
  })).join(''),
  publications: (d) => d.publications.map((p) => entry({
    title: p.url ? link(p.title, p.url) : esc(p.title),
    date: fmtDate(p.date),
    sub: esc(joinParts([p.authors, p.publisher])),
    body: p.description ? `<p class="rs-desc">${esc(p.description).replace(/\n/g, '<br>')}</p>` : '',
  })).join(''),
  volunteer: (d) => d.volunteer.map((v) => entry({
    title: esc(v.role || v.organization),
    date: range(v),
    sub: v.role ? esc(v.organization) : '',
    meta: v.location,
    body: bulletsHtml(v.bullets),
  })).join(''),
  memberships: (d) => d.memberships.map((m) => entry({
    title: esc(m.organization),
    date: range(m),
    sub: esc(m.role),
  })).join(''),
  interests: (d) => `<p>${esc(d.interests.join(' · '))}</p>`,
  references: (d) => (d.referencesOnRequest || !d.references.length
    ? '<p>Available on request.</p>'
    : `<div class="rs-refs">${d.references.map((r) => `<div class="rs-ref">
        <div class="rs-title">${esc(r.name)}</div>
        ${r.title || r.company ? `<div>${esc(joinParts([r.title, r.company], ', '))}</div>` : ''}
        ${r.relationship ? `<div class="rs-small">${esc(r.relationship)}</div>` : ''}
        ${r.email || r.phone ? `<div class="rs-small">${joinParts([r.email ? link(r.email, 'mailto:' + r.email) : '', esc(r.phone)])}</div>` : ''}
      </div>`).join('')}</div>`),
};

/* ---------------------------------------------------------------------------
   getxmatch profile QR code + link — on every resume, always (not optional).
   `profile` = { url, username }: url is the member's public profile link
   (config.publicUrl + /u/<username>), the same link /qr/u/<username>.png
   encodes. Drawn as vectors so it stays sharp in print and in the PDF.
--------------------------------------------------------------------------- */
const QR_QUIET = 2; // modules of white margin (the box around it adds more)
function qrMatrix(url) {
  const qr = require('qrcode').create(url, { errorCorrectionLevel: 'M' });
  return { n: qr.modules.size, on: (r, c) => !!qr.modules.get(r, c) };
}
function qrSvg(url) {
  const { n, on } = qrMatrix(url);
  const size = n + QR_QUIET * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (on(r, c)) d += `M${c + QR_QUIET} ${r + QR_QUIET}h1v1h-1z`;
  }
  return `<svg class="rs-qr-svg" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" role="img" aria-label="QR code for my getxmatch profile"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#111"/></svg>`;
}
function profileLinkText(profile) {
  return prettyUrl(profile.url);
}

// The resume itself (<article>), without the page around it.
function articleHtml(d, photoUrl, profile) {
  const p = d.personal;
  const items = contactItems(p);
  if (profile) items.push({ text: `getxmatch: ${profileLinkText(profile)}`, href: profile.url, cls: 'rs-gx-link' });
  const contacts = items.map((c) => `<span${c.cls ? ` class="${c.cls}"` : ''}>${link(c.text, c.href)}</span>`).join('');
  const personal = personalItems(p);
  const showPhoto = photoUrl && p.showPhoto;
  const qr = profile ? `<a class="rs-qr" href="${esc(profile.url)}" title="My getxmatch profile">${qrSvg(profile.url)}<span>getxmatch profile</span></a>` : '';
  const sections = sectionsToRender(d).map((k) =>
    `<section class="rs-section rs-${k}"><h2>${esc(SECTION_TITLES[k])}</h2>${HTML_SECTIONS[k](d)}</section>`).join('');
  return `<article class="resume rs-font-${d.style.font} rs-paper-${d.style.paper.toLowerCase()}" style="--rs-accent:${ACCENTS[d.style.accent]}">
    <header class="rs-header">
      <div class="rs-id">
        <h1>${esc(p.fullName || 'Your Name')}</h1>
        ${p.headline ? `<div class="rs-headline">${esc(p.headline)}</div>` : ''}
        ${contacts ? `<div class="rs-contact"><div>${contacts}</div></div>` : ''}
        ${personal.length ? `<div class="rs-contact rs-personal"><div>${personal.map((t) => `<span>${esc(t)}</span>`).join('')}</div></div>` : ''}
      </div>
      ${qr}
      ${showPhoto ? `<img class="rs-photo" src="${esc(photoUrl)}" alt="">` : ''}
    </header>
    ${sections || '<p class="rs-empty">Your resume is empty — add your experience, education and skills in the editor.</p>'}
  </article>`;
}

// Full standalone page. mode: 'page' (toolbar), 'embed' (editor preview).
function toHtml(d, photoUrl, { mode = 'page', autoPrint = false, profile = null } = {}) {
  const name = d.personal.fullName || 'Resume';
  const title = `${name} — Resume`;
  const page = d.style.paper === 'Letter' ? 'letter' : 'A4';
  const toolbar = mode === 'page' ? `<div class="rs-toolbar" role="toolbar">
      <a class="rs-btn ghost" href="/" id="rsBack">← Back to getxmatch</a>
      <span class="rs-tb-title">${esc(title)}</span>
      <button type="button" class="rs-btn" id="rsPrint">🖨 Print</button>
      <a class="rs-btn primary" href="/api/resume/pdf" id="rsPdf">⬇ Download PDF</a>
    </div>` : '';
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/css/resume.css">
<style>@page { size: ${page}; margin: 15mm 17mm 16mm; }</style>
</head>
<body class="rs-body rs-mode-${mode}"${autoPrint ? ' data-autoprint="1"' : ''}>
${toolbar}
<main class="rs-sheet-wrap">${articleHtml(d, photoUrl, profile)}</main>
${mode === 'page' ? '<script src="/js/resume-print.js"></script>' : ''}
</body>
</html>`;
}

/* ---------------------------------------------------------------------------
   PDF (pdfkit). Same structure as the HTML. Uses an installed Unicode TrueType
   font where one is found (Liberation / DejaVu on Linux, Arial / Times on
   Windows) so every script prints; otherwise the PDF base-14 fonts (Latin
   only — other characters are replaced).
--------------------------------------------------------------------------- */
const FONT_CANDIDATES = {
  sans: [
    ['/usr/share/fonts/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/liberation/LiberationSans-Italic.ttf'],
    ['/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSans-Italic.ttf'],
    ['/usr/share/fonts/dejavu/DejaVuSans.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Oblique.ttf'],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans-Oblique.ttf'],
    ['C:\\Windows\\Fonts\\arial.ttf', 'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\ariali.ttf'],
    ['/System/Library/Fonts/Supplemental/Arial.ttf', '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/System/Library/Fonts/Supplemental/Arial Italic.ttf'],
  ],
  serif: [
    ['/usr/share/fonts/liberation/LiberationSerif-Regular.ttf', '/usr/share/fonts/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/liberation/LiberationSerif-Italic.ttf'],
    ['/usr/share/fonts/truetype/liberation/LiberationSerif-Regular.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf', '/usr/share/fonts/truetype/liberation/LiberationSerif-Italic.ttf'],
    ['/usr/share/fonts/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSerif-Italic.ttf'],
    ['/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSerif-Italic.ttf'],
    ['C:\\Windows\\Fonts\\times.ttf', 'C:\\Windows\\Fonts\\timesbd.ttf', 'C:\\Windows\\Fonts\\timesi.ttf'],
    ['/System/Library/Fonts/Supplemental/Times New Roman.ttf', '/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf', '/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf'],
  ],
};
const BASE14 = {
  sans: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique'],
  serif: ['Times-Roman', 'Times-Bold', 'Times-Italic'],
};
const fontCache = {};
function findFonts(kind) {
  if (fontCache[kind] !== undefined) return fontCache[kind];
  const dir = process.env.RESUME_FONT_DIR;
  const list = FONT_CANDIDATES[kind].slice();
  if (dir) list.unshift(['Regular', 'Bold', 'Italic'].map((w) => path.join(dir, `${kind}-${w}.ttf`)));
  fontCache[kind] = list.find((set) => set.every((f) => { try { return fs.statSync(f).isFile(); } catch (_e) { return false; } })) || null;
  return fontCache[kind];
}

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

async function toPdf(d, photoPath, { profile = null } = {}) {
  const PDFDocument = require('pdfkit');
  const sharp = require('sharp');
  const size = d.style.paper === 'Letter' ? 'LETTER' : 'A4';
  const M = 50; // margins (pt) ≈ 17.6 mm
  const doc = new PDFDocument({
    size, margins: { top: M - 6, bottom: M, left: M, right: M }, bufferPages: true,
    info: { Title: `${d.personal.fullName || 'Resume'} — Resume`, Author: d.personal.fullName || '', Creator: 'getxmatch', Subject: 'Resume' },
    lang: 'en',
  });
  const files = findFonts(d.style.font);
  let latinOnly = false;
  if (files) {
    doc.registerFont('R', files[0]); doc.registerFont('B', files[1]); doc.registerFont('I', files[2]);
  } else {
    const [r, b, i] = BASE14[d.style.font];
    doc.registerFont('R', r); doc.registerFont('B', b); doc.registerFont('I', i);
    latinOnly = true;
  }
  // Base-14 fonts only cover Latin-1 (+ a few typographic marks).
  const T = (s) => {
    s = String(s == null ? '' : s);
    return latinOnly ? s.replace(/[^\u0000-\u00ff\u2013\u2014\u2018\u2019\u201c\u201d\u2022\u2026\u20ac]/g, '?') : s;
  };
  const accent = hexToRgb(ACCENTS[d.style.accent]);
  const ink = [26, 26, 26];
  const grey = [85, 85, 85];
  const serif = d.style.font === 'serif';
  const SZ = { body: serif ? 10.5 : 10, small: serif ? 9.5 : 9, h2: serif ? 11 : 10, name: serif ? 24 : 22, headline: serif ? 12.5 : 12 };
  const W = doc.page.width - M * 2;
  const left = M;
  const bottomLimit = () => doc.page.height - M;
  const ensure = (h) => { if (doc.y + h > bottomLimit()) doc.addPage(); };

  // ---- header ----
  const p = d.personal;
  let photoBuf = null;
  if (photoPath && p.showPhoto) {
    try { photoBuf = await sharp(photoPath).rotate().resize(360, 360, { fit: 'cover' }).jpeg({ quality: 88 }).toBuffer(); } catch (_e) { photoBuf = null; }
  }
  const top = doc.y;
  const photoSize = 78;
  const qrSize = 62;
  let rightW = 0; // width taken on the right by the QR code and photo
  if (photoBuf) {
    doc.save();
    doc.roundedRect(left + W - photoSize, top, photoSize, photoSize, 4).clip();
    doc.image(photoBuf, left + W - photoSize, top, { width: photoSize, height: photoSize });
    doc.restore();
    rightW = photoSize + 14;
  }
  let qrBottom = 0;
  if (profile) {
    // The member's getxmatch profile QR code, drawn module by module.
    const { n, on } = qrMatrix(profile.url);
    const x0 = left + W - rightW - qrSize;
    const m = qrSize / (n + QR_QUIET * 2);
    doc.save();
    doc.rect(x0, top, qrSize, qrSize).fill('#ffffff');
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (on(r, c)) doc.rect(x0 + (c + QR_QUIET) * m, top + (r + QR_QUIET) * m, m + 0.05, m + 0.05);
    }
    doc.fill('#111111');
    doc.restore();
    doc.link(x0, top, qrSize, qrSize, profile.url);
    doc.font('R').fontSize(6.5).fillColor(grey).text('getxmatch profile', x0 - 6, top + qrSize + 2, { width: qrSize + 12, align: 'center', lineBreak: false });
    qrBottom = top + qrSize + 11;
    rightW += qrSize + 16;
  }
  const textW = W - rightW;
  doc.font('B').fontSize(SZ.name).fillColor(ink).text(T(p.fullName || 'Your Name'), left, top, { width: textW, characterSpacing: serif ? 0.2 : 0 });
  if (p.headline) {
    doc.moveDown(0.1);
    doc.font('R').fontSize(SZ.headline).fillColor(accent).text(T(p.headline), left, doc.y, { width: textW });
  }
  // Inline items that wrap as whole items (contact line, languages).
  const flow = (items, x0, width, sep, size) => {
    let x = x0;
    let y = doc.y;
    const lineH = size * 1.35;
    items.forEach((it, i) => {
      const parts = it.parts || [{ text: it.text, font: 'R', color: it.color, link: it.link }];
      const w = parts.reduce((n, pt) => n + doc.font(pt.font || 'R').fontSize(size).widthOfString(T(pt.text)), 0);
      doc.font('R').fontSize(size);
      const sepW = i ? doc.widthOfString(sep) : 0;
      if (i && x + sepW + w > x0 + width) { x = x0; y += lineH; } else if (i) {
        doc.fillColor([170, 170, 170]).text(sep, x, y, { lineBreak: false });
        x += sepW;
      }
      parts.forEach((pt) => {
        doc.font(pt.font || 'R').fontSize(size).fillColor(pt.color || ink);
        const pw = doc.widthOfString(T(pt.text));
        doc.text(T(pt.text), x, y, { lineBreak: false });
        if (pt.link) doc.link(x, y, pw, size * 1.15, pt.link);
        x += pw;
      });
    });
    doc.x = x0;
    doc.y = y + lineH;
  };
  const contacts = contactItems(p);
  if (profile) contacts.push({ text: `getxmatch: ${profileLinkText(profile)}`, href: profile.url });
  if (contacts.length) {
    doc.y += 5;
    flow(contacts.map((c) => ({ text: c.text, link: c.href, color: grey })), left, textW, '   |   ', SZ.small);
  }
  const personal = personalItems(p);
  if (personal.length) flow(personal.map((t) => ({ text: t, color: grey })), left, textW, '   |   ', SZ.small);
  doc.y = Math.max(doc.y, photoBuf ? top + photoSize : 0, qrBottom) + 8;
  doc.moveTo(left, doc.y).lineTo(left + W, doc.y).lineWidth(1.2).strokeColor(accent).stroke();
  doc.y += 4;

  // ---- building blocks ----
  const heading = (title) => {
    ensure(48);
    doc.y += 10;
    doc.font('B').fontSize(SZ.h2).fillColor(accent).text(T(title.toUpperCase()), left, doc.y, { width: W, characterSpacing: 1.1 });
    const y = doc.y + 1.5;
    doc.moveTo(left, y).lineTo(left + W, y).lineWidth(0.5).strokeColor(accent).stroke();
    doc.y = y + 5;
  };
  // Left text with a right-aligned date on the same line.
  const row = (leftText, rightText, font, size, color, rightFont = 'R', rightColor = grey) => {
    const y = doc.y;
    doc.font(rightFont).fontSize(SZ.small);
    const rw = rightText ? doc.widthOfString(T(rightText)) + 2 : 0;
    if (rightText) doc.fillColor(rightColor).text(T(rightText), left + W - rw, y + (size - SZ.small) * 0.6, { width: rw, align: 'right', lineBreak: false });
    doc.font(font).fontSize(size).fillColor(color).text(T(leftText), left, y, { width: W - rw - (rw ? 12 : 0) });
  };
  const para = (text, opts = {}) => {
    doc.font(opts.font || 'R').fontSize(opts.size || SZ.body).fillColor(opts.color || ink)
      .text(T(text), left + (opts.indent || 0), doc.y, { width: W - (opts.indent || 0), lineGap: 1.5, link: opts.link || null, align: opts.align || 'left' });
  };
  const bullets = (list) => {
    (list || []).forEach((b) => {
      ensure(14);
      const y = doc.y + 1;
      doc.font('R').fontSize(SZ.body).fillColor(ink).text('•', left + 6, y, { lineBreak: false });
      doc.text(T(b), left + 16, y, { width: W - 16, lineGap: 1.5 });
    });
  };
  const entry = ({ title, date, sub, meta, body }) => {
    ensure(40);
    doc.y += 4;
    row(title, date, 'B', SZ.body + 0.5, ink);
    if (sub || meta) row(sub || '', meta || '', 'I', SZ.body, grey, 'I');
    doc.y += 1.5;
    if (body) body();
  };

  const PDF_SECTIONS = {
    summary: () => { doc.y += 2; para(d.summary, { align: 'justify' }); },
    experience: () => d.experience.forEach((e) => entry({
      title: e.title || e.company, date: range(e), sub: e.title ? e.company : '', meta: e.location, body: () => bullets(e.bullets),
    })),
    education: () => d.education.forEach((e) => entry({
      title: joinParts([e.degree, e.field], ', ') || e.institution, date: range(e),
      sub: joinParts([e.degree || e.field ? e.institution : '', e.grade ? `Grade: ${e.grade}` : '']), meta: e.location,
      body: () => bullets(e.highlights),
    })),
    skills: () => { doc.y += 2; skillGroups(d.skills).forEach((g) => {
      ensure(14);
      if (g.group) {
        doc.font('B').fontSize(SZ.body).fillColor(ink).text(T(g.group + ': '), left, doc.y, { width: W, continued: true, lineGap: 1.5 });
        doc.font('R').text(T(g.items.join(', ')), { lineGap: 1.5 });
      } else para(g.items.join(', '));
      doc.y += 1;
    }); },
    languages: () => {
      doc.y += 3;
      flow(d.languages.map((l) => ({ parts: [
        { text: l.name, font: 'B' },
        { text: l.level ? ` — ${LANGUAGE_LABELS[l.level] || l.level}` : '' },
      ] })), left, W, '   ·   ', SZ.body);
    },
    certifications: () => d.certifications.forEach((c) => entry({
      title: c.name, date: fmtDate(c.date), sub: joinParts([c.issuer, c.expires ? `Valid until ${fmtDate(c.expires)}` : '']),
      body: () => {
        if (c.credentialId) para(`Credential ID: ${c.credentialId}`, { size: SZ.small, color: grey });
        if (c.url) para(prettyUrl(c.url), { size: SZ.small, color: accent, link: c.url });
      },
    })),
    projects: () => d.projects.map((pr) => entry({
      title: pr.role ? `${pr.name} — ${pr.role}` : pr.name, date: range(pr),
      body: () => {
        if (pr.url) para(prettyUrl(pr.url), { size: SZ.small, color: accent, link: pr.url });
        if (pr.description) para(pr.description);
        bullets(pr.bullets);
      },
    })),
    awards: () => d.awards.forEach((a) => entry({
      title: a.title, date: fmtDate(a.date), sub: a.issuer, body: () => { if (a.description) para(a.description); },
    })),
    publications: () => d.publications.forEach((pb) => entry({
      title: pb.title, date: fmtDate(pb.date), sub: joinParts([pb.authors, pb.publisher]),
      body: () => {
        if (pb.url) para(prettyUrl(pb.url), { size: SZ.small, color: accent, link: pb.url });
        if (pb.description) para(pb.description);
      },
    })),
    volunteer: () => d.volunteer.forEach((v) => entry({
      title: v.role || v.organization, date: range(v), sub: v.role ? v.organization : '', meta: v.location, body: () => bullets(v.bullets),
    })),
    memberships: () => d.memberships.forEach((m) => entry({ title: m.organization, date: range(m), sub: m.role })),
    interests: () => { doc.y += 2; para(d.interests.join('  ·  ')); },
    references: () => {
      doc.y += 2;
      if (d.referencesOnRequest || !d.references.length) { para('Available on request.'); return; }
      const colW = (W - 20) / 2;
      for (let i = 0; i < d.references.length; i += 2) {
        ensure(60);
        const y0 = doc.y + 3;
        let yMax = y0;
        d.references.slice(i, i + 2).forEach((r, j) => {
          const x = left + j * (colW + 20);
          doc.font('B').fontSize(SZ.body).fillColor(ink).text(T(r.name), x, y0, { width: colW });
          const lines2 = [
            [joinParts([r.title, r.company], ', '), 'R', ink],
            [r.relationship, 'I', grey],
            [joinParts([r.email, r.phone]), 'R', grey],
          ];
          lines2.forEach(([t, f, c]) => { if (t) doc.font(f).fontSize(SZ.small).fillColor(c).text(T(t), x, doc.y, { width: colW }); });
          yMax = Math.max(yMax, doc.y);
        });
        doc.y = yMax + 6;
      }
    },
  };

  sectionsToRender(d).forEach((k) => { heading(SECTION_TITLES[k]); PDF_SECTIONS[k](); });

  // Footer: name · page n of m (only when it runs over one page).
  const range2 = doc.bufferedPageRange();
  if (range2.count > 1) {
    for (let i = 0; i < range2.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // let the footer sit below the text area
      const footer = `${p.fullName ? p.fullName + '  ·  ' : ''}Page ${i + 1} of ${range2.count}`;
      doc.font('R').fontSize(8).fillColor(grey).text(T(footer), left, doc.page.height - M + 18, { width: W, align: 'right', lineBreak: false });
    }
  }
  doc.end();
  return doc;
}

function photoUrl(filename) {
  return filename ? `/uploads/${encodeURIComponent(filename)}` : null;
}
function photoPath(filename) {
  return filename ? path.join(config.uploadsDir, path.basename(filename)) : null;
}

module.exports = {
  SECTION_KEYS, SECTION_TITLES, SKILL_LEVELS, LANGUAGE_LEVELS, LANGUAGE_LABELS, ACCENTS,
  emptyResume, sanitize, load, save, setPhoto, prefill, toHtml, toPdf, photoUrl, photoPath,
};
