'use strict';

// Events ("contests" in the code, because /api/events and admin_events already
// mean the Recent Activity feed). An event is a one-off quiz with prizes:
//
//   - Its questions live in a pool. Every entry gets `question_count` of them
//     picked at random, in a random order, with the options shuffled.
//   - Every question is worth the same points and has the same time limit, so
//     entries are comparable whichever questions were drawn.
//   - One entry per member, between starts_at and ends_at. Entries still open
//     at ends_at are closed with the points they have.
//   - Each event has its own leaderboard: points, then time taken. Event points
//     never count toward Kings & Queens or the quiz category boards.
//   - Prizes go by rank (prizes[0] = 1st). Results are provisional until the
//     admin announces them, so entries can be reviewed first.

const crypto = require('crypto');

const db = require('./db');
const quizPool = require('./quizPool');

const MAX_STRIKES = 2; // leaving full screen: one warning, then out
const MAX_PHONE = 3; // phone seen by the camera check
const STRIKE_GRACE_MS = 1500; // one action fires several browser events
const PHONE_GAP_MS = 3000;
const ANSWER_GRACE_MS = 2000; // network latency on top of the time limit

const MAX_PRIZES = 20;
const MAX_QUESTIONS = 100;

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_e) {
    return fallback;
  }
}

/* ------------------------------------------------------------ Events ------ */

// draft | upcoming | live | ended
function phase(c, now = Date.now()) {
  if (c.status !== 'published') return 'draft';
  if (now < c.starts_at) return 'upcoming';
  return now < c.ends_at ? 'live' : 'ended';
}

// A published event (drafts are invisible outside the admin dashboard).
function getPublished(id) {
  return db.prepare("SELECT * FROM contests WHERE id = ? AND status = 'published'").get(Number(id)) || null;
}

// Live events first (ending soonest), then upcoming (starting soonest), then
// past ones (latest first).
function listPublished() {
  const now = Date.now();
  const order = { live: 0, upcoming: 1, ended: 2 };
  return db.prepare("SELECT * FROM contests WHERE status = 'published'").all()
    .map((c) => ({ c, p: phase(c, now) }))
    .sort((a, b) => order[a.p] - order[b.p]
      || (a.p === 'live' ? a.c.ends_at - b.c.ends_at : a.p === 'upcoming' ? a.c.starts_at - b.c.starts_at : b.c.ends_at - a.c.ends_at))
    .map((x) => x.c);
}

const maxPoints = (c) => c.question_count * c.points_each;

function entryCount(contestId) {
  return db.prepare('SELECT COUNT(*) AS n FROM contest_entries WHERE contest_id = ?').get(contestId).n;
}

// What anyone may see about an event. Never includes the pool.
function publicInfo(c) {
  settle(c);
  return {
    id: c.id,
    title: c.title,
    description: c.description,
    rules: c.rules,
    phase: phase(c),
    startsAt: c.starts_at,
    endsAt: c.ends_at,
    announced: !!c.announced_at,
    questionCount: c.question_count,
    secondsEach: c.seconds_each,
    pointsEach: c.points_each,
    negativeMarks: c.negative_marks,
    maxPoints: maxPoints(c),
    prizeHeadline: c.prize_headline,
    prizes: parseJson(c.prizes, []),
    sponsor: c.sponsor_name ? {
      name: c.sponsor_name,
      about: c.sponsor_about,
      url: c.sponsor_url || null,
      logo: c.sponsor_logo ? `/uploads/${c.sponsor_logo}` : null,
    } : null,
    entries: entryCount(c.id),
  };
}

/* ------------------------------------------------------- Leaderboard ------ */

