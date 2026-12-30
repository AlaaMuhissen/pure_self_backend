<div align="center">

<img src="https://raw.githubusercontent.com/AlaaMuhissen/pure_self/main/public/ana_logo_2.jpeg" alt="Lubna Space logo" width="180" />

# Lubna Space · Backend API

**REST API for an Arabic mental wellness platform**

[![CI](https://github.com/AlaaMuhissen/pure_self_backend/actions/workflows/ci.yml/badge.svg)](https://github.com/AlaaMuhissen/pure_self_backend/actions/workflows/ci.yml)
[![Status](https://img.shields.io/badge/status-live-brightgreen?style=flat-square)](https://pure-self.vercel.app/)
[![Node](https://img.shields.io/badge/Node.js-20+-339933?style=flat-square&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&logo=typescript)](https://typescriptlang.org)
[![Express](https://img.shields.io/badge/Express-4-000000?style=flat-square&logo=express)](https://expressjs.com)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?style=flat-square&logo=supabase)](https://supabase.com)
[![Clerk](https://img.shields.io/badge/Auth-Clerk-6C47FF?style=flat-square)](https://clerk.com)

🌐 **[Live App](https://pure-self.vercel.app/)** · 💻 **[Frontend Repo](https://github.com/AlaaMuhissen/pure_self)**

</div>

---

## Overview

The API behind **Lubna Space**, a platform that connects Arabic-speaking women with mental health specialists and a self-development content library.

It handles authentication, content access control, reviews, booking with availability checks, specialist schedules and session reports, and admin operations. Data lives in PostgreSQL (Supabase); users authenticate with Clerk.

---

## Architecture

```
routes/       wiring: middleware + handler registration
controllers/  request/response: validation (Zod), auth checks, HTTP shape
services/     data access: SQL lives here
schemas/      Zod schemas
middleware/   Clerk guards + global error handler
libs/         storage uploads, Google Calendar, email, auth helpers
config/       environment-driven settings
db/           pg pool, Supabase client, transaction helper
```

- SQL is kept in the service layer. The one small exception is `routes/admin/admin.reviews.routes.ts`, a read-only admin query.
- Async errors are forwarded to one error handler (`express-async-errors`), so a failing query returns a JSON error instead of crashing the process.
- Multi-step writes run through `withTransaction`, which always rolls back on error and releases the connection.

### Access rules

| Who | Can |
|---|---|
| Anyone | List published content (preview fields only), read reviews and ratings, see specialists, see busy times for booking |
| Signed-in user | Full content when it's free, subscribed, or granted; review content she can access; book, view and cancel her own bookings; read her reports' recommendations |
| Specialist | Full content; manage her schedule, bookings, patients and session reports |
| Admin | Content CRUD, user subscriptions and per-content access, reviews moderation, landing page, specialists, bookings |

Booking rules (server-side): the specialist must exist and be available, the slot must be in the future, at most 3 hours long, and must not overlap an active booking or a schedule block. A user can hold at most 3 future pending bookings. Bookings for the same specialist are serialised with a row lock, so two people can't take the same slot.

---

## Tech Stack

| Technology | Purpose |
|---|---|
| Node.js 20 + TypeScript | Runtime + type safety |
| Express 4 | HTTP server and routing |
| PostgreSQL (Supabase) | Database (`pg` pool for SQL) |
| Supabase Storage | PDFs and cover images |
| Clerk | Authentication |
| Zod | Request validation |
| Multer | Multipart uploads |
| Google Calendar API | Calendar event on booking confirmation |
| Nodemailer | Confirmation emails with an ICS invitation |

---

## API Endpoints

No path prefix: routes are mounted at the root (for example `GET /content`).

### Public
| Method | Path | Description |
|---|---|---|
| `GET` | `/health` | Health check |
| `GET` | `/content` | Published content (`type`, `q`, `freeOnly`, `limit`, `offset`) |
| `GET` | `/content/ratings` | Average rating + count for every item |
| `GET` | `/content/:id` | Preview; full item + details when the caller has access |
| `GET` | `/content/:id/reviews` | Reviews + stats |
| `GET` | `/specialist` | Available specialists |
| `GET` | `/specialist/:userId` | Specialist public profile |
| `GET` | `/bookings/specialist/:id/day?date=` | Busy times for one day |
| `GET` | `/why-choose-us` | Consultation page cards |
| `GET` | `/landing/quote`, `/landing/why` | Landing page content |

### Signed in
| Method | Path | Description |
|---|---|---|
| `GET` | `/me` | Own profile (creates the user row on first sign-in) |
| `PATCH` | `/me` | Update name / username / image |
| `GET` | `/me/access` | Role + subscription |
| `GET` | `/me/content-access` | Content ids granted to me |
| `POST` | `/content/:id/reviews` | Add a review |
| `PUT` / `DELETE` | `/content/:id/reviews/mine` | Edit / delete own review |
| `POST` | `/progress` | Save progress for an item |
| `GET` | `/progress/continue` | Continue where I left off |
| `GET` | `/progress/:contentId` | Progress for one item |
| `GET` | `/progress/:contentId/history` | Progress timeline |
| `POST` | `/bookings` | Book a session |
| `GET` | `/bookings/my` | My bookings |
| `GET` | `/bookings/:id` | One booking (owner, specialist or admin) |
| `PATCH` | `/bookings/:id/cancel` | Cancel a future booking |
| `GET` / `PATCH` | `/patient/profile` | Own session link |
| `GET` | `/patient/reports`, `/patient/reports/:id` | Own reports (recommendations) |

### Specialist
| Method | Path | Description |
|---|---|---|
| `GET` / `PATCH` | `/me/specialist-profile` | Own bio, tags, price, availability |
| `GET` | `/sessions/bookings` | Own bookings |
| `PATCH` | `/bookings/:id/status` | Confirm / reject / cancel / complete (also at `/sessions/bookings/:id`) |
| `GET` | `/specialistSchedules/schedule?from=&to=` | Bookings grouped by day |
| `GET` / `POST` | `/specialistSchedules/schedule/blocks` | Availability blocks |
| `DELETE` | `/specialistSchedules/schedule/blocks/:id` | Remove a block |
| `GET` | `/specialist/patients`, `/specialist/patients/:id` | My patients |
| `PATCH` | `/specialist/patients/:id/profile` | Patient notes / session link |
| `GET` / `POST` | `/specialist/patients/:id/reports` | Reports for a patient |
| `GET` / `PATCH` / `DELETE` | `/specialist/reports/:id` | One report |
| `POST` / `PATCH` / `DELETE` | `/why-choose-us[/:id]` | Consultation page cards (also admin) |

### Admin
| Method | Path | Description |
|---|---|---|
| `GET` / `POST` | `/admin/content` | List (incl. drafts) / create |
| `GET` / `PATCH` / `PUT` / `DELETE` | `/admin/content/:id` | One item |
| `GET` | `/admin/users/search?q=` | Search users |
| `PATCH` | `/admin/users/:id/subscription` | Toggle subscription |
| `GET` / `PATCH` | `/admin/users/:userId/content-access` | Per-content access |
| `POST` / `DELETE` | `/admin/users/:userId/content/:contentId/access` | Grant / revoke |
| `GET` | `/admin/reviews` | All reviews |
| `DELETE` | `/content/:id/reviews/:reviewId` | Delete any review |
| `GET` / `PATCH` / `DELETE` | `/admin/bookings[/:id[/status]]` | Bookings |
| `GET` / `POST` / `PATCH` / `DELETE` | `/admin/specialists[/:userId]` | Specialist profiles (sets the role) |
| `GET` | `/me/stats/subscribers`, `/me/stats/today-sessions` | Dashboard counters |
| `PATCH` | `/landing/quote` | Landing quote |
| `POST` / `PATCH` / `DELETE` | `/landing/why[/:id]`, `PATCH /landing/why/reorder` | Landing cards |

---

## Getting Started

### Prerequisites
- Node.js 20+
- A Supabase project with the platform schema
- A Clerk application
- A Google Cloud service account with Calendar access (optional: bookings still confirm without it)

### Install

```bash
git clone https://github.com/AlaaMuhissen/pure_self_backend.git
cd pure_self_backend
npm install
```

### Environment variables (`.env`)

```env
# Database
DATABASE_URL=postgresql://...
SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SERVICE_ROLE_KEY=...

# Auth
CLERK_SECRET_KEY=sk_...
CLERK_PUBLISHABLE_KEY=pk_...

# Email (Gmail app password)
MAIL_USER=...
MAIL_PASS=...

# Google Calendar
GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account",...}
GOOGLE_CALENDAR_ID=your-calendar@gmail.com

# Settings (optional, defaults shown)
APP_TIMEZONE=Asia/Riyadh
DEFAULT_CURRENCY=JD
ALLOWED_ORIGINS=https://pure-self.vercel.app
PORT=8080
NODE_ENV=development
TRUST_PROXY=1            # 0 when running without a reverse proxy

# Community module
CRON_SECRET=...          # at least 24 random characters
COMMUNITY_BUCKET=community-private
PUBLIC_APP_URL=https://pure-self.vercel.app
ADMIN_WHATSAPP_NUMBER=   # optional fallback until the admin sets it in Settings

# Video (Bunny Stream)
BUNNY_STREAM_LIBRARY_ID=...       # numeric library ID
BUNNY_STREAM_API_KEY=...          # library > API > API key (read/write)
BUNNY_STREAM_TOKEN_KEY=...        # library > Security > token authentication key
BUNNY_STREAM_WEBHOOK_SECRET=...   # library > API > read-only API key (signs webhooks)

# Notifications
RESEND_API_KEY=...                # optional; without it email goes through the Gmail mailer
EMAIL_FROM="Lubna Space <community@your-domain>"   # a verified Resend domain
VAPID_PUBLIC_KEY=...              # npx web-push generate-vapid-keys
VAPID_PRIVATE_KEY=...
VAPID_SUBJECT=mailto:you@your-domain
```

### Run

```bash
npm run dev        # development (tsx watch)
npm run build      # compile to dist/
npm start          # run the build
npm run lint       # ESLint
npm run typecheck  # tsc --noEmit
```

### Tests

The tests run against a real Postgres, because most of what they check
(access rules, concurrent jobs, payments and periods, analytics numbers) lives
in SQL. Each suite starts from an empty database: the runner drops the schema,
creates the `users` table from [`tests/setup/baseline.sql`](tests/setup/baseline.sql)
and applies every migration, so the migrations are tested from scratch too.

```bash
createdb ana_test
TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ana_test npm test
npm test -- members videos   # only some suites
```

The suites delete data, so the runner only accepts a local database (or CI)
and never reads `DATABASE_URL` from `.env`.

| Suite | Checks |
|---|---|
| `entitlement` | Who can read which post after joining, lapsing, renewing, suspension and revocation |
| `members` | Payments and periods, voiding, state changes, the audit log |
| `regress` | A first payment always activates the member (40 runs, DB clock vs app clock) |
| `content` | Posts, scheduling, likes, comments, pinning, moderation and bans |
| `upload` | File type checks by content (magic bytes), size limits |
| `videos` | Bunny upload signatures, webhook verification, playback sessions, device limits, progress |
| `preview` | The comments shown under each post in the feed: order, limit, replies, likes, hidden comments, locked posts |
| `staff` / `staffvideo` | Specialists edit only their own posts and videos; admins edit everything |
| `notify` | Delivery queue, preferences, retries and give-up, reminders sent once, concurrent runs |
| `schemas` | Validation: PATCH bodies keep only the fields sent (no create defaults) |
| `events` | Calendar: who sees events, who can change them, notices sent once, emails with the join link and calendar invite (new, moved, cancelled), the 24 h reminder |
| `analytics` | Every analytics number against an independent SQL count, watch-time rules |

[GitHub Actions](.github/workflows/ci.yml) runs lint, type check, build and
all suites on every pull request.

---

## Community module

The paid community (posts, videos, comments, memberships) lives in its own
`community_*` tables and does not change any existing table.

### Database migrations

New tables are versioned in [`migrations/`](migrations) as `NNN_name.up.sql`
with a matching `.down.sql`. Applied files are recorded in
`public.schema_migrations`.

```bash
npm run migrate:status   # what is applied and what is pending
npm run migrate          # apply pending migrations
npm run migrate:down     # roll back the most recent one
```

Never edit a migration that has been applied; add a new one. The runner
refuses to continue if an applied file changed.

### Endpoints

| Method and path | Who | Purpose |
|---|---|---|
| `GET /community/landing` | anyone | Price, period, landing text, terms |
| `GET /community/me` | signed in | Membership status, access cutoff, days left, renewal link, her video progress (available and completed) |
| `POST /community/join` | signed in | Join or renewal request (`{ "accept_terms": true }`), returns the WhatsApp link |
| `GET /admin/community/overview` | admin | Counts by status, revenue this month, pending and expiring lists |
| `GET /admin/community/analytics` | admin | `?from=YYYY-MM-DD&to=YYYY-MM-DD` (up to two years): members, revenue, renewals, engagement, top posts, video completion. See Analytics below |
| `GET /admin/community/members` | admin | `?status=&q=&limit=&offset=` |
| `POST /admin/community/members` | admin | Add a member by account email |
| `GET /admin/community/members/:id` | admin | Member, periods, payments, notes, history |
| `POST /admin/community/members/:id/payments` | admin | Record a payment and its period |
| `POST /admin/community/members/:id/periods/:periodId/void` | admin | Void a period (and optionally its payment) |
| `POST /admin/community/members/:id/suspend` | admin | `{ mode: keep_past or block_all, reason }` |
| `POST /admin/community/members/:id/revoke` | admin | `{ reason }` |
| `POST /admin/community/members/:id/reactivate` | admin | Status follows the paid periods again |
| `POST /admin/community/members/:id/notes` | admin | Private note |
| `GET`, `PUT /admin/community/settings` | admin | Price, WhatsApp, texts, limits |
| `GET /admin/community/audit-log` | admin | Every admin change |
| `GET /community/feed` | member | `?cursor=&limit=&type=`. Pinned first, then newest. Locked posts return title and date only. Readable posts carry `preview_comments`: up to 3 visible comments in thread order (pinned first, replies under their comment) with like counts |
| `GET /community/posts/:id` | member | One post with signed media URLs; records the view |
| `POST`, `DELETE /community/posts/:id/like` | active member | Like or unlike |
| `GET`, `POST /community/posts/:id/comments` | member / active member | Threads (one level of replies) and new comments |
| `PATCH`, `DELETE /community/comments/:id` | author (admin can delete) | Edit within 15 minutes, delete any time |
| `POST`, `DELETE /community/comments/:id/like` | active member | Like a comment |
| `POST /community/comments/:id/report` | member | Report for moderation |
| `GET`, `POST /admin/community/posts` | admin | List and create posts and announcements |
| `GET`, `PUT`, `DELETE /admin/community/posts/:id` | admin | Edit, schedule, pin, archive, delete |
| `POST /admin/community/uploads` | admin | Multipart `file`: JPEG, PNG, WebP, GIF or PDF, 25 MB, bytes checked against the type |
| `GET /admin/community/comments` | admin | `?filter=reported|hidden|recent` moderation queue |
| `POST /admin/community/comments/:id/moderate` | admin | `{ action: hide|restore|delete|dismiss, reason? }` |
| `GET`, `POST /admin/community/bans`, `DELETE /admin/community/bans/:id` | admin | Comment bans (reading stays allowed) |
| `GET /admin/community/members/:id/extras` | admin | Ban status and posts that can be granted |
| `POST`, `DELETE /admin/community/members/:id/grants/:postId` | admin | Give one locked post to one member |

Post bodies are sanitized on the server (simple formatting and links only).
Images and PDFs live in the private bucket and are served through signed
URLs that expire after 10 minutes.

Access is enforced on the server: a member sees posts published on or
before her access cutoff (the end of her last paid period, or the
suspension time when suspended with past content kept).

### Analytics

`GET /admin/community/analytics` computes everything from the community
tables for a date range in `APP_TIMEZONE`, in day buckets for ranges up to 62
days and month buckets beyond that.

| Number | Definition |
|---|---|
| Paying members at a time | Members with a non-voided period covering that moment |
| New members | First activation (`joined_at`) inside the range |
| Revenue | Non-voided payments by `paid_at`, per currency, never converted |
| Renewal payments | Payments from members who already had an earlier valid payment |
| Renewal rate | Of the periods that ended in the range (before now), the share whose member has a later period reaching further |
| Lapsed | Members now `expired` whose access ended in the range |
| Views, likes, comments, plays | Members only (admins and specialists are left out); hidden comments are not counted |
| Minutes watched | Seconds actually played: the server adds the forward movement of the position between two reports, capped by the real time between them, so pauses and skipping ahead don't count. Recorded from migration 005 on |
| Video completion | Members who reached 90%, and the average share watched per viewer |

The test suite checks each number against a direct SQL count.

### Notifications

In-app (the bell), email and Web Push. Nothing is sent inside a request:
`notify()` stores the in-app rows and queues email/push deliveries, and the
scheduler sends them in batches with retries (1, 4, 9, 16 minutes, then
marked failed).

| Event | Who | Respects |
|---|---|---|
| A post or video goes live (with "notify on publish") | Active members who can read it, staff, not the author | "new posts" or "announcements" toggle |
| Reply to your comment | The parent comment's author | "replies" toggle |
| Membership activated | The member | always |
| Ends within the warning days / has ended | The member, once per period | "reminders" toggle |
| Admin message to a group | all, active, expiring, expired or pending | "announcements" toggle |
| Calendar event added, moved or cancelled | Active members and staff, not who made the change | "announcements" toggle |
| Calendar event starts within 24 h | Active members and staff, once | "reminders" toggle |

Announcements, activation and admin messages are pushed even when a member
turned push off for regular posts. Posts published more than 48 h ago are
never announced. Push to a browser that unsubscribed (404/410) deletes it;
push is skipped if the member already read the notification in the app.

| Method and path | Who | Purpose |
|---|---|---|
| `GET /community/notifications` | signed in | `?limit=&before=` with unread count |
| `GET /community/notifications/unread` | signed in | Count for the bell |
| `POST /community/notifications/read` | signed in | `{ all: true }` or `{ ids }` |
| `GET`, `PUT /community/notification-prefs` | signed in | Email, push and per-kind toggles |
| `GET /community/push/key` | anyone | VAPID public key |
| `POST`, `DELETE /community/push-subscriptions` | signed in | Register or remove a browser |
| `POST /admin/community/notifications` | admin | `{ audience, title, body, link? }` |
| `GET /admin/community/notifications/stats` | admin | Deliveries in the last 7 days and recent failures |

### Roles

| Role | Community access | Can do |
|---|---|---|
| admin | Everything, no membership needed | Everything |
| specialist | Everything, no membership needed | Write posts and upload videos (edit and delete only her own), comment with a "specialist" label even when comments are closed, pin one comment per post |
| user | By membership (see access rules) | Read, like, comment, report |

Specialists use `/admin/community/posts`, `/uploads`, `/videos` and
`GET /video-categories`; every other `/admin/community` route is admin only.
Their changes are in the audit log like the admin's.

### Video library (Bunny Stream)

| Method and path | Who | Purpose |
|---|---|---|
| `GET /community/videos` | member | `?category_id=&q=`. Ready videos only; locked ones return title only |
| `GET /community/videos/continue` | member | Started, not finished |
| `GET /community/videos/:id` | member | Details for the player page |
| `POST /community/videos/:id/play` | member | Opens a playback session; returns a player URL signed for 5 minutes, the watermark text and the resume point |
| `PUT /community/videos/:id/progress` | member | Every 15 s while playing. 409 when another device took over |
| `POST /community/videos/:id/stop` | member | Closes the session |
| `POST /admin/community/videos` | admin | Creates the post and the Bunny video, returns pre-signed TUS upload credentials |
| `GET`, `PUT`, `DELETE /admin/community/videos/:id` | admin | Edit or delete (deletes it on Bunny too) |
| `POST /admin/community/videos/:id/upload` | admin | New upload credentials (retry) |
| `POST /admin/community/videos/:id/sync` | admin | Re-read processing status |
| `/admin/community/video-categories` | admin | Categories CRUD |
| `GET /admin/community/sharing` | admin | Accounts with many IPs or replaced sessions in 30 days |
| `POST /internal/webhooks/video` | Bunny | Status changes |

The browser uploads the file straight to Bunny with a signature made on the
server; the API key never reaches the browser. Members only see a video once
Bunny has finished processing it. The webhook payload is not trusted: the API
re-reads the video from Bunny, and the scheduler re-checks videos still
processing in case a webhook is missed.

**Bunny library setup**

1. Stream > Add video library (pick the regions closest to your members).
2. Security: turn on **Embed view token authentication** and copy its key into
   `BUNNY_STREAM_TOKEN_KEY`. Turn on **CDN token authentication** (the player
   handles it). Under allowed referrers, add your site's domain only.
3. Player: turn off the download button, picture-in-picture and Chromecast/AirPlay.
   Leave **MP4 fallback off**.
4. Security: turn on **MediaCage Basic DRM** (free). MediaCage Enterprise DRM is
   optional and paid.
5. API: copy the API key into `BUNNY_STREAM_API_KEY`, the read-only key into
   `BUNNY_STREAM_WEBHOOK_SECRET`, and the library ID into `BUNNY_STREAM_LIBRARY_ID`.
6. Webhook URL: `https://<api-host>/internal/webhooks/video`.

### Private storage

```bash
npm run setup:storage    # creates the private community bucket (safe to re-run)
```

### Calendar

Live sessions (Zoom, Google Meet or any https meeting link) that admins and
specialists add. Active members and staff see them; other members get
`locked: true` and no events. Specialists change only the events they added.

Every event email carries a "join" button with the meeting link and a
calendar invite (`.ics`, same UID for the event, SEQUENCE raised on each
change) so a moved event updates in the member's calendar and a cancelled one
is removed. A change members must hear about (title, time or link) leaves a
`pending_notice` on the event; it is sent right after the request and, if
that fails, by the next scheduler run, exactly once. An event members were
told about cannot be deleted while it is upcoming: it is cancelled instead.

| Method and path | Who | Purpose |
|---|---|---|
| `GET /community/events` | active member, staff | `?from=&to=` events overlapping the range (default: this month and the next) |
| `GET /community/events/upcoming` | active member, staff | The next 3 |
| `GET /community/events/:id` | active member, staff | One event |
| `GET /admin/community/events` | admin, specialist | `?when=upcoming|past|all&limit=&offset=` |
| `POST /admin/community/events` | admin, specialist | `{ title, description, starts_at, ends_at, meeting_url, host_name?, notify }` |
| `PUT /admin/community/events/:id` | author or admin | Same body. Members are told only when title, time or link change |
| `POST /admin/community/events/:id/cancel` | author or admin | Cancels and tells members who were told about it |
| `DELETE /admin/community/events/:id` | author or admin | Only when members were not told, or it is cancelled or over |

Sending: with the Gmail fallback, Google limits an account to about 500
emails a day. For more members set `RESEND_API_KEY` and `EMAIL_FROM`.

### Scheduler

Scheduled posts, membership expiry, event notices and reminders, and playback session cleanup run when
`POST /internal/cron/community` is called with
`Authorization: Bearer $CRON_SECRET`. Set up an external cron (for example
[cron-job.org](https://cron-job.org)) to call it every 5 minutes. Every step is
idempotent, so a missed or repeated call is harmless.

```bash
curl -X POST https://<api-host>/internal/cron/community \
  -H "Authorization: Bearer $CRON_SECRET"
```

---

## Content Types

| Type | Details table | Extra fields |
|---|---|---|
| `video` | `content_video_details` | `video_url`, `video_seconds`, `provider` |
| `book` | `content_book_details` | `pdf_url`, `pages`, `isbn` |
| `article` | `content_article_details` | `source_url`, `reading_minutes`, `author`, `pdf_url` |
| `session` | `content_session_details` | `therapist_id`, `session_minutes`, `meeting_type` |

Files are stored in the `content-files` Supabase Storage bucket.

---

## License

Private, all rights reserved © 2025 Lubna Space
