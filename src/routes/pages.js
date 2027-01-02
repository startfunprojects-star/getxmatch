'use strict';

// Public, server-rendered, crawlable pages for content the admin publishes:
// quizzes, polls and blog posts. No authentication — these exist so search
// engines and social unfurlers can read real content + metadata. Interaction
// (playing a quiz, voting) still happens in the logged-in SPA, linked via CTAs.
//
// Also serves /sitemap.xml and /robots.txt.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const db = require('../db');
const config = require('../config');
const seo = require('../seo');
const settings = require('../settings');
const ads = require('../ads');
const hw = require('../highway');
const blogs = require('../blogs');
const { pollTally } = require('../pollTally');
const ogImage = require('../ogImage');
const { quizStats, timeLabel, fmtDuration } = require('../quizStats');
const { typeLabel, isOpen, hasBadge, isGraded } = require('../quizTypes');
const { categoryLabel } = require('../quizCategories');
const contests = require('../contests');
const { buildProfile } = require('../profileData');
const { renderProfileQr } = require('../qrCard');
const { optionalAuth } = require('../auth');

const router = express.Router();

// Wrap a page's body with header + footer ad slots and supply the left/right
// sidebar rails, for a given placement group ('content' for quizzes/polls/blogs,
// 'highway' for the Highway pool).
function withAds(bodyHtml, prefix) {
  prefix = prefix || 'content';
  return {
    bodyHtml: ads.slotHtml(`${prefix}_header`) + bodyHtml + ads.slotHtml(`${prefix}_footer`),
    railLeft: ads.slotHtml(`${prefix}_sidebar_left`),
    railRight: ads.slotHtml(`${prefix}_sidebar_right`),
  };
}

// Join a list of item-HTML strings, dropping an inline ad after every 4 items.
function joinWithInlineAds(items, prefix) {
  prefix = prefix || 'content';
  const out = [];
  items.forEach((html, i) => {
    out.push(html);
    if ((i + 1) % 4 === 0 && i < items.length - 1) out.push(ads.slotHtml(`${prefix}_inline`, Math.floor(i / 4)));
  });
  return out.join('');
}

// Join Highway post cards, inserting an inline ad between them at random, and
// mandatorily after every 15 posts. Avoids two ads back-to-back.
function joinHighwayPosts(cards) {
  const out = [];
  let adIdx = 0, lastWasAd = false;
  cards.forEach((html, i) => {
    out.push(html);
    const isLast = i === cards.length - 1;
    const mandatory = (i + 1) % 15 === 0;
    const random = !lastWasAd && Math.random() < 0.15;
    if (!isLast && (mandatory || random)) {
      const ad = ads.slotHtml('highway_inline', adIdx++);
      if (ad) { out.push(ad); lastWasAd = true; } else lastWasAd = false;
    } else { lastWasAd = false; }
  });
  return out.join('');
}

// Whether the visitor has a session cookie: picks the header's account buttons.
const signedIn = (res) => !!(res.req.cookies && res.req.cookies[config.cookieName]);

// Send a content page with ad slots injected (header/footer/rails).
function sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml, status, adPrefix }) {
  const a = withAds(bodyHtml, adPrefix);
  const html = renderDocument({ seoDescriptor, jsonLd, bodyHtml: a.bodyHtml, railLeft: a.railLeft, railRight: a.railRight, signedIn: signedIn(res) });
  if (status) res.status(status);
  res.send(html);
}

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const v = JSON.parse(raw);
    return v == null ? fallback : v;
  } catch (_e) {
    return fallback;
  }
}

const { esc, escAttr, itemPath, slugify, summarize, resolveSeo, headTags, jsonLdTag, breadcrumbLd, breadcrumbHtml, organizationLd, websiteLd, renderUserText, renderDocument, absUrl, SITE_NAME, SITE_TAGLINE, SITE_OG_IMAGE, DEFAULT_HOME_TITLE, siteConfig } = seo;

// The static SEO tags baked into public/index.html — the ones the admin's
// site-wide settings replace on the landing page. Stripped before the injected,
// admin-controlled set is added, so nothing is duplicated.
function stripStaticSeoTags(html) {
  return html
    .replace(/\s*<title>[\s\S]*?<\/title>/i, '')
    .replace(/\s*<meta\s+name="description"[^>]*>/i, '')
    .replace(/\s*<meta\s+name="keywords"[^>]*>/i, '')
    .replace(/\s*<meta\s+name="theme-color"[^>]*>/i, '')
    .replace(/\s*<meta\s+property="og:[^"]*"[^>]*>/gi, '')
    .replace(/\s*<meta\s+name="twitter:[^"]*"[^>]*>/gi, '');
}

// The raw SPA shell is read once; the SEO injection is rebuilt per request so
// the admin's changes take effect immediately (no restart, no cache to bust).
let rawIndexCache = null;
function rawIndexHtml() {
  if (rawIndexCache == null) {
    rawIndexCache = fs.readFileSync(path.join(config.root, 'public', 'index.html'), 'utf8');
  }
  return rawIndexCache;
}

// Landing page: serve the SPA shell with the site-wide, admin-controlled on-page
// SEO injected — the crawlable <title>/description, canonical, and the Open
// Graph + Twitter/X card tags that Google, Facebook, Instagram, Reddit, WhatsApp
// and Twitter read when a getxmatch.com link is shared — plus WebSite +
// Organization structured data. Admin settings fall back to the brand defaults.
function homeHtml() {
  const s = settings.getSiteSeo();
  const homeTitle = (s.metaTitle || '').trim() || DEFAULT_HOME_TITLE;
  const d = resolveSeo(s, { canonicalPath: '/', title: homeTitle, description: SITE_TAGLINE, type: 'website' });
  // The root page uses its title verbatim — no " · getxmatch" suffix.
  d.title = homeTitle;
  d.ogTitle = (s.ogTitle || '').trim() || homeTitle;
  // Match content-page + admin-preview fallback order: Twitter → OG → home title.
  d.twitterTitle = (s.twitterTitle || '').trim() || d.ogTitle;

  const cfg = siteConfig();
  const inject = [
    headTags(d),
    `<meta name="theme-color" content="${escAttr(cfg.themeColor)}" />`,
    jsonLdTag([organizationLd(), websiteLd()]),
  ].join('\n  ');

  const html = stripStaticSeoTags(rawIndexHtml());
  return html.replace('</head>', `  ${inject}\n</head>`);
}

router.get('/', (req, res) => res.type('html').send(homeHtml()));

function isoDate(ms) {
  return new Date(ms || Date.now()).toISOString();
}