// Finished entries, best first: points, then the faster time, then whoever
// finished first. Ranks are never shared, so each prize has one winner. A
// prize needs at least one point.
function leaderboard(c, limit) {
  settle(c);
  const prizes = parseJson(c.prizes, []);
  const rows = db.prepare(
    `SELECT e.id, e.user_id, e.points, e.correct, e.created_at, e.finished_at,
            u.username, p.display_name, p.avatar
       FROM contest_entries e
       JOIN users u ON u.id = e.user_id
       LEFT JOIN profiles p ON p.user_id = u.id
      WHERE e.contest_id = ? AND e.status = 'completed' AND e.disqualified = 0
      ORDER BY e.points DESC, e.finished_at - e.created_at ASC, e.finished_at ASC, e.id ASC
      LIMIT ?`
  ).all(c.id, limit || -1);
  return rows.map((r, i) => ({
    rank: i + 1,
    entryId: r.id,
    userId: r.user_id,
    username: r.username,
    displayName: r.display_name || r.username,
    avatar: r.avatar ? `/uploads/${r.avatar}` : null,
    points: r.points,
    correct: r.correct,
    durationMs: r.finished_at - r.created_at,
    prize: r.points > 0 && prizes[i] ? prizes[i] : null,
  }));
}

/* ----------------------------------------------------------- Entries ------ */

function entryOf(contestId, userId) {
  return db.prepare('SELECT * FROM contest_entries WHERE contest_id = ? AND user_id = ?').get(contestId, userId) || null;
}

