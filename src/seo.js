'use strict';

// Server-side rendering helpers for the public, crawlable pages (quizzes,
// polls, blogs). These pages exist purely so search engines and social-media
// unfurlers can read real content and metadata — the logged-in experience is
// still the SPA. Every field the admin fills under "On-page SEO" is honoured
// here, with sensible fallbacks derived from the content itself.

const config = require('./config');
const settings = require('./settings');

const SITE_NAME = 'getxmatch';
const SITE_TAGLINE = 'A lightweight social space — profiles, galleries, quizzes, polls and real-time chat.';
const DEFAULT_OG_TYPE = 'website';

// The home page's default <title>, used when the admin hasn't set a site-wide
// meta title. Mirrors the static title baked into public/index.html.
const DEFAULT_HOME_TITLE = 'getxmatch — profiles, quizzes, polls & real-time chat';

// Brand assets (served from /public) — the brain / neural-network mark. The OG
// cover is the fallback social-share image used whenever a page has no image of
// its own; the logo feeds the Organization structured data. PNG, because
// Facebook, WhatsApp, X and LinkedIn don't render SVG share images (the .svg
// sources sit next to them). Both are site-relative and made absolute below.
const SITE_LOGO = '/assets/icon-512.png';
const SITE_OG_IMAGE = '/assets/og-cover.png';

