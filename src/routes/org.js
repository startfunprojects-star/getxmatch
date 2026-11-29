'use strict';

// Organization portal (src/orgs.js): the dashboard colleges, universities and
// companies use on their own subdomain (slug.getxmatch.com), plus the same
// portal at /org/<slug> on the main domain.
//
//   api   — /api/org/:slug/…   signup, login, dashboard data, team
//   host  — middleware: on an organization subdomain, serves the portal page
//   pages — /org/:slug          the portal on the main domain

const fs = require('fs');
const path = require('path');
const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');

const config = require('../config');
const orgs = require('../orgs');

const api = express.Router();

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many attempts. Please try again later.' },
});

// Resolve :slug to an active organization (req.org) or 404.
function loadOrg(req, res, next) {
  const org = orgs.getOrgBySlug(req.params.slug);
  if (!org || !org.active) return res.status(404).json({ error: 'No organization dashboard at this address.' });
  req.org = org;
  next();
}

function requireClient(req, res, next) {
  const c = orgs.clientFromRequest(req, req.org.id);
  if (!c) return res.status(401).json({ error: 'Please log in.' });
  req.client = c;
  next();
}

function requireOwner(req, res, next) {
  if (req.client.role !== 'owner') return res.status(403).json({ error: 'Only the dashboard owner can do this.' });
  next();
}

// GET /api/org/:slug — public facts for the login page.
api.get('/:slug', loadOrg, (req, res) => {
  const o = req.org;
  const c = orgs.clientFromRequest(req, o.id);
  res.json({
    org: { name: o.name, kind: o.kind, kindLabel: orgs.KIND_LABELS[o.kind], slug: o.slug, signupOpen: !!o.signup_open },
    me: c ? orgs.publicClient(c) : null,
  });
});

api.post('/:slug/signup', authLimiter, loadOrg, (req, res) => {
  const out = orgs.signupClient(req.org, req.body, bcrypt);
  if (out.error) return res.status(400).json({ error: out.error });
  orgs.setClientCookie(res, out.client);
  res.status(201).json({ me: orgs.publicClient(out.client) });
});

api.post('/:slug/login', authLimiter, loadOrg, (req, res) => {
  const out = orgs.loginClient(req.org, req.body, bcrypt);
  if (out.error) return res.status(401).json({ error: out.error });
  orgs.setClientCookie(res, out.client);
  res.json({ me: orgs.publicClient(out.client) });
});

api.post('/:slug/logout', (req, res) => {
  orgs.clearClientCookie(res);
  res.json({ ok: true });
});

// GET /api/org/:slug/dashboard — stats + every leaderboard for this org only.
api.get('/:slug/dashboard', loadOrg, requireClient, (req, res) => {
  const boards = orgs.orgLeaderboards(req.org.id);
  res.json({
    org: orgs.rowToOrg(req.org),
    me: orgs.publicClient(req.client),
    stats: orgs.orgStats(req.org.id, boards[0].rows),
    boards,
    generatedAt: Date.now(),
  });
});