// A proper 404 page (noindex) for a missing content item — avoids the soft-404
// that falling through to the SPA would produce for crawlers.
function notFound(res, kind) {
  const seoDescriptor = resolveSeo({ noindex: true }, {
    canonicalPath: res.req.path,
    title: 'Not found',
    description: 'The page you are looking for could not be found.',
  });
  const bodyHtml = `
<h1>Page not found</h1>
<p class="lede">Sorry, that ${esc(kind || 'page')} doesn’t exist or may have been removed.</p>
<p>Try the <a href="/highway">Highway</a>, <a href="/quizzes">quizzes</a>, <a href="/polls">polls</a> or <a href="/blog">blog</a>.</p>
<a class="cta" href="/">Go to getxmatch →</a>`;
  res.status(404).send(renderDocument({ seoDescriptor, jsonLd: null, bodyHtml, signedIn: signedIn(res) }));
}
function humanDate(ms) {
  return new Date(ms || Date.now()).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

// Resolve /:base/:id/:slug? to the canonical path; if the request path differs
// from canonical (missing/stale slug), returns { redirect } for a 301.
function canonicalCheck(base, req, id, slugSource) {
  const canonical = itemPath(base, id, slugSource);
  if (req.path !== canonical) {
    // Keep the query (e.g. a poll share link's ?r=) across the redirect.
    const q = req.originalUrl.indexOf('?');
    return { redirect: canonical + (q >= 0 ? req.originalUrl.slice(q) : '') };
  }
  return { canonical };
}

// Interactive attempt UI shared by the public poll + quiz pages. The behaviour
// lives in /js/attempt.js (an external file, because the pages' CSP forbids
// inline scripts); the styles are inline (inline styles are allowed).
const ATTEMPT_SCRIPT = '<script src="/js/attempt.js" defer></script>';
const ATTEMPT_STYLE = `<style>
.gx-type.gx-cat { color: #a16207; border-color: color-mix(in srgb, #a16207 45%, transparent); margin-right: 6px; }
.gx-type { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent); border-radius: 999px; padding: 2px 9px; margin: 0 0 8px; }
.gx-attempt { margin: 18px 0 8px; }
.gx-opts { display: flex; flex-direction: column; gap: 10px; }
.gx-opt { position: relative; overflow: hidden; display: block; width: 100%; text-align: left;
  border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; cursor: pointer;
  background: var(--bg2); color: var(--text); font: inherit; transition: border-color .15s ease, transform .05s ease; }
.gx-opt:hover:not(:disabled) { border-color: var(--accent); }
.gx-opt:active:not(:disabled) { transform: scale(.995); }
.gx-opt.mine { border-color: var(--accent); }
.gx-opt:disabled { cursor: default; opacity: .9; }
.gx-opt-bar { position: absolute; inset: 0 auto 0 0; width: 0; display: flex; background: color-mix(in srgb, var(--accent) 12%, transparent); transition: width .3s ease; }
.gx-seg { height: 100%; min-width: 0; }
.gx-seg-all { flex-grow: 1; background: color-mix(in srgb, var(--accent) 26%, transparent); }
.gx-legend[hidden] { display: none; }
.gx-seg-male { background: color-mix(in srgb, var(--vote-male) 42%, transparent); }
.gx-seg-female { background: color-mix(in srgb, var(--vote-female) 42%, transparent); }
.gx-seg-other { background: color-mix(in srgb, var(--vote-other) 42%, transparent); }
.gx-legend { display: flex; gap: 14px; flex-wrap: wrap; margin: 12px 0 0; color: var(--muted); font-size: 13px; }
.gx-legend-item { display: inline-flex; align-items: center; gap: 6px; }
.gx-dot { width: 11px; height: 11px; border-radius: 50%; display: inline-block; }
.gx-dot.gx-seg-male { background: var(--vote-male); }
.gx-dot.gx-seg-female { background: var(--vote-female); }
.gx-dot.gx-seg-other { background: var(--vote-other); }
.gx-opt-main { position: relative; z-index: 1; display: flex; justify-content: space-between; gap: 12px; align-items: center; }
.gx-opt-label { font-weight: 600; overflow-wrap: anywhere; }
.gx-opt-meta { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
.gx-opt.mine .gx-opt-label::after { content: ' ✓'; color: var(--accent); }
.gx-hint { color: var(--muted); font-size: 14px; margin: 12px 0 0; }
.gx-note { margin: 16px 0 0; padding: 14px 16px; border-radius: 12px; border: 1px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text); }
.gx-note .cta { margin: 10px 0 0; }
.gx-q { border: 1px solid var(--border); border-radius: 12px; padding: 14px 18px; margin: 0 0 14px; background: var(--bg2); }
.gx-q legend { font-weight: 700; padding: 0 6px; }
.gx-qopt { display: flex; align-items: center; gap: 10px; padding: 9px 8px; border-radius: 8px; cursor: pointer; color: var(--text); }
.gx-qopt:hover { background: color-mix(in srgb, var(--accent) 8%, transparent); }
.gx-qopt input { accent-color: var(--accent); width: auto; }
.gx-submit { margin-top: 6px; }
.gx-result { margin-top: 16px; }
.gx-share { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.gx-share input { flex: 1; min-width: 220px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--bg2); color: var(--text); }
.gx-attempt:fullscreen { background: var(--bg); color: var(--text); overflow-y: auto; padding: 28px max(16px, calc(50vw - 380px)); }
.gx-attempt::backdrop { background: var(--bg); }
.gx-proctor-intro { border: 1px solid var(--border); border-radius: 12px; padding: 16px 20px; background: var(--bg2); margin: 0 0 14px; }
.gx-proctor-intro h2 { margin: 0 0 8px; font-size: 1.15rem; }
.gx-proctor-intro ul { margin: 0 0 14px; padding-left: 20px; color: var(--muted); }
.gx-proctor-intro li { margin: 4px 0; }
.gx-proctor-intro strong { color: var(--text); }
.gx-proctor-intro .cta { margin: 4px 0 8px; }
.gx-join { margin: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px; color: var(--muted); }
.gx-rules { margin-top: 6px; border-top: 1px solid var(--border); }
.gx-rules summary { cursor: pointer; font-weight: 700; padding: 12px 0; }
.gx-proctor-bar { display: flex; justify-content: space-between; gap: 12px; font-size: .85rem; color: var(--muted); border-bottom: 1px solid var(--border); padding: 0 0 10px; margin: 0 0 16px; }
.gx-proctor-bar[hidden], .gx-proctor-warn[hidden] { display: none; }
.gx-proctor-strikes.warned { color: var(--accent); font-weight: 700; }
.gx-proctor-warn { position: fixed; inset: 0; z-index: 50; display: flex; align-items: center; justify-content: center; padding: 16px; background: color-mix(in srgb, var(--bg) 92%, transparent); }
.gx-proctor-box { max-width: 460px; width: 100%; border: 1px solid var(--accent); border-radius: 14px; padding: 22px 24px; background: var(--bg2); text-align: center; }
.gx-proctor-box h2 { margin: 0 0 8px; color: var(--accent); font-size: 1.2rem; }
.gx-proctor-box p { margin: 0 0 16px; }
.gx-proctor-sum { margin: 0 0 8px; font-weight: 700; }
.gx-qmeta { margin: 0 0 6px; font-size: .85rem; color: var(--muted); }
.gx-step[hidden] { display: none; }
.gx-step { margin: 0 0 14px; }
.gx-step-row { display: flex; justify-content: space-between; gap: 12px; font-size: .9rem; color: var(--muted); margin: 0 0 6px; }
.gx-timer { font-weight: 800; color: var(--text); font-variant-numeric: tabular-nums; }
.gx-timer.low { color: var(--accent); }
.gx-timebar { height: 6px; border-radius: 999px; background: var(--bg3); overflow: hidden; }
.gx-timebar span { display: block; height: 100%; width: 100%; background: var(--grad); transition: width .25s linear; }
.gx-timebar.untimed { display: none; }
.gx-cam-row { display: flex; align-items: center; gap: 10px; }
.gx-cam { width: 72px; height: 54px; object-fit: cover; border-radius: 8px; border: 1px solid var(--border); background: #000; transform: scaleX(-1); flex: none; }
.gx-cam[hidden] { display: none; }
.gx-proctor-intro .gx-cam:not([hidden]) { display: block; } /* not before the camera is on */
.gx-proctor-intro .gx-cam { width: 120px; height: 90px; margin: 0 0 12px; }
.gx-attempt.gx-cam-blocked #gxQuizForm, .gx-attempt.gx-cam-blocked .gx-step { filter: blur(22px); pointer-events: none; user-select: none; -webkit-user-select: none; }
.gx-cam-block { position: fixed; inset: 0; z-index: 45; display: flex; align-items: center; justify-content: center; padding: 16px; background: color-mix(in srgb, var(--bg) 35%, transparent); }
.gx-cam-block[hidden] { display: none; }
.gx-cam-retry[hidden] { display: none; }
.gx-share { margin: 26px 0 8px; padding: 16px 18px; border: 1px solid var(--border); border-radius: 14px; background: var(--bg2); }
.gx-share h2 { margin: 0; font-size: 18px; }
.gx-share-hint { margin: 2px 0 12px; color: var(--muted); font-size: 14px; }
.gx-share-row { display: flex; flex-wrap: wrap; gap: 8px; }
.gx-share-btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 14px; border-radius: 999px; border: 1px solid var(--border); background: var(--bg3); color: var(--text); font: inherit; font-size: 14px; font-weight: 600; text-decoration: none; cursor: pointer; }
.gx-share-btn:hover { border-color: var(--accent); text-decoration: none; }
.gx-share-btn[hidden] { display: none; }
.gx-share-btn.s-wa { background: #25d366; border-color: #25d366; color: #05240f; }
.gx-share-btn.s-fb { background: #1877f2; border-color: #1877f2; color: #fff; }
.gx-share-btn.s-x { background: #000; border-color: #000; color: #fff; }
.gx-share-btn.s-tg { background: #29a9eb; border-color: #29a9eb; color: #04283a; }
.gx-share-btn.s-li { background: #0a66c2; border-color: #0a66c2; color: #fff; }
.gx-share-btn.s-rd { background: #ff4500; border-color: #ff4500; color: #fff; }
.gx-share-btn.s-pi { background: #e60023; border-color: #e60023; color: #fff; }
</style>`;

/* ===========================================================================
   Dynamic social "feature" images (Open Graph). /og/poll/:id.png and
   /og/quiz/:id.png render the poll question / quiz title onto a branded card so
   a shared link unfurls with the heading as its preview image.
=========================================================================== */

// The poll image shows the live results, so it is versioned by a hash of the
// question, options and tallies: the page links /og/poll/:id.png?v=<hash>, and a
// new vote yields a new URL that WhatsApp / Facebook / Telegram etc. fetch
// afresh instead of reusing a stale cached preview.
function pollOgState(row) {
  const options = parseJson(row.options, []);
  const tally = pollTally(row.id, options);
  const version = crypto
    .createHash('sha1')
    .update(JSON.stringify([row.question, options, row.closed, tally.counts, tally.genders]))
    .digest('hex')
    .slice(0, 12);
  return { options, tally, version };
}

router.get('/og/poll/:id.png', (req, res, next) => {
  const row = db.prepare('SELECT id, question, options, closed FROM polls WHERE id = ?').get(req.params.id);
  if (!row) return next();
  const { options, tally, version } = pollOgState(row);
  const png = ogImage.renderPollCard(
    { question: row.question, options, counts: tally.counts, genders: tally.genders, total: tally.total, closed: !!row.closed },
    `poll:${row.id}:${version}`
  );
  res.set('Content-Type', 'image/png');
  // A versioned URL never changes content; the bare URL tracks live votes.
  res.set('Cache-Control', req.query.v === version ? 'public, max-age=604800, immutable' : 'public, max-age=300');
  res.send(png);
});

router.get('/og/quiz/:id.png', (req, res, next) => {
  const row = db.prepare('SELECT id, title, questions, updated_at, created_at FROM quizzes WHERE id = ?').get(req.params.id);
  if (!row) return next();
  // Live: the corner shows how many have played, so the card is re-rendered
  // (and re-keyed) as players come in.
  const nQ = parseJson(row.questions, []).length;
  const players = db.prepare('SELECT COUNT(DISTINCT user_id) AS n FROM quiz_attempts WHERE quiz_id = ?').get(row.id).n;
  const status = `${nQ} question${nQ === 1 ? '' : 's'} - ${players ? `${players} player${players === 1 ? '' : 's'}` : 'be the first'}`;
  const key = `quiz:${row.id}:${row.updated_at || row.created_at || ''}:${players}`;
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(ogImage.renderCard('Quiz', row.title, key, status));
});

/* ===========================================================================
   Quizzes
=========================================================================== */

// The stats block on a quiz card: questions, total time, negative marking,
// how many people attempted it and the top scorers (points, then time).
function quizStatsHtml(st) {
  const top = st.topScorers.length
    ? `<ol class="gx-top">${st.topScorers.map((t, i) => `
        <li><span class="gx-medal">${['🥇', '🥈', '🥉'][i] || `#${i + 1}`}</span>
          <span class="gx-top-name">${esc(t.displayName)}</span>
          <span class="gx-top-pts">${t.points} pts${t.durationMs != null ? ` · ${fmtDuration(Math.max(1, Math.round(t.durationMs / 1000)))}` : ''}</span></li>`).join('')}</ol>`
    : '<p class="gx-top-empty">No attempts yet — be the first!</p>';
  return `
        <ul class="gx-stats">
          <li><span>Questions</span><strong>${st.questionCount}</strong></li>
          <li><span>Total time</span><strong>${esc(timeLabel(st))}</strong></li>
          <li><span>Negative marking</span><strong>${st.negativeMarks ? `Yes · −${st.negativeMarks} per unanswered` : 'No'}</strong></li>
          <li><span>Attempted by</span><strong>${st.attemptedBy} ${st.attemptedBy === 1 ? 'person' : 'people'}</strong></li>
        </ul>
        <p class="gx-top-h">Top scorers</p>
        ${top}`;
}

const QUIZ_CARD_STYLE = `<style>
.gx-type.gx-cat { color: #a16207; border-color: color-mix(in srgb, #a16207 45%, transparent); margin-right: 6px; }
.gx-type { display: inline-block; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent); border-radius: 999px; padding: 2px 9px; margin: 0 0 8px; }
.gx-stats { list-style: none; margin: 10px 0 0; padding: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.gx-stats li { background: var(--bg3); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.gx-stats span { color: var(--muted); font-size: 12px; }
.gx-stats strong { color: var(--text); font-size: 14px; overflow-wrap: anywhere; }
.gx-top-h { margin: 12px 0 4px; font-size: 12px; font-weight: 700; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.gx-top { list-style: none; margin: 0; padding: 0; }
.gx-top li { display: flex; align-items: center; gap: 8px; padding: 3px 0; color: var(--text); font-size: 14px; }
.gx-top-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gx-top-pts { color: var(--muted); font-size: 12px; white-space: nowrap; }
.gx-top-empty { margin: 0; color: var(--muted); font-size: 13px; }
</style>`;

// GET /api/showcase — public: the newest quizzes and open polls, shown beside
// the sign-in form (public/js/app.js) so visitors see what the site offers.
router.get('/api/showcase', (req, res) => {
  const quizzes = db.prepare('SELECT id, title, questions, negative_marks, type, seo FROM quizzes ORDER BY created_at DESC LIMIT 3').all().map((r) => {
    const st = quizStats(r);
    return {
      title: r.title, path: itemPath('quizzes', r.id, parseJson(r.seo, {}).slug || r.title),
      meta: `${st.questionCount} question${st.questionCount === 1 ? '' : 's'} · ${timeLabel(st)}`,
    };
  });
  const polls = db.prepare('SELECT id, question, seo, (SELECT COUNT(*) FROM poll_votes v WHERE v.poll_id = polls.id) AS votes FROM polls WHERE closed = 0 ORDER BY created_at DESC LIMIT 3').all().map((r) => ({
    title: r.question, path: itemPath('polls', r.id, parseJson(r.seo, {}).slug || r.question), meta: r.votes ? votesLabel(r.votes) : 'Be the first to vote',
  }));
  res.json({ quizzes, polls });
});

router.get('/quizzes', (req, res) => {
  const rows = db.prepare('SELECT id, title, description, questions, negative_marks, type, category, seo, updated_at FROM quizzes ORDER BY created_at DESC').all();
  const items = rows.map((r) => {
    const s = parseJson(r.seo, {});
    return { id: r.id, title: r.title, description: r.description, type: hasBadge(r.type) ? typeLabel(r.type) : '', category: categoryLabel(r.category), stats: quizStats(r), path: itemPath('quizzes', r.id, s.slug || r.title) };
  });

  const cards = items.length
    ? joinWithInlineAds(items.map((it) => `
      <a class="card" href="${escAttr(it.path)}">
        ${it.category ? `<span class="gx-type gx-cat">${esc(it.category)}</span>` : ''}${it.type ? `<span class="gx-type">${esc(it.type)}</span>` : ''}
        <h3>${esc(it.title)}</h3>
        ${it.description ? `<p class="excerpt">${esc(summarize(it.description, 160))}</p>` : ''}
        ${quizStatsHtml(it.stats)}
      </a>`))
    : '<p class="empty">No quizzes published yet. Check back soon!</p>';

  const seoDescriptor = resolveSeo({}, {
    canonicalPath: '/quizzes',
    title: 'Quizzes',
    description: 'Timed quizzes on getxmatch — answer questions to earn points, and take compatibility quizzes to find out how much you have in common with someone.',
  });
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Quizzes', path: '/quizzes' }]),
    {
      '@context': 'https://schema.org', '@type': 'CollectionPage',
      name: 'Quizzes', url: absUrl('/quizzes'),
      hasPart: items.map((it) => ({ '@type': 'Quiz', name: it.title, url: absUrl(it.path) })),
    },
  ];
  const bodyHtml = `
${QUIZ_CARD_STYLE}
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Quizzes', path: '/quizzes' }])}
<h1>Quizzes</h1>
<p class="lede">Answer timed questions and earn points for the leaderboard. Quizzes marked <strong>Compatibility Quiz</strong> also give you a link to share, so you can compare answers and see how much you have in common. An <strong>Open Compatibility Quiz</strong> link can be answered by any member, and you see your match with each of them.</p>
${cards}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

// Everything after the intro of an attempt: the bar, timer, warnings, question
// form and result. Shared by quizzes and events (`noun`). The questions aren't
// in the page: during an attempt the server sends each one as it starts
// (public/js/attempt.js fills the fieldset), so they can't be read from the
// page source and looked up before their timers run.
const attemptStage = (noun, hint) => `  <div class="gx-proctor-bar" hidden><span class="gx-cam-row"><video class="gx-cam gx-cam-live" muted playsinline autoplay></video><span>Full-screen ${noun} · camera on</span></span><span class="gx-proctor-strikes"></span></div>
  <div class="gx-step" hidden>
    <div class="gx-step-row"><span class="gx-progress"></span><span class="gx-earned"></span><span class="gx-timer" aria-live="polite"></span></div>
    <div class="gx-timebar"><span></span></div>
  </div>
  <div class="gx-proctor-warn" role="alertdialog" aria-modal="true" aria-labelledby="gxWarnTitle" hidden>
    <div class="gx-proctor-box">
      <h2 id="gxWarnTitle"></h2>
      <p class="gx-proctor-msg"></p>
      <button type="button" class="cta gx-return" hidden>Return to full screen</button>
    </div>
  </div>
  <div class="gx-cam-block" role="alertdialog" aria-modal="true" aria-labelledby="gxCamTitle" hidden>
    <div class="gx-proctor-box">
      <h2 id="gxCamTitle">Questions hidden</h2>
      <p class="gx-cam-msg"></p>
      <button type="button" class="cta gx-cam-retry" hidden>Turn camera back on</button>
    </div>
  </div>
  <form id="gxQuizForm" hidden>
    <fieldset class="gx-q">
      <legend><span class="gx-qn"></span> <span class="gx-qprompt"></span></legend>
      <p class="gx-qmeta"></p>
      <div class="gx-qopts"></div>
    </fieldset>
    <button type="submit" class="cta gx-submit">Next</button>
  </form>
  <p class="gx-hint">${hint}</p>
  <div class="gx-result" hidden></div>
  <div class="gx-note" hidden></div>`;

router.get('/quizzes/:id/:slug?', optionalAuth, (req, res, next) => {
  const row = db.prepare('SELECT id, title, description, questions, negative_marks, type, category, seo, created_at, updated_at FROM quizzes WHERE id = ?').get(req.params.id);
  if (!row) return notFound(res, req.path.split('/')[1].replace(/s$/,''));
  const compat = hasBadge(row.type); // compatibility or open compatibility
  const open = isOpen(row.type);
  const graded = isGraded(row.type); // standard: right answers, head-to-head link
  const s = parseJson(row.seo, {});
  const chk = canonicalCheck('quizzes', req, row.id, s.slug || row.title);
  if (chk.redirect) return res.redirect(301, chk.redirect);

  const loggedIn = !!req.user;
  // Signing in from here comes back to this quiz, with its challenge if any.
  const challenge = /^[\w.-]+$/.test(String(req.query.challenge || '')) ? `?challenge=${req.query.challenge}` : '';
  const backHere = encodeURIComponent(chk.canonical + challenge);
  const questions = parseJson(row.questions, []);
  // Per-question points, as set by the admin (0 = none).
  const qPoints = (q) => (Number.isInteger(q.points) && q.points > 0 ? q.points : 0);
  const totalPoints = questions.reduce((a, q) => a + qPoints(q), 0);
  const negMarks = row.negative_marks || 0;
  const seoDescriptor = resolveSeo(s, {
    canonicalPath: chk.canonical,
    title: row.title,
    description: row.description || `Take the "${row.title}" ${compat ? 'compatibility ' : ''}quiz on ${SITE_NAME}.`,
    image: `/og/quiz/${row.id}.png`,
    type: 'article',
  });
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Quizzes', path: '/quizzes' }, { name: row.title, path: chk.canonical }]),
    {
      '@context': 'https://schema.org', '@type': 'Quiz',
      name: row.title, description: row.description || undefined, url: absUrl(chk.canonical),
      numberOfQuestions: questions.length,
      // A standard quiz's questions (they have right answers) stay private.
      hasPart: graded ? undefined : questions.map((q) => ({
        '@type': 'Question',
        name: q.prompt,
        suggestedAnswer: (Array.isArray(q.options) ? q.options : []).map((o) => ({ '@type': 'Answer', text: o })),
      })),
    },
  ];
  const hasQuestions = questions.length > 0;
  const hint = !hasQuestions ? ''
    : (loggedIn
        ? (open ? 'Answer every question, then submit to get a link any member can answer — see your compatibility with each of them.'
          : compat ? 'Answer every question, then submit to get a private link to compare with someone.'
          : 'Answer every question correctly and in time to earn its points, then share a link to challenge someone — the winner takes the loser’s points.')
        : '');
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Quizzes', path: '/quizzes' }, { name: row.title, path: chk.canonical }])}
${row.category ? `<span class="gx-type gx-cat">${esc(categoryLabel(row.category))}</span> ` : ''}${compat ? `<span class="gx-type">${esc(typeLabel(row.type))}</span>` : ''}
<h1>${esc(row.title)}</h1>
${row.description ? `<p class="lede">${esc(row.description)}</p>` : ''}
${ATTEMPT_STYLE}
${hasQuestions ? `
<div id="gxAttempt" class="gx-attempt" data-kind="quiz" data-id="${row.id}" data-logged="${loggedIn ? 1 : 0}">
  <div class="gx-proctor-intro">
    <h2>Before you start</h2>
    <ul class="gx-facts">
      <li><strong>${questions.length} question${questions.length === 1 ? '' : 's'} · ${esc(timeLabel(quizStats(row)))}</strong>${totalPoints ? ` Up to ${totalPoints} points.` : ''}</li>
      <li><strong>Camera on.</strong> It checks for phones and other people; nothing is recorded or uploaded. Seeing a phone three times stops the quiz, with the same penalty as leaving twice.</li>
      <li><strong>Full screen.</strong> Leaving once gives a warning. Leaving twice stops the quiz, costs 10 points and locks it for 24 hours.</li>
      <li><strong>One free attempt.</strong> Each retake costs ${graded ? 30 : 10} points.</li>
    </ul>
    <video class="gx-cam gx-cam-intro" muted playsinline autoplay hidden></video>
    ${loggedIn ? '' : `<p class="gx-join"><a class="cta" href="${escAttr('/?signup=1&next=' + backHere)}">Join free to play</a> <span>Already a member? <a href="${escAttr('/?next=' + backHere)}">Log in</a></span></p>`}
    <button type="button" class="cta gx-start"${loggedIn ? '' : ' style="display:none"'}>Start quiz in full screen</button>
    <details class="gx-rules">
      <summary>Full rules</summary>
    <ul>
      <li>The quiz opens in full screen and must stay there until you submit.</li>
      <li>Questions come one at a time. Each shows its points and time limit — ${graded ? 'answer correctly' : 'answer'} before the timer runs out to earn its points${graded ? ' (a wrong answer earns none)' : ''}. When time is up, the question is skipped${negMarks ? ` and <strong>${negMarks} point${negMarks === 1 ? ' is' : 's are'} deducted (negative marking)</strong>` : ' and earns nothing (no negative marking)'}.</li>
      <li>Pressing Esc, switching tabs or apps, minimising the window, connecting another display or using remote-control/automation tools counts as leaving the quiz.</li>
      <li><strong>The quiz needs your camera.</strong> It watches for a phone held up to photograph the screen, for you leaving, and for anyone else looking — and blurs the questions until that stops (the timer keeps running). <strong>If a phone is seen in front of the screen 3 times, the quiz stops, 10 points are deducted from your score and you can’t attempt it again for 24 hours.</strong> The check runs only on your device: no picture or video is recorded or uploaded.</li>
      <li>The first time, you get a warning and return to full screen.</li>
      <li><strong>The second time, the quiz stops, you can't attempt it again for 24 hours and 10 points are deducted from your score.</strong></li>
      <li><strong>You can retake a quiz, but every reattempt costs ${graded ? 30 : 10} points as soon as you start it</strong> (only your latest attempt counts — it replaces your earlier score, even if it's lower).${graded ? ' A reattempt can’t be used to challenge anyone.' : ''}</li>
      ${open ? `<li>This is an open compatibility quiz: when you finish, you get a link to share that stays active for 24 hours. Any registered member can answer it — you see your compatibility with each of them, and each of them sees only their own result with you. You earn 3 points for every member who answers, and they earn 1.</li>` : ''}
      ${graded ? `<li>When you finish, you get a challenge link that stays active for 24 hours. Only your first attempt gives a challenge link. One member who hasn't taken this quiz can accept it and plays it in full screen with the same timers. <strong>Whoever scores more points wins the other's points for this quiz</strong>; a tie moves no points.</li>` : ''}
      ${compat && !open ? `<li>This is a compatibility quiz: when you finish, you get a link to share that stays active for 24 hours. When a signed-in member answers it, you both see your compatibility results — you earn 10 points and they earn 5.</li>` : ''}
    </ul>    </details>
  </div>
${attemptStage('quiz', hint)}
</div>` : '<p class="empty">This quiz has no questions yet.</p>'}
${ads.slotHtml('content_inline')}
${hasQuestions ? '<script src="/js/camguard.js" defer></script>' : ''}
${ATTEMPT_SCRIPT}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

/* ===========================================================================
   Events (src/contests.js): prize quizzes with their own leaderboards
=========================================================================== */

const PHASE_LABEL = { live: 'Live now', upcoming: 'Coming up', ended: 'Ended' };

// Times are sent as UTC text and shown in the visitor's own time zone by
// /js/event.js.
function timeTag(ms) {
  const utc = new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  return `<time datetime="${isoDate(ms)}" data-ts="${ms}">${esc(utc)} UTC</time>`;
}

const EVENT_STYLE = `<style>
.ev-phase { display: inline-block; font-size: 12px; font-weight: 700; border-radius: 999px; padding: 3px 11px; margin: 0 0 10px; background: var(--bg3); color: var(--muted); }
.ev-phase.live { background: #15803d; color: #fff; }
.ev-prize { margin: 6px 0 0; font-weight: 700; color: var(--text); }
.ev-by { margin: 4px 0 0; color: var(--muted); font-size: 14px; }
.ev-facts { list-style: none; margin: 16px 0; padding: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
.ev-facts li { background: var(--bg2); border: 1px solid var(--border); border-radius: 12px; padding: 10px 14px; display: flex; flex-direction: column; gap: 2px; }
.ev-facts span { color: var(--muted); font-size: 13px; }
.ev-prizes { list-style: none; margin: 0 0 20px; padding: 0; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
.ev-prizes li { display: flex; gap: 14px; padding: 11px 16px; background: var(--bg2); }
.ev-prizes li + li { border-top: 1px solid var(--border); }
.ev-prizes b { min-width: 42px; }
.ev-sponsor { display: flex; gap: 16px; align-items: flex-start; border: 1px solid var(--border); border-radius: 12px; padding: 16px; background: var(--bg2); }
.ev-sponsor img { width: 84px; height: 84px; object-fit: contain; border-radius: 10px; background: #fff; flex: none; }
.ev-sponsor h3, .ev-sponsor p { margin: 0 0 6px; }
.ev-pre { white-space: pre-line; overflow-wrap: anywhere; }
.ev-board { width: 100%; border-collapse: collapse; }
.ev-board th { text-align: left; font-size: 13px; color: var(--muted); font-weight: 600; }
.ev-board th, .ev-board td { padding: 9px 10px; border-bottom: 1px solid var(--border); overflow-wrap: anywhere; }
.ev-board .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ev-board tr.me td { background: color-mix(in srgb, var(--accent) 12%, transparent); font-weight: 700; }
.ev-scroll { overflow-x: auto; }
</style>`;

const placeName = (i) => `${i + 1}${['st', 'nd', 'rd'][i] || 'th'}`;

router.get('/og/event/:id.png', (req, res, next) => {
  const c = contests.getPublished(req.params.id);
  if (!c) return next();
  const status = c.prize_headline || 'Prizes to win';
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'public, max-age=300');
  res.send(ogImage.renderCard('Event', c.title, `event:${c.id}:${c.updated_at}`, status));
});

router.get('/events', (req, res) => {
  const items = contests.listPublished().map((c) => ({ ...contests.publicInfo(c), path: itemPath('events', c.id, c.title) }));
  const cards = items.length
    ? joinWithInlineAds(items.map((it) => `
      <a class="card" href="${escAttr(it.path)}">
        <span class="ev-phase ${it.phase}">${PHASE_LABEL[it.phase]}</span>
        <h3>${esc(it.title)}</h3>
        ${it.description ? `<p class="excerpt">${esc(summarize(it.description, 160))}</p>` : ''}
        <p class="ev-prize">🎁 ${esc(it.prizeHeadline || it.prizes[0] || '')}</p>
        ${it.sponsor ? `<p class="ev-by">Sponsored by ${esc(it.sponsor.name)}</p>` : ''}
        <p class="ev-by">${it.phase === 'upcoming' ? `Starts ${timeTag(it.startsAt)}` : `${it.phase === 'live' ? 'Ends' : 'Ended'} ${timeTag(it.endsAt)}`} · ${it.entries} ${it.entries === 1 ? 'entry' : 'entries'}</p>
      </a>`))
    : '<p class="empty">No events yet. Check back soon!</p>';
  const crumbs = [{ name: 'Home', path: '/' }, { name: 'Events', path: '/events' }];
  const seoDescriptor = resolveSeo({}, {
    canonicalPath: '/events',
    title: 'Events',
    description: `Prize quizzes on ${SITE_NAME} — answer timed questions, climb the event's own leaderboard and win.`,
  });
  sendWithAds(res, {
    seoDescriptor,
    jsonLd: [breadcrumbLd(crumbs)],
    bodyHtml: `
${EVENT_STYLE}
${breadcrumbHtml(crumbs)}
<h1>Events</h1>
<p class="lede">Timed quizzes with prizes. Everyone gets one entry, and each event has its own leaderboard.</p>
${cards}
<script src="/js/event.js" defer></script>`,
  });
});

router.get('/events/:id/:slug?', optionalAuth, (req, res) => {
  const c = contests.getPublished(req.params.id);
  if (!c) return notFound(res, 'event');
  const chk = canonicalCheck('events', req, c.id, c.title);
  if (chk.redirect) return res.redirect(302, chk.redirect);

  const ev = contests.publicInfo(c);
  const loggedIn = !!req.user;
  const entry = loggedIn ? contests.entryOf(c.id, req.user.id) : null;
  const backHere = encodeURIComponent(chk.canonical);
  const crumbs = [{ name: 'Home', path: '/' }, { name: 'Events', path: '/events' }, { name: ev.title, path: chk.canonical }];
  const seoDescriptor = resolveSeo({}, {
    canonicalPath: chk.canonical,
    title: ev.title,
    description: ev.description || `Take part in ${ev.title} on ${SITE_NAME}.`,
    image: `/og/event/${ev.id}.png`,
    type: 'article',
  });
  const jsonLd = [breadcrumbLd(crumbs), {
    '@context': 'https://schema.org', '@type': 'Event',
    name: ev.title, description: ev.description || undefined, url: absUrl(chk.canonical),
    startDate: isoDate(ev.startsAt), endDate: isoDate(ev.endsAt),
    eventAttendanceMode: 'https://schema.org/OnlineEventAttendanceMode',
    location: { '@type': 'VirtualLocation', url: absUrl(chk.canonical) },
    sponsor: ev.sponsor ? { '@type': 'Organization', name: ev.sponsor.name, url: ev.sponsor.url || undefined } : undefined,
  }];

  const box = (html) => `<div class="gx-note" style="margin:0 0 20px">${html}</div>`;
  const neg = ev.negativeMarks;
  const attempt = `
<div id="gxAttempt" class="gx-attempt" data-kind="quiz" data-event="1" data-id="${ev.id}" data-logged="${loggedIn ? 1 : 0}">
  <div class="gx-proctor-intro">
    <h2>Before you start</h2>
    <ul class="gx-facts">
      <li><strong>One entry only.</strong> You can’t retake it, so start when you have ${esc(fmtDuration(ev.questionCount * ev.secondsEach))} free.</li>
      <li><strong>Random questions.</strong> You get ${ev.questionCount} from a larger pool, one at a time, ${esc(fmtDuration(ev.secondsEach))} each. ${neg ? `A question you leave unanswered costs ${neg} point${neg === 1 ? '' : 's'}.` : 'Wrong and unanswered questions earn nothing.'}</li>
      <li><strong>Camera on.</strong> It checks for phones and other people on your device; nothing is recorded or uploaded. Seeing a phone ${contests.MAX_PHONE} times ends your entry.</li>
      <li><strong>Full screen.</strong> Leaving once gives a warning. Leaving twice ends your entry, and it won’t be ranked.</li>
      <li><strong>Ties</strong> go to whoever took less time. Anything still open when the event ends is scored as it stands.</li>
    </ul>
    <video class="gx-cam gx-cam-intro" muted playsinline autoplay hidden></video>
    ${loggedIn ? '' : `<p class="gx-join"><a class="cta" href="${escAttr('/?signup=1&next=' + backHere)}">Join free to enter</a> <span>Already a member? <a href="${escAttr('/?next=' + backHere)}">Log in</a></span></p>`}
    <button type="button" class="cta gx-start"${loggedIn ? '' : ' style="display:none"'}>${entry ? 'Continue your entry' : 'Enter in full screen'}</button>
  </div>
${attemptStage('event', '')}
</div>`;
  let action;
  if (entry && entry.status === 'completed') action = box(`<strong>You scored ${entry.points} of ${ev.maxPoints} points.</strong> Your place is on the leaderboard below.`);
  else if (entry && entry.status === 'stopped') action = box(`<strong>Your entry was stopped.</strong> ${esc(entry.stop_reason)}, so it isn’t ranked.`);
  else if (ev.phase === 'live') action = attempt;
  else if (ev.phase === 'upcoming') action = box(`<strong>Starts ${timeTag(ev.startsAt)}.</strong> ${loggedIn ? 'Come back then to enter.' : `<a href="${escAttr('/?signup=1&next=' + backHere)}">Join free</a> so you’re ready to enter.`}`);
  else action = box('<strong>This event has ended.</strong>');

  const sp = ev.sponsor;
  const bodyHtml = `
${EVENT_STYLE}
${ATTEMPT_STYLE}
${breadcrumbHtml(crumbs)}
<span class="ev-phase ${ev.phase}">${PHASE_LABEL[ev.phase]}</span>
<h1>${esc(ev.title)}</h1>
${ev.description ? `<p class="lede ev-pre">${esc(ev.description)}</p>` : ''}
<ul class="ev-facts">
  <li><span>${ev.phase === 'upcoming' ? 'Starts' : 'Started'}</span><strong>${timeTag(ev.startsAt)}</strong></li>
  <li><span>${ev.phase === 'ended' ? 'Ended' : 'Ends'}</span><strong>${timeTag(ev.endsAt)}</strong></li>
  <li><span>Questions</span><strong>${ev.questionCount}</strong></li>
  <li><span>Top score possible</span><strong>${ev.maxPoints} points</strong></li>
</ul>
${action}
<h2>Prizes</h2>
${ev.prizeHeadline ? `<p class="ev-prize">${esc(ev.prizeHeadline)}</p>` : ''}
<ul class="ev-prizes">${ev.prizes.map((p, i) => `<li><b>${placeName(i)}</b><span>${esc(p)}</span></li>`).join('')}</ul>
${sp ? `<h2>Sponsor</h2>
<div class="ev-sponsor">
  ${sp.logo ? `<img src="${escAttr(sp.logo)}" alt="${escAttr(sp.name)} logo" />` : ''}
  <div><h3>${esc(sp.name)}</h3>
  ${sp.about ? `<p class="ev-pre">${esc(sp.about)}</p>` : ''}
  ${sp.url ? `<p><a href="${escAttr(sp.url)}" target="_blank" rel="sponsored nofollow noopener">Visit website</a></p>` : ''}</div>
</div>` : ''}
${ev.rules ? `<h2>Rules</h2><p class="ev-pre">${esc(ev.rules)}</p>` : ''}
<h2 id="leaderboard">Leaderboard</h2>
<div id="evBoard" data-id="${ev.id}" data-phase="${ev.phase}" data-starts="${ev.startsAt}"><p class="gx-hint">Loading…</p></div>
${ads.slotHtml('content_inline')}
${action === attempt ? `<script src="/js/camguard.js" defer></script>\n${ATTEMPT_SCRIPT}` : ''}
<script src="/js/event.js" defer></script>`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

/* ===========================================================================
   Polls
=========================================================================== */

// "Yes 62% · No 38% — 21 votes": the current results as one line of text, for
// share previews on platforms that show the description.
function pollResultsText(options, counts, total) {
  if (!total) return 'No votes yet — be the first';
  const parts = options.map((o, i) => `${summarize(o, 40)} ${Math.round(((counts[i] || 0) / total) * 100)}%`);
  return `${parts.join(' · ')} — ${total} vote${total === 1 ? '' : 's'}`;
}

// Share buttons for every major platform (plain links, so they work without
// JavaScript; /js/attempt.js adds Copy and the phone's own share sheet, which
// covers Instagram, Snapchat and other apps without a web share link).
function shareLinks(url, text, imageAbs) {
  const u = encodeURIComponent(url);
  const t = encodeURIComponent(text);
  const both = encodeURIComponent(`${text} ${url}`);
  return [
    ['WhatsApp', 'wa', `https://wa.me/?text=${both}`],
    ['Facebook', 'fb', `https://www.facebook.com/sharer/sharer.php?u=${u}`],
    ['X', 'x', `https://twitter.com/intent/tweet?url=${u}&text=${t}`],
    ['Telegram', 'tg', `https://t.me/share/url?url=${u}&text=${t}`],
    ['LinkedIn', 'li', `https://www.linkedin.com/sharing/share-offsite/?url=${u}`],
    ['Reddit', 'rd', `https://www.reddit.com/submit?url=${u}&title=${t}`],
    ['Threads', 'th', `https://www.threads.net/intent/post?text=${both}`],
    ['Bluesky', 'bs', `https://bsky.app/intent/compose?text=${both}`],
    ['Pinterest', 'pi', `https://pinterest.com/pin/create/button/?url=${u}&media=${encodeURIComponent(imageAbs)}&description=${t}`],
    ['Tumblr', 'tu', `https://www.tumblr.com/widgets/share/tool?canonicalUrl=${u}&caption=${t}`],
    ['Email', 'em', `mailto:?subject=${encodeURIComponent(text.slice(0, 120))}&body=${both}`],
    ['SMS', 'sm', `sms:?&body=${both}`],
  ];
}

function shareBarHtml(url, text, imageAbs, imagePath) {
  return `<section class="gx-share" data-url="${escAttr(url)}" data-text="${escAttr(text)}">
  <h2>Share this poll</h2>
  <p class="gx-share-hint">The preview shows the current results.</p>
  <div class="gx-share-row">
    <button type="button" class="gx-share-btn gx-share-native" hidden>📤 Share…</button>
    <button type="button" class="gx-share-btn gx-share-copy">🔗 Copy link</button>
    ${shareLinks(url, text, imageAbs).map(([name, cls, href]) => `<a class="gx-share-btn s-${cls}" href="${escAttr(href)}" target="_blank" rel="noopener noreferrer">${name}</a>`).join('\n    ')}
    <a class="gx-share-btn" href="${escAttr(imagePath)}" download="poll-results.png">⬇️ Results image (Instagram, Stories)</a>
  </div>
</section>`;
}

// Coloured, hover-labelled segments for one option's result bar. Each gender
// gets a slice sized by its share of that option's votes; the title attribute
// reveals the exact Male / Female / other breakdown on hover.
function voteBarSegs(g) {
  if (!g) return '<span class="gx-seg gx-seg-all"></span>'; // too few votes to split
  return [
    ['male', g.male, 'Male'],
    ['female', g.female, 'Female'],
    ['other', g.other, 'Other / unspecified'],
  ]
    .filter(([, n]) => n > 0)
    .map(
      ([cls, n, label]) =>
        `<span class="gx-seg gx-seg-${cls}" style="flex-grow:${n}" title="${label}: ${n} vote${n === 1 ? '' : 's'}"></span>`
    )
    .join('');
}

// Small legend explaining the vote colours.
const voteLegend = (genders) => `<p class="gx-legend"${genders.some(Boolean) ? '' : ' hidden'}><span class="gx-legend-item"><span class="gx-dot gx-seg-male"></span>Male</span><span class="gx-legend-item"><span class="gx-dot gx-seg-female"></span>Female</span><span class="gx-legend-item"><span class="gx-dot gx-seg-other"></span>Other</span></p>`;

const votesLabel = (n) => `${n} vote${n === 1 ? '' : 's'}`;

router.get('/polls', (req, res) => {
  const rows = db.prepare('SELECT id, question, closed, seo, (SELECT COUNT(*) FROM poll_votes v WHERE v.poll_id = polls.id) AS votes FROM polls ORDER BY created_at DESC').all();
  const items = rows.map((r) => {
    const s = parseJson(r.seo, {});
    return { id: r.id, question: r.question, closed: !!r.closed, votes: r.votes, path: itemPath('polls', r.id, s.slug || r.question) };
  });
  const cards = items.length
    ? joinWithInlineAds(items.map((it) => `
      <a class="card" href="${escAttr(it.path)}">
        <h3>${esc(it.question)}</h3>
        <p class="meta">${it.closed ? `Closed · ${votesLabel(it.votes)}` : `${it.votes ? votesLabel(it.votes) : 'Be the first to vote'} · <strong class="gx-cue">Vote →</strong>`}</p>
      </a>`))
    : '<p class="empty">No polls published yet. Check back soon!</p>';

  const seoDescriptor = resolveSeo({}, {
    canonicalPath: '/polls',
    title: 'Community Polls',
    description: 'Vote in getxmatch community polls and see what everyone thinks.',
  });
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Polls', path: '/polls' }]),
    {
      '@context': 'https://schema.org', '@type': 'CollectionPage',
      name: 'Community Polls', url: absUrl('/polls'),
      hasPart: items.map((it) => ({ '@type': 'WebPage', name: it.question, url: absUrl(it.path) })),
    },
  ];
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Polls', path: '/polls' }])}
<h1>Community Polls</h1>
<p class="lede">See what the getxmatch community thinks — then cast your own vote.</p>
${cards}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

router.get('/polls/:id/:slug?', optionalAuth, (req, res, next) => {
  const row = db.prepare('SELECT id, question, options, closed, seo, created_at FROM polls WHERE id = ?').get(req.params.id);
  if (!row) return notFound(res, req.path.split('/')[1].replace(/s$/,''));
  const s = parseJson(row.seo, {});
  const chk = canonicalCheck('polls', req, row.id, s.slug || row.question);
  if (chk.redirect) return res.redirect(301, chk.redirect);

  const og = pollOgState(row);
  const { options } = og;
  const { counts, total, genders } = og.tally;

  const loggedIn = !!req.user;
  let myVote = null;
  if (loggedIn) {
    const v = db.prepare('SELECT option_index FROM poll_votes WHERE poll_id = ? AND user_id = ?').get(row.id, req.user.id);
    if (v) myVote = v.option_index;
  }

  const optHtml = options.map((o, i) => {
    const n = counts[i] || 0;
    const pct = total ? Math.round((n / total) * 100) : 0;
    return `
      <button type="button" class="gx-opt${myVote === i ? ' mine' : ''}" data-i="${i}"${row.closed ? ' disabled' : ''}>
        <span class="gx-opt-bar" style="width:${pct}%">${voteBarSegs(genders[i])}</span>
        <span class="gx-opt-main"><span class="gx-opt-label">${esc(o)}</span><span class="gx-opt-meta">${pct}% · ${n}</span></span>
      </button>`;
  }).join('');

  const hint = row.closed
    ? 'This poll is closed.'
    : (loggedIn ? 'Tap an option to cast or change your vote.' : 'Tap an option — you’ll be asked to register to vote.');

  // The share image is always the live poll results card (never an admin
  // override), so a shared link previews the poll exactly as people voted.
  const pollImage = `/og/poll/${row.id}.png?v=${og.version}`;
  // A share link carries ?r=<results version>; echo it into og:url so Facebook /
  // LinkedIn treat each share as new and fetch the current results.
  const shareVersion = /^[\w-]{1,32}$/.test(String(req.query.r || '')) ? String(req.query.r) : '';
  const results = pollResultsText(options, counts, total);
  const seoDescriptor = resolveSeo({ ...s, ogImage: '', twitterImage: '', metaDescription: '', ogDescription: '', twitterDescription: '' }, {
    canonicalPath: chk.canonical,
    ogUrl: shareVersion ? `${chk.canonical}?r=${shareVersion}` : '',
    title: row.question,
    description: `${results}${row.closed ? ' · Poll closed.' : ' · Cast your vote on ' + SITE_NAME + '.'}`,
    image: pollImage,
    type: 'article',
  });
  const shareUrl = absUrl(`${chk.canonical}?r=${og.version}`);
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Polls', path: '/polls' }, { name: row.question, path: chk.canonical }]),
    {
      '@context': 'https://schema.org', '@type': 'Question',
      name: row.question, answerCount: options.length, url: absUrl(chk.canonical),
      suggestedAnswer: options.map((o, i) => ({ '@type': 'Answer', text: o, upvoteCount: counts[i] || 0 })),
    },
  ];
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Polls', path: '/polls' }, { name: row.question, path: chk.canonical }])}
<h1>${esc(row.question)}</h1>
<p class="lede gx-total">${total} vote${total === 1 ? '' : 's'} so far${row.closed ? ' · this poll is closed' : ''}.</p>
${ATTEMPT_STYLE}
<div id="gxAttempt" class="gx-attempt" data-kind="poll" data-id="${row.id}" data-logged="${loggedIn ? 1 : 0}"${row.closed ? ' data-closed="1"' : ''}>
  <div class="gx-opts">${optHtml}</div>
  ${voteLegend(genders)}
  <p class="gx-hint">${hint}</p>
  <div class="gx-note" hidden></div>
</div>
${shareBarHtml(shareUrl, `📊 ${row.question} — ${results}`, absUrl(pollImage), `/og/poll/${row.id}.png?v=${og.version}`)}
${ads.slotHtml('content_inline')}
${ATTEMPT_SCRIPT}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

/* ===========================================================================
   Blog
=========================================================================== */

router.get('/blog', (req, res) => {
  const rows = db.prepare(`SELECT b.id, b.title, COALESCE(NULLIF(pr.display_name, ''), u.username, b.author) AS author, b.excerpt, b.body, b.format,
            b.cover, b.seo, COALESCE(b.published_at, b.created_at) AS created_at, b.updated_at
       FROM blogs b LEFT JOIN users u ON u.id = b.user_id LEFT JOIN profiles pr ON pr.user_id = b.user_id
      WHERE b.status = 'published' ORDER BY created_at DESC`).all();
  const items = rows.map((r) => {
    const s = parseJson(r.seo, {});
    return {
      id: r.id, title: r.title, author: r.author, excerpt: r.excerpt || summarize(blogs.textOf(r.body, r.format), 180),
      cover: r.cover ? `/uploads/${r.cover}` : null, createdAt: r.created_at,
      path: itemPath('blog', r.id, s.slug || r.title),
    };
  });
  const cards = items.length
    ? joinWithInlineAds(items.map((it) => `
      <a class="card" href="${escAttr(it.path)}">
        <h3>${esc(it.title)}</h3>
        <p class="meta">By ${esc(it.author)} · ${esc(humanDate(it.createdAt))}</p>
        ${it.excerpt ? `<p class="excerpt">${esc(summarize(it.excerpt, 180))}</p>` : ''}
      </a>`))
    : '<p class="empty">No blog posts yet. Check back soon!</p>';

  const seoDescriptor = resolveSeo({}, {
    canonicalPath: '/blog',
    title: 'Blog',
    description: 'Stories, tips and ideas written by getxmatch members.',
  });
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Blog', path: '/blog' }]),
    {
      '@context': 'https://schema.org', '@type': 'Blog',
      name: `${SITE_NAME} Blog`, url: absUrl('/blog'),
      blogPost: items.map((it) => ({ '@type': 'BlogPosting', headline: it.title, url: absUrl(it.path), datePublished: isoDate(it.createdAt), author: { '@type': 'Person', name: it.author } })),
    },
  ];
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Blog', path: '/blog' }])}
<h1>Blog</h1>
<p class="lede">Stories, tips and ideas written by getxmatch members.</p>
${cards}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

router.get('/blog/:id/:slug?', (req, res, next) => {
  const r = db.prepare(`SELECT b.id, b.title, COALESCE(NULLIF(pr.display_name, ''), u.username, b.author) AS author, b.excerpt, b.body, b.format,
            b.cover, b.seo, COALESCE(b.published_at, b.created_at) AS created_at, b.updated_at
       FROM blogs b LEFT JOIN users u ON u.id = b.user_id LEFT JOIN profiles pr ON pr.user_id = b.user_id
      WHERE b.id = ? AND b.status = 'published'`).get(req.params.id);
  if (!r) return notFound(res, 'post');
  const s = parseJson(r.seo, {});
  const chk = canonicalCheck('blog', req, r.id, s.slug || r.title);
  if (chk.redirect) return res.redirect(301, chk.redirect);

  const cover = r.cover ? `/uploads/${r.cover}` : null;
  const plain = blogs.textOf(r.body, r.format);
  const paras = r.format === 'html' ? r.body : String(r.body || '')
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br />')}</p>`)
    .join('');

  const seoDescriptor = resolveSeo(s, {
    canonicalPath: chk.canonical,
    title: r.title,
    description: r.excerpt || summarize(plain, 160),
    image: cover,
    type: 'article',
  });
  const jsonLd = [
    breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Blog', path: '/blog' }, { name: r.title, path: chk.canonical }]),
    {
      '@context': 'https://schema.org', '@type': 'BlogPosting',
      headline: r.title,
      description: r.excerpt || summarize(plain, 160),
      image: cover ? absUrl(cover) : undefined,
      datePublished: isoDate(r.created_at),
      dateModified: isoDate(r.updated_at || r.created_at),
      author: { '@type': 'Person', name: r.author },
      publisher: { '@type': 'Organization', name: SITE_NAME },
      mainEntityOfPage: { '@type': 'WebPage', '@id': absUrl(chk.canonical) },
    },
  ];
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Blog', path: '/blog' }, { name: r.title, path: chk.canonical }])}
<h1>${esc(r.title)}</h1>
<p class="meta">By ${esc(r.author)} · ${esc(humanDate(r.created_at))}</p>
${cover ? `<img class="cover" src="${escAttr(cover)}" alt="${escAttr(r.title)}" />` : ''}
<article class="post">${paras || `<p>${esc(r.excerpt || '')}</p>`}</article>
${ads.slotHtml('content_inline')}
<a class="cta" href="/?signup=1">Join getxmatch →</a>`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml });
});

/* ===========================================================================
   Highway — public, read-only view of the community post pool. Logged-out
   visitors can browse posts; posting and connecting happen in the app.
=========================================================================== */

// A blog post listed on the Highway: its cover, title and opening, linking to it.
function highwayBlogHtml(blogId) {
  const b = db.prepare("SELECT id, title, excerpt, body, format, cover, seo FROM blogs WHERE id = ? AND status = 'published'").get(blogId);
  if (!b) return '';
  const s = parseJson(b.seo, {});
  const href = itemPath('blog', b.id, s.slug || b.title);
  return `<a class="hw-blog" href="${escAttr(href)}">
        ${b.cover ? `<img class="hw-card-img" src="/uploads/${escAttr(b.cover)}" alt="" loading="lazy" />` : ''}
        <strong>📝 ${esc(b.title)}</strong>
        <span>${esc(summarize(b.excerpt || blogs.textOf(b.body, b.format), 180))}</span>
      </a>`;
}

function highwayCard(p) {
  const avatar = p.avatar ? `/uploads/${p.avatar}` : null;
  const who = esc(p.display_name || p.username);
  return `<article class="hw-card${p.pinned ? ' pinned' : ''}">
      <header class="hw-card-head">
        ${avatar ? `<img class="hw-av" src="${escAttr(avatar)}" alt="" loading="lazy" />` : '<span class="hw-av hw-av-ph">👤</span>'}
        <div class="hw-meta"><span class="hw-who">${who}</span> <span class="hw-handle">@${esc(p.username)}</span> <span class="hw-date">${esc(humanDate(p.created_at))}</span></div>
        ${p.pinned ? '<span class="hw-pin">📌 Pinned</span>' : ''}
      </header>
      ${p.body ? renderUserText(p.body) : ''}
      ${p.origin_kind === 'blog' ? highwayBlogHtml(p.origin_a) : ''}
      ${hw.postMedia(p.id, p.image).map((m) => m.kind === 'video'
        ? `<video class="hw-card-img" src="/uploads/${escAttr(m.filename)}" controls preload="metadata" playsinline></video>`
        : `<a href="/uploads/${escAttr(m.filename)}" target="_blank" rel="noopener"><img class="hw-card-img" src="/uploads/${escAttr(m.filename)}" alt="" loading="lazy" /></a>`).join('')}
    </article>`;
}

router.get('/highway', (req, res) => {
  const posts = hw.allOrdered();
  const cards = posts.length
    ? joinHighwayPosts(posts.map(highwayCard))
    : '<p class="empty">No posts on the Highway yet — be the first once you join.</p>';

  // Volatile, user-generated content: viewable by everyone but kept out of the
  // search index.
  const seoDescriptor = resolveSeo({ noindex: true }, {
    canonicalPath: '/highway',
    title: 'Highway',
    description: 'The getxmatch community pool — see what members are sharing right now: posts, images, links and videos.',
  });
  const jsonLd = breadcrumbLd([{ name: 'Home', path: '/' }, { name: 'Highway', path: '/highway' }]);
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Highway', path: '/highway' }])}
<h1>🌊 Highway</h1>
<p class="lede">The community pool — members share text, images, links and videos.</p>
<a class="cta" href="/?signup=1">Join getxmatch to post &amp; connect →</a>
${cards}`;
  sendWithAds(res, { seoDescriptor, jsonLd, bodyHtml, adPrefix: 'highway' });
});

/* ===========================================================================
   Public profile share pages — /u/<username>

   Every profile gets a shareable link. The link unfurls (Open Graph / Twitter
   card) with the member's profile picture and their gender · country,
   so recipients preview who it is. A logged-in visitor is sent straight to the
   profile inside the app; a logged-out visitor sees a preview card and must
   sign up to open the full profile or do anything (message, rate, connect).
   These pages are noindex — members share them deliberately, not for search.
=========================================================================== */

function genderGlyph(g) {
  return g === 'Female' ? '♀' : g === 'Male' ? '♂' : '⚧';
}

// The member's fixed profile QR code (PNG). It encodes their public link
// /u/<username>, so scanning it opens their profile. ?download=1 saves it.
router.get('/qr/u/:file', (req, res, next) => {
  const m = /^(.+)\.png$/i.exec(req.params.file);
  if (!m) return next();
  const row = db
    .prepare('SELECT u.username FROM users u JOIN profiles p ON p.user_id = u.id WHERE u.username = ? COLLATE NOCASE')
    .get(m[1]);
  if (!row) return res.status(404).type('text/plain').send('No such profile.');
  const png = renderProfileQr(row.username, absUrl('/u/' + row.username));
  res.set('Content-Type', 'image/png');
  res.set('Cache-Control', 'public, max-age=86400');
  res.set('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="getxmatch-${row.username}-qr.png"`);
  res.send(png);
});

// Public profile link (/u/<username>) — what the share button and the profile
// QR code point to. A logged-in member is taken to the profile inside the app;
// anyone else sees a read-only profile and must join to message, follow, rate
// or connect. Photos, GIFs and comments stay members-only.
router.get('/u/:username', optionalAuth, (req, res) => {
  const row = db
    .prepare(
      `SELECT u.id, u.username FROM users u JOIN profiles p ON p.user_id = u.id
       WHERE u.username = ? COLLATE NOCASE`
    )
    .get(req.params.username);
  if (!row) return notFound(res, 'profile');

  // A logged-in member lands straight on the profile inside the app.
  if (req.user) return res.redirect(302, '/?view=' + encodeURIComponent(row.username));

  const pr = buildProfile(row.id, null);
  const name = pr.displayName || pr.username;
  const avatar = pr.avatar;

  // The facts a shared link surfaces: gender · country (never age).
  const factLine = [pr.gender || null, pr.country || null]
    .filter(Boolean)
    .join(' · ');
  const description =
    `${name}${factLine ? ` — ${factLine}` : ''} on ${SITE_NAME}. ` +
    `View ${name}'s profile — join to message, follow, rate or connect.`;

  const seoDescriptor = resolveSeo({ noindex: true }, {
    canonicalPath: '/u/' + pr.username,
    title: name,
    description,
    image: avatar || undefined, // the profile picture is the share image
    type: 'profile',
  });

  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    mainEntity: {
      '@type': 'Person',
      name,
      url: absUrl('/u/' + pr.username),
      image: avatar ? absUrl(avatar) : undefined,
      gender: pr.gender || undefined,
    },
  };

  const signupHref = '/?view=' + encodeURIComponent(pr.username) + '&signup=1';
  const loginHref = '/?view=' + encodeURIComponent(pr.username);
  const qrSrc = `/qr/u/${encodeURIComponent(pr.username)}.png`;

  const badges = [
    pr.gender ? `<span class="pf-badge">${genderGlyph(pr.gender)} ${esc(pr.gender)}</span>` : '',
    pr.country ? `<span class="pf-badge">📍 ${esc([pr.city, pr.state, pr.country].filter(Boolean).join(', '))}</span>` : '',
  ].filter(Boolean).join('');

  const details = [
    ['Education', pr.education],
    ['Stream', pr.educationStream],
    ['Working status', pr.workStatus],
  ].filter(([, v]) => v).map(([k, v]) => `<div class="pf-detail"><span>${k}</span><strong>${esc(v)}</strong></div>`).join('');

  const interests = (pr.interests || []).map((t) => `<span class="pf-chip">${esc(t)}</span>`).join('');
  const rating = pr.rating && pr.rating.count
    ? `⭐ ${Math.round(pr.rating.average * 10) / 10} (${pr.rating.count} rating${pr.rating.count === 1 ? '' : 's'})`
    : '⭐ No ratings yet';
  const f = pr.follow || { followers: 0, following: 0 };

  const avatarHtml = avatar
    ? `<img class="pf-avatar" src="${escAttr(avatar)}" alt="${escAttr(name)}" />`
    : '<div class="pf-avatar pf-avatar-ph">👤</div>';

  // Every action is shown but locked for visitors — it leads to sign-up.
  const lockedAction = (icon, label) =>
    `<a class="pf-action" href="${escAttr(signupHref)}" title="Join ${escAttr(SITE_NAME)} to ${escAttr(label.toLowerCase())}">${icon} ${esc(label)} <span aria-hidden="true">🔒</span></a>`;

  const bodyHtml = `
<style>
.pf-card { max-width: 560px; margin: 24px auto; background: var(--bg2);
  border: 1px solid var(--border); border-radius: 18px; padding: 28px 24px; }
.pf-head { text-align: center; }
.pf-avatar { width: 150px; height: 150px; border-radius: 50%; object-fit: cover;
  border: 3px solid var(--accent); display: block; margin: 0 auto 14px; background: var(--bg); }
.pf-avatar-ph { display: flex; align-items: center; justify-content: center; font-size: 64px; }
.pf-name { font-size: 26px; font-weight: 800; margin: 0 0 4px; }
.pf-handle { color: var(--muted); margin: 0 0 10px; }
.pf-stats { color: var(--muted); font-size: 14px; margin: 0 0 14px; }
.pf-stats strong { color: var(--text); }
.pf-badges { display: flex; flex-wrap: wrap; gap: 8px; justify-content: center; margin: 0 0 16px; }
.pf-badge { border: 1px solid var(--border); border-radius: 999px; padding: 6px 12px; font-weight: 600; background: var(--bg); }
.pf-sec { border-top: 1px solid var(--border); padding: 16px 0 0; margin: 16px 0 0; }
.pf-sec h2 { font-size: 15px; margin: 0 0 8px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
.pf-sec p { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.pf-details { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.pf-detail { background: var(--bg3); border-radius: 10px; padding: 8px 10px; display: flex; flex-direction: column; }
.pf-detail span { color: var(--muted); font-size: 12px; }
.pf-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.pf-chip { background: var(--bg3); border-radius: 999px; padding: 4px 10px; font-size: 13px; }
.pf-actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.pf-action { display: block; text-align: center; padding: 10px; border: 1px dashed var(--border); border-radius: 10px; color: var(--muted); font-weight: 600; }
.pf-action:hover { text-decoration: none; border-color: var(--accent); color: var(--text); }
.pf-gate { color: var(--muted); font-size: 14px; margin: 12px 0; text-align: center; }
.pf-card .cta { display: block; text-align: center; margin: 0 0 10px; }
.pf-login { color: var(--accent); }
.pf-qr { text-align: center; }
.pf-qr img { width: 220px; max-width: 70%; height: auto; border-radius: 12px; border: 1px solid var(--border); }
</style>
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name, path: '/u/' + pr.username }])}
<div class="pf-card">
  <div class="pf-head">
    ${avatarHtml}
    <h1 class="pf-name">${esc(name)}</h1>
    <p class="pf-handle">@${esc(pr.username)}</p>
    <p class="pf-stats"><strong>${f.followers}</strong> follower${f.followers === 1 ? '' : 's'} · <strong>${f.following}</strong> following · ${rating}</p>
    ${badges ? `<div class="pf-badges">${badges}</div>` : ''}
  </div>
  ${pr.about ? `<div class="pf-sec"><h2>About me</h2><p>${esc(pr.about)}</p></div>` : ''}
  ${details ? `<div class="pf-sec"><h2>Details</h2><div class="pf-details">${details}</div></div>` : ''}
  ${interests ? `<div class="pf-sec"><h2>Interests</h2><div class="pf-chips">${interests}</div></div>` : ''}
  <div class="pf-sec">
    <div class="pf-actions">
      ${lockedAction('💬', 'Message')}
      ${lockedAction('➕', 'Follow')}
      ${lockedAction('⭐', 'Rate')}
      ${lockedAction('🤝', 'Connect')}
    </div>
    <p class="pf-gate">You’re viewing ${esc(name)}’s profile as a visitor. Join ${esc(SITE_NAME)} to message, follow, rate or connect — and to see photos and more.</p>
    <a class="cta" href="${escAttr(signupHref)}">Join ${esc(SITE_NAME)} — it’s free →</a>
    <p class="pf-gate">Already a member? <a class="pf-login" href="${escAttr(loginHref)}">Log in</a></p>
  </div>
  <div class="pf-sec pf-qr">
    <h2>Profile QR code</h2>
    <a href="/u/${escAttr(pr.username)}" title="Open ${escAttr(name)}’s profile"><img src="${escAttr(qrSrc)}" alt="QR code for ${escAttr(name)}’s getxmatch profile" width="220" height="282" loading="lazy" /></a>
  </div>
</div>`;

  res.send(renderDocument({ seoDescriptor, jsonLd, bodyHtml, signedIn: signedIn(res) }));
});

/* ===========================================================================
   Static informational & legal pages

   Server-rendered, crawlable pages that give search engines real, trustworthy
   content (E-E-A-T) and give the app the About / Safety / FAQ / Privacy / Terms
   pages users and app stores expect. Content is intentionally plain and honest;
   the legal pages are reasonable starting boilerplate to review with counsel.
=========================================================================== */

const LAST_REVIEWED = 'August 20, 2026';

// Render one informational page with breadcrumbs + WebPage/Article JSON-LD.
function renderInfo(res, { pathname, title, description, lede, bodyHtml, extraLd }) {
  const seoDescriptor = resolveSeo({}, { canonicalPath: pathname, title, description, type: 'website' });
  const crumbs = [{ name: 'Home', path: '/' }, { name: title, path: pathname }];
  const jsonLd = [
    breadcrumbLd(crumbs),
    { '@context': 'https://schema.org', '@type': 'WebPage', name: title, description, url: absUrl(pathname) },
    ...(extraLd || []),
  ];
  const body = `
${breadcrumbHtml(crumbs)}
<div class="hero">
  <h1>${esc(title)}</h1>
  ${lede ? `<p class="lede">${esc(lede)}</p>` : ''}
</div>
<div class="prose">
${bodyHtml}
</div>
<a class="cta" href="/?signup=1">Join getxmatch — it's free →</a>`;
  res.send(renderDocument({ seoDescriptor, jsonLd, bodyHtml: body, signedIn: signedIn(res) }));
}

// ---- About -----------------------------------------------------------------
router.get('/about', (req, res) => {
  renderInfo(res, {
    pathname: '/about',
    title: `About ${SITE_NAME}`,
    description: `${SITE_NAME} is a lightweight social space for everyone — real profiles, compatibility quizzes, community polls and real-time chat, built to be private and self-hosted.`,
    lede: `${SITE_NAME} is a lightweight social space for everyone — a friendly place to build a profile, discover people, play compatibility quizzes and chat in real time.`,
    bodyHtml: `
<h2>What ${SITE_NAME} is</h2>
<p>${SITE_NAME} brings together the parts of an online community that actually help people connect: a rich personal profile with a photo gallery, playful compatibility quizzes you can share, community polls, a blog, and fast one-to-one and group chat. It's designed to be simple, private and calm. The Highway, our shared feed, shows posts that match your interests and tells you why you're seeing them.</p>
<h2>What makes it different</h2>
<ul>
  <li><strong>Verified accounts.</strong> Every account verifies an email before it's created.</li>
  <li><strong>Real conversations.</strong> Chat is instant over WebSockets, and files you share are relayed live and never stored on our servers.</li>
  <li><strong>Play, don't just scroll.</strong> Compatibility quizzes, community polls and shareable quiz links make learning together fun.</li>
  <li><strong>Privacy by design.</strong> Your email address is never shown to other members, and the app is lightweight enough to self-host on a single server.</li>
</ul>
<h2>Who's behind it</h2>
<p>${SITE_NAME} is an independent project. Have feedback or a question? Read our <a href="/faq">FAQ</a>, review our <a href="/safety">Safety guidelines</a>, or see <a href="/how-it-works">how it works</a>.</p>`,
    extraLd: [organizationLd()],
  });
});

// ---- How it works ----------------------------------------------------------
router.get('/how-it-works', (req, res) => {
  const steps = [
    ['Create your account', 'Sign up with a username and verify your email with a one-time code. Your email is never shown to anyone else. Joining with a friend’s referral link gets you 2 points to start.'],
    ['Build your profile', 'Add your gender, date of birth, country, education and working status, then pick your state and city, write a few words about yourself and choose as many areas of interest as you like. Add a display picture and a gallery of photos and short reels (videos up to 1 minute) — upload them, or shoot them with the built-in camera and add a caption with #tags, a location and background music.'],
    ['Find your people on the Highway', 'The Highway is your personal feed and the first thing you see after signing in. It recommends posts about your areas of interest and the topics you like, from people you follow or have liked, and from members near you. Post text, pictures, videos and links — all your posts also stay on your profile timeline.'],
    ['Connect', 'Send friend requests, follow members, rate profiles and leave comments. Browse and search members, or send a request straight from a Highway post or the leaderboard.'],
    ['Take quizzes and vote in polls', 'Quizzes are played in full screen with a timer on each question, and every question you answer in time earns its points. Quizzes marked as a Compatibility Quiz also give you a share link that stays open for 24 hours — when someone answers it, you both see how much you have in common and both earn points. An Open Compatibility Quiz link can be answered by any member: you see your compatibility with everyone who answers, and each of them sees their own result with you.'],
    ['Chat in real time', 'Message one-to-one or in groups and send everyday gifts like a thank-you or a warm hug. Shared files are relayed live and never stored on our servers.'],
    ['Earn points and climb the leaderboard', 'Almost everything you do earns points, and the leaderboard ranks every member strictly by points.'],
  ];
  const stepHtml = steps.map((s, i) => `
    <div class="card">
      <h3>${i + 1}. ${esc(s[0])}</h3>
      <p class="excerpt">${esc(s[1])}</p>
    </div>`).join('');
  renderInfo(res, {
    pathname: '/how-it-works',
    title: 'How it works',
    description: `How ${SITE_NAME} works — build a profile around your interests, meet like-minded people on the Highway, take quizzes, vote in polls, chat in real time and earn points on the leaderboard. Free to join and open to everyone.`,
    lede: `Getting started on ${SITE_NAME} takes a minute. Here's the whole journey, step by step.`,
    bodyHtml: stepHtml + `
<h2>How points work</h2>
<ul>
  <li><strong>Quizzes:</strong> the points set on each question you answer in time (only your latest attempt at each quiz counts — a retake replaces your earlier score, even if it's lower). Some quizzes take points off for questions left unanswered when time runs out.</li>
  <li><strong>Compatibility quiz links:</strong> 10 points when someone answers the link you shared, and 5 points for answering someone else's — once per quiz for each pair of members.</li>
  <li><strong>Quiz challenges:</strong> after your first attempt at a standard quiz you can challenge one member who hasn't taken it. Whoever scores more wins the other's points for that quiz. Reattempting a standard quiz costs 30 points and can't be used to challenge anyone.</li>
  <li><strong>Open compatibility quiz links:</strong> 3 points for every member who answers the link you shared, and 1 point for answering someone else's — once per quiz for each pair of members.</li>
  <li><strong>Polls:</strong> 5 points for each poll you vote in (changing your vote doesn't earn more).</li>
  <li><strong>Highway:</strong> 4 points for every like your posts receive.</li>
  <li><strong>Friends &amp; ratings:</strong> 8 points per friend, 5 per rating you receive, plus 20 × your average star rating.</li>
  <li><strong>Friend requests:</strong> when someone accepts your friend request you pay their friend fee (1 point by default) and they earn double. Each member sets their own fee, and unfriending reverses it.</li>
  <li><strong>Follows:</strong> following is free, and you earn 1 point for every follower you have.</li>
  <li><strong>Referrals:</strong> share your personal code with the Refer button on your profile — you earn 4 points for each person who joins with it, and they get 2.</li>
</ul>

<h2>Fair-play rules for quizzes</h2>
<p>Quizzes are proctored. Leaving full screen, switching tabs or apps, reloading the page or connecting a second screen counts as a strike. The first strike is a warning; the second stops the quiz, locks that quiz for you for 24 hours and deducts 10 points.</p>

<h2>Events</h2>
<p><a href="/events">Events</a> are timed quizzes with prizes, often backed by a sponsor. Everyone gets one entry with questions drawn at random from a pool. Each event has its own leaderboard: most points first, and ties go to the faster time. Event points don't count toward Kings &amp; Queens. Results are final once we announce them.</p>

<h2>Privacy and safety</h2>
<ul>
  <li>Your email address is never shown to other members.</li>
  <li>Only friends can see each other's complete profile and chat. Followers see a preview (your newest 3 photos) and your profile updates in Activity.</li>
  <li>Chat files are relayed live and never stored. Chat messages stay until you delete them.</li>
  <li>Members under 18 and adults can't contact each other: no requests, chat, follows, ratings, comments or gifts between them.</li>
  <li>You can ignore or report any member. Profiles that collect many reports are suspended for 7 days. Read our <a href="/safety">Safety guidelines</a> for more.</li>
</ul>

<h2>Explore before you sign up</h2>
<p>You can browse the <a href="/highway">Highway</a>, <a href="/quizzes">quizzes</a>, <a href="/events">events</a>, <a href="/polls">community polls</a> and <a href="/blog">blog</a> without an account. When you're ready to connect, chat and earn points, joining is free.</p>`,
    extraLd: [{
      '@context': 'https://schema.org', '@type': 'HowTo',
      name: `How to get started on ${SITE_NAME}`,
      step: steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, name: s[0], text: s[1] })),
    }],
  });
});

// ---- Safety & community guidelines ----------------------------------------
router.get('/safety', (req, res) => {
  renderInfo(res, {
    pathname: '/safety',
    title: 'Safety & Community Guidelines',
    description: `Stay safe on ${SITE_NAME}. Our community guidelines, safety tips for connecting with people online, and how to block or report someone.`,
    lede: `These guidelines keep the ${SITE_NAME} community respectful and safe.`,
    bodyHtml: `
<h2>The essentials</h2>
<ul>
  <li><strong>All ages, kept apart.</strong> Anyone can join. Members under 18 and adults can't contact each other, and members under 18 should use ${SITE_NAME} with a parent or guardian's permission. Under-18 members can link a parent in Account settings: the parent gets a weekly summary (never message contents) and can approve new friends.</li>
  <li><strong>Be respectful.</strong> No harassment, hate speech, threats or unsolicited explicit content.</li>
  <li><strong>Be real.</strong> Impersonation, spam, scams and solicitation are not allowed.</li>
  <li><strong>Consent matters.</strong> Only share images you have the right to share, and never share someone else's private information.</li>
</ul>
<h2>Staying safe online</h2>
<ul>
  <li>Keep conversations on the platform until you trust someone.</li>
  <li>Never send money, gift cards or financial details to someone you've met online.</li>
  <li>Protect personal information — your home address, workplace and financial details.</li>
  <li>If you choose to meet in person, meet in a public place and tell a friend.</li>
</ul>
<h2>Blocking &amp; reporting</h2>
<p>You can block any member from their profile or a chat — blocking cuts off messages, requests, files and gifts both ways. If you see content or behaviour that breaks these guidelines, report it so we can review it. We remove content and accounts that violate these rules.</p>
<h2>Your data &amp; privacy</h2>
<p>Your email address is never shown to other members, and files you share in chat are relayed live and never stored on our servers. See our <a href="/privacy">Privacy Policy</a> for the full picture.</p>`,
  });
});

// ---- FAQ (with FAQPage rich-result structured data) ------------------------
const FAQS = [
  ['Is getxmatch free?', 'Yes. Creating a profile, browsing people, taking quizzes, voting in polls and chatting are all free.'],
  ['Is there a minimum age?', 'No. getxmatch is open to everyone. Members under 18 and adults cannot contact each other, and members under 18 should use it with the permission of a parent or guardian. Members under 18 can also link a parent in Account settings, who then approves new friends and gets a weekly summary.'],
  ['I forgot my password. What do I do?', 'Choose “Forgot password?” on the login page. We email a 6-digit code to the address on your account; enter it with your new password. Changing your password signs you out on every other device.'],
  ['Can I download my data?', 'Yes. Open Account settings and choose “Download my data” to get a .zip file with your account, profile, points, friends, messages, posts and your photos and reels.'],
  ['Is my email address visible to other people?', 'No. Your email is used only to verify your account and for notifications. It is never shown to other members and is never returned by our public APIs.'],
  ['What happens to files I share in chat?', 'Files shared in chat are relayed live between you and the recipient and are never stored on our servers — not on disk and not in the database. Images and videos are automatically checked for nudity before they are delivered. Only text messages are kept as history.'],
  ['How do compatibility quizzes work?', 'You answer a short set of questions, then share a private link. When the other person answers, you both see how many answers you picked in common and a compatibility score.'],
  ['How do I stay safe?', 'Read our Safety & Community Guidelines. In short: keep chats on-platform, never send money, protect personal details, and block or report anyone who breaks the rules.'],
  ['How do I delete my account?', 'Open Account settings, enter your password, type DELETE and confirm. Your account and everything in it (profile, photos, reels, posts, messages, friends and points) are deleted permanently. You can download your data first.'],
];
router.get('/faq', (req, res) => {
  const faqHtml = FAQS.map(([q, a]) => `
    <details class="faq">
      <summary>${esc(q)}</summary>
      <div class="a">${esc(a)}</div>
    </details>`).join('');
  renderInfo(res, {
    pathname: '/faq',
    title: 'Frequently Asked Questions',
    description: `Answers to common questions about ${SITE_NAME} — cost, age requirements, privacy, safety, compatibility quizzes and chat.`,
    lede: `Everything you might want to know before you join ${SITE_NAME}.`,
    bodyHtml: faqHtml,
    extraLd: [{
      '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: FAQS.map(([q, a]) => ({
        '@type': 'Question', name: q,
        acceptedAnswer: { '@type': 'Answer', text: a },
      })),
    }],
  });
});

// ---- Privacy Policy --------------------------------------------------------
router.get('/privacy', (req, res) => {
  renderInfo(res, {
    pathname: '/privacy',
    title: 'Privacy Policy',
    description: `How ${SITE_NAME} collects, uses and protects your information. Your email is never shown to other members and chat files are never stored.`,
    lede: `Last reviewed: ${LAST_REVIEWED}. This policy explains what we collect and why.`,
    bodyHtml: `
<p class="updated">This is a plain-language summary intended as a starting point. Review it with a legal professional before relying on it for your jurisdiction.</p>
<h2>Information we collect</h2>
<ul>
  <li><strong>Account details</strong> — your username and email address (email is used to verify your account and for notifications).</li>
  <li><strong>Profile content</strong> — the display name, photos, interests and other details you choose to add.</li>
  <li><strong>Activity</strong> — text messages (kept as history), quiz attempts, poll votes, ratings and friendships.</li>
</ul>
<h2>What we do not store</h2>
<p>Files shared in chat are relayed live and are <strong>never written to our servers</strong>. Your email address is <strong>never shown to other members</strong> and is not returned by our public APIs.</p>
<h2>How we use information</h2>
<p>To create and secure your account, to operate the service (chat, quizzes, polls, leaderboard), to send you account and activity notifications, and to keep the community safe.</p>
<h2>Cookies</h2>
<p>We use a single, essential, signed httpOnly cookie to keep you logged in. We do not use advertising or third-party tracking cookies.</p>
<h2>Your choices</h2>
<p>You can edit or remove your profile content at any time. In Account settings you can change your email and password, download a copy of your data, and delete your account, which permanently removes it together with your photos, reels, posts and messages. Passwords are stored only as salted hashes and are never readable by us.</p>
<h2>Parents and guardians</h2>
<p>A member under 18 can link a parent or guardian's email. Only after the parent confirms do we send them a weekly summary of activity counts (never message contents) and let them approve or decline new friends. The parent can remove the link at any time; it stops applying when the member turns 18.</p>
<h2>Contact</h2>
<p>Questions about your privacy? Contact us at <a href="mailto:contact@getxmatch.com">contact@getxmatch.com</a>.</p>`,
  });
});

// ---- Terms of Service ------------------------------------------------------
router.get('/terms', (req, res) => {
  renderInfo(res, {
    pathname: '/terms',
    title: 'Terms of Service',
    description: `The terms that govern your use of ${SITE_NAME}.`,
    lede: `Last reviewed: ${LAST_REVIEWED}. By using ${SITE_NAME} you agree to these terms.`,
    bodyHtml: `
<p class="updated">This is reasonable boilerplate intended as a starting point. Review it with a legal professional before relying on it.</p>
<h2>1. Eligibility</h2>
<p>${SITE_NAME} has no minimum age. If you are under 18 (or under the age of majority where you live), you may use the service only with the permission of a parent or guardian. Members under 18 and adults cannot contact each other on ${SITE_NAME}.</p>
<h2>2. Your account</h2>
<p>You are responsible for keeping your credentials secure and for activity under your account. Provide accurate information and do not impersonate others.</p>
<h2>3. Acceptable use</h2>
<p>Do not use ${SITE_NAME} to harass, threaten or defraud others, to post illegal content, to spam or solicit, or to share content you do not have the right to share. See our <a href="/safety">Community Guidelines</a>.</p>
<h2>4. Content</h2>
<p>You retain ownership of the content you post and grant us a limited licence to display it as part of operating the service. You are responsible for the content you share.</p>
<h2>5. Termination</h2>
<p>We may suspend or remove accounts that violate these terms or our guidelines. You may stop using the service and delete your account at any time from Account settings.</p>
<h2>6. Disclaimer</h2>
<p>The service is provided "as is" without warranties. To the extent permitted by law, we are not liable for interactions between members or for indirect damages.</p>
<h2>7. Changes</h2>
<p>We may update these terms; material changes will be reflected by the "last reviewed" date above.</p>
<h2>Contact</h2>
<p><a href="mailto:contact@getxmatch.com">contact@getxmatch.com</a></p>`,
  });
});

// ---- Site search (crawlable results for public content) --------------------
router.get('/search', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80);
  const results = [];
  if (q) {
    const like = `%${q.replace(/[%_]/g, (m) => '\\' + m)}%`;
    db.prepare("SELECT id, title, description, seo FROM quizzes WHERE title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 20")
      .all(like, like)
      .forEach((r) => { const s = parseJson(r.seo, {}); results.push({ kind: 'Quiz', title: r.title, excerpt: r.description, path: itemPath('quizzes', r.id, s.slug || r.title) }); });
    db.prepare("SELECT id, question, seo FROM polls WHERE question LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 20")
      .all(like)
      .forEach((r) => { const s = parseJson(r.seo, {}); results.push({ kind: 'Poll', title: r.question, excerpt: '', path: itemPath('polls', r.id, s.slug || r.question) }); });
    db.prepare("SELECT id, title, excerpt, seo FROM blogs WHERE status = 'published' AND (title LIKE ? ESCAPE '\\' OR excerpt LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\') ORDER BY created_at DESC LIMIT 20")
      .all(like, like, like)
      .forEach((r) => { const s = parseJson(r.seo, {}); results.push({ kind: 'Blog', title: r.title, excerpt: r.excerpt, path: itemPath('blog', r.id, s.slug || r.title) }); });
  }

  const cards = q
    ? (results.length
        ? results.map((it) => `
          <a class="card" href="${escAttr(it.path)}">
            <h3>${esc(it.title)}</h3>
            <p class="meta">${esc(it.kind)}</p>
            ${it.excerpt ? `<p class="excerpt">${esc(summarize(it.excerpt, 160))}</p>` : ''}
          </a>`).join('')
        : `<p class="empty">No results for “${esc(q)}”. Try the <a href="/quizzes">quizzes</a>, <a href="/polls">polls</a> or <a href="/blog">blog</a>.</p>`)
    : '<p class="empty">Type a search term to find quizzes, polls and blog posts.</p>';

  // A search results page should not itself compete in the index.
  const seoDescriptor = resolveSeo({ noindex: true }, {
    canonicalPath: '/search',
    title: q ? `Search: ${q}` : 'Search',
    description: `Search ${SITE_NAME} quizzes, polls and blog posts.`,
  });
  const bodyHtml = `
${breadcrumbHtml([{ name: 'Home', path: '/' }, { name: 'Search', path: '/search' }])}
<h1>Search</h1>
<form action="/search" method="get" role="search" style="margin:0 0 20px">
  <input type="search" name="q" value="${escAttr(q)}" placeholder="Search quizzes, polls, blog…" aria-label="Search"
    style="width:100%;max-width:520px;padding:12px 16px;border-radius:999px;border:1px solid var(--border);background:var(--bg2);color:var(--text);font-size:16px" />
</form>
${cards}`;
  res.send(renderDocument({ seoDescriptor, jsonLd: null, bodyHtml, signedIn: signedIn(res) }));
});