function shuffled(n) {
  const a = Array.from({ length: n }, (_v, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Draw an entry's questions from the pool. The drawn list is stored on the
// entry, so editing the pool later never changes what someone was asked.
function createEntry(c, userId) {
  const pool = parseJson(c.pool, []);
  const served = shuffled(pool.length).slice(0, c.question_count).map((i) => ({
    prompt: pool[i].prompt,
    options: pool[i].options,
    answer: pool[i].answer,
    order: shuffled(pool[i].options.length),
  }));
  const now = Date.now();
  db.prepare(
    `INSERT INTO contest_entries (contest_id, user_id, token, served, q_started_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(c.id, userId, crypto.randomBytes(18).toString('base64url'), JSON.stringify(served), now, now);
  return entryOf(c.id, userId);
}

// Where an entry is, in the shape public/js/attempt.js expects. Only the
// current question is sent, and the score stays hidden until the end.
function entryState(c, e) {
  const served = parseJson(e.served, []);
  const done = e.status !== 'active' || e.q_index >= served.length;
  const q = done ? null : served[e.q_index];
  return {
    index: e.q_index,
    total: served.length,
    done,
    question: q && {
      prompt: q.prompt,
      options: q.order.map((oi) => ({ value: oi, text: q.options[oi] })),
      points: c.points_each,
      seconds: c.seconds_each,
    },
    remainingMs: q ? Math.max(0, c.seconds_each * 1000 - (Date.now() - e.q_started_at)) : null,
    points: done ? e.points : null,
    maxPoints: maxPoints(c),
  };
}

// Record the answer to the current question and move on.
function answer(c, e, option) {
  const now = Date.now();
  const q = parseJson(e.served, [])[e.q_index];
  const late = now - e.q_started_at > c.seconds_each * 1000 + ANSWER_GRACE_MS;
  const picked = !late && Number.isInteger(option) && option >= 0 && option < q.options.length ? option : -1;
  const right = picked === q.answer;
  const earned = picked < 0 ? -c.negative_marks : right ? c.points_each : 0;
  const answers = parseJson(e.answers, []);
  answers[e.q_index] = picked;
  db.prepare(
    'UPDATE contest_entries SET q_index = q_index + 1, q_started_at = ?, answers = ?, points = points + ?, correct = correct + ? WHERE id = ?'
  ).run(now, JSON.stringify(answers), earned, right ? 1 : 0, e.id);
  return { answered: picked >= 0, late, earned: picked < 0 ? earned : null };
}

function complete(e) {
  db.prepare("UPDATE contest_entries SET status = 'completed', finished_at = ? WHERE id = ? AND status = 'active'").run(Date.now(), e.id);
}

// The event is over: close entries still open. Their remaining questions count
// as unanswered (with negative marking, if the event has it).
function settle(c) {
  if (phase(c) !== 'ended') return;
  db.prepare(
    `UPDATE contest_entries
        SET status = 'completed',
            finished_at = CASE WHEN q_index >= ? THEN q_started_at ELSE ? END,
            points = points - ? * (? - q_index)
      WHERE contest_id = ? AND status = 'active'`
  ).run(c.question_count, c.ends_at, c.negative_marks, c.question_count, c.id);
}

// Count a strike of `kind` ('leave' | 'phone'); the last one ends the entry.
function strike(e, kind) {
  const phone = kind === 'phone';
  const col = phone ? 'phone_strikes' : 'strikes';
  const lastCol = phone ? 'last_phone_at' : 'last_strike_at';
  const max = phone ? MAX_PHONE : MAX_STRIKES;
  const now = Date.now();
  if (e.status !== 'active') return { count: e[col], max, terminated: e.status === 'stopped' };
  if (e[lastCol] && now - e[lastCol] < (phone ? PHONE_GAP_MS : STRIKE_GRACE_MS)) return { count: e[col], max, terminated: false };
  const count = e[col] + 1;
  const stop = count >= max;
  db.prepare(
    `UPDATE contest_entries SET ${col} = ?, ${lastCol} = ?,
            status = ?, finished_at = ?, stop_reason = ? WHERE id = ?`
  ).run(count, now, stop ? 'stopped' : 'active', stop ? now : null,
    stop ? (phone ? 'Phone seen by the camera' : 'Left full screen twice') : '', e.id);
  return { count, max, terminated: stop };
}

/* ------------------------------------------------------- Admin input ------ */

const text = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

// Validate + normalise an event from the admin. Returns { value } or { error }.
// A draft may be incomplete; publishing needs a full pool, dates and a prize.
function normalize(body) {
  const b = body || {};
  const publish = b.status === 'published';
  const v = {
    title: text(b.title, 150),
    description: text(b.description, 1000),
    rules: text(b.rules, 4000),
    prize_headline: text(b.prizeHeadline, 120),
    sponsor_name: text(b.sponsorName, 120),
    sponsor_about: text(b.sponsorAbout, 1000),
    sponsor_url: text(b.sponsorUrl, 500),
    status: publish ? 'published' : 'draft',
  };
  if (!v.title) return { error: 'Title is required.' };

  if (v.sponsor_url) {
    let u = null;
    try { u = new URL(v.sponsor_url); } catch (_e) { /* reported below */ }
    if (!u || !/^https?:$/.test(u.protocol)) return { error: 'The sponsor website must be a full link starting with https://' };
    v.sponsor_url = u.href;
  }

  const numbers = [
    ['question_count', b.questionCount, 1, MAX_QUESTIONS, 'Questions per member'],
    ['points_each', b.pointsEach, 1, 1000, 'Points per question'],
    ['seconds_each', b.secondsEach, 5, 3600, 'Seconds per question'],
    ['negative_marks', b.negativeMarks || 0, 0, 1000, 'Negative marking'],
  ];
  for (const [key, raw, min, max, label] of numbers) {
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) return { error: `${label} must be a whole number from ${min} to ${max}.` };
    v[key] = n;
  }

  const starts = Number(b.startsAt);
  const ends = Number(b.endsAt);
  if (!Number.isFinite(starts) || starts <= 0 || !Number.isFinite(ends) || ends <= 0) return { error: 'Choose when the event starts and ends.' };
  if (ends <= starts) return { error: 'The event must end after it starts.' };
  v.starts_at = Math.round(starts);
  v.ends_at = Math.round(ends);

  const pool = quizPool.normalizePool(b.pool, []);
  if (pool.error) return { error: pool.error };
  v.pool = JSON.stringify(pool.value);

  const prizes = (Array.isArray(b.prizes) ? b.prizes : []).map((p) => text(p, 200)).filter(Boolean);
  if (prizes.length > MAX_PRIZES) return { error: `An event can have at most ${MAX_PRIZES} prizes.` };
  v.prizes = JSON.stringify(prizes);

  if (publish) {
    if (!prizes.length) return { error: 'Add at least one prize before publishing.' };
    if (pool.value.length < v.question_count) {
      return { error: `The pool has ${pool.value.length} question${pool.value.length === 1 ? '' : 's'}, but each member gets ${v.question_count}. Add more questions or lower that number before publishing.` };
    }
  }
  return { value: v };
}

module.exports = {
  MAX_STRIKES, MAX_PHONE, parseJson, phase, getPublished, listPublished, publicInfo, maxPoints, entryCount,
  leaderboard, entryOf, createEntry, entryState, answer, complete, settle, strike, normalize,
};
