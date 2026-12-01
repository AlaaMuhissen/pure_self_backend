/**
 * analytics.service.ts — services/community
 *
 * Numbers for the admin analytics page, computed straight from the community
 * tables for a date range in the app's time zone.
 *
 * Definitions (the same ones the tests check against direct SQL):
 *   - Paying member at time t: has a non-voided period with starts_at <= t < ends_at.
 *   - New member: first activation (joined_at) inside the range.
 *   - Revenue: non-voided payments by paid_at, per currency (never converted).
 *   - Renewal: a payment from a member who already had an earlier non-voided payment.
 *   - Renewal rate: of the non-voided periods that ended inside the range (and
 *     before now), the share whose member has a later period reaching further.
 *   - Lapsed: members now expired whose access ended inside the range.
 *   - Engagement (views, likes, comments, watching) counts members only;
 *     admins and specialists are left out.
 *   - Minutes watched: seconds actually played, recorded since migration 005.
 */

import { pool } from "../../db/supabase";
import { APP_TIMEZONE } from "../../config/app";
import { badRequest } from "../../libs/httpError";

export type Bucket = "day" | "month";

const MAX_RANGE_DAYS = 731;
const DAY_BUCKET_MAX_DAYS = 62;

const MEMBER_ONLY = `u.role NOT IN ('admin', 'specialist')`;

function parseDay(s: string, field: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw badRequest(`${field} must be a date (YYYY-MM-DD)`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) {
    throw badRequest(`${field} must be a date (YYYY-MM-DD)`);
  }
  return d;
}

export function resolveRange(from: string, to: string) {
  const f = parseDay(from, "from");
  const t = parseDay(to, "to");
  const days = Math.round((t.getTime() - f.getTime()) / 86_400_000) + 1;
  if (days < 1) throw badRequest("from must be on or before to");
  if (days > MAX_RANGE_DAYS) throw badRequest("The range can be at most two years");
  const bucket: Bucket = days <= DAY_BUCKET_MAX_DAYS ? "day" : "month";
  return { from, to, days, bucket };
}

/**
 * Shared CTE: the range bounds as timestamps ($1 from, $2 to inclusive, $3 tz).
 * `lo` is the start of the first day, `hi` the end of the last day.
 */
const RANGE = `range AS (
  SELECT ($1::date::timestamp AT TIME ZONE $3) AS lo,
         (($2::date + 1)::timestamp AT TIME ZONE $3) AS hi
)`;