// PUT /api/org/:slug/password { currentPassword, newPassword }
api.put('/:slug/password', authLimiter, loadOrg, requireClient, (req, res) => {
  const b = req.body || {};
  if (!bcrypt.compareSync(String(b.currentPassword || ''), req.client.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect.' });
  }
  const pw = String(b.newPassword || '');
  if (pw.length < 8 || pw.length > 200) return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  const db = require('../db');
  db.prepare('UPDATE org_clients SET password_hash = ?, token_version = token_version + 1 WHERE id = ?')
    .run(bcrypt.hashSync(pw, 12), req.client.id);
  orgs.setClientCookie(res, db.prepare('SELECT * FROM org_clients WHERE id = ?').get(req.client.id));
  res.json({ ok: true });
});

/* ---- team (staff accounts) ---- */

api.get('/:slug/team', loadOrg, requireClient, (req, res) => {
  res.json({
    clients: orgs.listClients(req.org.id),
    maxClients: req.org.max_clients,
    blocked: orgs.listBlocked(req.org.id),
  });
});

// The owner disables / enables or removes a colleague's account.
api.put('/:slug/team/:id', loadOrg, requireClient, requireOwner, (req, res) => {
  const db = require('../db');
  const id = Number(req.params.id);
  if (id === req.client.id) return res.status(400).json({ error: 'You cannot disable your own account.' });
  const c = db.prepare('SELECT id FROM org_clients WHERE id = ? AND org_id = ?').get(id, req.org.id);
  if (!c) return res.status(404).json({ error: 'Account not found.' });
  db.prepare('UPDATE org_clients SET disabled = ?, token_version = token_version + 1 WHERE id = ?').run(req.body && req.body.disabled ? 1 : 0, id);
  res.json({ clients: orgs.listClients(req.org.id) });
});

api.delete('/:slug/team/:id', loadOrg, requireClient, requireOwner, (req, res) => {
  const db = require('../db');
  const id = Number(req.params.id);
  if (id === req.client.id) return res.status(400).json({ error: 'You cannot remove your own account.' });
  db.prepare('DELETE FROM org_clients WHERE id = ? AND org_id = ?').run(id, req.org.id);
  res.json({ clients: orgs.listClients(req.org.id) });
});

/* ---- members: remove someone who used the code but doesn't belong ---- */

api.post('/:slug/members/:username/remove', loadOrg, requireClient, (req, res) => {
  const out = orgs.blockMember(req.org.id, req.params.username);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

api.post('/:slug/members/:username/restore', loadOrg, requireClient, (req, res) => {
  const out = orgs.unblockMember(req.org.id, req.params.username);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

/* ---------------------------------------------------------------------------
   The portal page
--------------------------------------------------------------------------- */

const ORG_PAGE = path.join(config.root, 'public', 'org.html');

function sendPortal(res, slug) {
  fs.readFile(ORG_PAGE, 'utf8', (err, html) => {
    if (err) return res.status(500).send('Server error');
    const safe = String(slug).replace(/[^a-z0-9-]/g, '');
    res.set('Cache-Control', 'no-store').type('html').send(html.replace('{{ORG_SLUG}}', safe));
  });
}

function sendNoOrg(res) {
  res.status(404).type('html').send(
    '<!doctype html><meta charset="utf-8"><title>Not found · getxmatch</title>' +
    '<link rel="stylesheet" href="/css/style.css">' +
    '<div class="auth-wrap"><div class="auth-card"><h1 class="brand">get<span class="x">x</span>match</h1>' +
    '<p>There is no organization dashboard at this address.</p>' +
    `<p><a href="${config.publicUrl}">Go to getxmatch</a></p></div></div>`
  );
}

// Static files the portal page itself needs; everything else on an org
// subdomain is the portal.
const PORTAL_PASSTHROUGH = /^\/(api\/org\/|css\/|js\/org\.js|assets\/|uploads\/|favicon|site\.webmanifest)/;

// On slug.getxmatch.com: serve the portal for page requests. API calls and
// assets the portal uses pass through; the rest of the member site is not
// served on organization subdomains.
function host(req, res, next) {
  const slug = orgs.slugFromHost(req.hostname);
  if (!slug) return next();
  if (PORTAL_PASSTHROUGH.test(req.path)) return next();
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not available on organization dashboards.' });
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return res.status(404).end();
  const org = orgs.getOrgBySlug(slug);
  if (!org || !org.active) return sendNoOrg(res);
  sendPortal(res, org.slug);
}

const pages = express.Router();
pages.get(['/org/:slug', '/org/:slug/'], (req, res) => {
  const org = orgs.getOrgBySlug(req.params.slug);
  if (!org || !org.active) return sendNoOrg(res);
  sendPortal(res, org.slug);
});

module.exports = { api, host, pages };