// Optional social presence for the Organization `sameAs` and the Twitter card
// `site` handle. Configured via env as a per-deployment fallback; the admin's
// site-wide SEO settings (below) take precedence when set.
const ENV_TWITTER_HANDLE = (process.env.TWITTER_HANDLE || '').trim();
const ENV_SOCIAL_LINKS = (process.env.SOCIAL_LINKS || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

// Live, admin-editable site-wide SEO defaults, merged over the brand constants
// above. Every page (home + content + informational) draws its site name,
// tagline, social-share image, Twitter handle and Organization profile links
// from here, so the admin's "On-page SEO" settings apply application-wide.
function siteConfig() {
  const s = settings.getSiteSeo() || {};
  const socialLinks = Array.isArray(s.socialLinks) && s.socialLinks.length
    ? s.socialLinks
    : ENV_SOCIAL_LINKS;
  return {
    settings: s,
    name: (s.siteName || '').trim() || SITE_NAME,
    tagline: (s.metaDescription || '').trim() || SITE_TAGLINE,
    ogImage: (s.ogImage || '').trim() || SITE_OG_IMAGE,
    ogType: (s.ogType || '').trim() || DEFAULT_OG_TYPE,
    twitterSite: (s.twitterSite || '').trim() || ENV_TWITTER_HANDLE,
    twitterCreator: (s.twitterCreator || '').trim(),
    facebookAppId: (s.facebookAppId || '').trim(),
    themeColor: (s.themeColor || '').trim() || '#0f1117',
    socialLinks,
  };
}

// HTML-escape text for safe interpolation into markup.
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Escape a value for use inside an HTML attribute (quotes matter most).
function escAttr(s) {
  return esc(s);
}

// Turn a site-relative path into an absolute URL using the configured base.
function absUrl(pathname) {
  if (!pathname) return config.publicUrl;
  if (/^https?:\/\//i.test(pathname)) return pathname;
  return config.publicUrl + (pathname.startsWith('/') ? '' : '/') + pathname;
}

// A URL-friendly slug (mirrors the admin slugify so canonical links match).
function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

// Canonical path for a content item: /<base>/<id>/<slug>. The id guarantees a
// unique, always-resolvable URL; the slug carries the keywords for SEO.
function itemPath(base, id, slugSource) {
  const slug = slugify(slugSource);
  return `/${base}/${id}${slug ? '/' + slug : ''}`;
}

// Truncate a plain-text string to `n` chars on a word boundary, adding an
// ellipsis. Used to build meta descriptions from body text.
function summarize(text, n = 160) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (t.length <= n) return t;
  return t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…';
}

// Merge an admin-provided SEO object with fallbacks derived from the content.
// Returns a flat, ready-to-render descriptor.
//   seo            the parsed `seo` JSON blob (may be {})
//   canonicalPath  site-relative canonical path for this page
//   title/desc     content-derived fallbacks
//   image          site-relative or absolute fallback image (optional)
//   type           OG type (website / article)
//   ogUrl          optional og:url when it should differ from the canonical
//                  (a poll share link carries ?r=<results version> so each
//                  share is a fresh object for Facebook / LinkedIn caches)
function resolveSeo(seo, { canonicalPath, title, description, image, type, ogUrl }) {
  seo = seo || {};
  const cfg = siteConfig();
  const siteName = cfg.name;
  const metaTitle = (seo.metaTitle || title || siteName).slice(0, 70);
  const fullTitle = metaTitle === siteName ? siteName : `${metaTitle} · ${siteName}`;
  const metaDescription = (seo.metaDescription || description || cfg.tagline).slice(0, 320);
  const canonical = absUrl(seo.canonicalUrl || canonicalPath);
  // Fall back to the site-wide social cover so every page shares a rich preview.
  const rawImage = seo.ogImage || seo.twitterImage || image || cfg.ogImage;
  const ogImage = rawImage;
  return {
    title: fullTitle,
    metaTitle,
    siteName,
    description: metaDescription,
    keywords: seo.metaKeywords || '',
    canonical,
    ogUrl: ogUrl ? absUrl(ogUrl) : canonical,
    noindex: !!seo.noindex,
    nofollow: !!seo.nofollow,
    ogTitle: seo.ogTitle || metaTitle,
    ogDescription: seo.ogDescription || metaDescription,
    ogType: seo.ogType || type || cfg.ogType,
    ogImage: ogImage ? absUrl(ogImage) : '',
    twitterCard: seo.twitterCard || (ogImage ? 'summary_large_image' : 'summary'),
    twitterSite: cfg.twitterSite,
    twitterCreator: cfg.twitterCreator,
    facebookAppId: cfg.facebookAppId,
    twitterTitle: seo.twitterTitle || seo.ogTitle || metaTitle,
    twitterDescription: seo.twitterDescription || seo.ogDescription || metaDescription,
    twitterImage: (seo.twitterImage || ogImage) ? absUrl(seo.twitterImage || ogImage) : '',
  };
}

// Build the <head> meta block from a resolved SEO descriptor.
function headTags(s) {
  const robots = [s.noindex ? 'noindex' : 'index', s.nofollow ? 'nofollow' : 'follow'].join(', ');
  const siteName = s.siteName || SITE_NAME;
  const tags = [
    `<title>${esc(s.title)}</title>`,
    `<meta name="description" content="${escAttr(s.description)}" />`,
    s.keywords ? `<meta name="keywords" content="${escAttr(s.keywords)}" />` : '',
    `<meta name="robots" content="${robots}" />`,
    `<link rel="canonical" href="${escAttr(s.canonical)}" />`,
    // Open Graph — Facebook, Instagram, Reddit, WhatsApp, LinkedIn, Slack, …
    `<meta property="og:site_name" content="${escAttr(siteName)}" />`,
    `<meta property="og:title" content="${escAttr(s.ogTitle)}" />`,
    `<meta property="og:description" content="${escAttr(s.ogDescription)}" />`,
    `<meta property="og:type" content="${escAttr(s.ogType)}" />`,
    `<meta property="og:url" content="${escAttr(s.ogUrl || s.canonical)}" />`,
    s.ogImage ? `<meta property="og:image" content="${escAttr(s.ogImage)}" />` : '',
    s.ogImage ? `<meta property="og:image:alt" content="${escAttr(s.ogTitle)}" />` : '',
    s.ogImage ? `<meta property="og:image:width" content="1200" />` : '',
    s.ogImage ? `<meta property="og:image:height" content="630" />` : '',
    `<meta property="og:locale" content="en_US" />`,
    s.facebookAppId ? `<meta property="fb:app_id" content="${escAttr(s.facebookAppId)}" />` : '',
    // Twitter / X
    `<meta name="twitter:card" content="${escAttr(s.twitterCard)}" />`,
    s.twitterSite ? `<meta name="twitter:site" content="${escAttr(s.twitterSite)}" />` : '',
    s.twitterCreator ? `<meta name="twitter:creator" content="${escAttr(s.twitterCreator)}" />` : '',
    `<meta name="twitter:title" content="${escAttr(s.twitterTitle)}" />`,
    `<meta name="twitter:description" content="${escAttr(s.twitterDescription)}" />`,
    s.twitterImage ? `<meta name="twitter:image" content="${escAttr(s.twitterImage)}" />` : '',
    s.twitterImage ? `<meta name="twitter:image:alt" content="${escAttr(s.twitterTitle)}" />` : '',
  ];
  return tags.filter(Boolean).join('\n  ');
}

// One or more JSON-LD blocks.
function jsonLdTag(obj) {
  if (!obj) return '';
  const arr = Array.isArray(obj) ? obj : [obj];
  return arr
    .filter(Boolean)
    .map((o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`)
    .join('\n  ');
}

// A BreadcrumbList JSON-LD from [{name, path}] crumbs.
function breadcrumbLd(crumbs) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: crumbs.map((c, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: c.name,
      item: absUrl(c.path),
    })),
  };
}

// Organization structured data — logo + optional social profiles. Emitted on
// the home page so Google can build a Knowledge-Graph entry for the brand.
function organizationLd() {
  const cfg = siteConfig();
  const org = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: cfg.name,
    url: absUrl('/'),
    logo: absUrl(SITE_LOGO),
    description: cfg.tagline,
  };
  if (cfg.socialLinks.length) org.sameAs = cfg.socialLinks;
  return org;
}

// WebSite structured data with a Sitelinks Search Box action, so Google can
// surface an in-site search field under the brand result.
function websiteLd() {
  const cfg = siteConfig();
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: cfg.name,
    url: absUrl('/'),
    description: cfg.tagline,
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: absUrl('/search?q={search_term_string}') },
      'query-input': 'required name=search_term_string',
    },
  };
}

// Extract a YouTube video id from a watch/share/embed URL, or null.
function youtubeId(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    if (host === 'youtu.be') return u.pathname.slice(1).split('/')[0] || null;
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      if (u.pathname === '/watch') return u.searchParams.get('v');
      const mm = u.pathname.match(/^\/(embed|shorts|v)\/([^/?#]+)/);
      if (mm) return mm[2];
    }
  } catch (_e) { /* not a url */ }
  return null;
}

// Safely render a user-authored post body to HTML: everything is escaped, URLs
// become links, and YouTube / image / video links are embedded below the text.
function renderUserText(text) {
  const URL_RE = /\bhttps?:\/\/[^\s<>"']+/gi;
  const str = String(text == null ? '' : text);
  let html = '';
  let last = 0;
  let m;
  const embeds = [];
  while ((m = URL_RE.exec(str)) !== null) {
    const url = m[0];
    html += esc(str.slice(last, m.index));
    html += `<a href="${escAttr(url)}" target="_blank" rel="nofollow noopener">${esc(url)}</a>`;
    last = m.index + url.length;
    const yt = youtubeId(url);
    if (yt) {
      embeds.push(`<iframe class="hw-embed" src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(yt)}" title="YouTube video" referrerpolicy="strict-origin-when-cross-origin" allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen loading="lazy"></iframe>`);
    } else if (/\.(jpe?g|png|gif|webp|bmp|svg)(\?|#|$)/i.test(url)) {
      embeds.push(`<a href="${escAttr(url)}" target="_blank" rel="noopener"><img class="hw-media-img" src="${escAttr(url)}" alt="" loading="lazy" /></a>`);
    } else if (/\.(mp4|webm|ogg|mov|m4v)(\?|#|$)/i.test(url)) {
      embeds.push(`<video class="hw-media-video" src="${escAttr(url)}" controls preload="metadata"></video>`);
    }
  }
  html += esc(str.slice(last));
  html = html.replace(/\n/g, '<br />');
  return `<div class="hw-text">${html}</div>` + (embeds.length ? `<div class="hw-embeds">${embeds.join('')}</div>` : '');
}

// Visible breadcrumb trail markup.
function breadcrumbHtml(crumbs) {
  const parts = crumbs.map((c, i) =>
    i === crumbs.length - 1
      ? `<span aria-current="page">${esc(c.name)}</span>`
      : `<a href="${escAttr(c.path)}">${esc(c.name)}</a>`
  );
  return `<nav class="crumbs" aria-label="Breadcrumb">${parts.join('<span class="sep">›</span>')}</nav>`;
}

// The shared inline stylesheet for public pages — small, fast, theme-aware, and
// independent of the app's large SPA stylesheet.
const PAGE_CSS = `
:root{color-scheme:light;--bg:#f6f3ea;--bg2:#fffdf8;--bg3:#efe9dc;--text:#1d2433;--muted:#5a6273;--border:#e2d9c6;--accent:#1f4e8c;--accent2:#8c2f39;--gold:#b08d3c;--grad:linear-gradient(135deg,#2a5ea8,#173a6b);--vote-male:#3b6fb6;--vote-female:#b5487a;--vote-other:#8a8f9a;--serif:'Iowan Old Style','Palatino Linotype',Palatino,'Book Antiqua',Georgia,'Times New Roman',serif}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#0e141d;--bg2:#151d29;--bg3:#1c2634;--text:#ece6d8;--muted:#a6adba;--border:#283447;--accent:#8fb4ec;--accent2:#d7a4a9;--gold:#d6b264;--grad:linear-gradient(135deg,#2f62ad,#1d4278);--vote-male:#6f9fe3;--vote-female:#d98bb0;--vote-other:#9aa3b5}}
*{box-sizing:border-box}
::selection{background:color-mix(in srgb,var(--accent) 24%,transparent);color:var(--text)}
*{scrollbar-width:thin;scrollbar-color:var(--border) transparent}
:focus-visible{outline:none;box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 75%,transparent);border-radius:8px}
body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',Roboto,Helvetica,Arial,'Apple Color Emoji','Segoe UI Emoji',sans-serif;color:var(--text);line-height:1.65;-webkit-font-smoothing:antialiased;
  background:radial-gradient(1100px 620px at 100% -8%,color-mix(in srgb,var(--accent) 6%,transparent),transparent 60%),radial-gradient(900px 520px at -8% 112%,color-mix(in srgb,var(--gold) 7%,transparent),transparent 60%),var(--bg);background-attachment:fixed}
a{color:var(--accent);text-decoration:none;transition:color .15s}a:hover{text-decoration:underline}
.wrap{max-width:840px;margin:0 auto;padding:0 20px}
header.site{border-bottom:1px solid var(--border);background:color-mix(in srgb,var(--bg2) 78%,transparent);position:sticky;top:0;z-index:20;backdrop-filter:saturate(1.4) blur(10px);-webkit-backdrop-filter:saturate(1.4) blur(10px)}
header.site .wrap{display:flex;align-items:center;justify-content:space-between;height:62px;gap:16px}
.brand{font-family:var(--serif);font-weight:700;font-size:22px;letter-spacing:.1px;color:var(--text)}.brand .x{color:var(--accent2);font-style:italic}
nav.top{margin-left:auto}nav.top a{color:var(--muted);font-weight:600;margin-left:18px;font-size:15px}
nav.top a:hover{color:var(--text);text-decoration:none}
/* Log in / Join free (or Open app, when signed in). */
.acct{display:flex;align-items:center;gap:16px;flex:none;margin-left:6px}.acct a{font-weight:600;font-size:15px;white-space:nowrap}.acct a:hover{text-decoration:none}
.acct a.join{background:var(--grad);color:#fff;font-weight:700;padding:8px 18px;border-radius:999px}.acct a.join:hover{filter:brightness(1.1)}
/* Phones: brand and account buttons on the first row, the links beneath it in tidy left-aligned rows. */
@media (max-width:760px){header.site .wrap{flex-wrap:wrap;height:auto;padding-top:10px;padding-bottom:4px;row-gap:2px}nav.top{order:3;display:flex;flex-wrap:wrap;gap:0 16px;width:100%;margin-left:0}nav.top a{margin-left:0;font-size:14px;padding:11px 0;white-space:nowrap}.acct a{padding:8px 0}}
main{padding:28px 0 56px}
h1,h2,h3{font-family:var(--serif);letter-spacing:0}
h1{font-size:34px;line-height:1.2;margin:.2em 0 .4em;font-weight:700}
h2{font-size:22px;margin:1.4em 0 .5em}
.lede{color:var(--muted);font-size:18px;margin:0 0 20px}
.crumbs{font-size:13px;color:var(--muted);margin-bottom:14px}
.crumbs a{color:var(--muted)}.crumbs .sep{margin:0 7px;opacity:.6}
.card{display:block;background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:18px 20px;margin:0 0 14px;box-shadow:0 1px 2px rgba(29,36,51,.06),0 6px 22px rgba(29,36,51,.08);transition:transform .16s ease,border-color .16s ease,box-shadow .16s ease}
a.card:hover{transform:translateY(-3px);border-color:color-mix(in srgb,var(--accent) 50%,var(--border));box-shadow:0 12px 32px rgba(29,36,51,.14);text-decoration:none}
.card h3{margin:0 0 6px;font-size:19px}.card h3 a{color:var(--text)}
.meta{color:var(--muted);font-size:13px;margin:0 0 8px}
.excerpt{margin:0;color:var(--text)}
.q{background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:14px 18px;margin:0 0 12px}
.q .prompt{font-weight:700;margin:0 0 8px}
.q ul{margin:0;padding-left:20px}.q li{margin:3px 0}
.opt{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--border)}
.opt:last-child{border-bottom:none}
.bar{height:8px;border-radius:6px;background:linear-gradient(90deg,var(--accent),var(--accent2));margin-top:4px}
.cta{display:inline-block;background:var(--grad);color:#fff;font-weight:700;padding:13px 24px;border-radius:999px;margin:18px 0;box-shadow:0 4px 14px color-mix(in srgb,var(--accent) 22%,transparent);transition:transform .16s ease,box-shadow .16s ease,filter .16s ease}
button.cta{border:0;font:inherit;font-weight:700;cursor:pointer}
.cta:hover{text-decoration:none;transform:translateY(-2px);box-shadow:0 8px 24px color-mix(in srgb,var(--accent) 30%,transparent);filter:brightness(1.08)}
.cover{width:100%;max-height:380px;object-fit:cover;border-radius:14px;margin:0 0 20px}
article.post{font-size:17px}article.post p{margin:0 0 1em}
article.post img{max-width:100%;height:auto;border-radius:10px}article.post iframe{width:100%;aspect-ratio:16/9;height:auto;border:0;border-radius:10px}article.post blockquote{margin:0 0 1em;padding:4px 16px;border-left:4px solid var(--border);color:var(--muted)}article.post pre{overflow:auto;padding:12px;border-radius:8px;background:var(--bg2)}article.post figure{margin:0 0 1em}article.post figcaption{font-size:14px;color:var(--muted);text-align:center}
.hw-blog{display:flex;flex-direction:column;gap:4px;margin-top:10px;color:inherit;text-decoration:none}.hw-blog span{color:var(--muted)}
footer.site{border-top:1px solid var(--border);color:var(--muted);font-size:13px;padding:24px 0;background:var(--bg2)}
footer.site .wrap{display:flex;flex-wrap:wrap;gap:14px;justify-content:space-between}
footer.site a{color:var(--muted)}
footer.site .fnav{line-height:2}
@media (max-width:760px){footer.site .fnav a{display:inline-block;padding:9px 0}}
.empty{color:var(--muted);padding:30px 0}
.prose h2{font-size:22px}.prose h3{font-size:18px;margin:1.2em 0 .4em}
.prose ul{padding-left:22px}.prose li{margin:6px 0}
.faq{background:var(--bg2);border:1px solid var(--border);border-radius:12px;padding:4px 18px;margin:0 0 12px}
.faq summary{cursor:pointer;font-weight:700;padding:12px 0;list-style:none}
.faq summary::-webkit-details-marker{display:none}
.faq summary::before{content:'＋';color:var(--accent);margin-right:10px;font-weight:800}
.faq[open] summary::before{content:'－'}
.faq .a{padding:0 0 14px;color:var(--muted)}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;margin:18px 0}
.hero{padding:14px 0 6px}
.hero .lede{font-size:20px;max-width:640px}
.updated{color:var(--muted);font-size:13px;margin:0 0 18px}
/* Advertisements */
.ad-slot{display:block;text-align:center;margin:22px auto;max-width:100%}
.ad-slot .ad-label{display:block;font-size:10px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);opacity:.7;margin:0 0 6px}
.ad-slot .ad-image{display:inline-block;line-height:0}
.ad-slot .ad-image img{max-width:100%;height:auto;border-radius:12px;border:1px solid var(--border)}
.ad-slot .ad-frame{max-width:100%;border-radius:12px;overflow:hidden;background:transparent}
.ad-header,.ad-footer{border:1px dashed var(--border);border-radius:14px;padding:12px}
.ad-content_inline{margin:18px auto}
/* Highway (public post pool) */
.hw-card{background:var(--bg2);border:1px solid var(--border);border-radius:16px;padding:16px 18px;margin:0 0 14px;box-shadow:0 1px 2px rgba(0,0,0,.2),0 10px 30px rgba(0,0,0,.12)}
.hw-card.pinned{border-color:color-mix(in srgb,var(--accent) 55%,var(--border))}
.hw-card-head{display:flex;align-items:center;gap:10px;margin:0 0 8px}
.hw-av{width:38px;height:38px;border-radius:50%;object-fit:cover;flex:none;background:var(--bg3)}
.hw-av-ph{display:grid;place-items:center;font-size:18px}
.hw-meta{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;min-width:0}
.hw-who{font-weight:700}.hw-handle{color:var(--muted);font-size:13px}
.hw-date{color:var(--muted);font-size:12px}
.hw-pin{margin-left:auto;font-size:12px;font-weight:700;color:var(--accent);white-space:nowrap}
.hw-text{white-space:normal;line-height:1.55;overflow-wrap:anywhere}
.hw-embeds{margin-top:10px;display:flex;flex-direction:column;gap:10px}
.hw-embed{width:100%;max-width:520px;aspect-ratio:16/9;height:auto;border:0;border-radius:12px}
.hw-media-img{max-width:100%;max-height:420px;border-radius:12px;border:1px solid var(--border)}
.hw-media-video{max-width:100%;border-radius:12px}
.hw-card-img{display:block;margin-top:12px;max-width:100%;max-height:460px;border-radius:12px;border:1px solid var(--border)}
/* Side-rail layout used when rail ads are present. */
.page-shell{display:block}
@media (min-width:1180px){
  .page-shell.has-rails{display:grid;grid-template-columns:1fr minmax(0,840px) 1fr;align-items:start;gap:20px;max-width:1320px;margin:0 auto}
  .page-shell.has-rails .wrap{max-width:840px;padding:0 12px}
  .page-shell .rail{position:sticky;top:80px;padding:0 8px}
  .page-shell .rail .ad-slot{margin:0 auto 20px}
}
@media (max-width:1179px){.page-shell .rail{display:none}}
`;

// Full HTML document for a public page.
//   seoDescriptor   from resolveSeo()
//   jsonLd          object/array for structured data
//   bodyHtml        the <main> inner markup (already escaped)
//   railLeft/railRight  optional ad markup for the side rails (wide screens)
//   signedIn        show "Open app" in the header instead of Log in / Join free
function renderDocument({ seoDescriptor, jsonLd, bodyHtml, railLeft, railRight, signedIn }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="theme-color" content="#f6f3ea" media="(prefers-color-scheme: light)" />
  <meta name="theme-color" content="#0e141d" media="(prefers-color-scheme: dark)" />
  ${headTags(seoDescriptor)}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="icon" href="/favicon-48.png" type="image/png" sizes="48x48" />
  <link rel="apple-touch-icon" href="/assets/apple-touch-icon.png" sizes="180x180" />
  <link rel="mask-icon" href="/favicon.svg" color="#1f4e8c" />
  <link rel="manifest" href="/site.webmanifest" />
  ${jsonLdTag(jsonLd)}
  <style>${PAGE_CSS}</style>
</head>
<body>
  <header class="site">
    <div class="wrap">
      <a class="brand" href="/">get<span class="x">x</span>match</a>
      <nav class="top">
        <a href="/highway">Highway</a>
        <a href="/quizzes">Quizzes</a>
        <a href="/events">Events</a>
        <a href="/polls">Polls</a>
        <a href="/blog">Blog</a>
        <a href="/how-it-works">How it works</a>
      </nav>
      <div class="acct">${signedIn
        ? '<a class="join" href="/">Open app</a>'
        : '<a href="/">Log in</a><a class="join" href="/?signup=1">Join free</a>'}</div>
    </div>
  </header>
  <main>
    <div class="page-shell${railLeft || railRight ? ' has-rails' : ''}">
      ${railLeft ? `<div class="rail rail-left">${railLeft}</div>` : ''}
      <div class="wrap">
${bodyHtml}
      </div>
      ${railRight ? `<div class="rail rail-right">${railRight}</div>` : ''}
    </div>
  </main>
  <footer class="site">
    <div class="wrap">
      <span>© ${new Date().getFullYear()} ${esc(SITE_NAME)} — a social space for everyone.</span>
      <nav class="fnav" aria-label="Footer">
        <a href="/highway">Highway</a> · <a href="/about">About</a> · <a href="/how-it-works">How it works</a> · <a href="/quizzes">Quizzes</a> · <a href="/events">Events</a> · <a href="/polls">Polls</a> · <a href="/blog">Blog</a> · <a href="/faq">FAQ</a> · <a href="/safety">Safety</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/sitemap.xml">Sitemap</a>
      </nav>
    </div>
  </footer>
  <script src="/js/protect.js" defer></script>
</body>
</html>`;
}

module.exports = {
  SITE_NAME,
  SITE_TAGLINE,
  SITE_LOGO,
  SITE_OG_IMAGE,
  DEFAULT_HOME_TITLE,
  siteConfig,
  esc,
  escAttr,
  absUrl,
  slugify,
  itemPath,
  summarize,
  resolveSeo,
  headTags,
  jsonLdTag,
  breadcrumbLd,
  breadcrumbHtml,
  organizationLd,
  websiteLd,
  renderUserText,
  renderDocument,
};
