'use strict';

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const config = require('./config');

// Ensure runtime directories exist.
fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadsDir, { recursive: true });

// Uses Node's built-in SQLite (Node 22.5+) — no native build step required.
const db = new DatabaseSync(config.dbPath);
// Wait (up to 15 s) for another connection's write lock instead of failing at
// once with "database is locked". Without this, any write — a Highway post, a
// message, a profile save — failed whenever another process (a second server,
// scripts/nsfw-scan.js, a backup) happened to be writing to the same file.
db.exec('PRAGMA busy_timeout = 15000;');
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  -- One profile per user. Created after signup. The extended fields below are
  -- added by migration for older databases; see migrateProfileColumns().
  CREATE TABLE IF NOT EXISTS profiles (
    user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    display_name  TEXT NOT NULL,
    bio           TEXT NOT NULL DEFAULT '',   -- "About me"
    avatar        TEXT,                 -- filename of display picture in uploads/
    updated_at    INTEGER NOT NULL
  );

  -- Gallery photos belonging to a profile.
  CREATE TABLE IF NOT EXISTS gallery_photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,           -- filename in uploads/
    created_at INTEGER NOT NULL
  );

  -- Text chat history. NOTE: shared FILES are never stored here — they are
  -- relayed live over the socket and discarded. Only text messages persist.
  CREATE TABLE IF NOT EXISTS messages (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    recipient_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body        TEXT NOT NULL,
    created_at  INTEGER NOT NULL
  );

  -- A user's collection of GIFs ("feelings"). Up to 100 per user. Who may see
  -- them is governed by profiles.gif_visibility (public | friends | private).
  CREATE TABLE IF NOT EXISTS user_gifs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,           -- filename in uploads/
    caption    TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_messages_pair
    ON messages (sender_id, recipient_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_gallery_user
    ON gallery_photos (user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_user_gifs_user
    ON user_gifs (user_id, created_at);

  -- Pending signups awaiting email OTP verification. A user row is only
  -- created once the correct code is entered. One pending row per email.
  CREATE TABLE IF NOT EXISTS email_otps (
    email         TEXT PRIMARY KEY,
    username      TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    code_hash     TEXT NOT NULL,
    attempts      INTEGER NOT NULL DEFAULT 0,
    expires_at    INTEGER NOT NULL,
    created_at    INTEGER NOT NULL
  );

  -- Star ratings other users leave on a profile (1-5). One row per rater/ratee
  -- pair; a re-rate updates the existing row.
  CREATE TABLE IF NOT EXISTS ratings (
    rater_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ratee_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (rater_id, ratee_id)
  );

  -- Public comments left by other users on a profile.
  CREATE TABLE IF NOT EXISTS comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    subject_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_comments_subject
    ON comments (subject_id, created_at);

  -- Friend relationships. A row is created (status 'pending') when one user
  -- sends a request and flips to 'accepted' when the other accepts. The pair
  -- is stored in request direction: requester_id asked addressee_id.
  CREATE TABLE IF NOT EXISTS friendships (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status       TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'accepted'
    created_at   INTEGER NOT NULL,
    UNIQUE (requester_id, addressee_id)
  );
  CREATE INDEX IF NOT EXISTS idx_friendships_addressee
    ON friendships (addressee_id, status);

  -- Blocks. blocker_id has blocked blocked_id. A block is directional in
  -- storage but communication is cut both ways: either party blocking the
  -- other prevents friend requests, chat messages, files and gifts between
  -- them (see areBlocked() in src/relations.js).
  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );
  CREATE INDEX IF NOT EXISTS idx_blocks_blocked ON blocks (blocked_id);

  -- Ignores. A one-way mute: ignorer_id hides ignored_id's Highway posts from
  -- their own feed. Unlike a block, it doesn't tear down friendships or stop the
  -- other person seeing them.
  CREATE TABLE IF NOT EXISTS ignores (
    ignorer_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ignored_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (ignorer_id, ignored_id)
  );
  CREATE INDEX IF NOT EXISTS idx_ignores_ignored ON ignores (ignored_id);

  -- Profile reports. One report per reporter per reported user (a re-report is a
  -- no-op). 50 reports on a profile suspends it for 7 days; 50 reports filed by
  -- one user within 12h suspends the reporter (see src/moderation.js).
  CREATE TABLE IF NOT EXISTS reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reported_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason      TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    UNIQUE (reporter_id, reported_id)
  );
  CREATE INDEX IF NOT EXISTS idx_reports_reported ON reports (reported_id);
  CREATE INDEX IF NOT EXISTS idx_reports_reporter ON reports (reporter_id, created_at);

  -- Single admin account (id is always 1). password_hash is null until the
  -- admin sets it via an emailed link.
  CREATE TABLE IF NOT EXISTS admin_account (
    id            INTEGER PRIMARY KEY CHECK (id = 1),
    email         TEXT NOT NULL,
    password_hash TEXT,
    updated_at    INTEGER
  );

  -- Admin password set/reset links. Only one is valid at a time: every new
  -- request clears the table first, so the previous link stops working.
  CREATE TABLE IF NOT EXISTS admin_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    used       INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