export async function getAnalytics(fromDay: string, toDay: string) {
  const r = resolveRange(fromDay, toDay);
  const params = [r.from, r.to, APP_TIMEZONE];
  const step = r.bucket === "day" ? "1 day" : "1 month";

  const [series, revenue, summary, renewals, engagement, topPosts, videos] = await Promise.all([
    // ── Per-bucket series ─────────────────────────────────────────────────
    pool.query<{
      start: string;
      new_members: number;
      payments: number;
      paying_members: number | null;
      minutes_watched: number;
      active_members: number;
    }>(
      `WITH b AS (
         -- Buckets are clipped to the range so month totals match the summary
         SELECT gs::date AS day,
                GREATEST(gs AT TIME ZONE $3, $1::date::timestamp AT TIME ZONE $3) AS lo,
                LEAST((gs + interval '${step}') AT TIME ZONE $3,
                      ($2::date + 1)::timestamp AT TIME ZONE $3) AS hi
           FROM generate_series(
                  date_trunc('${r.bucket}', $1::date::timestamp),
                  date_trunc('${r.bucket}', $2::date::timestamp),
                  interval '${step}') gs
       )
       SELECT to_char(b.day, 'YYYY-MM-DD') AS start,
              (SELECT count(*)::int FROM public.community_members m
                WHERE m.joined_at >= b.lo AND m.joined_at < b.hi) AS new_members,
              (SELECT count(*)::int FROM public.community_payments p
                WHERE p.voided_at IS NULL AND p.paid_at >= b.lo AND p.paid_at < b.hi) AS payments,
              CASE WHEN b.lo > now() THEN NULL ELSE
                (SELECT count(DISTINCT pe.member_id)::int FROM public.community_periods pe
                  WHERE pe.voided_at IS NULL
                    AND pe.starts_at <= LEAST(b.hi, now())
                    AND pe.ends_at > LEAST(b.hi, now()))
              END AS paying_members,
              (SELECT COALESCE(sum(s.watched_seconds), 0)::float8 / 60
                 FROM public.community_playback_sessions s
                 JOIN public.users u ON u.id = s.user_id
                WHERE ${MEMBER_ONLY} AND s.started_at >= b.lo AND s.started_at < b.hi) AS minutes_watched,
              (SELECT count(DISTINCT x.user_id)::int FROM (
                 SELECT v.user_id FROM public.community_post_views v
                  WHERE v.first_seen_at >= b.lo AND v.first_seen_at < b.hi
                 UNION
                 SELECT s.user_id FROM public.community_playback_sessions s
                  WHERE s.started_at >= b.lo AND s.started_at < b.hi
                 UNION
                 SELECT c.user_id FROM public.community_comments c
                  WHERE c.created_at >= b.lo AND c.created_at < b.hi
                 UNION
                 SELECT l.user_id FROM public.community_likes l
                  WHERE l.created_at >= b.lo AND l.created_at < b.hi
               ) x JOIN public.users u ON u.id = x.user_id WHERE ${MEMBER_ONLY}) AS active_members
         FROM b
        ORDER BY b.day`,
      params,
    ),

    // ── Revenue per bucket and currency ──────────────────────────────────
    pool.query<{ start: string; currency: string; amount: number }>(
      `WITH ${RANGE}
       SELECT to_char(date_trunc('${r.bucket}', p.paid_at AT TIME ZONE $3), 'YYYY-MM-DD') AS start,
              p.currency, sum(p.amount)::float8 AS amount
         FROM public.community_payments p, range
        WHERE p.voided_at IS NULL AND p.paid_at >= range.lo AND p.paid_at < range.hi
        GROUP BY 1, 2
        ORDER BY 1, 2`,
      params,
    ),

    // ── Range summary ─────────────────────────────────────────────────────
    pool.query<{
      new_members: number;
      payments: number;
      renewal_payments: number;
      paying_at_start: number;
      paying_now: number;
      lapsed: number;
    }>(
      `WITH ${RANGE}
       SELECT
         (SELECT count(*)::int FROM public.community_members m
           WHERE m.joined_at >= range.lo AND m.joined_at < range.hi) AS new_members,
         (SELECT count(*)::int FROM public.community_payments p
           WHERE p.voided_at IS NULL AND p.paid_at >= range.lo AND p.paid_at < range.hi) AS payments,
         (SELECT count(*)::int FROM public.community_payments p
           WHERE p.voided_at IS NULL AND p.paid_at >= range.lo AND p.paid_at < range.hi
             AND EXISTS (SELECT 1 FROM public.community_payments e
                          WHERE e.member_id = p.member_id AND e.voided_at IS NULL
                            AND (e.paid_at, e.id) < (p.paid_at, p.id))) AS renewal_payments,
         (SELECT count(DISTINCT pe.member_id)::int FROM public.community_periods pe
           WHERE pe.voided_at IS NULL AND pe.starts_at <= LEAST(range.lo, now())
             AND pe.ends_at > LEAST(range.lo, now())) AS paying_at_start,
         (SELECT count(DISTINCT pe.member_id)::int FROM public.community_periods pe
           WHERE pe.voided_at IS NULL AND pe.starts_at <= now() AND pe.ends_at > now()) AS paying_now,
         (SELECT count(*)::int FROM public.community_members m
           WHERE m.status = 'expired' AND m.entitled_until >= range.lo
             AND m.entitled_until < LEAST(range.hi, now())) AS lapsed
       FROM range`,
      params,
    ),

    // ── Renewal rate ──────────────────────────────────────────────────────
    pool.query<{ due: number; renewed: number }>(
      `WITH ${RANGE}
       SELECT count(*)::int AS due,
              count(*) FILTER (WHERE EXISTS (
                SELECT 1 FROM public.community_periods q
                 WHERE q.member_id = p.member_id AND q.voided_at IS NULL AND q.id <> p.id
                   AND q.starts_at > p.starts_at AND q.ends_at > p.ends_at))::int AS renewed
         FROM public.community_periods p, range
        WHERE p.voided_at IS NULL AND p.ends_at >= range.lo AND p.ends_at < LEAST(range.hi, now())`,
      params,
    ),

    // ── Engagement in the range (members only) ───────────────────────────
    pool.query<{
      views: number;
      likes: number;
      comments: number;
      plays: number;
      watchers: number;
      completions: number;
      minutes_watched: number;
      active_members: number;
    }>(
      `WITH ${RANGE}
       SELECT
         (SELECT count(*)::int FROM public.community_post_views v JOIN public.users u ON u.id = v.user_id
           WHERE ${MEMBER_ONLY} AND v.first_seen_at >= range.lo AND v.first_seen_at < range.hi) AS views,
         (SELECT count(*)::int FROM public.community_likes l JOIN public.users u ON u.id = l.user_id
           WHERE ${MEMBER_ONLY} AND l.created_at >= range.lo AND l.created_at < range.hi) AS likes,
         (SELECT count(*)::int FROM public.community_comments c JOIN public.users u ON u.id = c.user_id
           WHERE ${MEMBER_ONLY} AND c.status = 'visible'
             AND c.created_at >= range.lo AND c.created_at < range.hi) AS comments,
         (SELECT count(*)::int FROM public.community_playback_sessions s JOIN public.users u ON u.id = s.user_id
           WHERE ${MEMBER_ONLY} AND s.started_at >= range.lo AND s.started_at < range.hi) AS plays,
         (SELECT count(DISTINCT s.user_id)::int FROM public.community_playback_sessions s JOIN public.users u ON u.id = s.user_id
           WHERE ${MEMBER_ONLY} AND s.started_at >= range.lo AND s.started_at < range.hi) AS watchers,
         (SELECT count(*)::int FROM public.community_video_progress g JOIN public.users u ON u.id = g.user_id
           WHERE ${MEMBER_ONLY} AND g.completed AND g.completed_at >= range.lo AND g.completed_at < range.hi) AS completions,
         (SELECT COALESCE(sum(s.watched_seconds), 0)::float8 / 60
            FROM public.community_playback_sessions s JOIN public.users u ON u.id = s.user_id
           WHERE ${MEMBER_ONLY} AND s.started_at >= range.lo AND s.started_at < range.hi) AS minutes_watched,
         (SELECT count(DISTINCT x.user_id)::int FROM (
            SELECT v.user_id FROM public.community_post_views v
             WHERE v.first_seen_at >= range.lo AND v.first_seen_at < range.hi
            UNION SELECT s.user_id FROM public.community_playback_sessions s
             WHERE s.started_at >= range.lo AND s.started_at < range.hi
            UNION SELECT c.user_id FROM public.community_comments c
             WHERE c.created_at >= range.lo AND c.created_at < range.hi
            UNION SELECT l.user_id FROM public.community_likes l
             WHERE l.created_at >= range.lo AND l.created_at < range.hi
          ) x JOIN public.users u ON u.id = x.user_id WHERE ${MEMBER_ONLY}) AS active_members
       FROM range`,
      params,
    ),

    // ── Posts published in the range, with their engagement so far ──────
    pool.query(
      `WITH ${RANGE}
       SELECT p.id, p.title, p.type, p.publish_at, (cv.id IS NOT NULL) AS is_video,
              (SELECT count(*)::int FROM public.community_post_views v JOIN public.users u ON u.id = v.user_id
                WHERE v.post_id = p.id AND ${MEMBER_ONLY}) AS views,
              (SELECT count(*)::int FROM public.community_likes l JOIN public.users u ON u.id = l.user_id
                WHERE l.post_id = p.id AND ${MEMBER_ONLY}) AS likes,
              (SELECT count(*)::int FROM public.community_comments c JOIN public.users u ON u.id = c.user_id
                WHERE c.post_id = p.id AND c.status = 'visible' AND ${MEMBER_ONLY}) AS comments
         FROM public.community_posts p
         LEFT JOIN public.community_videos cv ON cv.post_id = p.id
         , range
        WHERE p.status = 'published' AND p.publish_at >= range.lo
          AND p.publish_at < LEAST(range.hi, now())
        ORDER BY views DESC, likes DESC, p.publish_at DESC
        LIMIT 10`,
      params,
    ),

    // ── Videos: who started, finished, and how far they got ──────────────
    pool.query(
      `WITH ${RANGE}
       SELECT v.id, p.title, v.duration_seconds, p.publish_at,
              count(g.user_id)::int AS watchers,
              count(g.user_id) FILTER (WHERE g.completed)::int AS completed,
              COALESCE(round(avg(CASE
                WHEN g.completed THEN 100
                WHEN COALESCE(v.duration_seconds, g.duration_seconds, 0) > 0
                  THEN LEAST(100, 100.0 * g.position_seconds / COALESCE(v.duration_seconds, g.duration_seconds))
                END))::int, 0) AS avg_percent,
              (SELECT COALESCE(sum(s.watched_seconds), 0)::float8 / 60
                 FROM public.community_playback_sessions s JOIN public.users u ON u.id = s.user_id
                WHERE s.video_id = v.id AND ${MEMBER_ONLY}
                  AND s.started_at >= range.lo AND s.started_at < range.hi) AS minutes_in_range
         FROM public.community_videos v
         JOIN public.community_posts p ON p.id = v.post_id
         LEFT JOIN (public.community_video_progress g JOIN public.users u ON u.id = g.user_id AND ${MEMBER_ONLY})
                ON g.video_id = v.id
         , range
        WHERE v.status = 'ready' AND p.status = 'published' AND p.publish_at <= now()
        GROUP BY v.id, p.title, v.duration_seconds, p.publish_at, range.lo, range.hi
        ORDER BY watchers DESC, p.publish_at DESC
        LIMIT 20`,
      params,
    ),
  ]);

  // Revenue: one map per bucket so the chart can plot each currency
  const revByBucket = new Map<string, Record<string, number>>();
  const totals: Record<string, number> = {};
  for (const row of revenue.rows) {
    const m = revByBucket.get(row.start) ?? {};
    m[row.currency] = row.amount;
    revByBucket.set(row.start, m);
    totals[row.currency] = (totals[row.currency] ?? 0) + row.amount;
  }

  const rr = renewals.rows[0];
  return {
    range: { from: r.from, to: r.to, bucket: r.bucket, timezone: APP_TIMEZONE },
    summary: {
      ...summary.rows[0],
      revenue: Object.entries(totals)
        .map(([currency, amount]) => ({ currency, amount }))
        .sort((a, b) => b.amount - a.amount),
      renewals_due: rr.due,
      renewals_done: rr.renewed,
      renewal_rate: rr.due ? Math.round((100 * rr.renewed) / rr.due) : null,
    },
    engagement: {
      ...engagement.rows[0],
      minutes_watched: Math.round(engagement.rows[0].minutes_watched),
    },
    series: series.rows.map((s) => ({
      ...s,
      minutes_watched: Math.round(s.minutes_watched),
      revenue: revByBucket.get(s.start) ?? {},
    })),
    top_posts: topPosts.rows,
    videos: videos.rows.map((v) => ({ ...v, minutes_in_range: Math.round(v.minutes_in_range) })),
  };
}
