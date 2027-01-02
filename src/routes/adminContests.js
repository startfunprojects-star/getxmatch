'use strict';

// Admin dashboard → Events tab. Mounted behind requireAdmin at
// /api/admin/contests (src/routes/admin.js).

const fs = require('fs');
const path = require('path');
const express = require('express');

const db = require('../db');
const config = require('../config');
const contests = require('../contests');
const push = require('../push');
const { imageUpload } = require('../upload');
const { broadcastNotify, notifyUser } = require('../socket');

const router = express.Router();

const COLS = ['title', 'description', 'rules', 'pool', 'question_count', 'points_each', 'seconds_each', 'negative_marks',
  'starts_at', 'ends_at', 'prize_headline', 'prizes', 'sponsor_name', 'sponsor_about', 'sponsor_url', 'status'];

function removeUpload(filename) {
  if (filename) fs.promises.unlink(path.join(config.uploadsDir, path.basename(filename))).catch(() => {});
}

const getContest = (id) => db.prepare('SELECT * FROM contests WHERE id = ?').get(Number(id));

function adminInfo(c) {
  const byStatus = db.prepare(
    `SELECT COUNT(*) AS entries,
            COALESCE(SUM(status = 'completed' AND disqualified = 0), 0) AS ranked,
            COALESCE(SUM(status = 'active'), 0) AS playing,
            COALESCE(SUM(status = 'stopped'), 0) AS stopped,
            COALESCE(SUM(disqualified), 0) AS disqualified
       FROM contest_entries WHERE contest_id = ?`);
  const info = contests.publicInfo(c); // closes leftover entries first
  return {
    ...info,
    status: c.status,
    pool: contests.parseJson(c.pool, []),
    announcedAt: c.announced_at,
    stats: byStatus.get(c.id),
  };
}

// Everything except the logo arrives as one JSON field (`data`) of a multipart
// form, with the logo image beside it.
function readBody(req) {
  return contests.normalize(contests.parseJson(req.body && req.body.data, {}));
}

// First time an event goes public: tell members.
function announceNew(id, title, headline) {
  db.prepare('UPDATE contests SET published_at = ? WHERE id = ?').run(Date.now(), id);
  broadcastNotify();
  push.pushToAll({ title: '🎁 New event', body: title + (headline ? ` — ${headline}` : ''), url: `/events/${id}`, tag: 'new-event' });
}

router.get('/', (req, res) => {
  const rows = db.prepare('SELECT * FROM contests ORDER BY created_at DESC').all();
  res.json({ events: rows.map(adminInfo) });
});

router.post('/', imageUpload.single('logo'), (req, res) => {
  const n = readBody(req);
  if (n.error) { removeUpload(req.file && req.file.filename); return res.status(400).json({ error: n.error }); }
  const v = n.value;
  const now = Date.now();
  const info = db.prepare(
    `INSERT INTO contests (${COLS.join(', ')}, sponsor_logo, created_at, updated_at) VALUES (${COLS.map(() => '?').join(', ')}, ?, ?, ?)`
  ).run(...COLS.map((k) => v[k]), req.file ? req.file.filename : null, now, now);
  const id = Number(info.lastInsertRowid);
  if (v.status === 'published') announceNew(id, v.title, v.prize_headline);
  res.status(201).json({ id });
});

router.put('/:id', imageUpload.single('logo'), (req, res) => {
  const fail = (code, error) => { removeUpload(req.file && req.file.filename); return res.status(code).json({ error }); };
  const c = getContest(req.params.id);
  if (!c) return fail(404, 'Event not found.');
  const n = readBody(req);
  if (n.error) return fail(400, n.error);
  const v = n.value;
  // Once someone has entered, the scoring can't change under them.
  if (contests.entryCount(c.id)) {
    if (v.status !== 'published') return fail(409, 'Members have already entered, so this event can’t go back to draft.');
    if (['question_count', 'points_each', 'seconds_each', 'negative_marks', 'starts_at'].some((k) => v[k] !== c[k])) {
      return fail(409, 'Members have already entered, so the start time, question count, points, time limit and negative marking can’t change.');
    }
  }
  if (c.announced_at && v.ends_at !== c.ends_at) return fail(409, 'The results are announced, so the end time can’t change.');

  const removeLogo = contests.parseJson(req.body.data, {}).removeLogo === true;
  const logo = req.file ? req.file.filename : removeLogo ? null : c.sponsor_logo;
  db.prepare(`UPDATE contests SET ${COLS.map((k) => `${k} = ?`).join(', ')}, sponsor_logo = ?, updated_at = ? WHERE id = ?`)
    .run(...COLS.map((k) => v[k]), logo, Date.now(), c.id);
  if (logo !== c.sponsor_logo) removeUpload(c.sponsor_logo);
  if (v.status === 'published' && !c.published_at) announceNew(c.id, v.title, v.prize_headline);
  res.json({ ok: true });
});

