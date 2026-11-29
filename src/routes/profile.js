'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');

const db = require('../db');
const { requireSafeLinks } = require('../linkSafety');
const config = require('../config');
const { requireAuth } = require('../auth');
const { imageUpload, videoUpload } = require('../upload');
const { nsfwGuard, nsfwVideoGuard } = require('../nsfw');
const { videoDuration } = require('../videoDuration');
const { buildProfile } = require('../profileData');
const { saveProfile } = require('../profileWrite');
const F = require('../profileFields');
const timeline = require('../timeline');
const crypto = require('crypto');

const router = express.Router();

function removeUpload(filename) {
  if (!filename) return;
  const p = path.join(config.uploadsDir, path.basename(filename));
  fs.promises.unlink(p).catch(() => {});
}

// GET /api/profile/me  — current user's profile (or 404 if not created yet)
// New profile pictures are not posted to the Highway: they appear on Recent
// Activity for the member's followers and friends (src/routes/events.js). A
// copy is kept for that, because replacing the picture deletes the old file.
const AVATAR_HISTORY = 10; // per member; older copies are deleted
function recordAvatarChange(userId, filename) {
  try {
    const copy = crypto.randomBytes(16).toString('hex') + path.extname(filename);
    fs.copyFileSync(path.join(config.uploadsDir, path.basename(filename)), path.join(config.uploadsDir, copy));
    db.prepare('INSERT INTO avatar_changes (user_id, filename, created_at) VALUES (?, ?, ?)').run(userId, copy, Date.now());
    db.prepare(`SELECT id, filename FROM avatar_changes WHERE user_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET ?`)
      .all(userId, AVATAR_HISTORY)
      .forEach((r) => {
        db.prepare('DELETE FROM avatar_changes WHERE id = ?').run(r.id);
        removeUpload(r.filename);
      });
  } catch (_e) { /* never block the profile save */ }
}

router.get('/me', requireAuth, (req, res) => {
  const profile = buildProfile(req.user.id, req.user.id);
  if (!profile) return res.status(404).json({ error: 'No profile yet.' });
  res.json({ profile });
});

/* ---------------- College / University / Company code (src/orgs.js) ---------------- */
// Private to the member: never part of buildProfile(), so no other member sees
// it. Linking makes the member appear on that organization's dashboard.

router.get('/org-code', requireAuth, (req, res) => {
  res.json(require('../orgs').memberOrgInfo(req.user.id));
});

// PUT /api/profile/org-code { code } — empty code unlinks.
router.put('/org-code', requireAuth, (req, res) => {
  const out = require('../orgs').setMemberCode(req.user.id, req.body && req.body.code);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});

/* ---------------- timeline: audience + milestones (src/timeline.js) ---------------- */

// GET /api/profile/timeline/settings — the owner's timeline audience.
router.get('/timeline/settings', requireAuth, (req, res) => {
  const settings = timeline.settingsFor(req.user.id);
  if (!settings) return res.status(404).json({ error: 'Create your profile first.' });
  res.json({ settings, kinds: timeline.MILESTONE_KINDS });
});

// PUT /api/profile/timeline/settings — { visibility, allow:[username], deny:[username], showActivity }
router.put('/timeline/settings', requireAuth, (req, res) => {
  const out = timeline.saveSettings(req.user.id, req.body);
  if (out.error) return res.status(400).json({ error: out.error });
  res.json(out);
});

router.post('/timeline/milestones', requireAuth, requireSafeLinks('title', 'detail'), (req, res) => {
  const out = timeline.addMilestone(req.user.id, req.body);
  if (out.error) return res.status(400).json({ error: out.error });
  res.status(201).json(out);
});

router.put('/timeline/milestones/:id', requireAuth, requireSafeLinks('title', 'detail'), (req, res) => {
  const out = timeline.updateMilestone(req.user.id, req.params.id, req.body);
  if (out.error) return res.status(out.status || 400).json({ error: out.error });
  res.json(out);
});

router.delete('/timeline/milestones/:id', requireAuth, (req, res) => {
  if (!timeline.deleteMilestone(req.user.id, req.params.id)) return res.status(404).json({ error: 'Milestone not found.' });
  res.json({ ok: true });
});

// GET /api/profile/:username/timeline — milestones + quiz/poll activity, or
// { private: true } when the owner's audience setting hides it from the viewer.
router.get('/:username/timeline', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id FROM users WHERE username = ?').get(req.params.username);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  if (!timeline.canView(user.id, req.user.id)) return res.json({ private: true, milestones: [], activity: [] });
  res.json({ private: false, ...timeline.entriesFor(user.id) });
});

// GET /api/profile/:username — view any user's profile
router.get('/:username', requireAuth, (req, res) => {
  const user = db.prepare('SELECT id FROM users WHERE username = ?').get(req.params.username);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  const profile = buildProfile(user.id, req.user.id);
  if (!profile) return res.status(404).json({ error: 'This user has no profile yet.' });
  res.json({ profile });
});

