/**
 * @file jobs.service.ts
 * @description Work the external scheduler triggers every few minutes through
 *   POST /internal/cron/community. Every step is idempotent, so a missed or
 *   repeated run never causes harm, and an advisory lock stops two runs from
 *   overlapping.
 *
 *   Later phases add notification fan-out, expiry reminders and delivery
 *   retries to this same run.
 */
import { withTransaction } from "../../db/transaction";
import { PLAYBACK_SESSION_TIMEOUT_SECONDS, videoConfigured } from "../../config/community";
import { syncPendingVideos } from "./videos.service";
import { announceNewPosts, processDeliveries, sendExpiryReminders } from "./notifications.service";
import { sendWelcomes } from "./memberEmails.service";
import { announcePendingEvents, sendEventReminders } from "./events.service";

const JOB_LOCK_KEY = 834_221_908;

export type CommunityJobResult = {
  skipped: boolean;
  publishedPostIds: string[];
  activatedMemberIds: string[];
  expiredMemberIds: string[];
  closedSessions: number;
  syncedVideos?: number;
  notificationsCreated?: number;
  deliveriesSent?: number;
  deliveriesFailed?: number;
};

export async function runCommunityJobs(): Promise<CommunityJobResult> {
  const result = await runDatabaseJobs();
  // Outside the transaction: network calls to the video service
  if (result.skipped) return result;
  if (videoConfigured()) {
    result.syncedVideos = await syncPendingVideos().catch(() => 0);
  }
  // Notifications after the status changes above, so a post that just went
  // live or a member who just expired is included in this same run
  const announced = await announceNewPosts().catch((e) => (console.error("[jobs] announce", e), 0));
  // Welcome members whose first period started today (a future-dated payment
  // or a reactivation); members activated by the admin are welcomed at once
  const welcomed = await sendWelcomes().catch((e) => (console.error("[jobs] welcome", e), []));
  const reminded = await sendExpiryReminders().catch(
    (e) => (console.error("[jobs] reminders", e), 0),
  );
  const events =
    (await announcePendingEvents().catch((e) => (console.error("[jobs] events", e), 0))) +
    (await sendEventReminders().catch((e) => (console.error("[jobs] event reminders", e), 0)));
  result.notificationsCreated = announced + welcomed.length + reminded + events;
  const delivery = await processDeliveries().catch(
    (e) => (console.error("[jobs] deliveries", e), { sent: 0, failed: 0 }),
  );
  result.deliveriesSent = delivery.sent;
  result.deliveriesFailed = delivery.failed;
  return result;
}

async function runDatabaseJobs(): Promise<CommunityJobResult> {
  return withTransaction(async (client) => {
    const { rows: lock } = await client.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_xact_lock($1) AS ok",
      [JOB_LOCK_KEY],
    );
    if (!lock[0]?.ok) {
      return {
        skipped: true,
        publishedPostIds: [],
        activatedMemberIds: [],
        expiredMemberIds: [],
        closedSessions: 0,
      };
    }

    // 1. Publish scheduled posts whose time has come
    const published = await client.query<{ id: string }>(
      `UPDATE public.community_posts
          SET status = 'published'
        WHERE status = 'scheduled' AND publish_at <= now()
        RETURNING id`,
    );

    // 2. Members whose paid period has started (pending or lapsed members
    //    with a period that now covers today)
    const activated = await client.query<{ id: string }>(
      `UPDATE public.community_members m
          SET status = 'active', joined_at = COALESCE(m.joined_at, now())
        WHERE m.status IN ('pending', 'expired')
          AND EXISTS (
            SELECT 1 FROM public.community_periods p
             WHERE p.member_id = m.id AND p.voided_at IS NULL
               AND p.starts_at <= now() AND p.ends_at > now())
        RETURNING m.id`,
    );

    // 3. Active members with no period covering today
    const expired = await client.query<{ id: string }>(
      `UPDATE public.community_members m
          SET status = 'expired'
        WHERE m.status = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM public.community_periods p
             WHERE p.member_id = m.id AND p.voided_at IS NULL
               AND p.starts_at <= now() AND p.ends_at > now())
        RETURNING m.id`,
    );

    // 4. Playback sessions that stopped sending heartbeats
    const closed = await client.query(
      `UPDATE public.community_playback_sessions
          SET ended_at = now(), ended_reason = 'timeout'
        WHERE ended_at IS NULL
          AND last_seen_at < now() - make_interval(secs => $1)`,
      [PLAYBACK_SESSION_TIMEOUT_SECONDS],
    );

    return {
      skipped: false,
      publishedPostIds: published.rows.map((r) => r.id),
      activatedMemberIds: activated.rows.map((r) => r.id),
      expiredMemberIds: expired.rows.map((r) => r.id),
      closedSessions: closed.rowCount ?? 0,
    };
  });
}
