'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');

const db = require('../db');
const config = require('../config');
const { sendAdminResetLink, smtpReady } = require('../mail');
const { isOnline, broadcastNotify, disconnectUser, notifyUser, broadcastLeaderboardChange } = require('../socket');
const push = require('../push');
const { buildFeed, pruneActivity } = require('./events');
const { leaderboards } = require('../points');
const { QUIZ_TYPES, isGraded } = require('../quizTypes');
const { isValidCategory } = require('../quizCategories');
const quizPool = require('../quizPool');
const { imageUpload } = require('../upload');
const { buildProfile } = require('../profileData');
const { saveProfile } = require('../profileWrite');
const { getSiteSeo, setSiteSeo, screenshotsAllowed, setScreenshotsAllowed } = require('../settings');
const seo = require('../seo');
const ads = require('../ads');
const hw = require('../highway');
const blogs = require('../blogs');
const { deleteUser } = require('../account');
const {
  ADMIN_COOKIE,
  signAdminToken,
  setAdminCookie,
  clearAdminCookie,
  requireAdmin,
} = require('../auth');

const router = express.Router();

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;

const adminLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.' },
});

function sha256(s) {
  return crypto.createHash('sha256').update(s).digest('hex');
}

function getAdmin() {
  return db.prepare('SELECT id, email, password_hash FROM admin_account WHERE id = 1').get();
}

/* ---------------------------------------------------------------------------
   Password set/reset via a rotating, single-use emailed link.
--------------------------------------------------------------------------- */

// POST /api/admin/request-reset — email a fresh link to the admin address.
// Every call clears prior tokens, so the previous link stops working.
router.post('/request-reset', adminLimiter, async (req, res) => {
  // Without SMTP the link can't be emailed. In production that's an error the
  // admin must see; in development the link is printed to the server console.
  if (!smtpReady && config.isProd) {
    return res.status(503).json({
      error: 'Email is not configured on this server (SMTP_USER / SMTP_PASS are missing), so the link cannot be sent.',
    });
  }
  const rawToken = crypto.randomBytes(32).toString('hex');
  const now = Date.now();

  db.prepare('DELETE FROM admin_reset_tokens').run();
  db.prepare(
    'INSERT INTO admin_reset_tokens (token_hash, expires_at, used, created_at) VALUES (?, ?, 0, ?)'
  ).run(sha256(rawToken), now + config.adminResetTtlMs, now);

  const url = `${config.publicUrl}/admin/reset?token=${rawToken}`;
  try {
    await sendAdminResetLink(url);
  } catch (e) {
    // Log the real reason (bad SMTP password, blocked port, rejected sender …).
    console.error('admin reset email failed:', e.code || '', e.responseCode || '', e.message);
    return res.status(502).json({
      error: 'Could not send the email — the mail server refused it. Check the SMTP settings; the server log has the exact reason.',
    });
  }
  // Don't reveal the admin address anywhere client-facing; just confirm.
  res.json({ ok: true, emailed: smtpReady });
});

// GET /api/admin/reset/valid?token=... — is this link still usable?
router.get('/reset/valid', (req, res) => {
  const token = req.query.token || '';
  const row = db.prepare('SELECT expires_at, used FROM admin_reset_tokens WHERE token_hash = ?')
    .get(sha256(String(token)));
  const valid = !!row && row.used === 0 && Date.now() <= row.expires_at;
  res.json({ valid });
});

// POST /api/admin/reset — consume the link and set the admin password.
router.post('/reset', adminLimiter, (req, res) => {
  const { token, password } = req.body || {};
  if (!token || !password || password.length < 8) {
    return res.status(400).json({ error: 'A valid link and a password of at least 8 characters are required.' });
  }
  const row = db.prepare('SELECT token_hash, expires_at, used FROM admin_reset_tokens WHERE token_hash = ?')
    .get(sha256(String(token)));
  if (!row || row.used === 1 || Date.now() > row.expires_at) {
    return res.status(400).json({ error: 'This link is invalid or has expired. Request a new one.' });
  }

  db.prepare('UPDATE admin_account SET password_hash = ?, updated_at = ? WHERE id = 1')
    .run(bcrypt.hashSync(password, 12), Date.now());
  // Single-use: clear all tokens so this and any other link stop working.
  db.prepare('DELETE FROM admin_reset_tokens').run();

  res.json({ ok: true });
});

/* ---------------------------------------------------------------------------
   Admin session
--------------------------------------------------------------------------- */

// POST /api/admin/login
router.post('/login', adminLimiter, (req, res) => {
  const { password } = req.body || {};
  const admin = getAdmin();
  if (!admin.password_hash) {
    return res.status(403).json({ error: 'No admin password set yet. Use the emailed link to set one.' });
  }
  if (!password || !bcrypt.compareSync(password, admin.password_hash)) {
    return res.status(401).json({ error: 'Incorrect password.' });
  }
  setAdminCookie(res, signAdminToken());
  res.json({ ok: true });
});

// POST /api/admin/logout
router.post('/logout', (req, res) => {
  clearAdminCookie(res);
  res.json({ ok: true });
});

// GET /api/admin/me — session check + whether a password has been set.
router.get('/me', (req, res) => {
  const admin = getAdmin();
  const token = req.cookies ? req.cookies[ADMIN_COOKIE] : null;
  let authenticated = false;
  try {
    authenticated = jwt.verify(token, config.jwtSecret).role === 'admin';
  } catch (_e) { authenticated = false; }
  res.json({ authenticated, hasPassword: !!admin.password_hash });
});

/* ---------------------------------------------------------------------------
   User management (admin only)
--------------------------------------------------------------------------- */

