'use strict';

// Organization leaderboards — sold to colleges, universities and companies.
//
//  * The admin adds an organization (admin dashboard → Organizations). It gets
//    a page address (getxmatch.com/slug), a MEMBER CODE and a SIGNUP KEY.
//  * Members type the member code on their profile (Edit profile →
//    "College / University / Company code"). It can be changed or cleared any
//    time and is private: no other member ever sees it.
//  * The organization's staff ("clients") open getxmatch.com/<slug>, sign up with
//    the signup key and get a dashboard ranking only the members linked to
//    their organization, using the same points as the public leaderboard
//    (src/points.js).
//
// Client sessions use their own cookie (gxm_org) and tokens, separate from
// member and admin sessions.

const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const db = require('./db');
const config = require('./config');
const { rankedUsers } = require('./points');
const { QUIZ_CATEGORIES } = require('./quizCategories');

const KINDS = ['college', 'university', 'company'];
const KIND_LABELS = { college: 'College', university: 'University', company: 'Company' };

// Page address rules (getxmatch.com/<slug>): 3–30 lowercase letters, digits
// and hyphens, not starting or ending with a hyphen, and not a path the site
// already uses for its own pages, files or APIs.
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,28})[a-z0-9]$/;
const RESERVED_SLUGS = new Set([
  'www', 'api', 'admin', 'app', 'mail', 'smtp', 'imap', 'pop', 'ftp', 'cdn', 'static', 'assets',
  'blog', 'help', 'support', 'status', 'dev', 'staging', 'test', 'beta', 'docs', 'm', 'mobile',
  'org', 'orgs', 'dashboard', 'portal', 'login', 'signup', 'auth', 'account', 'billing', 'ns1', 'ns2',
  // top-level paths of the member site (server.js, src/routes/pages.js, public/)
  'quizzes', 'quiz', 'polls', 'poll', 'highway', 'about', 'how-it-works', 'safety', 'faq', 'privacy',
  'terms', 'search', 'qr', 'og', 'guardian', 'resume', 'vendor', 'models', 'uploads', 'css', 'js',
  'match', 'robots', 'sitemap', 'favicon', 'home', 'profile', 'settings', 'messages', 'leaderboard',
  'groups', 'events', 'notifications', 'register', 'logout', 'contact', 'pricing', 'careers', 'press',
]);
// Member codes: 3–20 letters, digits or hyphens, stored upper-case.
const CODE_RE = /^[A-Z0-9-]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const normCode = (s) => String(s == null ? '' : s).trim().toUpperCase().replace(/\s+/g, '');
const normSlug = (s) => String(s == null ? '' : s).trim().toLowerCase();

// A readable random key, e.g. "K7QM-2XPA" (no 0/O/1/I to avoid mix-ups).
function randomKey(len = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) {
    out += alphabet[bytes[i] % alphabet.length];
    if (i === 3 && len > 4) out += '-';
  }
  return out;
}

/* ---------------------------------------------------------------------------
   URLs
--------------------------------------------------------------------------- */

// The organization's dashboard address on the main site, e.g. https://getxmatch.com/srhu.
function portalUrl(slug) {
  return `${config.publicUrl}/${slug}`;
}

/* ---------------------------------------------------------------------------
   Organizations (admin)
--------------------------------------------------------------------------- */

function rowToOrg(r, { admin = false } = {}) {
  if (!r) return null;
  const out = {
    id: r.id,
    name: r.name,
    kind: r.kind,
    kindLabel: KIND_LABELS[r.kind] || r.kind,
    slug: r.slug,
    memberCode: r.member_code,
    active: !!r.active,
    portalUrl: portalUrl(r.slug),
  };
  if (admin) {
    Object.assign(out, {
      signupKey: r.signup_key,
      allowedDomains: r.allowed_domains,
      contactEmail: r.contact_email,
      maxClients: r.max_clients,
      signupOpen: !!r.signup_open,
      notes: r.notes,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      members: r.members != null ? r.members : memberCount(r.id),
      clients: r.clients != null ? r.clients : clientCount(r.id),
    });
  }
  return out;
}

const memberCount = (orgId) => db.prepare('SELECT COUNT(*) AS n FROM users WHERE org_id = ?').get(orgId).n;
const clientCount = (orgId) => db.prepare('SELECT COUNT(*) AS n FROM org_clients WHERE org_id = ?').get(orgId).n;