// PUT /api/profile — create or update the profile (+ optional avatar)
router.put('/', requireAuth, imageUpload.single('avatar'), requireSafeLinks('displayName', 'about'), nsfwGuard, (req, res) => {
  const out = saveProfile(req.user.id, req.body, req.file);
  if (out.error) return res.status(400).json({ error: out.error });
  if (req.file) recordAvatarChange(req.user.id, req.file.filename);
  res.json({ profile: out.profile });
});

// The optional details a member adds to a gallery item: a caption (which may
// carry #tags), a place name, and a background-music track id. `musicMixed`
// is set when the music was recorded into a reel's own soundtrack, so the
// viewer doesn't play it a second time.
function postDetails(body) {
  body = body || {};
  const music = String(body.music || '').trim();
  return {
    caption: String(body.caption || '').trim().slice(0, F.MAX_CAPTION),
    location: String(body.location || '').trim().slice(0, F.MAX_LOCATION),
    music: F.MUSIC_TRACKS.includes(music) ? music : null,
    musicMixed: body.musicMixed === '1' && F.MUSIC_TRACKS.includes(music) ? 1 : 0,
  };
}

function galleryItem(row) {
  return {
    id: row.id,
    url: `/uploads/${row.filename}`,
    kind: row.kind,
    duration: row.duration,
    caption: row.caption,
    location: row.location,
    music: row.music,
    musicMixed: !!row.musicMixed,
  };
}

// POST /api/profile/gallery — add a gallery photo (no limit on how many)
router.post('/gallery', requireAuth, imageUpload.single('photo'), requireSafeLinks('caption', 'location'), nsfwGuard, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });

  const hasProfile = db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!hasProfile) {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: 'Create your profile before adding gallery photos.' });
  }

  const d = postDetails(req.body);
  const info = db
    .prepare(`INSERT INTO gallery_photos (user_id, filename, created_at, kind, caption, location, music, music_mixed)
              VALUES (?, ?, ?, 'photo', ?, ?, ?, 0)`)
    .run(req.user.id, req.file.filename, Date.now(), d.caption, d.location, d.music);

  res.status(201).json({
    photo: galleryItem({ id: info.lastInsertRowid, filename: req.file.filename, kind: 'photo', duration: null, ...d, musicMixed: 0 }),
  });
});

// POST /api/profile/gallery/reel — add a reel (a video of at most 1 minute) to
// the gallery, uploaded from the device or captured with the in-app camera.
// No limit on how many. Reels aren't shared to the Highway (that's for pictures).
router.post('/gallery/reel', requireAuth, (req, res, next) => {
  videoUpload.single('reel')(req, res, (err) => {
    if (err && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `Reels can be up to ${Math.round(config.maxReelBytes / 1048576)} MB.` });
    }
    next(err);
  });
}, requireSafeLinks('caption', 'location'), nsfwVideoGuard, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No video uploaded.' });
  const reject = (status, error) => {
    removeUpload(req.file.filename);
    res.status(status).json({ error });
  };

  const hasProfile = db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!hasProfile) return reject(400, 'Create your profile before adding reels.');

  const duration = videoDuration(req.file.path);
  if (duration == null) return reject(400, 'Could not read the length of this video. Try an MP4 file.');
  // Half a second of slack: phones often save a "1:00" clip as 60.0x seconds.
  if (duration > F.MAX_REEL_SECONDS + 0.5) {
    return reject(400, `Reels can be up to 1 minute long. This video is ${Math.round(duration)} seconds.`);
  }

  const secs = Math.round(duration * 10) / 10;
  const d = postDetails(req.body);
  const info = db
    .prepare(`INSERT INTO gallery_photos (user_id, filename, created_at, kind, duration, caption, location, music, music_mixed)
              VALUES (?, ?, ?, 'reel', ?, ?, ?, ?, ?)`)
    .run(req.user.id, req.file.filename, Date.now(), secs, d.caption, d.location, d.music, d.musicMixed);

  res.status(201).json({
    photo: galleryItem({ id: info.lastInsertRowid, filename: req.file.filename, kind: 'reel', duration: secs, ...d }),
  });
});

