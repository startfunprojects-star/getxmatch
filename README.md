# getxmatch

A lightweight social networking web app, open to all ages. Built to be simple to
self-host on a single VPS: no external database or storage service required.

## Features

- **Sign up / log in** with a terms checkbox and **email OTP
  verification** — a 6-digit code is emailed on signup and the account is only
  created once the code is entered. Passwords are hashed (bcrypt); sessions use
  a signed httpOnly JWT cookie. Signup asks only for a username, email and
  password; profile setup, right after it, requires the member's **minimum
  education** (School, Graduate, Masters, PhD, Post Doc), **education stream**
  (Arts, Commerce, Science (Math), Science (Biology)) and **working status**
  (Student, Working, Working Student); they're stored on the account, shown on
  the profile and editable in the profile editor. Joining from a quiz or poll
  page returns the member to that page (`/?next=`).
- **Account settings** (⚙️ Account in the menu, or on your own profile):
  - **Forgot password** — "Forgot password?" on the login page emails a
    6-digit code to the account's address; entering it with a new password
    sets it. Members created by the admin without an email ask the admin.
  - **Change password** (needs the current one) and **change or add an email**
    (confirmed with a code sent to the new address; the old address is told).
    A password change or reset signs the member out on every other device
    (`users.token_version` is part of every login token).
  - **Download my data** — a .zip of the account, profile, points, friends,
    messages, posts, blogs, quiz/poll activity, photos, reels and voice notes.
  - **Delete my account** — password + typing DELETE. Removes every row
    (foreign-key cascades) and the member's uploaded files. The admin's delete
    button now removes the files too.
  - **Parent controls** for members under 18 — the member adds a parent's
    email; the parent confirms from the emailed link and then manages
    everything from a private page (`/guardian/<token>`, linked from every
    email): approve or decline new friends (the friendship waits with status
    `guardian` until they do), a weekly summary email of activity counts (never
    message contents), and removing the link. The member can only *ask* to
    remove an active link. Controls stop applying at 18.
- **Admin dashboard** at `/admin` — lists every user with a live green
  online/offline indicator, lets the admin create users **without** an email
  address (username + password), and delete users. The admin password is set
  and reset only via a **single-use link emailed to `ADMIN_EMAIL`**; each new
  request invalidates the previous link.
- **Rich profiles** — created *after* signup. **Gender, date of birth (no
  minimum age), and country are required**; everything else is optional: state
  and city (cascading pickers — after the country pick a state, then a city, or
  type the city if it isn't listed; data from `country-state-city`), an "About
  me", **up to 10 areas of interest** from ~80 grouped choices, and education
  (school student, graduate, researcher, …). Each profile also has a display
  picture and a **gallery of photos and reels with no limit on how many**.
  **Reels** are short videos (MP4, MOV or WEBM, **max 1 minute**, up to 50 MB
  each): they show in the gallery with a colored gradient border and a length
  badge, and play right inside the photo viewer, where they take reactions and
  comments like photos. Length is checked in the browser before upload and again
  on the server from the file's own headers — including browser recordings,
  which store their length differently (no ffmpeg needed). Reels aren't shared
  to the Highway. Profile images and reels are stored on the server.
- **In-app camera** — a **📷 Camera** button on your profile (header and
  gallery) opens the device camera to **take a photo** or **record a reel** with
  the **microphone on**, so members can talk while recording; recording stops
  by itself at 1 minute, and the front/back camera can be switched. Before
  posting (from the camera or from a picked file) members can add a **caption
  with #tags**, a **location** (typed, or "Use my location", which turns the
  device's position — rounded to ~1 km — into the nearest town; only the place
  name is kept), and **background music**. The five music tracks are composed
  live in the browser (`public/js/music.js`), so they're original and
  royalty-free. Music picked while recording is mixed into the reel together
  with the voice; music on a photo (or an uploaded reel) plays while it's open
  in the viewer, with a mute button.