router.delete('/:id', (req, res) => {
  const c = getContest(req.params.id);
  if (!c) return res.status(404).json({ error: 'Event not found.' });
  db.prepare('DELETE FROM contests WHERE id = ?').run(c.id);
  removeUpload(c.sponsor_logo);
  res.json({ ok: true });
});

// GET /api/admin/contests/:id/entries — everyone who entered: ranked entries
// first, then the rest, with what the admin needs to check and pay winners.
router.get('/:id/entries', (req, res) => {
  const c = getContest(req.params.id);
  if (!c) return res.status(404).json({ error: 'Event not found.' });
  const ranked = new Map(contests.leaderboard(c).map((r) => [r.entryId, r]));
  // Entrants whose accounts were used on the same device (src/devices.js).
  const linked = db.prepare(
    `SELECT u.username FROM linked_accounts la
       JOIN contest_entries o ON o.user_id = la.b_id AND o.contest_id = ?
       JOIN users u ON u.id = la.b_id WHERE la.a_id = ?`);
  const entries = db.prepare(
    `SELECT e.*, u.username, u.email, p.display_name, p.country, p.date_of_birth
       FROM contest_entries e JOIN users u ON u.id = e.user_id LEFT JOIN profiles p ON p.user_id = u.id
      WHERE e.contest_id = ? ORDER BY e.points DESC, e.created_at`
  ).all(c.id).map((e) => {
    const r = ranked.get(e.id);
    return {
      id: e.id,
      rank: r ? r.rank : null,
      prize: r ? r.prize : null,
      username: e.username,
      displayName: e.display_name || e.username,
      email: e.email,
      country: e.country || '',
      dob: e.date_of_birth || '',
      status: e.status,
      stopReason: e.stop_reason,
      disqualified: !!e.disqualified,
      points: e.points,
      correct: e.correct,
      answered: e.q_index,
      strikes: e.strikes,
      phoneStrikes: e.phone_strikes,
      startedAt: e.created_at,
      durationMs: e.finished_at ? e.finished_at - e.created_at : null,
      linkedTo: linked.all(c.id, e.user_id).map((l) => l.username),
    };
  });
  entries.sort((a, b) => (a.rank || Infinity) - (b.rank || Infinity) || 0);
  res.json({ event: adminInfo(c), entries });
});

// PUT /api/admin/contests/:id/entries/:entryId  { disqualified }
router.put('/:id/entries/:entryId', (req, res) => {
  const c = getContest(req.params.id);
  if (!c) return res.status(404).json({ error: 'Event not found.' });
  if (c.announced_at) return res.status(409).json({ error: 'The results are already announced.' });
  const info = db.prepare('UPDATE contest_entries SET disqualified = ? WHERE id = ? AND contest_id = ?')
    .run(req.body && req.body.disqualified ? 1 : 0, Number(req.params.entryId), c.id);
  if (!info.changes) return res.status(404).json({ error: 'Entry not found.' });
  res.json({ ok: true });
});

// POST /api/admin/contests/:id/announce — make the results final: an
// announcement on Recent Activity and a notification to every winner.
router.post('/:id/announce', (req, res) => {
  const c = getContest(req.params.id);
  if (!c) return res.status(404).json({ error: 'Event not found.' });
  if (contests.phase(c) !== 'ended') return res.status(409).json({ error: 'Results can be announced once the event has ended.' });
  if (c.announced_at) return res.status(409).json({ error: 'The results are already announced.' });
  const winners = contests.leaderboard(c).filter((r) => r.prize);
  const now = Date.now();
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE contests SET announced_at = ? WHERE id = ?').run(now, c.id);
    const body = winners.length
      ? winners.slice(0, 3).map((w) => `#${w.rank} ${w.displayName} — ${w.prize}`).join(' · ')
      : 'No prizes were won this time.';
    db.prepare('INSERT INTO admin_events (title, body, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(`🏆 Results: ${c.title}`.slice(0, 200), body, now, now);
    const insert = db.prepare('INSERT INTO notifications (user_id, kind, data, created_at) VALUES (?, ?, ?, ?)');
    winners.forEach((w) => insert.run(w.userId, 'event_won',
      JSON.stringify({ eventId: c.id, title: c.title, rank: w.rank, prize: w.prize }), now));
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  winners.forEach((w) => {
    notifyUser(w.userId, 'notify:new', { at: now });
    push.pushToUser(w.userId, { title: '🏆 You won a prize!', body: `#${w.rank} in ${c.title}: ${w.prize}`, url: `/events/${c.id}`, tag: 'event-won' });
  });
  res.json({ ok: true, winners: winners.length });
});

module.exports = router;