function getOrg(id) {
  return db.prepare('SELECT * FROM organizations WHERE id = ?').get(Number(id)) || null;
}
function getOrgBySlug(slug) {
  return db.prepare('SELECT * FROM organizations WHERE slug = ?').get(normSlug(slug)) || null;
}
function getOrgByCode(code) {
  return db.prepare('SELECT * FROM organizations WHERE member_code = ?').get(normCode(code)) || null;
}

function listOrgs() {
  return db.prepare(
    `SELECT o.*,
            (SELECT COUNT(*) FROM users u WHERE u.org_id = o.id) AS members,
            (SELECT COUNT(*) FROM org_clients c WHERE c.org_id = o.id) AS clients
       FROM organizations o ORDER BY o.created_at DESC`
  ).all().map((r) => rowToOrg(r, { admin: true }));
}

// Validate an add/edit form. `current` is the existing row when editing.
function cleanOrgInput(body, current) {
  const b = body || {};
  const has = (k) => b[k] !== undefined;
  const name = has('name') ? String(b.name).trim() : current && current.name;
  if (!name || name.length > 120) return { error: 'Name is required (max 120 characters).' };

  const kind = has('kind') ? String(b.kind).trim().toLowerCase() : current ? current.kind : 'college';
  if (!KINDS.includes(kind)) return { error: 'Type must be College, University or Company.' };

  const slug = has('slug') ? normSlug(b.slug) : current && current.slug;
  if (!slug || !SLUG_RE.test(slug)) {
    return { error: 'Page address must be 3–30 lowercase letters, digits or hyphens (not starting or ending with a hyphen).' };
  }
  if (RESERVED_SLUGS.has(slug)) return { error: `"${slug}" is reserved. Please choose another page address.` };
  const slugTaken = db.prepare('SELECT id FROM organizations WHERE slug = ?').get(slug);
  if (slugTaken && (!current || slugTaken.id !== current.id)) return { error: 'That page address is already used by another organization.' };

  const code = has('memberCode') && String(b.memberCode).trim()
    ? normCode(b.memberCode)
    : current ? current.member_code : normCode(slug);
  if (!CODE_RE.test(code)) return { error: 'Member code must be 3–20 letters, digits or hyphens.' };
  const codeTaken = db.prepare('SELECT id FROM organizations WHERE member_code = ?').get(code);
  if (codeTaken && (!current || codeTaken.id !== current.id)) return { error: 'That member code is already used by another organization.' };

  const contactEmail = has('contactEmail') ? String(b.contactEmail).trim().slice(0, 200) : current ? current.contact_email : '';
  if (contactEmail && !EMAIL_RE.test(contactEmail)) return { error: 'Contact email is not valid.' };

  let allowedDomains = has('allowedDomains') ? String(b.allowedDomains) : current ? current.allowed_domains : '';
  allowedDomains = allowedDomains.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
  if (allowedDomains.some((d) => !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(d))) return { error: 'Allowed email domains look wrong (example: srhu.edu.in).' };
  allowedDomains = [...new Set(allowedDomains)].slice(0, 10).join(', ');

  let maxClients = has('maxClients') ? parseInt(b.maxClients, 10) : current ? current.max_clients : 5;
  if (!Number.isFinite(maxClients) || maxClients < 1 || maxClients > 500) return { error: 'Staff accounts allowed must be between 1 and 500.' };

  const bool = (k, fallback) => (has(k) ? (b[k] === true || ['1', 'true', 'on', 'yes'].includes(String(b[k]).toLowerCase()) ? 1 : 0) : fallback);
  const signupOpen = bool('signupOpen', current ? current.signup_open : 1);
  const active = bool('active', current ? current.active : 1);
  const notes = has('notes') ? String(b.notes).slice(0, 2000) : current ? current.notes : '';

  return { value: { name, kind, slug, code, contactEmail, allowedDomains, maxClients, signupOpen, active, notes } };
}