// GET /api/admin/users — every user, with online status and profile info.
router.get('/users', requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT u.id, u.username, u.email, u.created_at,
            p.display_name, p.avatar
     FROM users u
     LEFT JOIN profiles p ON p.user_id = u.id
     ORDER BY u.created_at DESC`
  ).all();

  res.json({
    users: rows.map((r) => ({
      id: r.id,
      username: r.username,
      email: r.email || null,
      displayName: r.display_name || null,
      avatar: r.avatar ? `/uploads/${r.avatar}` : null,
      hasProfile: !!r.display_name,
      online: isOnline(r.id),
      createdAt: r.created_at,
    })),
  });
});

// POST /api/admin/users — create a user with no email (admin sets password).
router.post('/users', requireAdmin, (req, res) => {
  const { username, password, displayName } = req.body || {};
  if (!username || !USERNAME_RE.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-20 letters, numbers, or underscores.' });
  }
  if (!password || password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  const clash = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (clash) return res.status(409).json({ error: 'That username is already taken.' });

  const now = Date.now();
  const info = db
    .prepare('INSERT INTO users (username, email, password_hash, created_at) VALUES (?, NULL, ?, ?)')
    .run(username, bcrypt.hashSync(password, 12), now);
  require('../referrals').ensureCode(info.lastInsertRowid);

  // Always seed a minimal profile so the account is browsable and its name
  // resolves everywhere. Without a profile row the user is excluded from the
  // people list and leaderboard (both inner-join profiles) and shows up as a
  // "user<id>" fallback in chats. Default the display name to the username when
  // the admin didn't provide one.
  const dn = (displayName || '').trim();
  const profileName = (dn || username).slice(0, 50);
  db.prepare(
    'INSERT INTO profiles (user_id, display_name, bio, avatar, updated_at) VALUES (?, ?, \'\', NULL, ?)'
  ).run(info.lastInsertRowid, profileName, now);

  res.status(201).json({
    user: { id: info.lastInsertRowid, username, email: null, displayName: profileName },
  });
});

// GET /api/admin/users/:id/profile — a user's profile for the admin editor
// (or profile: null if they haven't got one yet).
router.get('/users/:id/profile', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  // Build it as if the owner is viewing, so every field is populated.
  const profile = buildProfile(id, id);
  res.json({ username: user.username, profile: profile || null });
});

// PUT /api/admin/users/:id/profile — create or update a user's profile on
// their behalf (same rules as the member-facing editor, minus the email).
router.put('/users/:id/profile', requireAdmin, imageUpload.single('avatar'), (req, res) => {
  const id = parseInt(req.params.id, 10);
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!user) { removeUpload(req.file && req.file.filename); return res.status(404).json({ error: 'User not found.' }); }
  const out = saveProfile(id, req.body, req.file);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json({ profile: out.profile });
});

/* ---------------- Recent Activity moderation ---------------- */

// Suspension state for a feed participant (null for announcements).
function withBlockState(u) {
  if (!u) return null;
  const row = db.prepare('SELECT suspended_until, suspended_reason FROM users WHERE id = ?').get(u.id);
  const until = row && row.suspended_until > Date.now() ? row.suspended_until : null;
  return { id: u.id, username: u.username, displayName: u.displayName, avatar: u.avatar,
    blockedUntil: until, blockedReason: until ? row.suspended_reason || null : null };
}

// GET /api/admin/activity — the Recent Activity feed as members see it, plus
// everyone currently blocked.
router.get('/activity', requireAdmin, (req, res) => {
  const events = buildFeed(null).map((ev) => ({
    id: ev.id, type: ev.type, at: ev.at, icon: ev.icon, title: ev.title || null,
    text: ev.text, image: ev.image || null,
    actor: withBlockState(ev.actor), target: withBlockState(ev.target),
  }));
  const blocked = db.prepare(
    `SELECT u.id, u.username, COALESCE(NULLIF(p.display_name, ''), u.username) AS display_name,
            u.suspended_until, u.suspended_reason
       FROM users u LEFT JOIN profiles p ON p.user_id = u.id
      WHERE u.suspended_until > ? ORDER BY u.suspended_until`
  ).all(Date.now()).map((r) => ({
    id: r.id, username: r.username, displayName: r.display_name,
    blockedUntil: r.suspended_until, blockedReason: r.suspended_reason || null,
  }));
  res.json({ events, blocked });
});

// DELETE /api/admin/activity/:id — remove one item from Recent Activity.
// A shared image (and its file) or an announcement is deleted outright; any
// other item is built from live data (a friendship, a chat, a quiz attempt…),
// which stays — the item is just hidden from the feed (see hidden_activities).
router.delete('/activity/:id', requireAdmin, (req, res) => {
  const id = String(req.params.id);
  const ev = buildFeed(null).find((e) => e.id === id);
  if (!ev) return res.status(404).json({ error: 'That activity is no longer in the feed.' });
  const m = /^(post|admin)-(\d+)$/.exec(id);
  if (m && m[1] === 'post') {
    const row = db.prepare('SELECT image FROM activity_posts WHERE id = ?').get(m[2]);
    db.prepare('DELETE FROM activity_posts WHERE id = ?').run(m[2]);
    if (row) removeUpload(row.image);
  } else if (m && m[1] === 'admin') {
    db.prepare('DELETE FROM admin_events WHERE id = ?').run(m[2]);
  } else {
    db.prepare(
      `INSERT INTO hidden_activities (event_id, hidden_up_to, created_at) VALUES (?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET hidden_up_to = excluded.hidden_up_to`
    ).run(id, ev.at, Date.now());
  }
  res.json({ ok: true });
});

/* ---------------------------------------------------------------------------
   News feeds for Recent Activity (src/news.js)
--------------------------------------------------------------------------- */
const news = require('../news');

function feedRow(f) {
  return {
    id: f.id,
    url: f.url,
    title: f.title || '',
    interests: news.parseInterestList(f.interests),
    country: f.country || null,
    familySafe: !!f.family_safe,
    enabled: !!f.enabled,
    lastFetchedAt: f.last_fetched_at || null,
    lastError: f.last_error || null,
    items: f.items || 0,
  };
}

function cleanInterests(raw) {
  const allowed = new Set(news.INTERESTS);
  return [...new Set((Array.isArray(raw) ? raw : []).filter((i) => allowed.has(i)))];
}

// GET /api/admin/news — every feed (with its item count), the interest list
// and the latest headlines.
router.get('/news', requireAdmin, (_req, res) => {
  const feeds = db.prepare(
    `SELECT f.*, (SELECT COUNT(*) FROM news_items i WHERE i.feed_id = f.id) AS items
       FROM news_feeds f ORDER BY f.created_at DESC, f.id DESC`
  ).all().map(feedRow);
  const items = db.prepare(
    `SELECT i.id, i.title, i.link, i.published_at, i.hidden, f.title AS source, f.url AS feed_url
       FROM news_items i JOIN news_feeds f ON f.id = i.feed_id
      ORDER BY i.published_at DESC LIMIT 100`
  ).all().map((r) => ({ id: r.id, title: r.title, link: r.link, at: r.published_at, hidden: !!r.hidden, source: r.source || r.feed_url }));
  res.json({ feeds, items, interests: news.INTERESTS });
});

// POST /api/admin/news/feeds  { url, interests: [], familySafe } — add a feed
// and fetch it straight away (the result says whether it worked).
router.post('/news/feeds', requireAdmin, async (req, res) => {
  const b = req.body || {};
  const url = news.safeUrl(b.url);
  if (!url) return res.status(400).json({ error: 'Enter the feed’s full http(s) address.' });
  const interests = cleanInterests(b.interests);
  if (!interests.length) return res.status(400).json({ error: 'Pick at least one area of interest.' });
  if (db.prepare('SELECT 1 FROM news_feeds WHERE url = ?').get(url)) return res.status(409).json({ error: 'That feed is already on the list.' });
  const info = db.prepare(
    'INSERT INTO news_feeds (url, title, interests, family_safe, enabled, created_at) VALUES (?, ?, ?, ?, 1, ?)'
  ).run(url, String(b.title || '').trim().slice(0, 120), JSON.stringify(interests), b.familySafe === false ? 0 : 1, Date.now());
  const result = await news.fetchFeed({ id: info.lastInsertRowid, url });
  res.status(201).json({ result });
});

// PUT /api/admin/news/feeds/:id  { title?, interests?, familySafe?, enabled? }
router.put('/news/feeds/:id', requireAdmin, (req, res) => {
  const f = db.prepare('SELECT * FROM news_feeds WHERE id = ?').get(req.params.id);
  if (!f) return res.status(404).json({ error: 'Feed not found.' });
  const b = req.body || {};
  const interests = b.interests !== undefined ? cleanInterests(b.interests) : news.parseInterestList(f.interests);
  // A country feed with no interests is that country's top stories (shown to all there).
  if (!interests.length && !f.country) return res.status(400).json({ error: 'Pick at least one area of interest.' });
  db.prepare('UPDATE news_feeds SET title = ?, interests = ?, family_safe = ?, enabled = ? WHERE id = ?').run(
    b.title !== undefined ? String(b.title).trim().slice(0, 120) : f.title,
    JSON.stringify(interests),
    b.familySafe !== undefined ? (b.familySafe ? 1 : 0) : f.family_safe,
    b.enabled !== undefined ? (b.enabled ? 1 : 0) : f.enabled,
    f.id
  );
  res.json({ ok: true });
});

// DELETE /api/admin/news/feeds/:id — remove a feed and its headlines.
router.delete('/news/feeds/:id', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM news_items WHERE feed_id = ?').run(req.params.id);
  const info = db.prepare('DELETE FROM news_feeds WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Feed not found.' });
  res.json({ ok: true });
});

// POST /api/admin/news/feeds/:id/fetch — fetch one feed now.
router.post('/news/feeds/:id/fetch', requireAdmin, async (req, res) => {
  const f = db.prepare('SELECT id, url FROM news_feeds WHERE id = ?').get(req.params.id);
  if (!f) return res.status(404).json({ error: 'Feed not found.' });
  res.json({ result: await news.fetchFeed(f) });
});

// POST /api/admin/news/fetch — fetch every enabled feed now (in the background).
router.post('/news/fetch', requireAdmin, (_req, res) => {
  news.fetchAll().catch(() => {});
  res.json({ ok: true });
});

// POST /api/admin/news/items/:id/hide  { hidden } — take a headline off (or
// put it back on) members' feeds.
router.post('/news/items/:id/hide', requireAdmin, (req, res) => {
  const hidden = !(req.body && req.body.hidden === false);
  const info = db.prepare('UPDATE news_items SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Headline not found.' });
  res.json({ ok: true, hidden });
});

/* ---------------------------------------------------------------------------
   Keyword alerts on Recent Activity (src/alerts.js)
--------------------------------------------------------------------------- */
const alerts = require('../alerts');

// GET /api/admin/alerts — the keywords, websites, last fetch and current alerts.
router.get('/alerts', requireAdmin, (_req, res) => {
  res.json({
    ...alerts.getConfig(),
    maxKeywords: alerts.MAX_KEYWORDS,
    maxSites: alerts.MAX_SITES,
    lastFetch: alerts.lastFetch(),
    items: alerts.listAlerts({ limit: 100, includeHidden: true }),
  });
});

// PUT /api/admin/alerts  { keywords: "a, b", sites: "x.com, y.com" } — save,
// then fetch fresh alerts for the new lists (awaited so the admin sees them).
router.put('/alerts', requireAdmin, async (req, res) => {
  const cfg = alerts.setConfig({ keywords: req.body && req.body.keywords, sites: req.body && req.body.sites });
  const result = cfg.keywords.length ? await alerts.fetchAll() : { ok: true, added: 0, errors: [] };
  res.json({ ...cfg, result });
});

// POST /api/admin/alerts/fetch — fetch alerts now.
router.post('/alerts/fetch', requireAdmin, async (_req, res) => {
  res.json({ result: await alerts.fetchAll() });
});

// POST /api/admin/alerts/items/:id/hide  { hidden } — hide / show one alert.
router.post('/alerts/items/:id/hide', requireAdmin, (req, res) => {
  const hidden = !(req.body && req.body.hidden === false);
  if (!alerts.setHidden(req.params.id, hidden)) return res.status(404).json({ error: 'Alert not found.' });
  res.json({ ok: true, hidden });
});

/* ---------------------------------------------------------------------------
   Job openings in the Alerts panel (src/jobs.js)
--------------------------------------------------------------------------- */
const jobs = require('../jobs');

// GET /api/admin/jobs — job feeds, keyword filter and the latest jobs.
router.get('/jobs', requireAdmin, (_req, res) => {
  res.json({
    feeds: jobs.feedRows(),
    keywords: jobs.getKeywords(),
    maxKeywords: jobs.MAX_KEYWORDS,
    items: jobs.listJobs({ limit: 100, includeHidden: true }),
  });
});

// PUT /api/admin/jobs/keywords  { keywords: "fresher, intern" } — '' = all jobs.
router.put('/jobs/keywords', requireAdmin, (req, res) => {
  res.json({ keywords: jobs.setKeywords(req.body && req.body.keywords) });
});

// POST /api/admin/jobs/feeds  { url, title?, country? } — add and fetch a feed.
router.post('/jobs/feeds', requireAdmin, async (req, res) => {
  const out = await jobs.addFeed(req.body || {});
  if (out.error) return res.status(400).json({ error: out.error });
  res.status(201).json(out);
});

// PUT /api/admin/jobs/feeds/:id  { title?, country?, enabled? }
router.put('/jobs/feeds/:id', requireAdmin, (req, res) => {
  if (!jobs.updateFeed(req.params.id, req.body || {})) return res.status(404).json({ error: 'Feed not found.' });
  res.json({ ok: true });
});

// DELETE /api/admin/jobs/feeds/:id — remove a feed and its jobs.
router.delete('/jobs/feeds/:id', requireAdmin, (req, res) => {
  if (!jobs.deleteFeed(req.params.id)) return res.status(404).json({ error: 'Feed not found.' });
  res.json({ ok: true });
});

// POST /api/admin/jobs/feeds/:id/fetch — fetch one feed now.
router.post('/jobs/feeds/:id/fetch', requireAdmin, async (req, res) => {
  const result = await jobs.fetchOne(req.params.id);
  if (!result) return res.status(404).json({ error: 'Feed not found.' });
  res.json({ result });
});

// POST /api/admin/jobs/items/:id/hide  { hidden } — hide / show one job.
router.post('/jobs/items/:id/hide', requireAdmin, (req, res) => {
  const hidden = !(req.body && req.body.hidden === false);
  if (!jobs.setHidden(req.params.id, hidden)) return res.status(404).json({ error: 'Job not found.' });
  res.json({ ok: true, hidden });
});

const MAX_BLOCK_HOURS = 365 * 24;

// POST /api/admin/users/:id/block  { amount, unit: 'hours' | 'days', reason }
// Suspends the member for that long (replacing any current suspension): they
// can't use the app, and their open sessions are cut off right away.
router.post('/users/:id/block', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const user = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const b = req.body || {};
  const amount = Number(b.amount);
  const hours = b.unit === 'days' ? amount * 24 : b.unit === 'hours' ? amount : NaN;
  if (!Number.isInteger(amount) || amount < 1 || !(hours <= MAX_BLOCK_HOURS)) {
    return res.status(400).json({ error: 'Block for a whole number of hours or days, up to 365 days.' });
  }
  const reason = String(b.reason || '').trim().slice(0, 200) || 'Blocked by admin';
  const until = Date.now() + hours * 3600 * 1000;
  db.prepare('UPDATE users SET suspended_until = ?, suspended_reason = ? WHERE id = ?').run(until, reason, id);
  // Show the "Account suspended" notice in their open tabs, then cut them off.
  notifyUser(id, 'account:suspended', { until, reason });
  setTimeout(() => disconnectUser(id), 1000).unref();
  res.json({ ok: true, blockedUntil: until });
});

// DELETE /api/admin/users/:id/block — lift a block / suspension early.
router.delete('/users/:id/block', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  const info = db.prepare('UPDATE users SET suspended_until = NULL, suspended_reason = NULL WHERE id = ?').run(id);
  if (!info.changes) return res.status(404).json({ error: 'User not found.' });
  res.json({ ok: true });
});

// DELETE /api/admin/users/:id — remove a user (cascades to their data, and
// deletes their uploaded pictures, reels and voice notes).
router.delete('/users/:id', requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!id) return res.status(400).json({ error: 'Invalid user id.' });
  if (!deleteUser(id)) return res.status(404).json({ error: 'User not found.' });
  disconnectUser(id);
  res.json({ ok: true });
});

/* ===========================================================================
   Content management (admin only): quizzes, polls, blogs, events.
=========================================================================== */

function parseJson(raw, fallback) {
  if (raw == null) return fallback;
  if (typeof raw !== 'string') return raw;
  try { const v = JSON.parse(raw); return v == null ? fallback : v; } catch (_e) { return fallback; }
}

function removeUpload(filename) {
  if (!filename) return;
  fs.promises.unlink(path.join(config.uploadsDir, path.basename(filename))).catch(() => {});
}

// A URL-friendly slug from arbitrary text.
function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

// On-page SEO fields shared by quizzes, polls and blogs, with per-field length
// caps. Text fields plus two boolean robots flags.
const SEO_FIELDS = {
  metaTitle: 70,
  metaDescription: 320,
  slug: 80,
  focusKeyword: 80,
  metaKeywords: 300,
  canonicalUrl: 500,
  ogTitle: 100,
  ogDescription: 320,
  ogImage: 500,
  ogType: 40,
  twitterCard: 40,
  twitterTitle: 100,
  twitterDescription: 320,
  twitterImage: 500,
};

const truthy = (v) => v === true || v === 'true' || v === 1 || v === '1' || v === 'on';

// Validate + normalise the posted SEO object (may be a JSON string from a
// multipart form). Falls back to a slug derived from `fallbackTitle`.
function normalizeSeo(raw, fallbackTitle) {
  const o = parseJson(raw, {}) || {};
  const out = {};
  for (const [key, max] of Object.entries(SEO_FIELDS)) {
    out[key] = (o[key] == null ? '' : String(o[key])).trim().slice(0, max);
  }
  out.slug = slugify(out.slug || fallbackTitle);
  out.noindex = truthy(o.noindex);
  out.nofollow = truthy(o.nofollow);
  return JSON.stringify(out);
}

// Validate + normalise a quiz's questions array. Returns { value } or { error }.
// Every question is a prompt, its choices, the points it's worth and its time
// limit. Standard (graded) quizzes also mark each question's correct option
// (answer = its index); compatibility quizzes have no "correct" option.
function normalizeQuestions(raw, type) {
  const graded = isGraded(type);
  const arr = parseJson(raw, null);
  if (!Array.isArray(arr) || arr.length === 0) return { error: 'A quiz needs at least one question.' };
  const out = [];
  for (const q of arr) {
    const prompt = (q && typeof q.prompt === 'string' ? q.prompt : '').trim();
    const options = Array.isArray(q && q.options)
      ? q.options.map((o) => String(o).trim()).filter(Boolean)
      : [];
    if (!prompt) return { error: 'Every question needs a prompt.' };
    if (options.length < 2) return { error: 'Every question needs at least two options.' };
    // Points a member earns for answering within the time limit, and the time
    // limit in seconds (0 = untimed).
    const points = Number(q.points == null || q.points === '' ? 0 : q.points);
    if (!Number.isInteger(points) || points < 0 || points > 1000) {
      return { error: 'Points for each question must be a whole number from 0 to 1000.' };
    }
    const seconds = Number(q.seconds == null || q.seconds === '' ? 0 : q.seconds);
    if (!Number.isInteger(seconds) || seconds < 0 || seconds > 3600 || (seconds > 0 && seconds < 5)) {
      return { error: 'Time for each question must be 0 (no limit) or 5 to 3600 seconds.' };
    }
    const kept = options.slice(0, 8);
    const item = { prompt: prompt.slice(0, 300), options: kept, points, seconds };
    if (graded) {
      const answer = Number(q.answer == null || q.answer === '' ? NaN : q.answer);
      if (!Number.isInteger(answer) || answer < 0 || answer >= kept.length) {
        return { error: `Please mark the correct answer for question ${out.length + 1}.` };
      }
      item.answer = answer;
    }
    out.push(item);
  }
  return { value: out };
}

/* ---------------- Quizzes ---------------- */

function normalizeCategory(raw) {
  const c = String(raw || '');
  return isValidCategory(c) ? { value: c } : { error: 'Please choose the quiz category.' };
}

function normalizeType(raw) {
  const t = String(raw || 'compatibility');
  return QUIZ_TYPES[t] ? { value: t } : { error: 'Unknown quiz type.' };
}

// Negative marking: points deducted for each question left unanswered when its
// time runs out (0 = none). Returns { value } or { error }.
function normalizeNegative(raw) {
  const n = Number(raw == null || raw === '' ? 0 : raw);
  if (!Number.isInteger(n) || n < 0 || n > 1000) {
    return { error: 'Negative marking must be a whole number from 0 to 1000.' };
  }
  return { value: n };
}

// GET /api/admin/quizzes — full quizzes including correct answers.
router.get('/quizzes', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT id, title, description, questions, pool, negative_marks, type, category, seo, created_at, updated_at FROM quizzes ORDER BY created_at DESC').all();
  res.json({
    quizzes: rows.map((r) => ({
      id: r.id,
      title: r.title,
      description: r.description,
      questions: parseJson(r.questions, []),
      pool: parseJson(r.pool, []),
      poolMinActive: quizPool.POOL_MIN_ACTIVE,
      negativeMarks: r.negative_marks || 0,
      type: r.type,
      category: r.category || null,
      seo: parseJson(r.seo, {}),
      attempts: db.prepare('SELECT COUNT(*) AS n FROM quiz_attempts WHERE quiz_id = ?').get(r.id).n,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

// POST /api/admin/quizzes
router.post('/quizzes', requireAdmin, (req, res) => {
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) return res.status(400).json({ error: 'Title is required.' });
  const description = ((req.body && req.body.description) || '').trim().slice(0, 500);
  const type = normalizeType(req.body && req.body.type);
  if (type.error) return res.status(400).json({ error: type.error });
  const q = normalizeQuestions(req.body && req.body.questions, type.value);
  if (q.error) return res.status(400).json({ error: q.error });
  // Only standard quizzes have a question pool (it needs right answers).
  const pool = isGraded(type.value) ? quizPool.normalizePool(req.body && req.body.pool, q.value) : { value: [] };
  if (pool.error) return res.status(400).json({ error: pool.error });
  const neg = normalizeNegative(req.body && req.body.negativeMarks);
  if (neg.error) return res.status(400).json({ error: neg.error });
  const category = normalizeCategory(req.body && req.body.category);
  if (category.error) return res.status(400).json({ error: category.error });

  const seo = normalizeSeo(req.body && req.body.seo, title);
  const now = Date.now();
  const info = db.prepare(
    'INSERT INTO quizzes (title, description, questions, pool, negative_marks, type, category, seo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(title.slice(0, 150), description, JSON.stringify(q.value), JSON.stringify(pool.value), neg.value, type.value, category.value, seo, now, now);
  broadcastNotify(); // "new quiz" in members' Notifications
  push.pushToAll({ title: '🧠 New quiz', body: title.slice(0, 150), url: `/quizzes/${info.lastInsertRowid}`, tag: 'new-quiz' });
  res.status(201).json({ id: info.lastInsertRowid });
});

// PUT /api/admin/quizzes/:id
router.put('/quizzes/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM quizzes WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Quiz not found.' });
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) return res.status(400).json({ error: 'Title is required.' });
  const description = ((req.body && req.body.description) || '').trim().slice(0, 500);
  const type = normalizeType(req.body && req.body.type);
  if (type.error) return res.status(400).json({ error: type.error });
  const q = normalizeQuestions(req.body && req.body.questions, type.value);
  if (q.error) return res.status(400).json({ error: q.error });
  // Only standard quizzes have a question pool (it needs right answers).
  const pool = isGraded(type.value) ? quizPool.normalizePool(req.body && req.body.pool, q.value) : { value: [] };
  if (pool.error) return res.status(400).json({ error: pool.error });
  const neg = normalizeNegative(req.body && req.body.negativeMarks);
  if (neg.error) return res.status(400).json({ error: neg.error });
  const category = normalizeCategory(req.body && req.body.category);
  if (category.error) return res.status(400).json({ error: category.error });

  const seo = normalizeSeo(req.body && req.body.seo, title);
  db.prepare('UPDATE quizzes SET title = ?, description = ?, questions = ?, pool = ?, negative_marks = ?, type = ?, category = ?, seo = ?, updated_at = ? WHERE id = ?')
    .run(title.slice(0, 150), description, JSON.stringify(q.value), JSON.stringify(pool.value), neg.value, type.value, category.value, seo, Date.now(), row.id);
  res.json({ ok: true });
});

// DELETE /api/admin/quizzes/:id
router.delete('/quizzes/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM quizzes WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Quiz not found.' });
  broadcastLeaderboardChange(); // its attempts no longer count
  res.json({ ok: true });
});

/* ---------------- Events (prize quizzes) ---------------- */

router.use('/contests', requireAdmin, require('./adminContests'));

/* ---------------- Polls ---------------- */

function normalizeOptions(raw) {
  const arr = parseJson(raw, null);
  if (!Array.isArray(arr)) return { error: 'Options must be a list.' };
  const opts = arr.map((o) => String(o).trim()).filter(Boolean).slice(0, 10);
  if (opts.length < 2) return { error: 'A poll needs at least two options.' };
  return { value: opts };
}

// GET /api/admin/polls
router.get('/polls', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT id, question, options, closed, seo, created_at FROM polls ORDER BY created_at DESC').all();
  res.json({
    polls: rows.map((r) => ({
      id: r.id,
      question: r.question,
      options: parseJson(r.options, []),
      closed: !!r.closed,
      seo: parseJson(r.seo, {}),
      votes: db.prepare('SELECT COUNT(*) AS n FROM poll_votes WHERE poll_id = ?').get(r.id).n,
      createdAt: r.created_at,
    })),
  });
});

// POST /api/admin/polls
router.post('/polls', requireAdmin, (req, res) => {
  const question = ((req.body && req.body.question) || '').trim();
  if (!question) return res.status(400).json({ error: 'Question is required.' });
  const o = normalizeOptions(req.body && req.body.options);
  if (o.error) return res.status(400).json({ error: o.error });

  const seo = normalizeSeo(req.body && req.body.seo, question);
  const now = Date.now();
  const info = db.prepare(
    'INSERT INTO polls (question, options, closed, seo, created_at, updated_at) VALUES (?, ?, 0, ?, ?, ?)'
  ).run(question.slice(0, 300), JSON.stringify(o.value), seo, now, now);
  broadcastNotify(); // "new poll" in members' Notifications
  push.pushToAll({ title: '📊 New poll', body: question.slice(0, 150), url: `/polls/${info.lastInsertRowid}`, tag: 'new-poll' });
  res.status(201).json({ id: info.lastInsertRowid });
});

// PUT /api/admin/polls/:id
router.put('/polls/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM polls WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Poll not found.' });
  const question = ((req.body && req.body.question) || '').trim();
  if (!question) return res.status(400).json({ error: 'Question is required.' });
  const o = normalizeOptions(req.body && req.body.options);
  if (o.error) return res.status(400).json({ error: o.error });
  const closed = req.body && (req.body.closed === true || req.body.closed === 'true' || req.body.closed === 1) ? 1 : 0;

  const seo = normalizeSeo(req.body && req.body.seo, question);
  db.prepare('UPDATE polls SET question = ?, options = ?, closed = ?, seo = ?, updated_at = ? WHERE id = ?')
    .run(question.slice(0, 300), JSON.stringify(o.value), closed, seo, Date.now(), row.id);
  res.json({ ok: true });
});

// DELETE /api/admin/polls/:id
router.delete('/polls/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM polls WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Poll not found.' });
  broadcastLeaderboardChange(); // its votes no longer count
  res.json({ ok: true });
});

/* ---------------- Blogs ---------------- */

// GET /api/admin/blogs
router.get('/blogs', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT id, title, author, excerpt, body, cover, seo, created_at, updated_at FROM blogs ORDER BY created_at DESC').all();
  res.json({
    blogs: rows.map((r) => ({
      id: r.id,
      title: r.title,
      author: r.author,
      excerpt: r.excerpt,
      body: r.body,
      cover: r.cover ? `/uploads/${r.cover}` : null,
      seo: parseJson(r.seo, {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    })),
  });
});

// POST /api/admin/blogs  (multipart, optional cover)
router.post('/blogs', requireAdmin, imageUpload.single('cover'), (req, res) => {
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: 'Title is required.' }); }
  const body = ((req.body && req.body.body) || '').trim();
  if (!body) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: 'Body is required.' }); }
  const author = ((req.body && req.body.author) || 'getxmatch').trim().slice(0, 80) || 'getxmatch';
  const excerpt = ((req.body && req.body.excerpt) || body.slice(0, 160)).trim().slice(0, 300);

  const seo = normalizeSeo(req.body && req.body.seo, title);
  const now = Date.now();
  const info = db.prepare(
    'INSERT INTO blogs (title, author, excerpt, body, cover, seo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(title.slice(0, 200), author, excerpt, body, req.file ? req.file.filename : null, seo, now, now);
  res.status(201).json({ id: info.lastInsertRowid });
});

// PUT /api/admin/blogs/:id  (multipart, optional new cover)
router.put('/blogs/:id', requireAdmin, imageUpload.single('cover'), (req, res) => {
  const row = db.prepare('SELECT id, cover, format FROM blogs WHERE id = ?').get(req.params.id);
  if (!row) { removeUpload(req.file && req.file.filename); return res.status(404).json({ error: 'Blog post not found.' }); }
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: 'Title is required.' }); }
  let body = ((req.body && req.body.body) || '').trim();
  if (row.format === 'html') body = blogs.cleanHtml(body); // a member's post: same cleaning as theirs
  if (!body) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: 'Body is required.' }); }
  const author = ((req.body && req.body.author) || 'getxmatch').trim().slice(0, 80) || 'getxmatch';
  const excerpt = ((req.body && req.body.excerpt) || body.slice(0, 160)).trim().slice(0, 300);

  let cover = row.cover;
  if (req.file) {
    if (cover) removeUpload(cover);
    cover = req.file.filename;
  }
  const seo = normalizeSeo(req.body && req.body.seo, title);
  db.prepare('UPDATE blogs SET title = ?, author = ?, excerpt = ?, body = ?, cover = ?, seo = ?, updated_at = ? WHERE id = ?')
    .run(title.slice(0, 200), author, excerpt, body, cover, seo, Date.now(), row.id);
  res.json({ ok: true });
});

// DELETE /api/admin/blogs/:id
router.delete('/blogs/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id, cover FROM blogs WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Blog post not found.' });
  db.prepare("DELETE FROM highway_posts WHERE origin_kind = 'blog' AND origin_a = ?").run(row.id);
  db.prepare('DELETE FROM blogs WHERE id = ?').run(row.id);
  removeUpload(row.cover);
  broadcastLeaderboardChange(); // its likes no longer count
  res.json({ ok: true });
});

/* ---------------- Recent Events (admin-curated announcements) ---------------- */

// GET /api/admin/events
router.get('/events', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT id, title, body, created_at, updated_at FROM admin_events ORDER BY created_at DESC').all();
  res.json({ events: rows.map((r) => ({ id: r.id, title: r.title, body: r.body, createdAt: r.created_at, updatedAt: r.updated_at })) });
});

// POST /api/admin/events
router.post('/events', requireAdmin, (req, res) => {
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) return res.status(400).json({ error: 'Title is required.' });
  const body = ((req.body && req.body.body) || '').trim().slice(0, 2000);
  const now = Date.now();
  const info = db.prepare('INSERT INTO admin_events (title, body, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(title.slice(0, 200), body, now, now);
  setImmediate(pruneActivity); // keep only the latest Recent Activity
  res.status(201).json({ id: info.lastInsertRowid });
});

// PUT /api/admin/events/:id
router.put('/events/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM admin_events WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Event not found.' });
  const title = ((req.body && req.body.title) || '').trim();
  if (!title) return res.status(400).json({ error: 'Title is required.' });
  const body = ((req.body && req.body.body) || '').trim().slice(0, 2000);
  db.prepare('UPDATE admin_events SET title = ?, body = ?, updated_at = ? WHERE id = ?')
    .run(title.slice(0, 200), body, Date.now(), row.id);
  res.json({ ok: true });
});

// DELETE /api/admin/events/:id
router.delete('/events/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM admin_events WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Event not found.' });
  res.json({ ok: true });
});

/* ---------------- Leaderboard (read-only view for admins) ---------------- */

// GET /api/admin/leaderboard — the same boards members see, for oversight.
// `leaderboard` is the overall (Kings & Queens) board.
router.get('/leaderboard', requireAdmin, (req, res) => {
  const boards = leaderboards();
  res.json({ boards, leaderboard: boards[0].rows });
});

/* ===========================================================================
   Site-wide on-page SEO (admin only).

   Controls the title, description and social-share cards for the WHOLE app —
   i.e. what Google, Facebook, Instagram, Reddit, WhatsApp and Twitter/X show
   when a getxmatch.com link is shared. These platforms read three standard tag
   families: the page title + meta description (Google), Open Graph (Facebook,
   Instagram, Reddit, WhatsApp, LinkedIn, Slack) and Twitter Cards (Twitter/X) —
   so this one settings blob drives all of them. Applied on the landing page and
   as the site-wide default for every crawlable page (see src/seo.js).
=========================================================================== */

// Field set + per-field length caps for the site-wide SEO blob.
const SITE_SEO_FIELDS = {
  siteName: 60,
  metaTitle: 70,
  metaDescription: 320,
  metaKeywords: 300,
  canonicalUrl: 500,
  themeColor: 24,
  ogTitle: 100,
  ogDescription: 320,
  ogImage: 500,
  ogType: 40,
  twitterCard: 40,
  twitterSite: 40,
  twitterCreator: 40,
  twitterTitle: 100,
  twitterDescription: 320,
  twitterImage: 500,
  facebookAppId: 40,
};

// Clean the Organization/social-profile links (Facebook, Instagram, Twitter,
// Reddit, …) into an array of absolute http(s) URLs. Accepts a JSON array or a
// comma/newline-separated string.
function normalizeSocialLinks(raw) {
  let arr = raw;
  if (typeof raw === 'string') {
    arr = parseJson(raw, null);
    if (!Array.isArray(arr)) arr = raw.split(/[\n,]+/);
  }
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    const u = String(item == null ? '' : item).trim().slice(0, 300);
    if (/^https?:\/\/\S+$/i.test(u)) out.push(u);
    if (out.length >= 12) break;
  }
  return out;
}

// Validate + normalise the posted site-wide SEO object. The payload arrives as a
// JSON string in the `seo` field (multipart, so an OG image can ride along).
function normalizeSiteSeo(body) {
  const o = parseJson(body && body.seo, null) || {};
  const out = {};
  for (const [key, max] of Object.entries(SITE_SEO_FIELDS)) {
    out[key] = (o[key] == null ? '' : String(o[key])).trim().slice(0, max);
  }
  out.noindex = truthy(o.noindex);
  out.nofollow = truthy(o.nofollow);
  out.socialLinks = normalizeSocialLinks(o.socialLinks);
  return out;
}

// GET /api/admin/referrals — the on/off switch plus referral totals.
router.get('/referrals', requireAdmin, (req, res) => {
  res.json(require('../referrals').stats());
});

// PUT /api/admin/referrals { enabled } — switch every Refer button, referral
// code display and referral link on or off.
router.put('/referrals', requireAdmin, (req, res) => {
  const referrals = require('../referrals');
  referrals.setEnabled(!!(req.body && req.body.enabled));
  res.json(referrals.stats());
});

// GET /api/admin/screenshots — whether members may take screenshots.
router.get('/screenshots', requireAdmin, (req, res) => {
  res.json({ allowed: screenshotsAllowed() });
});

// PUT /api/admin/screenshots { allowed } — allow or restrict screenshots and
// printing across the member site.
router.put('/screenshots', requireAdmin, (req, res) => {
  setScreenshotsAllowed(!!(req.body && req.body.allowed));
  res.json({ allowed: screenshotsAllowed() });
});

// GET /api/admin/site-seo — current settings, the brand defaults each field
// falls back to, and the public base URL (for building the live share preview).
router.get('/site-seo', requireAdmin, (req, res) => {
  res.json({
    seo: getSiteSeo(),
    defaults: {
      siteName: seo.SITE_NAME,
      metaTitle: seo.DEFAULT_HOME_TITLE,
      metaDescription: seo.SITE_TAGLINE,
      ogImage: seo.SITE_OG_IMAGE,
      ogType: 'website',
      twitterCard: 'summary_large_image',
      themeColor: '#0f1117',
    },
    publicUrl: config.publicUrl,
  });
});

// PUT /api/admin/site-seo — save settings. An optional OG/share image can be
// uploaded (field `ogImageFile`); it replaces the ogImage URL and any previously
// uploaded share image is cleaned up.
router.put('/site-seo', requireAdmin, imageUpload.single('ogImageFile'), (req, res) => {
  const prev = getSiteSeo();
  const out = normalizeSiteSeo(req.body);
  if (req.file) out.ogImage = '/uploads/' + req.file.filename;

  // If the share image changed and the old one was an uploaded file, remove it.
  const oldImg = String(prev.ogImage || '');
  if (oldImg !== out.ogImage && /^\/uploads\//.test(oldImg)) {
    removeUpload(oldImg.slice('/uploads/'.length));
  }

  setSiteSeo(out);
  res.json({ ok: true, seo: out });
});

/* ===========================================================================
   Advertisements (admin only): CRUD + click analytics.
=========================================================================== */

function intOrNull(v) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 4096) : null;
}

// Shape an ad row for the admin UI (includes the raw script so it can be edited).
function adForAdmin(r) {
  return {
    id: r.id,
    name: r.name,
    type: r.type,
    placement: r.placement,
    image: r.image ? `/uploads/${r.image}` : null,
    link: r.link || '',
    script: r.script || '',
    width: r.width || null,
    height: r.height || null,
    active: !!r.active,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

// GET /api/admin/ads — every ad + the placement catalog + click analytics.
router.get('/ads', requireAdmin, (req, res) => {
  const rows = db.prepare('SELECT * FROM ads ORDER BY created_at DESC').all();
  res.json({
    ads: rows.map(adForAdmin),
    placements: ads.PLACEMENTS,
    stats: ads.stats(),
  });
});

// Validate a posted ad. Returns { value } or { error }.
function normalizeAd(body, file, existing) {
  const name = String((body && body.name) || '').trim().slice(0, 120);
  if (!name) return { error: 'A name is required.' };
  const type = (body && body.type) === 'script' ? 'script' : 'image';
  const placement = String((body && body.placement) || '').trim();
  if (!ads.isPlacement(placement)) return { error: 'Choose a valid placement.' };
  const active = (body && (body.active === undefined ? true : truthy(body.active))) ? 1 : 0;

  if (type === 'script') {
    const script = String((body && body.script) || '').trim();
    if (!script) return { error: 'Paste the ad HTML/script code.' };
    return { value: { name, type, placement, image: null, link: null, script: script.slice(0, 20000), width: intOrNull(body.width), height: intOrNull(body.height), active } };
  }
  // image ad
  const image = file ? file.filename : (existing ? existing.image : null);
  if (!image) return { error: 'Upload an image for this ad.' };
  const link = String((body && body.link) || '').trim().slice(0, 500);
  return { value: { name, type, placement, image, link: link || null, script: null, width: intOrNull(body.width), height: intOrNull(body.height), active } };
}

// POST /api/admin/ads  (multipart: optional image)
router.post('/ads', requireAdmin, imageUpload.single('image'), (req, res) => {
  const norm = normalizeAd(req.body, req.file, null);
  if (norm.error) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: norm.error }); }
  const a = norm.value;
  const now = Date.now();
  const info = db.prepare(
    'INSERT INTO ads (name, type, placement, image, link, script, width, height, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(a.name, a.type, a.placement, a.image, a.link, a.script, a.width, a.height, a.active, now, now);
  res.status(201).json({ id: info.lastInsertRowid });
});

// PUT /api/admin/ads/:id  (multipart: optional replacement image)
router.put('/ads/:id', requireAdmin, imageUpload.single('image'), (req, res) => {
  const existing = db.prepare('SELECT * FROM ads WHERE id = ?').get(req.params.id);
  if (!existing) { removeUpload(req.file && req.file.filename); return res.status(404).json({ error: 'Ad not found.' }); }
  const norm = normalizeAd(req.body, req.file, existing);
  if (norm.error) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: norm.error }); }
  const a = norm.value;
  // When a new image was uploaded (or the type switched away from image), drop
  // the old file.
  if (existing.image && existing.image !== a.image) removeUpload(existing.image);
  db.prepare(
    'UPDATE ads SET name = ?, type = ?, placement = ?, image = ?, link = ?, script = ?, width = ?, height = ?, active = ?, updated_at = ? WHERE id = ?'
  ).run(a.name, a.type, a.placement, a.image, a.link, a.script, a.width, a.height, a.active, Date.now(), existing.id);
  res.json({ ok: true });
});

// DELETE /api/admin/ads/:id
router.delete('/ads/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id, image FROM ads WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Ad not found.' });
  db.prepare('DELETE FROM ads WHERE id = ?').run(row.id); // cascades ad_clicks
  removeUpload(row.image);
  res.json({ ok: true });
});

/* ===========================================================================
   Highway moderation (admin only): delete any post, pin to positions 1–10.
=========================================================================== */

// GET /api/admin/highway — every post in display order, for moderation.
router.get('/highway', requireAdmin, (req, res) => {
  res.json({
    posts: hw.allOrdered().map((r) => ({
      id: r.id,
      body: r.body || '',
      image: r.image ? `/uploads/${r.image}` : null,
      author: { username: r.username, displayName: r.display_name || r.username },
      pinned: !!r.pinned,
      pinRank: r.pinned ? (r.pin_rank || null) : null,
      createdAt: r.created_at,
    })),
    maxPin: 10,
  });
});

// DELETE /api/admin/highway/:id — remove any post.
router.delete('/highway/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id, image FROM highway_posts WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Post not found.' });
  const files = hw.postFiles(row.id);
  db.prepare('DELETE FROM highway_posts WHERE id = ?').run(row.id);
  files.forEach(removeUpload);
  broadcastLeaderboardChange(); // its likes no longer count
  res.json({ ok: true });
});

// POST /api/admin/highway/:id/pin  { rank } — pin to position 1–10, or rank 0
// (or empty) to unpin.
router.post('/highway/:id/pin', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT id FROM highway_posts WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Post not found.' });
  const rank = parseInt(req.body && req.body.rank, 10);
  if (!rank || rank < 1) {
    db.prepare('UPDATE highway_posts SET pinned = 0, pin_rank = NULL WHERE id = ?').run(row.id);
    return res.json({ ok: true, pinned: false });
  }
  const r = Math.min(10, rank);
  db.prepare('UPDATE highway_posts SET pinned = 1, pin_rank = ? WHERE id = ?').run(r, row.id);
  res.json({ ok: true, pinned: true, pinRank: r });
});


/* ---------------- Suggestions from members (src/routes/suggestions.js) ---------------- */
const suggestions = require('./suggestions');

// GET /api/admin/suggestions — every suggestion, newest first, with who sent it.
router.get('/suggestions', requireAdmin, (req, res) => {
  const rows = db.prepare(
    `SELECT s.*, u.username, u.email, p.display_name, p.avatar
       FROM suggestions s JOIN users u ON u.id = s.user_id LEFT JOIN profiles p ON p.user_id = s.user_id
      ORDER BY s.created_at DESC LIMIT 1000`
  ).all();
  res.json({
    statuses: suggestions.STATUSES,
    categories: suggestions.CATEGORIES,
    suggestions: rows.map((r) => ({
      id: r.id,
      category: r.category,
      body: r.body,
      status: r.status,
      reply: r.reply || '',
      repliedAt: r.replied_at || null,
      createdAt: r.created_at,
      user: {
        id: r.user_id,
        username: r.username,
        displayName: r.display_name || r.username,
        email: r.email || '',
        avatar: r.avatar ? `/uploads/${r.avatar}` : null,
      },
    })),
  });
});

// PUT /api/admin/suggestions/:id  { status?, reply? } — the member sees both.
router.put('/suggestions/:id', requireAdmin, (req, res) => {
  const row = db.prepare('SELECT * FROM suggestions WHERE id = ?').get(req.params.id);
  if (!row) return res.status(404).json({ error: 'Suggestion not found.' });
  const status = suggestions.STATUSES.includes(req.body && req.body.status) ? req.body.status : row.status;
  let reply = row.reply;
  let repliedAt = row.replied_at;
  if (req.body && typeof req.body.reply === 'string') {
    const next = req.body.reply.trim().slice(0, suggestions.REPLY_MAX);
    if (next !== (row.reply || '')) { reply = next || null; repliedAt = next ? Date.now() : null; }
  }
  db.prepare('UPDATE suggestions SET status = ?, reply = ?, replied_at = ?, updated_at = ? WHERE id = ?')
    .run(status, reply, repliedAt, Date.now(), row.id);
  if (status !== row.status || reply !== row.reply) {
    notifyUser(row.user_id, 'suggestion:update', { id: row.id, status, replied: !!reply && reply !== row.reply });
  }
  res.json({ ok: true, status, reply: reply || '', repliedAt });
});

// DELETE /api/admin/suggestions/:id
router.delete('/suggestions/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM suggestions WHERE id = ?').run(req.params.id);
  if (!info.changes) return res.status(404).json({ error: 'Suggestion not found.' });
  res.json({ ok: true });
});

/* ===========================================================================
   Organizations (src/orgs.js): colleges, universities and companies that get
   their own dashboard (getxmatch.com/<slug>) with a leaderboard of their linked members.
=========================================================================== */
const orgs = require('../orgs');

router.get('/orgs', requireAdmin, (req, res) => {
  res.json({ orgs: orgs.listOrgs(), kinds: orgs.KINDS, baseUrl: config.publicUrl });
});

router.post('/orgs', requireAdmin, (req, res) => {
  const out = orgs.createOrg(req.body);
  if (out.error) return res.status(400).json({ error: out.error });
  res.status(201).json(out);
});

router.put('/orgs/:id', requireAdmin, (req, res) => {
  const out = orgs.updateOrg(req.params.id, req.body);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

// New signup key: the old one stops working for new staff sign-ups (existing
// staff accounts are not affected).
router.post('/orgs/:id/signup-key', requireAdmin, (req, res) => {
  const out = orgs.rotateSignupKey(req.params.id);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

router.delete('/orgs/:id', requireAdmin, (req, res) => {
  if (!orgs.deleteOrg(req.params.id)) return res.status(404).json({ error: 'Organization not found.' });
  res.json({ ok: true });
});

// Detail: staff accounts, removed members, and the organization's leaderboard.
router.get('/orgs/:id', requireAdmin, (req, res) => {
  const row = orgs.getOrg(req.params.id);
  if (!row) return res.status(404).json({ error: 'Organization not found.' });
  const boards = orgs.orgLeaderboards(row.id);
  res.json({
    org: orgs.rowToOrg(row, { admin: true }),
    clients: orgs.listClients(row.id),
    blocked: orgs.listBlocked(row.id),
    stats: orgs.orgStats(row.id, boards[0].rows),
    boards,
  });
});

// Staff account: disable / enable, make owner, or remove.
router.put('/orgs/:id/clients/:cid', requireAdmin, (req, res) => {
  const b = req.body || {};
  const c = db.prepare('SELECT * FROM org_clients WHERE id = ? AND org_id = ?').get(Number(req.params.cid), Number(req.params.id));
  if (!c) return res.status(404).json({ error: 'Account not found.' });
  if (b.disabled !== undefined) {
    db.prepare('UPDATE org_clients SET disabled = ?, token_version = token_version + 1 WHERE id = ?').run(b.disabled ? 1 : 0, c.id);
  }
  if (b.role === 'owner' || b.role === 'viewer') db.prepare('UPDATE org_clients SET role = ? WHERE id = ?').run(b.role, c.id);
  if (b.newPassword) {
    const pw = String(b.newPassword);
    if (pw.length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    db.prepare('UPDATE org_clients SET password_hash = ?, token_version = token_version + 1 WHERE id = ?').run(bcrypt.hashSync(pw, 12), c.id);
  }
  res.json({ clients: orgs.listClients(c.org_id) });
});

router.delete('/orgs/:id/clients/:cid', requireAdmin, (req, res) => {
  db.prepare('DELETE FROM org_clients WHERE id = ? AND org_id = ?').run(Number(req.params.cid), Number(req.params.id));
  res.json({ clients: orgs.listClients(Number(req.params.id)) });
});

router.post('/orgs/:id/members/:username/restore', requireAdmin, (req, res) => {
  const out = orgs.unblockMember(Number(req.params.id), req.params.username);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

module.exports = router;