/* ===========================================================================
   robots.txt + sitemap.xml
=========================================================================== */

router.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(
    `User-agent: *
Allow: /
Disallow: /api/
Disallow: /admin
Disallow: /m/
Disallow: /search
Disallow: /u/
Disallow: /qr/

Sitemap: ${absUrl('/sitemap.xml')}
`
  );
});

router.get('/sitemap.xml', (req, res) => {
  const urls = [];
  const add = (path, lastmod, changefreq, priority) => {
    urls.push({ loc: absUrl(path), lastmod: lastmod ? isoDate(lastmod) : null, changefreq, priority });
  };

  add('/', null, 'daily', '1.0');
  add('/quizzes', null, 'weekly', '0.8');
  add('/events', null, 'daily', '0.8');
  add('/polls', null, 'weekly', '0.8');
  add('/blog', null, 'weekly', '0.8');
  add('/about', null, 'monthly', '0.6');
  add('/how-it-works', null, 'monthly', '0.6');
  add('/safety', null, 'monthly', '0.5');
  add('/faq', null, 'monthly', '0.6');
  add('/privacy', null, 'yearly', '0.3');
  add('/terms', null, 'yearly', '0.3');

  const notNoindex = (raw) => !parseJson(raw, {}).noindex;

  db.prepare('SELECT id, title, seo, updated_at FROM quizzes ORDER BY created_at DESC').all().forEach((r) => {
    if (notNoindex(r.seo)) add(itemPath('quizzes', r.id, parseJson(r.seo, {}).slug || r.title), r.updated_at, 'monthly', '0.7');
  });
  contests.listPublished().forEach((c) => add(itemPath('events', c.id, c.title), c.updated_at, 'daily', '0.7'));
  db.prepare('SELECT id, question, seo, created_at FROM polls ORDER BY created_at DESC').all().forEach((r) => {
    if (notNoindex(r.seo)) add(itemPath('polls', r.id, parseJson(r.seo, {}).slug || r.question), r.created_at, 'weekly', '0.6');
  });
  db.prepare("SELECT id, title, seo, updated_at FROM blogs WHERE status = 'published' ORDER BY created_at DESC").all().forEach((r) => {
    if (notNoindex(r.seo)) add(itemPath('blog', r.id, parseJson(r.seo, {}).slug || r.title), r.updated_at, 'monthly', '0.7');
  });

  const body = urls.map((u) => `  <url>
    <loc>${esc(u.loc)}</loc>${u.lastmod ? `
    <lastmod>${u.lastmod}</lastmod>` : ''}${u.changefreq ? `
    <changefreq>${u.changefreq}</changefreq>` : ''}${u.priority ? `
    <priority>${u.priority}</priority>` : ''}
  </url>`).join('\n');

  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`);
});

module.exports = router;
module.exports.notFound = notFound; // server.js: any address nothing else answers