- **Referrals** — every member has a fixed referral code (it can't be changed),
  shown on their own profile with a **Refer** button that shares a sign-up link
  (`/?ref=CODE`) just like the profile Share button. When someone joins with the
  code, the referrer earns **4 points** and the new member **2 points**. The
  admin dashboard's **Referrals** tab switches all referral buttons, codes and
  links on or off (points already earned are kept) and lists top referrers.
- **Ratings, comments & friends** — other users can leave a **1–5 star rating**
  and **public comments** on a profile, and send **friend requests**
  (request → accept/decline → unfriend). The friends list is public.
- **Everything on a profile is publicly visible except the email address**,
  which is never returned by the profile or browse APIs — it's only visible to
  the account owner and the admin dashboard.
- **NSFW filter** — every image and video a member uploads (profile picture,
  gallery photos and reels, picture buffer, GIFs, Recent Activity and Highway
  images) and every image or video sent as a chat file is checked by
  [NSFWJS](https://github.com/infinitered/nsfwjs) running locally in a worker
  thread (`src/nsfw.js`, WebAssembly backend). Animated images are checked on
  up to 4 frames and videos on 8 frames spread across the clip (extracted with
  the bundled `ffmpeg-static`, or `FFMPEG_PATH`). Anything that looks
  pornographic or sexually explicit is rejected (uploads are deleted, chat
  files are not delivered). Nothing is sent to an outside service. Tune or
  disable it with `NSFW_FILTER`, `NSFW_THRESHOLD` and `NSFW_SEXY_THRESHOLD`.
  To check files uploaded before the filter existed, run `npm run nsfw-scan`
  (report only) or `npm run nsfw-scan -- --quarantine` (moves flagged files to
  `data/quarantine/`, which stops them being served).
- **Age wall** — members under 18 (by date of birth) and adults can't contact
  each other: no friend or group requests, chat, gifts, follows, ratings,
  comments or reactions between them, and their profiles show
  "Age-restricted" instead of the friend button (`src/relations.js`).
- **Real-time 1:1 chat** over WebSockets (Socket.IO). Text history is saved so
  conversations persist across sessions.
- **File sharing in chat** — files are **relayed live and never stored** on the
  server (not on disk, not in the database; for the NSFW check a video is held
  briefly in `/dev/shm`, which is RAM). If the recipient is offline the
  file is simply not delivered. Only text messages are persisted.
- **Browse & search** other users.
- **Quizzes, Polls & Blogs** — admin-authored content users can engage with:
  take quizzes (auto-graded, attempts recorded), vote in polls (live tallies),
  and read blog posts. All are created/edited/deleted from the admin dashboard.
- **Events** — prize quizzes (`/events`, `src/contests.js`). Each has a pool of
  questions; every member gets one entry with its own random draw, under the
  same full-screen and camera rules as a quiz. An event has a start and end
  time, prizes by rank, sponsor details and **its own leaderboard** (points,
  then the faster time); its points never count toward Kings & Queens. The admin
  dashboard's **Events** tab creates events (questions can be pasted in bulk),
  lists every entry with contact details and warning signs, disqualifies
  entries, and announces the results, which notifies the winners. Prizes are
  sent by the admin; the site moves no money. In the code these are "contests",
  because `/api/events` and `admin_events` are the Recent Activity feed.
- **Highway** — each member's **recommended feed**, and where members land
  after signing in. Any registered member can post text (a "statement"),
  photos/videos and/or links (YouTube videos embed inline; Instagram/Facebook
  and other links render as rich links). Each post shows who posted it, and
  viewers can send that person a friend request straight from the post. The
  feed is ranked per member from the newest 500 posts (`recommend()` in
  `src/highway.js`): posts mentioning their **areas of interest** (or topics of
  posts they have **liked**), posts by people they **follow / are connected
  with / have liked before**, people **near** them (shared interests, same
  country, same decade), plus how much a post is liked and commented on, minus
  a point per 12 hours of age. A post is only shown when at least one personal
  signal links it to the member; their own and admin-pinned posts always show.
  Each card says why it was picked ("Because you like Music"). An image shared
  on Recent Activity is also posted to the Highway automatically (as a copy).
  Posts are **kept permanently** — the feed shows the top 100 — and new ones
  arrive live over the socket. There's a **public, read-only `/highway` page**
  (linked from the homepage menu) showing the newest 100 so logged-out visitors
  can browse posts too. From the admin dashboard's **Highway** tab, the admin
  can **delete any post** and **pin a post to a fixed position 1–10** — pinned
  posts show first everywhere.
- **Timeline** — every profile has an Instagram-style timeline grid with
  **All / Photos / Reels / Statements / Milestones / Activity** tabs: the
  member's gallery photos and reels, all of their Highway posts, the life and
  career **milestones** they add (new job, education, relationship,
  achievement, move, travel…, each with an optional date and story) and their
  quiz/poll activity (can be switched off), newest first. Tapping an item
  opens it; owners post statements and add/edit/delete milestones right there.
  Each member picks **who can see their timeline** — Everyone, Followers &
  friends, Friends only, Specific people (an include list) or Only me — plus
  an "always hide from" list. The server enforces it on every timeline read
  (profile gallery, the member's posts list, milestones/activity, gallery
  photo reactions/comments, Recent Activity gallery updates); everyone else
  sees "This timeline is private". Gallery items also keep their
  follower/friend access rules, and posts shared on the Highway still appear
  on the Highway itself (src/timeline.js).
- **Leaderboards** — **Kings & Queens** (highlighted in gold) ranks every
  member by overall points, built from their ratings, friends, quiz activity
  and more. Every quiz belongs to one category the admin picks — **The Grand
  Polymath**, **The Think Tank**, **The Wordsmith**, **The Knowledge Vault** or
  **Others** — and each category except Others has its own board, ranked by the latest attempt at each of
  its quizzes minus the penalties taken on them (`src/points.js`,
  `src/quizCategories.js`). Points have no floor and can go negative: a quiz
  stopped for leaving full screen costs 10, and **every reattempt
  costs 30 points for a standard quiz or 10 for a compatibility quiz as soon as
  it starts** (resuming an unfinished attempt is free; the latest attempt counts). Users can send a **friend request** to
  anyone directly from a leaderboard.
- **Recent Events** — a unified activity feed aggregating new friendships,
  recent chats and quiz attempts, plus **admin-curated announcements**. Friend
  requests can be sent inline from the feed. The admin dashboard's
  **Activity** tab lists the whole feed: the admin can **delete** any item (a
  shared image or announcement is deleted for good; other items are hidden from
  the feed while the underlying friendship, chat or quiz attempt is kept) and
  **block** any member involved for a chosen number of hours or days (up to
  365), with a reason shown to them. A blocked member is signed out of open
  tabs immediately; blocks can be lifted early from the same tab.
- **Friend requests inbox** — a **Requests** view shows how many friend
  requests you've received and from whom, lets you open each requester's
  profile, and accept or decline. A live badge in the sidebar shows the count.
- **Section addresses** — every section, profile and chat in the signed-in app
  has its own address (`/#polls`, `/#u/asha`, `/#blogs/12`), so refresh, Back
  and copied links work. `/polls` and `/quizzes` themselves are the public pages.
- **Admin content management** — a tabbed `/admin` dashboard manages Users,
  Quizzes, Polls, Blogs and Recent Events, and shows a read-only Leaderboard.
- **Advertisements** — the admin can place image banners (with click tracking)
  or ad-network script/HTML snippets into named slots: header, footer, both
  sidebars and between items on the quizzes/polls/blogs pages **and, as a
  separately-targeted group, the Highway feed**, after every 20 messages in a
  chat, and after every 15 items in the live-activity feed. Script
  ads run inside a **sandboxed same-origin iframe** (served with its own
  permissive CSP) so ad code can never read the page, cookies or user data —
  the main app keeps its strict `script-src 'self'` policy. The Ads tab shows
  clicks per placement for today / 7 days / 30 days / all-time, plus the total.
  (Image-ad clicks are tracked via a redirect; script/ad-network ads report
  their own clicks in the network's dashboard.)

- **Search-engine friendly** — public content is server-rendered and crawlable
  even though the app itself is an SPA. Quizzes, polls and blog posts each get a
  real HTML page with canonical URLs, Open Graph/Twitter cards and JSON-LD
  structured data (`Quiz`, `Question`, `BlogPosting`, `FAQPage`, `HowTo`,
  `BreadcrumbList`, `Organization`, `WebSite`). There are crawlable **About,
  How-it-works, Safety, FAQ, Privacy and Terms** pages, a site **search** page,
  a default social-share image, a web-app manifest, and auto-generated
  **`/sitemap.xml`** + **`/robots.txt`**. Personal member profiles are kept out
  of the index by design. Set `PUBLIC_URL` (and optionally `TWITTER_HANDLE` /
  `SOCIAL_LINKS`) so every absolute URL and tag points at your real domain.

### Organization leaderboards (colleges, universities, companies)

The admin adds an organization under **Admin → Organizations** and picks its
page address (`srhu` → `getxmatch.com/srhu`). Each one gets a **member code** and a
**signup key**:

- Members type the member code in **Edit profile → College / University /
  Company code**. It's private (never shown to other members) and can be changed
  or cleared any time.
- The organization's staff open `getxmatch.com/<address>` and register as the
  institution's authorised representative (designation, department, official
  email, signup key, confirmation). The first account becomes the dashboard
  *owner*. They see stats, a podium and
  overall + per-quiz-category leaderboards of only their linked members, with
  search, sorting and CSV download. They can remove someone who used the code
  but doesn't belong, and the owner manages colleagues' accounts.
- Code: `src/orgs.js`, `src/routes/org.js`, `public/org.html`, `public/js/org.js`.
  Page addresses can't reuse the site's own paths (`/quizzes`, `/blog`, …); old
  `/org/<address>` links redirect. Locally, open `http://localhost:3000/<address>`.

## Tech

Node.js · Express · Socket.IO · SQLite (Node's built-in `node:sqlite`, no native
build) · vanilla JS frontend. Schema changes are applied automatically at
startup — no manual migration step.

## Project layout

```
server.js              app entry (Express + Socket.IO)
src/
  config.js            env-driven config
  db.js                SQLite schema + auto-migrations
  profileFields.js     allowed values for profile dropdowns + age helper
  profileData.js       builds the full profile (fields, rating, comments, friends)
  auth.js              JWT cookie auth helpers
  upload.js            multer image uploads (profile/gallery only)
  socket.js            live chat + ephemeral file relay
  routes/              auth, profile, users, social, admin, content,
                       leaderboard, events REST endpoints
public/                static SPA (HTML/CSS/JS)
deploy/                systemd unit + nginx example
data/                  SQLite DB   (gitignored, created at runtime)
uploads/               profile & gallery images (gitignored)
```

## Run locally

```bash
npm install
cp .env.example .env        # then edit JWT_SECRET
npm start
```

Open http://localhost:3000

## Deploy with Docker (recommended)

The repo ships a `Dockerfile` and `docker-compose.yml`. The image is based on
Node 24 (SQLite built in — no native build). The SQLite database and profile/
gallery images are kept in named volumes so they survive restarts and rebuilds.
Chat-shared files are never written to disk, so nothing about them is persisted.

On your VPS:

```bash
# 1. Get the code
git clone https://github.com/startfunprojects-star/getxmatch.git
cd getxmatch

# 2. Create a .env with a strong secret (used by docker-compose)
echo "JWT_SECRET=$(openssl rand -hex 48)" > .env

# 3. Build and run
docker compose up -d --build

# Check it
docker compose ps
docker compose logs -f app
```

The app is now on port 3000. Manage it with:

```bash
docker compose restart app      # restart
docker compose down             # stop (volumes are kept)
docker compose up -d --build    # apply an update after `git pull`
```

### Updating

```bash
git pull
docker compose up -d --build
```

### HTTPS

Run a reverse proxy in front for TLS and WebSocket upgrade — either use the
`deploy/nginx.conf.example` on the host, or point an existing Caddy/Traefik/nginx
container at `http://getxmatch:3000`. `NODE_ENV=production` sets secure cookies,
which require the app to be reached over HTTPS.

## Deploy on your VPS without Docker (pull from GitHub)

Assumes Ubuntu/Debian with **Node.js 24+** installed (for built-in SQLite).

```bash
# 1. Get the code
sudo mkdir -p /var/www && cd /var/www
sudo git clone https://github.com/startfunprojects-star/getxmatch.git
cd getxmatch

# 2. Install production dependencies
sudo npm ci --omit=dev        # (or: npm install --omit=dev)

# 3. Configure
sudo cp .env.example .env
# Generate a strong secret and paste it into .env as JWT_SECRET:
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
# Set NODE_ENV=production in .env

# 4. Run as a service
sudo cp deploy/getxmatch.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now getxmatch
sudo systemctl status getxmatch

# 5. Reverse proxy + HTTPS (recommended)
sudo cp deploy/nginx.conf.example /etc/nginx/sites-available/getxmatch
sudo ln -s /etc/nginx/sites-available/getxmatch /etc/nginx/sites-enabled/
# edit the server_name, then:
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d your-domain.com
```

> `NODE_ENV=production` enables secure cookies, which require HTTPS. Terminate
> TLS at nginx (step 5) before switching to production.

### Updating to a new version

```bash
cd /var/www/getxmatch
sudo git pull
sudo npm ci --omit=dev
sudo systemctl restart getxmatch
```

## Configuration (.env)

| Variable          | Purpose                                             |
|-------------------|-----------------------------------------------------|
| `PORT`            | Port the app listens on (default 3000)              |
| `JWT_SECRET`      | Secret for signing auth cookies — **required** in prod |
| `NODE_ENV`        | `production` enables secure cookies                 |
| `MAX_UPLOAD_MB`   | Max profile/gallery image size (default 5)          |
| `MAX_REEL_MB`     | Max gallery reel (video) size in MB (default 50)    |
| `MAX_CHAT_FILE_MB`| Max live chat file size (default 15)                |
| `PUBLIC_URL`      | Public base URL, used for links inside emails (e.g. `https://getxmatch.com`) |
| `ADMIN_EMAIL`     | Where the admin set/reset link is sent (default `contact@getxmatch.com`) |
| `OTP_TTL_MIN`     | Signup OTP lifetime in minutes (default 10)         |
| `OTP_MAX_ATTEMPTS`| Wrong-code attempts before the OTP is discarded (default 5) |
| `ADMIN_RESET_TTL_MIN` | Admin reset-link lifetime in minutes (default 60) |
| `SMTP_HOST`       | SMTP server (default `smtp.hostinger.com`)          |
| `SMTP_PORT`       | SMTP port (default 465)                             |
| `SMTP_SECURE`     | `true` for port 465, `false` for 587 (default true) |
| `SMTP_USER`       | SMTP mailbox login. **If blank, OTPs/links are printed to the server log instead of emailed.** |
| `SMTP_PASS`       | SMTP mailbox password                               |
| `MAIL_FROM`       | `From:` header, e.g. `getxmatch <contact@getxmatch.com>` |
| `TURN_URLS`       | Optional TURN server(s) for video calls, comma-separated (e.g. `turn:turn.example.com:3478`). Without one, calls use public STUN only and may fail behind strict NATs. |
| `TURN_USERNAME` / `TURN_CREDENTIAL` | Credentials for the TURN server |
| `GOOGLE_SAFE_BROWSING_KEY` | Optional. Links in posts, messages, comments and profiles are always screened for phishing tricks; with this key they're also checked against Google Safe Browsing's live phishing/malware lists. |
| `BLOCKED_LINK_DOMAINS` | Optional comma-separated domains that may never be posted (e.g. `scam-site.com,bad.xyz`) |

### Email & the admin account

Both the signup OTP and the admin set/reset link are sent over SMTP. **Until
`SMTP_USER`/`SMTP_PASS` are set, the app does not send real email — it prints the
message (OTP code / reset link) to the server log** (`journalctl -u getxmatch`),
which is handy for testing.

To set the **first admin password**: go to `/admin`, click *"Email me a
set-password link"*, then open the link that arrives at `ADMIN_EMAIL` (or, before
SMTP is configured, copy it from the server log) and choose a password. Requesting
a new link at any time invalidates the previous one.

## Notes & next steps

This is a compact foundation. If you take it toward real production traffic,
consider: email verification, password reset, content moderation/reporting,
blocking users, and a backup strategy for `data/` and `uploads/`.