function createOrg(body) {
  const v = cleanOrgInput(body, null);
  if (v.error) return v;
  const o = v.value;
  const now = Date.now();
  const info = db.prepare(
    `INSERT INTO organizations (name, kind, slug, member_code, signup_key, allowed_domains, contact_email,
                                max_clients, signup_open, active, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(o.name, o.kind, o.slug, o.code, randomKey(8), o.allowedDomains, o.contactEmail,
    o.maxClients, o.signupOpen, o.active, o.notes, now, now);
  return { org: rowToOrg(getOrg(info.lastInsertRowid), { admin: true }) };
}

function updateOrg(id, body) {
  const current = getOrg(id);
  if (!current) return { error: 'Organization not found.', status: 404 };
  const v = cleanOrgInput(body, current);
  if (v.error) return v;
  const o = v.value;
  db.prepare(
    `UPDATE organizations SET name = ?, kind = ?, slug = ?, member_code = ?, allowed_domains = ?, contact_email = ?,
            max_clients = ?, signup_open = ?, active = ?, notes = ?, updated_at = ? WHERE id = ?`
  ).run(o.name, o.kind, o.slug, o.code, o.allowedDomains, o.contactEmail,
    o.maxClients, o.signupOpen, o.active, o.notes, Date.now(), current.id);
  return { org: rowToOrg(getOrg(current.id), { admin: true }) };
}

function rotateSignupKey(id) {
  const current = getOrg(id);
  if (!current) return { error: 'Organization not found.', status: 404 };
  db.prepare('UPDATE organizations SET signup_key = ?, updated_at = ? WHERE id = ?').run(randomKey(8), Date.now(), current.id);
  return { org: rowToOrg(getOrg(current.id), { admin: true }) };
}

// Deleting an organization unlinks its members (their profiles are kept) and
// removes its staff accounts.
function deleteOrg(id) {
  const current = getOrg(id);
  if (!current) return false;
  db.prepare('UPDATE users SET org_id = NULL, org_joined_at = NULL WHERE org_id = ?').run(current.id);
  db.prepare('DELETE FROM organizations WHERE id = ?').run(current.id);
  return true;
}

/* ---------------------------------------------------------------------------
   Member side: the private code on the member's profile
--------------------------------------------------------------------------- */

// What the member sees in their own profile editor.
function memberOrgInfo(userId) {
  const r = db.prepare(
    `SELECT o.name, o.kind, o.member_code, o.active, u.org_joined_at
       FROM users u JOIN organizations o ON o.id = u.org_id WHERE u.id = ?`
  ).get(userId);
  if (!r) return { code: '', org: null };
  return {
    code: r.member_code,
    org: { name: r.name, kind: r.kind, kindLabel: KIND_LABELS[r.kind] || r.kind, active: !!r.active, joinedAt: r.org_joined_at },
  };
}

// Set (or clear, with an empty code) the member's organization code.
function setMemberCode(userId, rawCode) {
  const code = normCode(rawCode);
  if (!code) {
    db.prepare('UPDATE users SET org_id = NULL, org_joined_at = NULL WHERE id = ?').run(userId);
    return memberOrgInfo(userId);
  }
  if (code.length > 20) return { error: 'That code is too long.' };
  const org = getOrgByCode(code);
  if (!org || !org.active) return { error: 'That College / University / Company code was not recognised. Please check it with your institution.' };
  const blocked = db.prepare('SELECT 1 FROM org_member_blocks WHERE org_id = ? AND user_id = ?').get(org.id, userId);
  if (blocked) return { error: `${org.name} has removed your account from its leaderboard. Please contact them if this is a mistake.` };
  const cur = db.prepare('SELECT org_id FROM users WHERE id = ?').get(userId);
  if (!cur || cur.org_id !== org.id) {
    db.prepare('UPDATE users SET org_id = ?, org_joined_at = ? WHERE id = ?').run(org.id, Date.now(), userId);
  }
  return memberOrgInfo(userId);
}

/* ---------------------------------------------------------------------------
   Client (organization staff) accounts
--------------------------------------------------------------------------- */

const CLIENT_COOKIE = 'gxm_org';

function publicClient(c) {
  return { id: c.id, name: c.name, email: c.email, designation: c.designation || '', department: c.department || '', phone: c.phone || '', role: c.role, disabled: !!c.disabled, createdAt: c.created_at, lastLoginAt: c.last_login_at };
}

function listClients(orgId) {
  return db.prepare('SELECT * FROM org_clients WHERE org_id = ? ORDER BY created_at').all(orgId).map(publicClient);
}

function signClientToken(client) {
  return jwt.sign({ kind: 'org', cid: client.id, oid: client.org_id, tv: client.token_version || 0 }, config.jwtSecret, { expiresIn: '7d' });
}
function setClientCookie(res, client) {
  res.cookie(CLIENT_COOKIE, signClientToken(client), {
    httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}
function clearClientCookie(res) {
  res.clearCookie(CLIENT_COOKIE);
}

// The signed-in client for organization `orgId`, or null.
function clientFromRequest(req, orgId) {
  const token = req.cookies ? req.cookies[CLIENT_COOKIE] : null;
  if (!token) return null;
  try {
    const p = jwt.verify(token, config.jwtSecret);
    if (p.kind !== 'org' || p.oid !== orgId) return null;
    const c = db.prepare('SELECT * FROM org_clients WHERE id = ? AND org_id = ?').get(p.cid, orgId);
    if (!c || c.disabled || (p.tv || 0) !== (c.token_version || 0)) return null;
    return c;
  } catch (_e) {
    return null;
  }
}

function signupClient(org, body, bcrypt) {
  const b = body || {};
  const name = String(b.name || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const password = String(b.password || '');
  const key = String(b.signupKey || '').trim().toUpperCase().replace(/\s+/g, '');
  const designation = String(b.designation || '').trim();
  const department = String(b.department || '').trim();
  const phone = String(b.phone || '').trim();
  if (!org.signup_open) return { error: 'Sign-up is closed for this organization. Please contact getxmatch.' };
  if (!name || name.length > 80) return { error: 'Please enter your full name (max 80 characters).' };
  if (!designation || designation.length > 80) return { error: 'Please enter your designation (max 80 characters).' };
  if (department.length > 80) return { error: 'Department can be at most 80 characters.' };
  if (phone && !/^\+?[0-9 ()-]{7,20}$/.test(phone)) return { error: 'Please enter a valid phone number, or leave it empty.' };
  if (!EMAIL_RE.test(email) || email.length > 200) return { error: 'Please enter a valid official email address.' };
  if (password.length < 8 || password.length > 200) return { error: 'Password must be at least 8 characters.' };
  if (b.confirmPassword !== undefined && String(b.confirmPassword) !== password) return { error: 'The two passwords do not match.' };
  if (!b.authorised) return { error: `Please confirm that you are authorised by ${org.name} to view this dashboard.` };
  const want = String(org.signup_key).toUpperCase();
  if (!key || key.length !== want.length || !crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want))) {
    return { error: 'The signup key is not correct. getxmatch sends it to your organization.' };
  }
  const domains = org.allowed_domains.split(',').map((d) => d.trim()).filter(Boolean);
  if (domains.length && !domains.some((d) => email.endsWith('@' + d))) {
    return { error: `Please use your organization email (${domains.map((d) => '@' + d).join(', ')}).` };
  }
  if (db.prepare('SELECT 1 FROM org_clients WHERE org_id = ? AND email = ?').get(org.id, email)) {
    return { error: 'An account with this email already exists. Please log in.' };
  }
  const count = clientCount(org.id);
  if (count >= org.max_clients) return { error: `This organization already has its ${org.max_clients} staff account(s). Ask your dashboard owner or getxmatch for more.` };
  const role = count === 0 ? 'owner' : 'viewer';
  const now = Date.now();
  const info = db.prepare(
    `INSERT INTO org_clients (org_id, name, email, designation, department, phone, password_hash, role, created_at, last_login_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(org.id, name, email, designation, department, phone, bcrypt.hashSync(password, 12), role, now, now);
  return { client: db.prepare('SELECT * FROM org_clients WHERE id = ?').get(info.lastInsertRowid) };
}

function loginClient(org, body, bcrypt) {
  const email = String((body && body.email) || '').trim().toLowerCase();
  const password = String((body && body.password) || '');
  const c = db.prepare('SELECT * FROM org_clients WHERE org_id = ? AND email = ?').get(org.id, email);
  if (!c || !bcrypt.compareSync(password, c.password_hash)) return { error: 'Email or password is incorrect.' };
  if (c.disabled) return { error: 'This account has been disabled. Please contact your dashboard owner.' };
  db.prepare('UPDATE org_clients SET last_login_at = ? WHERE id = ?').run(Date.now(), c.id);
  return { client: c };
}

/* ---------------------------------------------------------------------------
   The organization's leaderboards
--------------------------------------------------------------------------- */

// Ranks with shared ties, like src/points.js. `key(row)` gives the points.
function rankRows(rows, key) {
  rows.sort((a, b) => key(b) - key(a) || a.displayName.localeCompare(b.displayName));
  rows.forEach((row, i) => {
    row.rank = i > 0 && key(row) === key(rows[i - 1]) ? rows[i - 1].rank : i + 1;
  });
  return rows;
}

// Every board (overall + one per quiz category) limited to the members linked
// to `orgId`. Each row also carries the member's rank on the whole site.
function orgLeaderboards(orgId) {
  const members = new Map(
    db.prepare('SELECT id, org_joined_at, last_seen_at, last_login_at FROM users WHERE org_id = ?').all(orgId).map((r) => [r.id, r])
  );
  const all = rankedUsers();
  const overall = all
    .filter((r) => members.has(r.id))
    .map((r) => {
      const m = members.get(r.id);
      return {
        id: r.id,
        username: r.username,
        displayName: r.displayName,
        avatar: r.avatar,
        globalRank: r.rank,
        points: r.points,
        totalPoints: r.points,
        quizzes: r.quizzes,
        quizPoints: r.quizPoints,
        challengePoints: r.challengePoints,
        friends: r.friends,
        followers: r.followers,
        likes: r.likes,
        blogLikes: r.blogLikes,
        polls: r.polls,
        ratingAvg: r.ratingAvg,
        ratingCount: r.ratingCount,
        penalty: r.penalty,
        categoryPoints: r.categoryPoints || {},
        joinedAt: m.org_joined_at,
        lastActiveAt: Math.max(m.last_seen_at || 0, m.last_login_at || 0) || null,
      };
    });
  rankRows(overall, (r) => r.points);
  const boards = [{ id: 'overall', label: 'Overall', emoji: '👑', description: 'Ranked by total getxmatch points.', rows: overall }];
  for (const c of QUIZ_CATEGORIES.filter((cat) => cat.board)) {
    const rows = overall
      .filter((r) => r.categoryPoints[c.id] !== undefined)
      .map((r) => ({ ...r, points: r.categoryPoints[c.id] }));
    boards.push({ id: c.id, label: c.label, emoji: c.emoji, description: `Ranked by points in ${c.label} quizzes.`, rows: rankRows(rows, (r) => r.points) });
  }
  for (const b of boards) for (const r of b.rows) delete r.categoryPoints;
  return boards;
}

// Headline numbers for the dashboard.
function orgStats(orgId, overallRows) {
  const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const monthAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const rows = overallRows;
  const total = rows.reduce((s, r) => s + r.points, 0);
  const quizzes = rows.reduce((s, r) => s + r.quizzes, 0);
  const newThisMonth = db.prepare('SELECT COUNT(*) AS n FROM users WHERE org_id = ? AND org_joined_at >= ?').get(orgId, monthAgo).n;
  return {
    members: rows.length,
    activeWeek: rows.filter((r) => r.lastActiveAt && r.lastActiveAt >= weekAgo).length,
    newThisMonth,
    totalPoints: total,
    averagePoints: rows.length ? Math.round(total / rows.length) : 0,
    quizzesTaken: quizzes,
    top: rows[0] ? { displayName: rows[0].displayName, username: rows[0].username, points: rows[0].points } : null,
  };
}

// The organization removes a member from its board: unlinks them and stops
// the code linking them again (until it un-blocks them).
function blockMember(orgId, username) {
  const u = db.prepare('SELECT id, org_id FROM users WHERE username = ?').get(String(username || ''));
  if (!u) return { error: 'Member not found.', status: 404 };
  db.prepare('INSERT OR IGNORE INTO org_member_blocks (org_id, user_id, created_at) VALUES (?, ?, ?)').run(orgId, u.id, Date.now());
  if (u.org_id === orgId) db.prepare('UPDATE users SET org_id = NULL, org_joined_at = NULL WHERE id = ?').run(u.id);
  return { ok: true };
}
function unblockMember(orgId, username) {
  const u = db.prepare('SELECT id FROM users WHERE username = ?').get(String(username || ''));
  if (!u) return { error: 'Member not found.', status: 404 };
  db.prepare('DELETE FROM org_member_blocks WHERE org_id = ? AND user_id = ?').run(orgId, u.id);
  return { ok: true };
}
function listBlocked(orgId) {
  return db.prepare(
    `SELECT u.username, p.display_name, b.created_at FROM org_member_blocks b
       JOIN users u ON u.id = b.user_id LEFT JOIN profiles p ON p.user_id = u.id
      WHERE b.org_id = ? ORDER BY b.created_at DESC`
  ).all(orgId).map((r) => ({ username: r.username, displayName: r.display_name || r.username, blockedAt: r.created_at }));
}

module.exports = {
  KINDS,
  KIND_LABELS,
  CLIENT_COOKIE,
  normCode,
  portalUrl,
  rowToOrg,
  getOrg,
  getOrgBySlug,
  listOrgs,
  createOrg,
  updateOrg,
  rotateSignupKey,
  deleteOrg,
  memberOrgInfo,
  setMemberCode,
  publicClient,
  listClients,
  setClientCookie,
  clearClientCookie,
  clientFromRequest,
  signupClient,
  loginClient,
  orgLeaderboards,
  orgStats,
  blockMember,
  unblockMember,
  listBlocked,
};