`);

// --- Migration: make users.email nullable (admin can create users with no
// email). Older databases created the column as NOT NULL; rebuild the table
// if so. NULL emails are allowed to repeat under a UNIQUE index in SQLite.
(function migrateEmailNullable() {
  const cols = db.prepare('PRAGMA table_info(users)').all();
  const emailCol = cols.find((c) => c.name === 'email');
  if (!emailCol || emailCol.notnull === 0) return; // already nullable

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN');
  try {
    db.exec(`
      CREATE TABLE users_new (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        username      TEXT NOT NULL UNIQUE,
        email         TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        created_at    INTEGER NOT NULL
      );
      INSERT INTO users_new (id, username, email, password_hash, created_at)
        SELECT id, username, email, password_hash, created_at FROM users;
      DROP TABLE users;
      ALTER TABLE users_new RENAME TO users;
    `);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  db.exec('PRAGMA foreign_keys = ON;');
})();

// --- Migration: add the extended profile fields as nullable columns. Older
// databases (and the original schema above) only had display_name/bio/avatar.
// New columns are added idempotently so existing profile rows are preserved;
// gender/date_of_birth/country are enforced as required at write time by the
// profile route, not by the DB.
(function migrateProfileColumns() {
  const cols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  const additions = [
    ['gender', 'TEXT'],
    ['date_of_birth', 'TEXT'],
    ['country', 'TEXT'],
    ['state', 'TEXT'], // optional, picked after the country
    ['city', 'TEXT'], // optional: a listed city or one the member typed
    ['diet', 'TEXT'],
    ['interests', "TEXT NOT NULL DEFAULT '[]'"],
    ['friends_visibility', "TEXT NOT NULL DEFAULT 'public'"],
    // Who may see the user's GIF "feelings" collection: public | friends | private.
    ['gif_visibility', "TEXT NOT NULL DEFAULT 'public'"],
    ['hidden', 'INTEGER NOT NULL DEFAULT 0'], // 1 = profile excluded from search/browse
    // Country for alerts & news on Recent Activity (NULL = profile country;
    // 'Worldwide' = none). See src/newsCountries.js.
    ['news_country', 'TEXT'],
    // Country for job openings in the Alerts panel (NULL = same as
    // news_country; 'Worldwide' = every country). See src/jobs.js.
    ['jobs_country', 'TEXT'],
  ];
  for (const [name, type] of additions) {
    if (!cols.includes(name)) {
      db.exec(`ALTER TABLE profiles ADD COLUMN ${name} ${type};`);
    }
  }
})();

// --- Migration: tag each chat message with a `kind` so gift messages can be
// distinguished from plain text. Older rows default to 'text'. For gifts the
// body holds the gift id (see src/gifts.js).
(function migrateMessageKind() {
  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('kind')) {
    db.exec("ALTER TABLE messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text';");
  }
})();

// --- Migration: allow a message to quote/reply to an earlier one. reply_to
// holds the id of the message being replied to (NULL for normal messages).
(function migrateMessageReplyTo() {
  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('reply_to')) {
    db.exec('ALTER TABLE messages ADD COLUMN reply_to INTEGER;');
  }
})();

// --- Migration: messages.expires_at, left over from the removed
// disappearing-messages feature. Always NULL now (see migrateRemoveAdultFeatures).
(function migrateMessageExpiresAt() {
  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('expires_at')) {
    db.exec('ALTER TABLE messages ADD COLUMN expires_at INTEGER;');
  }
})();
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages (expires_at);');

// --- Migration: WhatsApp-style receipts. delivered_at = when the message
// reached one of the recipient's live tabs (✓✓), read_at = when they had the
// conversation open (blue ✓✓). Messages from before tracking existed are
// treated as already read, so old chats don't show stale single ticks.
(function migrateMessageReceipts() {
  const cols = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!cols.includes('delivered_at')) {
    db.exec('ALTER TABLE messages ADD COLUMN delivered_at INTEGER;');
    db.exec('ALTER TABLE messages ADD COLUMN read_at INTEGER;');
    db.exec('UPDATE messages SET delivered_at = created_at, read_at = created_at;');
  }
})();
db.exec('CREATE INDEX IF NOT EXISTS idx_messages_undelivered ON messages (recipient_id, delivered_at);');


// --- Migration: multi-dimension ratings. A rating of another user now carries
// four independent 1-5 star scores (Knowledgeable / Helpful / Creative / Thoughtful), stored
// as nullable columns on the existing ratings row. The legacy `stars` column is
// kept as the OVERALL score (the rounded mean of the given dimensions) so the
// leaderboard and admin queries keep working unchanged. Values are validated at
// write time (see src/routes/social.js).
(function migrateRatingDimensions() {
  const cols = db.prepare('PRAGMA table_info(ratings)').all().map((c) => c.name);
  for (const dim of ['knowledgeable', 'helpful', 'creative', 'thoughtful']) {
    if (!cols.includes(dim)) db.exec(`ALTER TABLE ratings ADD COLUMN ${dim} INTEGER;`);
  }
})();


// --- Emoji reactions on chat messages (text / gift / voice note). One row per
// (message, user): a user has at most one reaction per message; picking a new
// emoji replaces it, picking the same one again clears it.
db.exec(`
  CREATE TABLE IF NOT EXISTS message_reactions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id  INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji       TEXT NOT NULL,
    created_at  INTEGER NOT NULL,
    UNIQUE (message_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_reactions_msg ON message_reactions (message_id);
`);

// --- Gallery social layer: comments and emoji "likes" other users leave on a
// specific gallery photo. Both cascade-delete with the photo (and the owner).
db.exec(`
  -- Comments left on a single gallery photo.
  CREATE TABLE IF NOT EXISTS gallery_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    photo_id   INTEGER NOT NULL REFERENCES gallery_photos(id) ON DELETE CASCADE,
    author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_gallery_comments_photo
    ON gallery_comments (photo_id, created_at);

  -- Emoji reactions ("likes") on a gallery photo. One row per (photo, user): a
  -- user has at most one reaction per photo; picking a new emoji replaces it,
  -- picking the same one again clears it. Allowed emojis are enforced at write
  -- time by the route (see src/galleryReactions.js).
  CREATE TABLE IF NOT EXISTS gallery_reactions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    photo_id   INTEGER NOT NULL REFERENCES gallery_photos(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (photo_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_gallery_reactions_photo
    ON gallery_reactions (photo_id);

  -- Emoji reactions other users leave on a single gallery COMMENT (threaded
  -- discussion under a photo). One row per (comment, user): picking a new emoji
  -- replaces it, picking the same one again clears it — same rules as photo
  -- reactions. Allowed emojis enforced at write time (src/galleryReactions.js).
  CREATE TABLE IF NOT EXISTS gallery_comment_reactions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    comment_id INTEGER NOT NULL REFERENCES gallery_comments(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (comment_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_gallery_comment_reactions_comment
    ON gallery_comment_reactions (comment_id);
`);

// Threaded replies on gallery comments: a nullable parent_id links a reply to
// the top-level comment it answers. NULL = a top-level comment. Added by
// migration for databases created before threading existed.
(function migrateGalleryCommentParent() {
  const cols = db.prepare('PRAGMA table_info(gallery_comments)').all().map((c) => c.name);
  if (!cols.includes('parent_id')) {
    db.exec('ALTER TABLE gallery_comments ADD COLUMN parent_id INTEGER REFERENCES gallery_comments(id) ON DELETE CASCADE;');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_gallery_comments_parent ON gallery_comments (parent_id, created_at);');
})();

// Gallery reels: a gallery item is either a photo or a short video ("reel").
// Reels share the photo table so reactions and comments work the same way.
(function migrateGalleryReels() {
  const cols = db.prepare('PRAGMA table_info(gallery_photos)').all().map((c) => c.name);
  if (!cols.includes('kind')) {
    db.exec("ALTER TABLE gallery_photos ADD COLUMN kind TEXT NOT NULL DEFAULT 'photo';");
  }
  if (!cols.includes('duration')) {
    db.exec('ALTER TABLE gallery_photos ADD COLUMN duration REAL;');
  }
  // Details added when posting: caption (with #tags), place, background music.
  if (!cols.includes('caption')) {
    db.exec("ALTER TABLE gallery_photos ADD COLUMN caption TEXT NOT NULL DEFAULT '';");
    db.exec("ALTER TABLE gallery_photos ADD COLUMN location TEXT NOT NULL DEFAULT '';");
    db.exec('ALTER TABLE gallery_photos ADD COLUMN music TEXT;');
    db.exec('ALTER TABLE gallery_photos ADD COLUMN music_mixed INTEGER NOT NULL DEFAULT 0;');
  }
})();

// --- WhatsApp-style polls sent inside a chat. A poll lives as its own row and
// is referenced by a chat message (kind='poll', whose body is JSON {pollId}).
// It belongs to a 1:1 conversation (scope='dm', dm_a < dm_b) or a group
// (scope='group', group_id). Votes are one row per (poll, option, voter);
// single-choice polls keep at most one option per voter (enforced in
// src/polls.js), multi-choice allow several.
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_polls (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    scope       TEXT NOT NULL,           -- 'dm' | 'group'
    dm_a        INTEGER,                 -- dm: lower participant user id
    dm_b        INTEGER,                 -- dm: higher participant user id
    group_id    INTEGER,                 -- group: chat_groups.id
    message_id  INTEGER,                 -- messages.id (dm) / group_messages.id (group)
    creator_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    question    TEXT NOT NULL,
    options     TEXT NOT NULL,           -- JSON array of option strings
    multi       INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_poll_votes (
    poll_id      INTEGER NOT NULL REFERENCES chat_polls(id) ON DELETE CASCADE,
    option_index INTEGER NOT NULL,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (poll_id, option_index, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_chat_poll_votes_poll ON chat_poll_votes (poll_id);
`);

// --- Quizzes attempted together inside a 1:1 chat. A session references an
// admin-authored quiz and is carried by a chat message (kind='quiz', body JSON
// {chatQuizId}). Each of the two participants submits their answers once; when
// both have, a compatibility result (how many answers matched) is revealed.
db.exec(`
  CREATE TABLE IF NOT EXISTS chat_quizzes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id     INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    dm_a        INTEGER NOT NULL,          -- lower participant user id
    dm_b        INTEGER NOT NULL,          -- higher participant user id
    creator_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id  INTEGER,                   -- messages.id that carries it
    created_at  INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_quiz_answers (
    chat_quiz_id INTEGER NOT NULL REFERENCES chat_quizzes(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    answers      TEXT NOT NULL,            -- JSON array of chosen option indices
    submitted_at INTEGER NOT NULL,
    UNIQUE (chat_quiz_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_chat_quiz_answers_quiz ON chat_quiz_answers (chat_quiz_id);
`);

// --- Profile picture buffer: a pool of up to 10 images per user, separate from
// the single display picture (profiles.avatar) and the photo gallery. In chat,
// the picture shown for a user is drawn at random from this buffer and rotates
// every 20s (see public/js/app.js). Max is enforced at write time.
db.exec(`
  CREATE TABLE IF NOT EXISTS profile_buffer_photos (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,           -- filename in uploads/
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_buffer_user ON profile_buffer_photos (user_id, created_at);
`);

// --- Content & engagement features: quizzes, polls, blogs, profile
// and admin-authored events. Created idempotently so existing
// databases pick them up on next boot.
db.exec(`
  /* ---------------- Quizzes ---------------- */
  CREATE TABLE IF NOT EXISTS quizzes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    title       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    questions   TEXT NOT NULL DEFAULT '[]', -- JSON: [{prompt, options:[..], answer:index}]
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  -- One row per user per quiz attempt (history is kept for the events feed).
  CREATE TABLE IF NOT EXISTS quiz_attempts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    quiz_id    INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    score      INTEGER NOT NULL,
    total      INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_attempts_recent
    ON quiz_attempts (created_at);

  -- Compatibility matches: one row per shared quiz link. The initiator (A)
  -- answers first, gets a token/link valid for 24 hours, and shares it. The
  -- responder (B) opens the link and answers; the score is how many answers
  -- the two picked in common. B may be anonymous (no account), so b_user_id
  -- is nullable.
  CREATE TABLE IF NOT EXISTS quiz_matches (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    token        TEXT NOT NULL UNIQUE,
    quiz_id      INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    a_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    a_name       TEXT NOT NULL,
    a_answers    TEXT NOT NULL,            -- JSON: [optionIndex, ...]
    b_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    b_name       TEXT,
    b_answers    TEXT,                     -- JSON, null until B answers
    score        INTEGER,                  -- matching answers, null until done
    total        INTEGER NOT NULL,
    created_at   INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    completed_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_matches_token ON quiz_matches (token);

  -- Proctored quiz attempts. A quiz is taken in full screen; each time the user
  -- leaves it (Esc, app/tab switch, minimise, extra display, automation) the
  -- session gets a strike. Strike 1 is a warning; strike 2 terminates the
  -- attempt, locks that quiz for the user for 24h and records a points penalty.
  CREATE TABLE IF NOT EXISTS quiz_proctor_sessions (
    token          TEXT PRIMARY KEY,
    quiz_id        INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    strikes        INTEGER NOT NULL DEFAULT 0,
    status         TEXT NOT NULL DEFAULT 'active', -- active | completed | terminated
    last_strike_at INTEGER,
    created_at     INTEGER NOT NULL,
    expires_at     INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_proctor_user ON quiz_proctor_sessions (user_id, quiz_id, status);

  CREATE TABLE IF NOT EXISTS quiz_lockouts (
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quiz_id INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
    until   INTEGER NOT NULL,
    PRIMARY KEY (user_id, quiz_id)
  );

  -- Points deducted from a user's leaderboard score (e.g. a stopped quiz).
  CREATE TABLE IF NOT EXISTS quiz_penalties (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    quiz_id    INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
    points     INTEGER NOT NULL,
    reason     TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_quiz_penalties_user ON quiz_penalties (user_id);

  /* ---------------- Polls ---------------- */
  CREATE TABLE IF NOT EXISTS polls (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    question   TEXT NOT NULL,
    options    TEXT NOT NULL DEFAULT '[]', -- JSON: ["Option A", "Option B", ...]
    closed     INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- One vote per user per poll; re-voting updates the choice.
  CREATE TABLE IF NOT EXISTS poll_votes (
    poll_id      INTEGER NOT NULL REFERENCES polls(id) ON DELETE CASCADE,
    user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    option_index INTEGER NOT NULL,
    created_at   INTEGER NOT NULL,
    PRIMARY KEY (poll_id, user_id)
  );

  /* ---------------- Blogs ---------------- */
  CREATE TABLE IF NOT EXISTS blogs (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    author     TEXT NOT NULL DEFAULT 'getxmatch',
    excerpt    TEXT NOT NULL DEFAULT '',
    body       TEXT NOT NULL DEFAULT '',
    cover      TEXT,                        -- optional filename in uploads/
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_blogs_recent ON blogs (created_at);

  /* ---------------- Admin-authored events ----------------
     Curated announcements the admin pins to the Recent Events feed alongside
     the automatically-aggregated activity. */
  CREATE TABLE IF NOT EXISTS admin_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- Simple key/value store for global app settings.
  CREATE TABLE IF NOT EXISTS app_settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- What a user says they're doing with a chat partner (an activity verb).
  -- Shown at the top of that chat and, using the two real names, on the
  -- Recent Activity feed.
  CREATE TABLE IF NOT EXISTS chat_activities (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    peer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    activity   TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, peer_id)
  );
  CREATE INDEX IF NOT EXISTS idx_chat_activities_recent ON chat_activities (updated_at);

  -- Image/GIF a user shares onto the Recent Activity feed (shown as a thumbnail).
  CREATE TABLE IF NOT EXISTS activity_posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    image      TEXT NOT NULL,          -- filename in uploads/
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_activity_posts_recent ON activity_posts (created_at);

  -- Group chats: up to 4 members, joined by invitation/acceptance.
  CREATE TABLE IF NOT EXISTS chat_groups (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  -- One row per (group, user). status: 'invited' (pending) | 'joined'.
  CREATE TABLE IF NOT EXISTS chat_group_members (
    group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status     TEXT NOT NULL DEFAULT 'invited',
    invited_by INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_group_members_user ON chat_group_members (user_id, status);

  -- Group chat messages (text only). Delivered live and kept as history.
  CREATE TABLE IF NOT EXISTS group_messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_group_messages ON group_messages (group_id, created_at);
`);

// On-page SEO metadata for content tables. Stored as a single JSON blob so the
// field set can grow without further migrations. Added idempotently for
// databases created before the SEO feature.
for (const t of ['quizzes', 'polls', 'blogs']) {
  const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols.includes('seo')) {
    db.exec(`ALTER TABLE ${t} ADD COLUMN seo TEXT NOT NULL DEFAULT '{}'`);
  }
}

// Advertisements + click tracking. Ads are placed by the admin into named
// slots (header/footer/sidebars/inline on content pages, and inline in chat &
// the live-activity feed). An ad is either an uploaded image (with a click-
// through link) or a raw HTML/script snippet from an ad network. Every click on
// an image ad is logged so the admin can see clicks per placement over time.
db.exec(`
  CREATE TABLE IF NOT EXISTS ads (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    type       TEXT NOT NULL DEFAULT 'image',   -- 'image' | 'script'
    placement  TEXT NOT NULL,                    -- slot key (see src/ads.js)
    image      TEXT,                             -- filename in uploads/ (image ads)
    link       TEXT,                             -- click-through URL (image ads)
    script     TEXT,                             -- raw HTML/JS snippet (script ads)
    width      INTEGER,                          -- optional px hint (script ads)
    height     INTEGER,                          -- optional px hint (script ads)
    active     INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ads_placement ON ads (placement, active);

  CREATE TABLE IF NOT EXISTS ad_clicks (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    ad_id      INTEGER NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
    placement  TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_ad_clicks_recent ON ad_clicks (created_at);
  CREATE INDEX IF NOT EXISTS idx_ad_clicks_ad ON ad_clicks (ad_id);
  CREATE INDEX IF NOT EXISTS idx_ad_clicks_placement ON ad_clicks (placement, created_at);
`);

// "Highway" — a shared public pool where any registered user can post text,
// an image, and/or links (YouTube/Instagram/Facebook/etc). Posts are kept on
// their author's timeline; each member's Highway is a ranked selection of
// recent ones (see src/highway.js recommend()).
db.exec(`
  CREATE TABLE IF NOT EXISTS highway_posts (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body        TEXT NOT NULL DEFAULT '',
    image       TEXT,                     -- optional filename in uploads/
    origin_kind TEXT,                     -- 'chat' when shared from a conversation
    origin_a    INTEGER,                  -- the two chat participants to notify on like/comment
    origin_b    INTEGER,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_highway_recent ON highway_posts (created_at);
`);

// Origin link back to the conversation a post was shared from (so likes/
// comments on it can surface in that chat). Added idempotently for databases
// created before this existed.
{
  const cols = db.prepare('PRAGMA table_info(highway_posts)').all().map((c) => c.name);
  if (!cols.includes('origin_kind')) db.exec('ALTER TABLE highway_posts ADD COLUMN origin_kind TEXT');
  if (!cols.includes('origin_a')) db.exec('ALTER TABLE highway_posts ADD COLUMN origin_a INTEGER');
  if (!cols.includes('origin_b')) db.exec('ALTER TABLE highway_posts ADD COLUMN origin_b INTEGER');
}

// Highway post engagement: one "like" per user per post, plus flat comments.
// Both cascade-delete with their post (when it is removed).
db.exec(`
  CREATE TABLE IF NOT EXISTS highway_likes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL REFERENCES highway_posts(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    UNIQUE (post_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_highway_likes_post ON highway_likes (post_id);

  CREATE TABLE IF NOT EXISTS highway_comments (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id    INTEGER NOT NULL REFERENCES highway_posts(id) ON DELETE CASCADE,
    author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_highway_comments_post ON highway_comments (post_id, created_at);
`);

// Admin pinning for Highway: a pinned post is shown ahead of the rest, ordered by pin_rank (1..10). Added idempotently.
{
  const cols = db.prepare('PRAGMA table_info(highway_posts)').all().map((c) => c.name);
  if (!cols.includes('pinned')) db.exec('ALTER TABLE highway_posts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
  if (!cols.includes('pin_rank')) db.exec('ALTER TABLE highway_posts ADD COLUMN pin_rank INTEGER');
}

// Relationship kind on a friendship request (always 'friend' now).
// Added idempotently for databases created before the relationship-request feature.
{
  const cols = db.prepare('PRAGMA table_info(friendships)').all().map((c) => c.name);
  if (!cols.includes('rel_type')) {
    db.exec("ALTER TABLE friendships ADD COLUMN rel_type TEXT NOT NULL DEFAULT 'friend'");
  }
}

// Account suspension: when set and in the future, the user cannot use their
// account (mass-reported profiles, or report-spam abusers). Added idempotently.
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('suspended_until')) db.exec('ALTER TABLE users ADD COLUMN suspended_until INTEGER');
  if (!cols.includes('suspended_reason')) db.exec('ALTER TABLE users ADD COLUMN suspended_reason TEXT');
}

// Heal any user that has no profile row — e.g. accounts admin-created before a
// profile was made mandatory. Without a profile they vanish from the people
// list and leaderboard (both inner-join profiles) and render as a "user<id>"
// fallback in chats. Give them a minimal profile named after their username.
(function backfillMissingProfiles() {
  const orphans = db
    .prepare('SELECT u.id, u.username FROM users u LEFT JOIN profiles p ON p.user_id = u.id WHERE p.user_id IS NULL')
    .all();
  if (!orphans.length) return;
  const now = Date.now();
  const insert = db.prepare(
    "INSERT INTO profiles (user_id, display_name, bio, avatar, updated_at) VALUES (?, ?, '', NULL, ?)"
  );
  for (const r of orphans) insert.run(r.id, String(r.username).slice(0, 50), now);
})();

// Presence + digest bookkeeping on users, for the daily "offline activity"
// email. last_seen_at = when the user last went fully offline (messages after
// it are unseen); last_digest_at = the cut-off up to which they've been emailed.
// Existing users are backfilled to "now" so the first run never dumps a backlog.
{
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('last_seen_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_seen_at INTEGER');
  }
  if (!cols.includes('last_digest_at')) {
    db.exec('ALTER TABLE users ADD COLUMN last_digest_at INTEGER NOT NULL DEFAULT 0');
    db.prepare('UPDATE users SET last_digest_at = ?').run(Date.now());
  }
}

// group_messages gained a `kind` so non-text message types (e.g. gifts) can be
// distinguished from plain text. Added idempotently.
{
  const cols = db.prepare('PRAGMA table_info(group_messages)').all().map((c) => c.name);
  if (!cols.includes('kind')) {
    db.exec("ALTER TABLE group_messages ADD COLUMN kind TEXT NOT NULL DEFAULT 'text'");
  }
}

// Seed the single admin row (email from config). Never overwrites an existing
// password; updates the target email if it changed in config.
(function seedAdmin() {
  const row = db.prepare('SELECT id, email FROM admin_account WHERE id = 1').get();
  if (!row) {
    db.prepare('INSERT INTO admin_account (id, email, password_hash, updated_at) VALUES (1, ?, NULL, ?)')
      .run(config.adminEmail, Date.now());
  } else if (row.email !== config.adminEmail) {
    db.prepare('UPDATE admin_account SET email = ? WHERE id = 1').run(config.adminEmail);
  }
})();

// --- Migration: timed, scored quiz questions. A proctor session walks the
// quiz one question at a time: q_index is the current question, q_started_at
// when it was shown (for the per-question time limit), answers the recorded
// picks (-1 = timed out) and points the total earned so far.
(function migrateQuizProctorProgress() {
  const cols = db.prepare('PRAGMA table_info(quiz_proctor_sessions)').all().map((c) => c.name);
  if (!cols.includes('q_index')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN q_index INTEGER NOT NULL DEFAULT 0;');
  if (!cols.includes('q_started_at')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN q_started_at INTEGER;');
  if (!cols.includes('answers')) db.exec("ALTER TABLE quiz_proctor_sessions ADD COLUMN answers TEXT NOT NULL DEFAULT '[]';");
  if (!cols.includes('points')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN points INTEGER NOT NULL DEFAULT 0;');
  // Times the camera check saw a phone held up to the screen (the 3rd stops
  // the attempt and locks the quiz for 24h), and when it last counted one.
  if (!cols.includes('phone_strikes')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN phone_strikes INTEGER NOT NULL DEFAULT 0;');
  if (!cols.includes('last_phone_at')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN last_phone_at INTEGER;');
})();

// --- Migration: quiz card stats. negative_marks = points deducted for each
// question left unanswered when its time runs out (0 = no negative marking);
// duration_ms = how long an attempt took, used to break ties between equal
// top scores (faster wins). NULL for attempts recorded before this.
(function migrateQuizStats() {
  const qcols = db.prepare('PRAGMA table_info(quizzes)').all().map((c) => c.name);
  if (!qcols.includes('negative_marks')) db.exec('ALTER TABLE quizzes ADD COLUMN negative_marks INTEGER NOT NULL DEFAULT 0;');
  const acols = db.prepare('PRAGMA table_info(quiz_attempts)').all().map((c) => c.name);
  if (!acols.includes('duration_ms')) db.exec('ALTER TABLE quiz_attempts ADD COLUMN duration_ms INTEGER;');
})();
db.exec('CREATE INDEX IF NOT EXISTS idx_quiz_attempts_quiz ON quiz_attempts (quiz_id, user_id);');

// --- Migration: quiz types + compatibility-link points. quizzes.type is the
// kind of quiz (see QUIZ_TYPES in src/quizTypes.js; 'compatibility' for every
// existing quiz). quiz_matches.points_awarded = 1 once a shared link was
// completed by a signed-in responder and both sides earned their points.
// --- Notifications. Stored rows for compatibility results (both sides of a
// completed shared link); new quizzes/polls are computed from created_at.
// users.last_login_at / prev_login_at = this and the previous login, so "new
// since your last login" means created after prev_login_at. notif_read_at =
// when the member last opened the Notifications section (unread cut-off).
db.exec(`
  CREATE TABLE IF NOT EXISTS notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL,
    data       TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications (user_id, created_at);
`);
(function migrateLoginTimes() {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('last_login_at')) db.exec('ALTER TABLE users ADD COLUMN last_login_at INTEGER;');
  if (!cols.includes('prev_login_at')) db.exec('ALTER TABLE users ADD COLUMN prev_login_at INTEGER;');
  if (!cols.includes('notif_read_at')) db.exec('ALTER TABLE users ADD COLUMN notif_read_at INTEGER;');
})();

// --- Follows. One-way, no approval, free; the followee earns 1 point per
// follower (src/follows.js). `fee` and users.follow_fee are left over from
// when follows cost points and are no longer used.
db.exec(`
  CREATE TABLE IF NOT EXISTS follows (
    follower_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    followee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    fee         INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (follower_id, followee_id)
  );
  CREATE INDEX IF NOT EXISTS idx_follows_followee ON follows (followee_id);
`);
(function migrateFollowFee() {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('follow_fee')) db.exec('ALTER TABLE users ADD COLUMN follow_fee INTEGER NOT NULL DEFAULT 1;');
})();

// --- Friend request fees (src/friendFees.js). Follows no longer move points
// beyond +1 per follower; the fee rules now apply to friend requests instead.
// users.friend_fee is what a NEW request to the member costs (carried over from
// their old follow fee); friendships.fee is fixed when the request is sent.
// Friendships made before this change keep fee 0, so nobody's points shift
// retroactively for them.
(function migrateFriendFee() {
  const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!ucols.includes('friend_fee')) {
    db.exec('ALTER TABLE users ADD COLUMN friend_fee INTEGER NOT NULL DEFAULT 1;');
    db.exec('UPDATE users SET friend_fee = follow_fee;');
  }
  const fcols = db.prepare('PRAGMA table_info(friendships)').all().map((c) => c.name);
  if (!fcols.includes('fee')) db.exec('ALTER TABLE friendships ADD COLUMN fee INTEGER NOT NULL DEFAULT 0;');
})();

(function migrateQuizTypes() {
  const qcols = db.prepare('PRAGMA table_info(quizzes)').all().map((c) => c.name);
  if (!qcols.includes('type')) db.exec("ALTER TABLE quizzes ADD COLUMN type TEXT NOT NULL DEFAULT 'compatibility';");
  const mcols = db.prepare('PRAGMA table_info(quiz_matches)').all().map((c) => c.name);
  if (!mcols.includes('points_awarded')) db.exec('ALTER TABLE quiz_matches ADD COLUMN points_awarded INTEGER NOT NULL DEFAULT 0;');
})();

// --- Open compatibility links. quiz_matches.is_open = 1 for a link from an
// open_compatibility quiz: it is never "completed"; instead every registered
// member who answers it gets a row here (one per member per link) with their
// score against the sharer. points_awarded = 1 when the pair earned points
// (once per quiz for each pair of members). See src/routes/match.js.
(function migrateOpenMatches() {
  const mcols = db.prepare('PRAGMA table_info(quiz_matches)').all().map((c) => c.name);
  if (!mcols.includes('is_open')) db.exec('ALTER TABLE quiz_matches ADD COLUMN is_open INTEGER NOT NULL DEFAULT 0;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS open_match_responses (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id       INTEGER NOT NULL REFERENCES quiz_matches(id) ON DELETE CASCADE,
      quiz_id        INTEGER NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      a_user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
      user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      answers        TEXT NOT NULL,            -- JSON: [optionIndex, ...]
      score          INTEGER NOT NULL,
      total          INTEGER NOT NULL,
      points_awarded INTEGER NOT NULL DEFAULT 0,
      created_at     INTEGER NOT NULL,
      UNIQUE (match_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_open_resp_user ON open_match_responses (user_id);
    CREATE INDEX IF NOT EXISTS idx_open_resp_sharer ON open_match_responses (a_user_id);
  `);
})();

// --- Migration: referrals. users.referral_code is each member's fixed code;
// users.referred_by links a member to whoever referred them. A pending signup
// keeps the code it was started with until the email is verified.
(function migrateReferrals() {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('referral_code')) db.exec('ALTER TABLE users ADD COLUMN referral_code TEXT;');
  if (!cols.includes('referred_by')) db.exec('ALTER TABLE users ADD COLUMN referred_by INTEGER;');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_referral_code ON users (referral_code);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users (referred_by);');
  const ocols = db.prepare('PRAGMA table_info(email_otps)').all().map((c) => c.name);
  if (!ocols.includes('referral_code')) db.exec('ALTER TABLE email_otps ADD COLUMN referral_code TEXT;');
})();

// --- Migration: remove the adults-only features and their data, now that the
// site is open to all ages.
//   - the old intimate profile fields (weight, smoking, drinking, sexuality,
//     persona, "likes in bed", bed role, partner link) are dropped outright;
//   - the sexual gallery reactions are deleted;
//   - disappearing messages and the 12-hour chat auto-delete are gone, so their
//     tables are dropped and no message carries an expiry any more.
(function migrateRemoveAdultFeatures() {
  const cols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  for (const col of ['weight', 'smokes', 'drinks', 'sexuality', 'persona', 'likes_in_bed', 'bed_role', 'partner_user_id']) {
    if (cols.includes(col)) db.exec(`ALTER TABLE profiles DROP COLUMN ${col};`);
  }
  const removed = ['🤤', '🍆', '💦'];
  const marks = removed.map(() => '?').join(',');
  db.prepare(`DELETE FROM gallery_reactions WHERE emoji IN (${marks})`).run(...removed);
  db.prepare(`DELETE FROM gallery_comment_reactions WHERE emoji IN (${marks})`).run(...removed);
  db.exec('DROP TABLE IF EXISTS chat_settings; DROP TABLE IF EXISTS chat_close_state;');
  db.exec('UPDATE messages SET expires_at = NULL WHERE expires_at IS NOT NULL;');
})();

// --- Migration: chat activities are limited to the predefined verbs ("flirting
// with" and free-text statuses were removed), and every connection is a plain
// friendship (older girlfriend / crush / … kinds become 'friend').
(function migrateSafeActivities() {
  const { listActivities } = require('./activities');
  const allowed = listActivities();
  db.prepare(`DELETE FROM chat_activities WHERE activity NOT IN (${allowed.map(() => '?').join(',')})`).run(...allowed);
  db.exec("UPDATE friendships SET rel_type = 'friend' WHERE rel_type IS NOT NULL AND rel_type <> 'friend';");
})();

// --- Migration: academic profile + ratings.
//   - relationship status is replaced by education, so its column is dropped;
//   - the Slow / Fast rating categories are replaced by Knowledgeable / Helpful:
//     their scores are dropped, each rating's overall `stars` is recomputed from
//     what's left, and ratings with no score left are removed;
//   - the 😍 chat reaction is replaced by 💡, so stored 😍 reactions are deleted.
(function migrateAcademic() {
  const pcols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  if (pcols.includes('relationship_status')) db.exec('ALTER TABLE profiles DROP COLUMN relationship_status;');

  const rcols = db.prepare('PRAGMA table_info(ratings)').all().map((c) => c.name);
  if (rcols.includes('slow') && rcols.includes('fast')) {
    // Only rows that carried a Slow / Fast score change; older star-only
    // ratings are left as they are.
    db.exec(`
      DELETE FROM ratings
       WHERE (slow IS NOT NULL OR fast IS NOT NULL)
         AND knowledgeable IS NULL AND helpful IS NULL AND creative IS NULL AND thoughtful IS NULL;
      UPDATE ratings SET stars = CAST(ROUND(
        (COALESCE(knowledgeable, 0) + COALESCE(helpful, 0) + COALESCE(creative, 0) + COALESCE(thoughtful, 0)) * 1.0 /
        ((knowledgeable IS NOT NULL) + (helpful IS NOT NULL) + (creative IS NOT NULL) + (thoughtful IS NOT NULL))
      ) AS INTEGER)
       WHERE (slow IS NOT NULL OR fast IS NOT NULL);
      ALTER TABLE ratings DROP COLUMN slow;
      ALTER TABLE ratings DROP COLUMN fast;
    `);
  }

  db.prepare('DELETE FROM message_reactions WHERE emoji = ?').run('😍');
})();

// --- Migration: quiz categories. Each quiz belongs to one of the categories
// in src/quizCategories.js (set by the admin); each has its own leaderboard.
// Older quizzes stay NULL until the admin classifies them.
(function migrateQuizCategory() {
  const cols = db.prepare('PRAGMA table_info(quizzes)').all().map((c) => c.name);
  if (!cols.includes('category')) db.exec('ALTER TABLE quizzes ADD COLUMN category TEXT;');
})();

// --- Recent Activity items the admin removed. The feed is built from live
// data (friendships, chats, quiz attempts, …), so most items are hidden rather
// than deleted: an item is hidden while its timestamp is <= hidden_up_to, so a
// conversation or status that continues later shows up again.
db.exec(`
  CREATE TABLE IF NOT EXISTS hidden_activities (
    event_id     TEXT PRIMARY KEY,
    hidden_up_to INTEGER NOT NULL,
    created_at   INTEGER NOT NULL
  );
`);

// --- Migration: academic background moves to signup. users carries the
// minimum education, stream and working status (required for new signups);
// email_otps holds them until the code is verified. The old optional
// profiles.education is carried over where it maps onto the new levels, then
// dropped.
(function migrateSignupEducation() {
  const add = (table, names) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    for (const n of names) if (!cols.includes(n)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${n} TEXT;`);
  };
  add('users', ['education', 'education_stream', 'work_status']);
  add('email_otps', ['education', 'education_stream', 'work_status']);

  const pcols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  if (pcols.includes('education')) {
    const map = {
      'School student': 'School',
      'College / university student': 'School',
      Graduate: 'Graduate',
      Postgraduate: 'Masters',
      'Researcher / PhD': 'PhD',
    };
    const set = db.prepare('UPDATE users SET education = ? WHERE id = ? AND education IS NULL');
    for (const r of db.prepare('SELECT user_id, education FROM profiles WHERE education IS NOT NULL').all()) {
      if (map[r.education]) set.run(map[r.education], r.user_id);
    }
    db.exec('ALTER TABLE profiles DROP COLUMN education;');
  }
})();

// --- Migration: the "romantic" background-music track is now "piano".
db.exec("UPDATE gallery_photos SET music = 'piano' WHERE music = 'romantic';");

// --- Migration: education streams are all "Field (specialisation)" now.
db.exec("UPDATE users SET education_stream = education_stream || ' (General)' WHERE education_stream IN ('Arts', 'Commerce');");

// --- Migration: group chats gain replies (group_messages.reply_to = the quoted
// group message) and quizzes (chat_quizzes.group_id; dm_a/dm_b are 0 for a
// group session, whose participants are the group's joined members).
(function migrateGroupChatExtras() {
  const gm = db.prepare('PRAGMA table_info(group_messages)').all().map((c) => c.name);
  if (!gm.includes('reply_to')) db.exec('ALTER TABLE group_messages ADD COLUMN reply_to INTEGER;');
  const cq = db.prepare('PRAGMA table_info(chat_quizzes)').all().map((c) => c.name);
  if (!cq.includes('group_id')) db.exec('ALTER TABLE chat_quizzes ADD COLUMN group_id INTEGER;');
})();

// --- Highway posts can carry several photos and/or videos. One row per file,
// in display order. (highway_posts.image still names the first photo, for the
// chat-share link, the public page and the admin list; posts from before this
// table existed only have that column.)
db.exec(`
  CREATE TABLE IF NOT EXISTS highway_media (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id   INTEGER NOT NULL REFERENCES highway_posts(id) ON DELETE CASCADE,
    filename  TEXT NOT NULL,               -- in uploads/
    kind      TEXT NOT NULL,               -- 'image' | 'video'
    position  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_highway_media_post ON highway_media (post_id, position);
`);

// --- Profiles can carry a cover (background) picture behind the name.
(function migrateProfileCover() {
  const cols = db.prepare('PRAGMA table_info(profiles)').all().map((c) => c.name);
  if (!cols.includes('cover')) db.exec('ALTER TABLE profiles ADD COLUMN cover TEXT;');
})();

// --- Highway: replies to comments (parent_id = the top-level comment) and
// post reports (one per member per post; see src/routes/highway.js).
(function migrateHighwayReplies() {
  const cols = db.prepare('PRAGMA table_info(highway_comments)').all().map((c) => c.name);
  if (!cols.includes('parent_id')) {
    db.exec('ALTER TABLE highway_comments ADD COLUMN parent_id INTEGER REFERENCES highway_comments(id) ON DELETE CASCADE;');
  }
})();
db.exec(`
  CREATE TABLE IF NOT EXISTS highway_reports (
    post_id     INTEGER NOT NULL REFERENCES highway_posts(id) ON DELETE CASCADE,
    reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason      TEXT NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (post_id, reporter_id)
  );
`);

// --- Deleting messages. "Unsend" (sender, for everyone) blanks the message and
// stamps deleted_at — everyone then sees "This message was deleted". "Delete for
// me" hides one message for one member; "Delete chat" hides a whole
// conversation for one member up to the moment they cleared it.
(function migrateMessageDeletion() {
  const m = db.prepare('PRAGMA table_info(messages)').all().map((c) => c.name);
  if (!m.includes('deleted_at')) db.exec('ALTER TABLE messages ADD COLUMN deleted_at INTEGER;');
  const g = db.prepare('PRAGMA table_info(group_messages)').all().map((c) => c.name);
  if (!g.includes('deleted_at')) db.exec('ALTER TABLE group_messages ADD COLUMN deleted_at INTEGER;');
})();
db.exec(`
  CREATE TABLE IF NOT EXISTS message_hides (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, message_id)
  );
  CREATE TABLE IF NOT EXISTS group_message_hides (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id INTEGER NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, message_id)
  );
  CREATE TABLE IF NOT EXISTS chat_clears (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    peer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cleared_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, peer_id)
  );
  CREATE TABLE IF NOT EXISTS group_clears (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
    cleared_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, group_id)
  );
`);

// When each member last looked at a group chat (unread counts in the Chats
// list). NULL = never opened: counts from when they joined.
(function migrateGroupReadAt() {
  const cols = db.prepare('PRAGMA table_info(chat_group_members)').all().map((c) => c.name);
  if (!cols.includes('read_at')) db.exec('ALTER TABLE chat_group_members ADD COLUMN read_at INTEGER;');
})();

// Profile-picture changes, for Recent Activity (followers and friends only).
// `filename` is a copy of the picture, so it outlives later changes.
db.exec(`
  CREATE TABLE IF NOT EXISTS avatar_changes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename   TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_avatar_changes_user ON avatar_changes (user_id, created_at);
`);

// Account self-service (src/routes/account.js). token_version is part of every
// login token: bumping it signs the member out everywhere (password change or
// reset). accepted_at dates a friendship for the parent's weekly summary.
(function migrateAccountSecurity() {
  const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!ucols.includes('token_version')) db.exec('ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;');
  const fcols = db.prepare('PRAGMA table_info(friendships)').all().map((c) => c.name);
  if (!fcols.includes('accepted_at')) db.exec('ALTER TABLE friendships ADD COLUMN accepted_at INTEGER;');
})();

db.exec(`
  -- "Forgot password": a 6-digit code emailed to the member. One per member.
  CREATE TABLE IF NOT EXISTS password_resets (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code_hash  TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  -- A pending change of email address, confirmed by a code sent to the new one.
  CREATE TABLE IF NOT EXISTS email_changes (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    new_email  TEXT NOT NULL,
    code_hash  TEXT NOT NULL,
    attempts   INTEGER NOT NULL DEFAULT 0,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  );

  -- Parent / guardian linked to a member under 18 (src/guardian.js). 'pending'
  -- until the parent confirms from the emailed link. The parent manages it all
  -- from a private page whose token is in every email (manage_token).
  CREATE TABLE IF NOT EXISTS guardians (
    user_id            INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email              TEXT NOT NULL,
    status             TEXT NOT NULL DEFAULT 'pending',  -- 'pending' | 'active'
    approve_friends    INTEGER NOT NULL DEFAULT 1,
    weekly_summary     INTEGER NOT NULL DEFAULT 1,
    confirm_token_hash TEXT,
    manage_token       TEXT NOT NULL,
    removal_requested_at INTEGER,
    created_at         INTEGER NOT NULL,
    confirmed_at       INTEGER,
    last_summary_at    INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_guardians_manage ON guardians (manage_token);
  CREATE INDEX IF NOT EXISTS idx_guardians_confirm ON guardians (confirm_token_hash);

  -- Friendships waiting on a parent: friendships.status is 'guardian' while any
  -- row here remains; one row per child whose parent still has to approve.
  CREATE TABLE IF NOT EXISTS friend_approvals (
    friendship_id INTEGER NOT NULL REFERENCES friendships(id) ON DELETE CASCADE,
    child_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at    INTEGER NOT NULL,
    PRIMARY KEY (friendship_id, child_id)
  );
  CREATE INDEX IF NOT EXISTS idx_friend_approvals_child ON friend_approvals (child_id);
`);

// --- Standard-quiz challenges (src/quizChallenge.js). A standard quiz's share
// link is a challenge (quiz_matches.challenge = 1) that exactly one other
// member accepts by taking the quiz in full screen; the proctor session is
// tied to the link by match_id. a_points / b_points are the points each side
// scored; the winner takes the loser's points, recorded as a pair of rows in
// quiz_challenge_points (+ for the winner, − for the loser). b_forfeit = 1 when
// the challenger was stopped for leaving full screen.
(() => {
  const mcols = db.prepare('PRAGMA table_info(quiz_matches)').all().map((c) => c.name);
  if (!mcols.includes('challenge')) db.exec('ALTER TABLE quiz_matches ADD COLUMN challenge INTEGER NOT NULL DEFAULT 0;');
  if (!mcols.includes('a_points')) db.exec('ALTER TABLE quiz_matches ADD COLUMN a_points INTEGER;');
  if (!mcols.includes('b_points')) db.exec('ALTER TABLE quiz_matches ADD COLUMN b_points INTEGER;');
  if (!mcols.includes('b_forfeit')) db.exec('ALTER TABLE quiz_matches ADD COLUMN b_forfeit INTEGER NOT NULL DEFAULT 0;');
  const scols = db.prepare('PRAGMA table_info(quiz_proctor_sessions)').all().map((c) => c.name);
  if (!scols.includes('match_id')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN match_id INTEGER;');
  // Each attempt shows the questions, and each question's options, in its own
  // random order: q_order = [question index, ...] in the order shown,
  // opt_order = per question (by original index) its option indexes in the
  // order shown. Answers are still recorded by original indexes.
  if (!scols.includes('q_order')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN q_order TEXT;');
  if (!scols.includes('opt_order')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN opt_order TEXT;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS quiz_challenge_points (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      quiz_id    INTEGER REFERENCES quizzes(id) ON DELETE SET NULL,
      match_id   INTEGER REFERENCES quiz_matches(id) ON DELETE SET NULL,
      points     INTEGER NOT NULL,          -- + won, − lost
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_quiz_challenge_points_user ON quiz_challenge_points (user_id);
  `);
})();

// --- Migration: multi-account checks (src/devices.js). user_devices records
// every browser (device cookie) a member signs in from; two members seen on
// the same device are linked_accounts (one row each way), and points they
// give each other don't count. users.email_canon is the email with Gmail dots
// and "+tags" removed, so aliases of one inbox can't open several accounts;
// signup_ip / signup_device cap how many accounts one network or device opens.
(function migrateMultiAccount() {
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('email_canon')) db.exec('ALTER TABLE users ADD COLUMN email_canon TEXT;');
  if (!cols.includes('signup_ip')) db.exec('ALTER TABLE users ADD COLUMN signup_ip TEXT;');
  if (!cols.includes('signup_device')) db.exec('ALTER TABLE users ADD COLUMN signup_device TEXT;');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_users_email_canon ON users (email_canon);
    CREATE INDEX IF NOT EXISTS idx_users_signup_ip ON users (signup_ip, created_at);
    CREATE INDEX IF NOT EXISTS idx_users_signup_device ON users (signup_device, created_at);
    CREATE TABLE IF NOT EXISTS user_devices (
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device_id  TEXT NOT NULL,
      ip         TEXT,
      first_seen INTEGER NOT NULL,
      last_seen  INTEGER NOT NULL,
      PRIMARY KEY (user_id, device_id)
    );
    CREATE INDEX IF NOT EXISTS idx_user_devices_device ON user_devices (device_id);
    CREATE TABLE IF NOT EXISTS linked_accounts (
      a_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      b_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (a_id, b_id)
    );
  `);
  const { canonicalEmail } = require('./emailCanon');
  const rows = db.prepare('SELECT id, email FROM users WHERE email_canon IS NULL').all();
  const set = db.prepare('UPDATE users SET email_canon = ? WHERE id = ?');
  for (const r of rows) set.run(canonicalEmail(r.email), r.id);
})();

// --- Migration: likes kept from pruned Highway posts (src/highway.js). The
// Highway used to keep only the newest posts; when an old one was pruned its
// likes moved here so the author kept the like points they earned
// (src/points.js). Posts are no longer pruned, but these rows still count.
db.exec(`
  CREATE TABLE IF NOT EXISTS highway_like_archive (
    author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    liker_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_highway_like_archive_author ON highway_like_archive (author_id);
`);

// --- Migration: question pools (standard quizzes). quizzes.pool holds extra
// questions [{prompt, options, answer}]; once it has enough of them, each
// attempt swaps some of the quiz's questions for random pool ones (see
// src/quizPool.js). quiz_proctor_sessions.served is that attempt's own
// question list (NULL = the quiz's questions as they are). On a challenge the
// two sides may get different questions, so quiz_matches keeps each side's
// right-answer count (a_correct, b_correct, graded_count) and the sharer's
// question ids (a_qids) instead of comparing answers by position.
(function migrateQuizPool() {
  const qcols = db.prepare('PRAGMA table_info(quizzes)').all().map((c) => c.name);
  if (!qcols.includes('pool')) db.exec("ALTER TABLE quizzes ADD COLUMN pool TEXT NOT NULL DEFAULT '[]';");
  const scols = db.prepare('PRAGMA table_info(quiz_proctor_sessions)').all().map((c) => c.name);
  if (!scols.includes('served')) db.exec('ALTER TABLE quiz_proctor_sessions ADD COLUMN served TEXT;');
  const mcols = db.prepare('PRAGMA table_info(quiz_matches)').all().map((c) => c.name);
  if (!mcols.includes('a_qids')) db.exec('ALTER TABLE quiz_matches ADD COLUMN a_qids TEXT;');
  if (!mcols.includes('a_correct')) db.exec('ALTER TABLE quiz_matches ADD COLUMN a_correct INTEGER;');
  if (!mcols.includes('b_correct')) db.exec('ALTER TABLE quiz_matches ADD COLUMN b_correct INTEGER;');
  if (!mcols.includes('graded_count')) db.exec('ALTER TABLE quiz_matches ADD COLUMN graded_count INTEGER;');
})();

// --- Migration: organization leaderboards (src/orgs.js). The admin adds a
// college, university or company (organizations); each gets a subdomain
// (slug.getxmatch.com) and a member code. A member who enters that code on
// their profile is linked to it (users.org_id — private: shown only to the
// member and to that organization's dashboard). The organization's staff
// sign up on the subdomain with the signup key the admin gives them
// (org_clients) and see a leaderboard of just their linked members.
// org_member_blocks lists members the organization removed from its board, so
// the code no longer links them.
(function migrateOrganizations() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS organizations (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      name            TEXT NOT NULL,
      kind            TEXT NOT NULL DEFAULT 'college',   -- college | university | company
      slug            TEXT NOT NULL UNIQUE,              -- subdomain
      member_code     TEXT NOT NULL UNIQUE,              -- what members type on their profile
      signup_key      TEXT NOT NULL,                     -- what the client's staff need to sign up
      allowed_domains TEXT NOT NULL DEFAULT '',          -- optional: staff emails must end with one
      contact_email   TEXT NOT NULL DEFAULT '',
      max_clients     INTEGER NOT NULL DEFAULT 5,        -- staff accounts allowed
      signup_open     INTEGER NOT NULL DEFAULT 1,
      active          INTEGER NOT NULL DEFAULT 1,
      notes           TEXT NOT NULL DEFAULT '',
      created_at      INTEGER NOT NULL,
      updated_at      INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS org_clients (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      org_id         INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      name           TEXT NOT NULL,
      email          TEXT NOT NULL,
      password_hash  TEXT NOT NULL,
      role           TEXT NOT NULL DEFAULT 'viewer',     -- owner | viewer
      disabled       INTEGER NOT NULL DEFAULT 0,
      token_version  INTEGER NOT NULL DEFAULT 0,
      created_at     INTEGER NOT NULL,
      last_login_at  INTEGER,
      UNIQUE (org_id, email)
    );
    CREATE TABLE IF NOT EXISTS org_member_blocks (
      org_id     INTEGER NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (org_id, user_id)
    );
  `);
  const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  if (!cols.includes('org_id')) db.exec('ALTER TABLE users ADD COLUMN org_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL;');
  if (!cols.includes('org_joined_at')) db.exec('ALTER TABLE users ADD COLUMN org_joined_at INTEGER;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_org ON users (org_id);');
  // Staff accounts register as an institution's representative, not as members.
  const ccols = db.prepare('PRAGMA table_info(org_clients)').all().map((c) => c.name);
  if (!ccols.includes('designation')) db.exec("ALTER TABLE org_clients ADD COLUMN designation TEXT NOT NULL DEFAULT '';");
  if (!ccols.includes('department')) db.exec("ALTER TABLE org_clients ADD COLUMN department TEXT NOT NULL DEFAULT '';");
  if (!ccols.includes('phone')) db.exec("ALTER TABLE org_clients ADD COLUMN phone TEXT NOT NULL DEFAULT '';");
})();

// --- Events (src/contests.js): one-off prize quizzes whose questions are drawn
// from a pool, with their own leaderboard. One entry per member; `served` is
// the questions that member drew. Separate from admin_events, which are the
// announcements on Recent Activity.
db.exec(`
  CREATE TABLE IF NOT EXISTS contests (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    title          TEXT NOT NULL,
    description    TEXT NOT NULL DEFAULT '',
    rules          TEXT NOT NULL DEFAULT '',
    pool           TEXT NOT NULL DEFAULT '[]',      -- [{prompt, options, answer}]
    question_count INTEGER NOT NULL,                -- drawn from the pool per entry
    points_each    INTEGER NOT NULL,
    seconds_each   INTEGER NOT NULL,
    negative_marks INTEGER NOT NULL DEFAULT 0,      -- per unanswered question
    starts_at      INTEGER NOT NULL,
    ends_at        INTEGER NOT NULL,
    prize_headline TEXT NOT NULL DEFAULT '',
    prizes         TEXT NOT NULL DEFAULT '[]',      -- by rank: prizes[0] = 1st
    sponsor_name   TEXT NOT NULL DEFAULT '',
    sponsor_about  TEXT NOT NULL DEFAULT '',
    sponsor_url    TEXT NOT NULL DEFAULT '',
    sponsor_logo   TEXT,
    status         TEXT NOT NULL DEFAULT 'draft',   -- draft | published
    published_at   INTEGER,                         -- members were told
    announced_at   INTEGER,                         -- results are final
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS contest_entries (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    contest_id     INTEGER NOT NULL REFERENCES contests(id) ON DELETE CASCADE,
    user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token          TEXT NOT NULL UNIQUE,
    status         TEXT NOT NULL DEFAULT 'active',  -- active | completed | stopped
    stop_reason    TEXT NOT NULL DEFAULT '',
    disqualified   INTEGER NOT NULL DEFAULT 0,
    served         TEXT NOT NULL,
    answers        TEXT NOT NULL DEFAULT '[]',
    q_index        INTEGER NOT NULL DEFAULT 0,
    q_started_at   INTEGER NOT NULL,
    points         INTEGER NOT NULL DEFAULT 0,
    correct        INTEGER NOT NULL DEFAULT 0,
    strikes        INTEGER NOT NULL DEFAULT 0,
    last_strike_at INTEGER,
    phone_strikes  INTEGER NOT NULL DEFAULT 0,
    last_phone_at  INTEGER,
    created_at     INTEGER NOT NULL,
    finished_at    INTEGER,
    UNIQUE (contest_id, user_id)
  );
`);

module.exports = db;
