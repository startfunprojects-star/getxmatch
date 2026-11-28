'use strict';

// "My Resume" (src/resume.js). Owner-only: every route works on the signed-in
// member's own resume — there is no way to read someone else's.
//
//   GET    /api/resume           the resume (prefilled from the profile when new)
//   PUT    /api/resume           save it (whole document, cleaned server-side)
//   POST   /api/resume/photo     professional photo (cropped in the browser;
//                                NSFW-checked, re-encoded to a 600×600 JPEG)
//   DELETE /api/resume/photo     remove the photo
//   GET    /api/resume/pdf       download as a PDF file
//   GET    /resume/print         standalone print view (see `pages` below)
//
// The print view is its own page without public/js/protect.js, so the owner
// can print it even while the admin restricts screenshots/printing elsewhere.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const sharp = require('sharp');

const config = require('../config');
const { requireAuth, userFromToken, suspensionRemaining } = require('../auth');
const { imageUpload } = require('../upload');
const { nsfwGuard } = require('../nsfw');
const resume = require('../resume');

const api = express.Router();

function removeUpload(filename) {
  if (!filename) return;
  fs.promises.unlink(path.join(config.uploadsDir, path.basename(filename))).catch(() => {});
}

// The member's public getxmatch profile link — always printed on the resume,
// with its QR code (the same link /qr/u/<username>.png encodes).
function profileOf(user) {
  return { username: user.username, url: `${config.publicUrl}/u/${encodeURIComponent(user.username)}` };
}

function payload(user) {
  const r = resume.load(user.id);
  return {
    resume: r.exists ? r.data : resume.prefill(user),
    photo: resume.photoUrl(r.photo),
    updatedAt: r.updatedAt,
    saved: r.exists,
    profileUrl: profileOf(user).url,
    options: {
      skillLevels: resume.SKILL_LEVELS, languageLevels: resume.LANGUAGE_LEVELS,
      languageLabels: resume.LANGUAGE_LABELS, accents: resume.ACCENTS, sections: resume.SECTION_TITLES,
    },
  };
}

api.get('/', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(payload(req.user));
});

api.put('/', requireAuth, (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body.resume : null;
  if (!body || typeof body !== 'object') return res.status(400).json({ error: 'Nothing to save.' });
  const { data, updatedAt } = resume.save(req.user.id, body);
  res.json({ ok: true, resume: data, updatedAt });
});

api.post('/photo', requireAuth, imageUpload.single('photo'), nsfwGuard, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a photo first.' });
  const name = crypto.randomBytes(16).toString('hex') + '.jpg';
  try {
    await sharp(req.file.path).rotate().resize(600, 600, { fit: 'cover', position: 'attention' })
      .flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true })
      .toFile(path.join(config.uploadsDir, name));
  } catch (_e) {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: 'That file could not be read as a photo.' });
  }
  removeUpload(req.file.filename);
  const old = resume.setPhoto(req.user.id, name);
  if (old && old !== name) removeUpload(old);
  res.json({ ok: true, photo: resume.photoUrl(name) });
});

api.delete('/photo', requireAuth, (req, res) => {
  const old = resume.setPhoto(req.user.id, null);
  removeUpload(old);
  res.json({ ok: true, photo: null });
});

function fileName(d) {
  const base = (d.personal.fullName || 'Resume').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');
  return `${base || 'Resume'}-Resume.pdf`;
}

api.get('/pdf', requireAuth, async (req, res, next) => {
  try {
    const r = resume.load(req.user.id);
    const d = r.exists ? r.data : resume.prefill(req.user);
    const doc = await resume.toPdf(d, r.photo ? resume.photoPath(r.photo) : null, { profile: profileOf(req.user) });
    const name = fileName(d);
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `${req.query.inline ? 'inline' : 'attachment'}; filename="${name}"`,
      'Cache-Control': 'no-store',
    });
    doc.pipe(res);
  } catch (err) { next(err); }
});

/* ---------------------------------------------------------------------------
   Pages: /resume/print — the owner's resume as a printable page.
   ?embed=1 is the editor's live preview (no toolbar), ?print=1 opens the
   print dialog straight away. Signed-out visitors are sent to the app.
--------------------------------------------------------------------------- */
const pages = express.Router();
pages.get('/print', (req, res) => {
  const user = userFromToken(req.cookies ? req.cookies[config.cookieName] : null);
  if (!user || suspensionRemaining(user) > 0) return res.redirect('/');
  const r = resume.load(user.id);
  const d = r.exists ? r.data : resume.prefill(user);
  res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow' });
  res.type('html').send(resume.toHtml(d, resume.photoUrl(r.photo), {
    mode: req.query.embed ? 'embed' : 'page',
    autoPrint: !!req.query.print,
    profile: profileOf(user),
  }));
});

module.exports = { api, pages };
