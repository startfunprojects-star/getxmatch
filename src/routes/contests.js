'use strict';

// Events for members (src/contests.js). Taking part mirrors the proctored quiz
// endpoints in src/routes/content.js, so public/js/attempt.js drives both.

const express = require('express');

const db = require('../db');
const { requireAuth, optionalAuth } = require('../auth');
const contests = require('../contests');

const router = express.Router();

const BOARD_SIZE = 100;

// GET /api/contests — every published event, with its top three.
router.get('/', requireAuth, (req, res) => {
  res.json({
    events: contests.listPublished().map((c) => {
      const info = contests.publicInfo(c);
      const mine = contests.entryOf(c.id, req.user.id);
      return {
        ...info,
        myStatus: mine ? mine.status : null,
        top: contests.leaderboard(c, 3).map(({ entryId: _e, userId: _u, ...r }) => r),
      };
    }),
  });
});

router.param('id', (req, res, next, id) => {
  req.contest = contests.getPublished(id);
  if (!req.contest) return res.status(404).json({ error: 'Event not found.' });
  next();
});

// GET /api/contests/:id/leaderboard — public, like the event's page. The
// viewer's own row comes along even when they are outside the top.
router.get('/:id/leaderboard', optionalAuth, (req, res) => {
  const all = contests.leaderboard(req.contest);
  const me = req.user ? req.user.id : null;
  const row = ({ entryId: _e, userId, ...r }) => ({ ...r, isMe: userId === me });
  const mine = me ? all.find((r) => r.userId === me) : null;
  res.json({
    phase: contests.phase(req.contest),
    announced: !!req.contest.announced_at,
    entries: contests.entryCount(req.contest.id),
    maxPoints: contests.maxPoints(req.contest),
    rows: all.slice(0, BOARD_SIZE).map(row),
    me: mine ? row(mine) : null,
  });
});

// The member's entry for this request's session token.
function sessionEntry(req) {
  return db.prepare('SELECT * FROM contest_entries WHERE token = ? AND user_id = ? AND contest_id = ?')
    .get(String((req.body && req.body.session) || ''), req.user.id, req.contest.id);
}

const STOPPED = 'Your entry was stopped, so you can’t continue this event.';

// POST /api/contests/:id/proctor/start — enter, or resume an unfinished entry.
router.post('/:id/proctor/start', requireAuth, (req, res) => {
  const c = req.contest;
  const phase = contests.phase(c);
  if (phase === 'upcoming') return res.status(409).json({ error: 'This event hasn’t started yet.' });
  if (phase === 'ended') return res.status(409).json({ error: 'This event has ended.' });
  const e = contests.entryOf(c.id, req.user.id) || contests.createEntry(c, req.user.id);
  if (e.status === 'stopped') return res.status(423).json({ error: STOPPED });
  if (e.status === 'completed') return res.status(409).json({ error: 'You’ve already taken part. Each member gets one entry.' });
  res.json({
    session: e.token,
    strikes: e.strikes,
    maxStrikes: contests.MAX_STRIKES,
    phoneStrikes: e.phone_strikes,
    maxPhone: contests.MAX_PHONE,
    state: contests.entryState(c, e),
  });
});

// POST /api/contests/:id/proctor/violation  { session } — left full screen.
router.post('/:id/proctor/violation', requireAuth, (req, res) => {
  const e = sessionEntry(req);
  if (!e) return res.status(404).json({ error: 'Entry not found.' });
  const s = contests.strike(e, 'leave');
  res.json({ strikes: s.count, maxStrikes: s.max, terminated: s.terminated });
});

// POST /api/contests/:id/proctor/phone  { session } — a phone was seen.
router.post('/:id/proctor/phone', requireAuth, (req, res) => {
  const e = sessionEntry(req);
  if (!e) return res.status(404).json({ error: 'Entry not found.' });
  const s = contests.strike(e, 'phone');
  res.json({ phoneStrikes: s.count, maxPhone: s.max, terminated: s.terminated });
});

// POST /api/contests/:id/proctor/answer  { session, index, option }
router.post('/:id/proctor/answer', requireAuth, (req, res) => {
  const c = req.contest;
  contests.settle(c); // an answer after the end finds its entry closed
  const e = sessionEntry(req);
  if (!e) return res.status(409).json({ error: 'Please open the event again to continue.' });
  if (e.status === 'stopped') return res.status(423).json({ error: STOPPED });
  const state = contests.entryState(c, e);
  // Out of step (a retry after the answer landed) or closed: resync.
  if (state.done || Number(req.body.index) !== e.q_index) return res.json({ accepted: false, state });
  const out = contests.answer(c, e, req.body.option);
  res.json({ accepted: true, ...out, state: contests.entryState(c, sessionEntry(req)) });
});

// POST /api/contests/:id/finish  { session } — lock in the entry and score it.
router.post('/:id/finish', requireAuth, (req, res) => {
  const c = req.contest;
  contests.settle(c);
  let e = sessionEntry(req);
  if (!e) return res.status(409).json({ error: 'Please open the event again to continue.' });
  if (e.status === 'stopped') return res.status(423).json({ error: STOPPED });
  if (!contests.entryState(c, e).done) return res.status(409).json({ error: 'Please answer every question first.' });
  contests.complete(e);
  e = sessionEntry(req);
  const mine = contests.leaderboard(c).find((r) => r.entryId === e.id);
  res.json({
    points: e.points,
    maxPoints: contests.maxPoints(c),
    correct: e.correct,
    total: c.question_count,
    durationMs: e.finished_at - e.created_at,
    rank: mine ? mine.rank : null,
  });
});

module.exports = router;