// DELETE /api/profile/gallery/:id — remove a gallery photo or reel
router.delete('/gallery/:id', requireAuth, (req, res) => {
  const photo = db
    .prepare('SELECT id, filename FROM gallery_photos WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'Photo not found.' });

  db.prepare('DELETE FROM gallery_photos WHERE id = ?').run(photo.id);
  removeUpload(photo.filename);
  res.json({ ok: true });
});

/* -------------------------------------------------------------------------
   GIF "feelings" collection — up to 100 animated GIFs per user, with an
   owner-chosen visibility (public | friends | private).
------------------------------------------------------------------------- */

// POST /api/profile/gifs — add a GIF (max 100 per user). GIF files only, so the
// collection stays true to its name (and animation is preserved). An optional
// short caption describes the feeling.
router.post('/gifs', requireAuth, imageUpload.single('gif'), requireSafeLinks('caption'), nsfwGuard, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No GIF uploaded.' });

  if (req.file.mimetype !== 'image/gif') {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: 'Only GIF files are allowed here.' });
  }

  const hasProfile = db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!hasProfile) {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: 'Create your profile before adding GIFs.' });
  }

  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM user_gifs WHERE user_id = ?')
    .get(req.user.id);
  if (n >= F.MAX_GIFS) {
    removeUpload(req.file.filename);
    return res
      .status(400)
      .json({ error: `Your GIF collection is full (max ${F.MAX_GIFS} GIFs).` });
  }

  const caption = String(req.body.caption || '').trim().slice(0, 80);
  const info = db
    .prepare('INSERT INTO user_gifs (user_id, filename, caption, created_at) VALUES (?, ?, ?, ?)')
    .run(req.user.id, req.file.filename, caption, Date.now());

  res.status(201).json({
    gif: { id: info.lastInsertRowid, url: `/uploads/${req.file.filename}`, caption },
    count: n + 1,
    max: F.MAX_GIFS,
  });
});

// DELETE /api/profile/gifs/:id — remove a GIF from the collection
router.delete('/gifs/:id', requireAuth, (req, res) => {
  const gif = db
    .prepare('SELECT id, filename FROM user_gifs WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!gif) return res.status(404).json({ error: 'GIF not found.' });

  db.prepare('DELETE FROM user_gifs WHERE id = ?').run(gif.id);
  removeUpload(gif.filename);
  res.json({ ok: true });
});

// PUT /api/profile/gifs/visibility — set who may see the GIF collection
router.put('/gifs/visibility', requireAuth, (req, res) => {
  const visibility = String((req.body && req.body.visibility) || '').trim();
  if (!F.GIF_VISIBILITY.includes(visibility)) {
    return res.status(400).json({ error: 'Invalid visibility.' });
  }
  const hasProfile = db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!hasProfile) return res.status(400).json({ error: 'Create your profile first.' });

  db.prepare('UPDATE profiles SET gif_visibility = ? WHERE user_id = ?').run(visibility, req.user.id);
  res.json({ ok: true, visibility });
});

// POST /api/profile/buffer — add an image to the profile picture buffer (max 10)
router.post('/buffer', requireAuth, imageUpload.single('photo'), nsfwGuard, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No image uploaded.' });

  const hasProfile = db.prepare('SELECT user_id FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!hasProfile) {
    removeUpload(req.file.filename);
    return res.status(400).json({ error: 'Create your profile before adding buffer pictures.' });
  }

  const { n } = db
    .prepare('SELECT COUNT(*) AS n FROM profile_buffer_photos WHERE user_id = ?')
    .get(req.user.id);
  if (n >= F.MAX_BUFFER_PHOTOS) {
    removeUpload(req.file.filename);
    return res
      .status(400)
      .json({ error: `Your profile picture buffer is full (max ${F.MAX_BUFFER_PHOTOS} pictures).` });
  }

  const info = db
    .prepare('INSERT INTO profile_buffer_photos (user_id, filename, created_at) VALUES (?, ?, ?)')
    .run(req.user.id, req.file.filename, Date.now());

  res.status(201).json({
    photo: { id: info.lastInsertRowid, url: `/uploads/${req.file.filename}` },
    count: n + 1,
    max: F.MAX_BUFFER_PHOTOS,
  });
});

// DELETE /api/profile/buffer/:id — remove a buffer picture
router.delete('/buffer/:id', requireAuth, (req, res) => {
  const photo = db
    .prepare('SELECT id, filename FROM profile_buffer_photos WHERE id = ? AND user_id = ?')
    .get(req.params.id, req.user.id);
  if (!photo) return res.status(404).json({ error: 'Picture not found.' });

  db.prepare('DELETE FROM profile_buffer_photos WHERE id = ?').run(photo.id);
  removeUpload(photo.filename);
  res.json({ ok: true });
});

// PUT /api/profile/cover — set the background picture behind your name.
router.put('/cover', requireAuth, imageUpload.single('cover'), nsfwGuard, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No picture uploaded.' });
  const row = db.prepare('SELECT cover FROM profiles WHERE user_id = ?').get(req.user.id);
  if (!row) { removeUpload(req.file.filename); return res.status(404).json({ error: 'Create your profile first.' }); }
  if (row.cover) removeUpload(row.cover);
  db.prepare('UPDATE profiles SET cover = ?, updated_at = ? WHERE user_id = ?').run(req.file.filename, Date.now(), req.user.id);
  res.json({ cover: `/uploads/${req.file.filename}` });
});

// DELETE /api/profile/cover — back to the default background.
router.delete('/cover', requireAuth, (req, res) => {
  const row = db.prepare('SELECT cover FROM profiles WHERE user_id = ?').get(req.user.id);
  if (row && row.cover) removeUpload(row.cover);
  db.prepare('UPDATE profiles SET cover = NULL, updated_at = ? WHERE user_id = ?').run(Date.now(), req.user.id);
  res.json({ cover: null });
});

module.exports = router;
