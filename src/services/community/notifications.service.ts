/**
 * @file notifications.service.ts
 * @description Community notifications: in-app (the bell), email and push.
 *
 *   notify() stores one in-app row per recipient and queues email and push
 *   deliveries according to each member's preferences. The scheduler sends
 *   queued deliveries in batches with retries (processDeliveries), so a slow
 *   email service never slows down a request.
 *
 *   What triggers a notification:
 *   - a post or video goes live (once, only if "notify on publish" is on,
 *     only to members who can read it, never for posts older than 48 h)
 *   - a reply to your comment
 *   - your membership is activated (a welcome email the first time, see
 *     memberEmails.service) and a receipt when the admin records a payment
 *   - renewal: an email 3 days (expiry_warning_days) before the end and one
 *     on the last day; "has ended" afterwards stays in the app only
 *   - a message the admin sends to a group (members, or site users who are
 *     not members yet)
 *   - a calendar event is added, changed, cancelled, or starts within a day
 *     (see events.service; their emails carry a calendar invite)
 */
import { pool } from "../../db/supabase";
import { badRequest } from "../../libs/httpError";
import { ANNOUNCE_WINDOW_HOURS, MAX_DELIVERY_ATTEMPTS } from "../../config/community";
import { logAudit } from "./audit.service";
import { readablePostSql } from "./entitlement.service";
import { buildWhatsappLink, getSettings } from "./settings.service";
import { APP_TIMEZONE } from "../../config/app";
import {
  emailConfigured,
  pushConfigured,
  renderEmail,
  sendEmail,
  sendPushToUser,
  siteLink,
} from "./channels.service";
import { EVENT_KINDS, eventEmailExtras } from "./eventEmail";
import type { Actor } from "./members.service";

export type NotificationKind =
  | "new_post"
  | "new_video"
  | "announcement"
  | "comment_reply"
  | "admin_reply"
  | "membership_activated"
  | "expiring_soon"
  | "expired"
  | "custom"
  | "event_new"
  | "event_updated"
  | "event_cancelled"
  | "event_reminder"
  | "membership_welcome"
  | "payment_receipt"
  | "membership_last_day";

/** Which preference toggle governs a kind. null = always on (account messages). */
const PREF_FOR: Record<
  NotificationKind,
  "new_posts" | "announcements" | "replies" | "reminders" | null
> = {
  new_post: "new_posts",
  new_video: "new_posts",
  announcement: "announcements",
  comment_reply: "replies",
  admin_reply: "replies",
  membership_activated: null,
  expiring_soon: null,
  expired: "reminders",
  custom: "announcements",
  event_new: "announcements",
  event_updated: "announcements",
  event_cancelled: "announcements",
  event_reminder: "reminders",
  membership_welcome: null,
  payment_receipt: null,
  membership_last_day: null,
};

/** Extra parts of an email, stored in the notification's data.email. */
export type EmailParts = {
  details?: [string, string][];
  link_label?: string;
  /** The body is the whole letter: no greeting or title line. */
  plain?: boolean;
  note?: string;
  /** A second button to an outside https page (WhatsApp, a meeting). */
  action?: { label: string; url: string };
};

export type NotifyInput = {
  kind: NotificationKind;
  title: string;
  body?: string;
  link?: string | null;
  data?: Record<string, unknown>;
  /** Push even if the member turned push off (used only for urgent account messages). */
  forcePush?: boolean;
  /** Email even if the member turned email off (welcome, receipts, renewal). */
  alwaysEmail?: boolean;
  /** In the app only (no email, no push). */
  appOnly?: boolean;
};

/**
 * Creates notifications for many users in a few set-based queries.
 * Returns how many in-app notifications were created.
 */
export async function notify(userIds: string[], n: NotifyInput): Promise<number> {
  const ids = [...new Set(userIds)];
  if (ids.length === 0) return 0;
  const pref = PREF_FOR[n.kind];

  // Members who switched this kind off get nothing (account messages always
  // go). The in-app bell always gets the rest; email and push follow below.
  const { rows: created } = await pool.query<{ id: string; user_id: string }>(
    `INSERT INTO public.community_notifications (user_id, kind, title, body, link, data)
     SELECT u.id, $2, $3, $4, $5, $6
       FROM unnest($1::uuid[]) AS u(id)
       LEFT JOIN public.community_notification_prefs np ON np.user_id = u.id
      WHERE ${pref ? `COALESCE(np.${pref}, true)` : "true"}
     RETURNING id, user_id`,
    [
      ids,
      n.kind,
      n.title.slice(0, 200),
      (n.body ?? "").slice(0, 1000),
      n.link ?? null,
      JSON.stringify(n.data ?? {}),
    ],
  );
  if (created.length === 0) return 0;

  const notifIds = created.map((c) => c.id);
  if (n.appOnly) return created.length;
  if (emailConfigured()) {
    await pool.query(
      `INSERT INTO public.community_deliveries (notification_id, channel)
       SELECT n.id, 'email'
         FROM public.community_notifications n
         JOIN public.users u ON u.id = n.user_id
         LEFT JOIN public.community_notification_prefs np ON np.user_id = n.user_id
        WHERE n.id = ANY($1::uuid[]) AND u.email IS NOT NULL
          AND ($2::boolean OR COALESCE(np.email, true))
       ON CONFLICT DO NOTHING`,
      [notifIds, Boolean(n.alwaysEmail)],
    );
  }
  if (pushConfigured()) {
    await pool.query(
      `INSERT INTO public.community_deliveries (notification_id, channel)
       SELECT n.id, 'push'
         FROM public.community_notifications n
         LEFT JOIN public.community_notification_prefs np ON np.user_id = n.user_id
        WHERE n.id = ANY($1::uuid[])
          AND ($2::boolean OR COALESCE(np.push, true))
          AND EXISTS (SELECT 1 FROM public.community_push_subscriptions s WHERE s.user_id = n.user_id)
       ON CONFLICT DO NOTHING`,
      [notifIds, Boolean(n.forcePush)],
    );
  }
  return created.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Triggers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Announces posts that are live, readable by members, flagged to notify and
 * not announced yet. Runs from the scheduler and right after a publish.
 * Marking notified_at in the same statement that selects the posts makes it
 * safe to run twice at the same time.
 */
export async function announceNewPosts(): Promise<number> {
  const { rows: posts } = await pool.query<{
    id: string;
    type: string;
    title: string;
    author_id: string | null;
    video_id: string | null;
  }>(
    `UPDATE public.community_posts p
        SET notified_at = now()
      WHERE p.id IN (
        SELECT p2.id FROM public.community_posts p2
         LEFT JOIN public.community_videos v ON v.post_id = p2.id
         WHERE p2.status = 'published' AND p2.publish_at <= now()
           AND p2.publish_at > now() - make_interval(hours => $1)
           AND p2.notify_on_publish AND p2.notified_at IS NULL
           AND (p2.type <> 'video' OR v.status = 'ready')
         FOR UPDATE OF p2 SKIP LOCKED)
     RETURNING p.id, p.type, p.title, p.author_id,
               (SELECT v.id FROM public.community_videos v WHERE v.post_id = p.id) AS video_id`,
    [ANNOUNCE_WINDOW_HOURS],
  );

  let total = 0;
  for (const post of posts) {
    // Active members who can read it, plus staff, minus the author
    const { rows: recipients } = await pool.query<{ user_id: string }>(
      `SELECT m.user_id FROM public.community_members m
         JOIN public.community_posts p ON p.id = $1
        WHERE m.status = 'active' AND ${readablePostSql("m.entitled_until", "m.id")}
       UNION
       SELECT u.id FROM public.users u WHERE u.role IN ('admin', 'specialist')`,
      [post.id],
    );
    const to = recipients.map((r) => r.user_id).filter((id) => id !== post.author_id);
    const kind: NotificationKind =
      post.type === "video"
        ? "new_video"
        : post.type === "announcement"
          ? "announcement"
          : "new_post";
    total += await notify(to, {
      kind,
      title:
        kind === "new_video"
          ? "فيديو جديد في المجتمع"
          : kind === "announcement"
            ? "إعلان جديد"
            : "منشور جديد في المجتمع",
      body: post.title,
      link: post.video_id ? `/community/videos/${post.video_id}` : `/community/posts/${post.id}`,
      data: { post_id: post.id },
      forcePush: kind === "announcement",
    });
  }
  return total;
}

/** A reply to someone's comment notifies that person (not the replier). */
export async function notifyReply(commentId: string): Promise<void> {
  const { rows } = await pool.query<{
    parent_author: string;
    replier: string;
    replier_name: string | null;
    replier_role: string;
    post_id: string;
    post_title: string;
    video_id: string | null;
    body: string;
  }>(
    `SELECT pc.user_id AS parent_author, c.user_id AS replier, u.name AS replier_name, u.role AS replier_role,
            p.id AS post_id, p.title AS post_title, v.id AS video_id, c.body
       FROM public.community_comments c
       JOIN public.community_comments pc ON pc.id = c.parent_id
       JOIN public.users u ON u.id = c.user_id
       JOIN public.community_posts p ON p.id = c.post_id
       LEFT JOIN public.community_videos v ON v.post_id = p.id
      WHERE c.id = $1 AND pc.status = 'visible'`,
    [commentId],
  );
  const r = rows[0];
  if (!r || r.parent_author === r.replier) return;
  const staff = r.replier_role === "admin" || r.replier_role === "specialist";
  await notify([r.parent_author], {
    kind: staff ? "admin_reply" : "comment_reply",
    title: staff
      ? `${r.replier_name ?? "الفريق"} ردّت على تعليقكِ`
      : `${r.replier_name ?? "عضوة"} ردّت على تعليقكِ`,
    body: r.body.slice(0, 140),
    link: `${r.video_id ? `/community/videos/${r.video_id}` : `/community/posts/${r.post_id}`}#comments`,
    data: { post_id: r.post_id, comment_id: commentId },
  });
}

export async function notifyActivated(memberId: string): Promise<void> {
  const { rows } = await pool.query<{ user_id: string; entitled_until: Date | null }>(
    `SELECT user_id, entitled_until FROM public.community_members WHERE id = $1`,
    [memberId],
  );
  if (!rows[0]) return;
  await notify([rows[0].user_id], {
    kind: "membership_activated",
    title: "تم تفعيل عضويتكِ في المجتمع",
    body: "أهلًا بكِ! كل المحتوى متاح لكِ الآن.",
    link: "/community",
    forcePush: true,
  });
}

/**
 * Renewal reminders, once per paid period (community_member_reminders makes
 * each go out once even if the scheduler runs twice):
 * - expiring_soon: inside expiry_warning_days (3 by default), not yet the last day
 * - last_day: in the last 24 hours, with "if you already paid, ignore this"
 * - expired: after the end, in the app only
 * Both emails carry the renew-on-WhatsApp button.
 */
export async function sendExpiryReminders(): Promise<number> {
  const settings = await getSettings();
  let total = 0;
  type Due = {
    member_id: string;
    user_id: string;
    entitled_until: Date;
    name: string | null;
    email: string | null;
    username: string | null;
  };
  const due = (kind: string, where: string, params: unknown[]) =>
    pool.query<Due>(
      `WITH ins AS (
         INSERT INTO public.community_member_reminders (member_id, kind, ref_end)
         SELECT m.id, '${kind}', m.entitled_until
           FROM public.community_members m
          WHERE ${where}
         ON CONFLICT DO NOTHING
         RETURNING member_id, ref_end)
       SELECT ins.member_id, m.user_id, ins.ref_end AS entitled_until, u.name, u.email, u.username
         FROM ins
         JOIN public.community_members m ON m.id = ins.member_id
         JOIN public.users u ON u.id = m.user_id`,
      params,
    );
  const renewAction = (r: Due) => {
    const url = buildWhatsappLink(settings, settings.renew_whatsapp_message, r);
    return url ? { label: "جدّدي عبر واتساب", url } : undefined;
  };
  const endFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", {
    timeZone: APP_TIMEZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const { rows: soon } = await due(
    "expiring_soon",
    `m.status = 'active' AND $1 > 0
       AND m.entitled_until > now() + interval '1 day'
       AND m.entitled_until <= now() + make_interval(days => $1)`,
    [settings.expiry_warning_days],
  );
  for (const r of soon) {
    const days = Math.max(2, Math.ceil((r.entitled_until.getTime() - Date.now()) / 86_400_000));
    total += await notify([r.user_id], {
      kind: "expiring_soon",
      title: days === 2 ? "اشتراككِ ينتهي بعد يومين" : `اشتراككِ ينتهي خلال ${days} أيام`,
      body: `ينتهي اشتراككِ في المجتمع يوم ${endFmt.format(r.entitled_until)}.\nجدّدي اشتراككِ لتستمري معنا في اللقاءات والمحتوى الجديد.`,
      link: "/community",
      data: { email: { action: renewAction(r), link_label: "فتح المجتمع" } },
      alwaysEmail: true,
    });
  }

  const { rows: last } = await due(
    "last_day",
    `m.status = 'active'
       AND m.entitled_until > now()
       AND m.entitled_until <= now() + interval '1 day'`,
    [],
  );
  for (const r of last) {
    total += await notify([r.user_id], {
      kind: "membership_last_day",
      title: "اليوم آخر يوم في اشتراككِ",
      body: "ينتهي اشتراككِ في المجتمع اليوم.\nجدّدي الآن لتبقى اللقاءات والمحتوى الجديد متاحة لكِ دون انقطاع.",
      link: "/community",
      data: {
        email: {
          action: renewAction(r),
          link_label: "فتح المجتمع",
          note: "إن كنتِ قد دفعتِ بالفعل، يُرجى تجاهل هذا البريد.",
        },
      },
      alwaysEmail: true,
      forcePush: true,
    });
  }

  const { rows: ended } = await due(
    "expired",
    `m.status = 'expired' AND m.entitled_until IS NOT NULL
       AND m.entitled_until > now() - interval '7 days'`,
    [],
  );
  for (const r of ended) {
    total += await notify([r.user_id], {
      kind: "expired",
      title: "انتهى اشتراككِ في المجتمع",
      body: "ما زال بإمكانكِ مشاهدة ما نُشر أثناء اشتراككِ. جدّدي لفتح المحتوى الجديد.",
      link: "/community",
      appOnly: true,
    });
  }
  return total;
}

/**
 * Admin message to a group: members by status, site users who are not
 * members yet (non_members: no membership, pending or expired), or everyone.
 */
export async function sendCustom(
  input: {
    audience: "all" | "active" | "expiring" | "expired" | "pending" | "non_members" | "everyone";
    title: string;
    body: string;
    link: string | null;
  },
  actor: Actor,
) {
  if (input.link && (!input.link.startsWith("/") || input.link.startsWith("//"))) {
    throw badRequest("The link must be a page on the site, starting with /");
  }
  const settings = await getSettings();
  // Site users (role user) with their membership, if any. Suspended and
  // revoked members are never in a group.
  const where: Record<typeof input.audience, string> = {
    all: `m.status IN ('active', 'expired', 'pending')`,
    active: `m.status = 'active'`,
    expiring: `m.status = 'active' AND m.entitled_until <= now() + make_interval(days => $1)`,
    expired: `m.status = 'expired'`,
    pending: `m.status = 'pending'`,
    non_members: `(m.id IS NULL OR m.status IN ('pending', 'expired'))`,
    everyone: `(m.id IS NULL OR m.status IN ('active', 'expired', 'pending'))`,
  };
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT u.id AS user_id
       FROM public.users u
       LEFT JOIN public.community_members m ON m.user_id = u.id
      WHERE u.role = 'user' AND ${where[input.audience]}`,
    input.audience === "expiring" ? [settings.expiry_warning_days] : [],
  );
  const count = await notify(
    rows.map((r) => r.user_id),
    {
      kind: "custom",
      title: input.title,
      body: input.body,
      link: input.link,
      forcePush: true,
    },
  );
  await logAudit({
    actorId: actor.userId,
    action: "notification.send",
    targetType: "settings",
    targetId: input.audience,
    after: { title: input.title, audience: input.audience, recipients: count },
    ip: actor.ip,
  });
  return { recipients: count };
}

// ─────────────────────────────────────────────────────────────────────────────
// Delivery
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Sends due email and push deliveries. Each batch is claimed with
 * FOR UPDATE SKIP LOCKED and pushed back a few minutes first, so two
 * scheduler runs never send the same delivery twice.
 */
export async function processDeliveries(batch = 50) {
  const { rows } = await pool.query<{
    id: string;
    channel: "email" | "push";
    attempts: number;
    user_id: string;
    email: string | null;
    name: string | null;
    title: string;
    body: string;
    link: string | null;
    kind: string;
    read_at: Date | null;
    data: { event_id?: string; email?: EmailParts } | null;
  }>(
    `WITH due AS (
       SELECT d.id FROM public.community_deliveries d
        WHERE d.status = 'pending' AND d.next_attempt_at <= now()
        ORDER BY d.next_attempt_at
        LIMIT $1
        FOR UPDATE SKIP LOCKED)
     UPDATE public.community_deliveries d
        SET attempts = d.attempts + 1, next_attempt_at = now() + interval '10 minutes'
       FROM due, public.community_notifications n, public.users u
      WHERE d.id = due.id AND n.id = d.notification_id AND u.id = n.user_id
     RETURNING d.id, d.channel, d.attempts, n.user_id, u.email, u.name, n.title, n.body, n.link, n.kind, n.read_at, n.data`,
    [batch],
  );

  let sent = 0;
  let failed = 0;
  for (const d of rows) {
    try {
      if (d.channel === "email") {
        if (!d.email) throw new Error("No email address");
        // Event emails also carry the join button and a calendar invite
        const extras =
          EVENT_KINDS.includes(d.kind) && d.data?.event_id
            ? await eventEmailExtras(d.data.event_id, d.email)
            : null;
        const { html, text } = renderEmail({
          title: d.title,
          body: d.body,
          link: d.link,
          name: d.name,
          action: extras?.action ?? d.data?.email?.action ?? null,
          details: d.data?.email?.details ?? null,
          linkLabel: d.data?.email?.link_label,
          plain: d.data?.email?.plain,
          note: d.data?.email?.note ?? null,
        });
        await sendEmail(d.email, d.title, html, text, extras?.attachments);
      } else {
        // Already seen in the app: no need to buzz the phone
        if (d.read_at) {
          await pool.query(
            `UPDATE public.community_deliveries SET status = 'skipped' WHERE id = $1`,
            [d.id],
          );
          continue;
        }
        const n = await sendPushToUser(d.user_id, {
          title: d.title,
          body: d.body,
          url: siteLink(d.link),
          tag: d.kind,
        });
        if (n === 0) {
          await pool.query(
            `UPDATE public.community_deliveries SET status = 'skipped' WHERE id = $1`,
            [d.id],
          );
          continue;
        }
      }
      await pool.query(
        `UPDATE public.community_deliveries SET status = 'sent', sent_at = now(), error = NULL WHERE id = $1`,
        [d.id],
      );
      sent++;
    } catch (e) {
      failed++;
      const message = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      const giveUp = d.attempts >= MAX_DELIVERY_ATTEMPTS;
      // Backoff: 1, 4, 9, 16 minutes
      await pool.query(
        `UPDATE public.community_deliveries
            SET status = CASE WHEN $3 THEN 'failed' ELSE 'pending' END,
                error = $2,
                next_attempt_at = now() + make_interval(mins => $4)
          WHERE id = $1`,
        [d.id, message, giveUp, d.attempts * d.attempts],
      );
    }
  }
  return { sent, failed };
}

// ─────────────────────────────────────────────────────────────────────────────
// Member endpoints
// ─────────────────────────────────────────────────────────────────────────────

export async function listMyNotifications(userId: string, opts: { limit: number; before?: Date }) {
  const params: unknown[] = [userId, opts.limit];
  let cursor = "";
  if (opts.before) {
    params.push(opts.before);
    cursor = "AND created_at < $3";
  }
  const [{ rows }, { rows: unread }] = await Promise.all([
    pool.query(
      `SELECT id, kind, title, body, link, read_at, created_at
         FROM public.community_notifications
        WHERE user_id = $1 ${cursor}
        ORDER BY created_at DESC
        LIMIT $2`,
      params,
    ),
    pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.community_notifications WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    ),
  ]);
  return { unread: unread[0].n, items: rows };
}

export async function unreadCount(userId: string): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.community_notifications WHERE user_id = $1 AND read_at IS NULL`,
    [userId],
  );
  return rows[0].n;
}

export async function markRead(userId: string, ids: string[] | "all") {
  if (ids === "all") {
    await pool.query(
      `UPDATE public.community_notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`,
      [userId],
    );
  } else if (ids.length) {
    await pool.query(
      `UPDATE public.community_notifications SET read_at = now()
        WHERE user_id = $1 AND id = ANY($2::uuid[]) AND read_at IS NULL`,
      [userId, ids],
    );
  }
  return unreadCount(userId);
}

export type Prefs = {
  in_app: boolean;
  email: boolean;
  push: boolean;
  new_posts: boolean;
  announcements: boolean;
  replies: boolean;
  reminders: boolean;
};

const DEFAULT_PREFS: Prefs = {
  in_app: true,
  email: true,
  push: true,
  new_posts: true,
  announcements: true,
  replies: true,
  reminders: true,
};

export async function getPrefs(userId: string) {
  const [{ rows }, { rows: devices }] = await Promise.all([
    pool.query<Prefs>(
      `SELECT in_app, email, push, new_posts, announcements, replies, reminders
         FROM public.community_notification_prefs WHERE user_id = $1`,
      [userId],
    ),
    pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.community_push_subscriptions WHERE user_id = $1`,
      [userId],
    ),
  ]);
  return {
    ...(rows[0] ?? DEFAULT_PREFS),
    push_devices: devices[0].n,
    email_available: emailConfigured(),
    push_available: pushConfigured(),
  };
}

export async function savePrefs(userId: string, p: Partial<Prefs>) {
  const merged = { ...DEFAULT_PREFS, ...(await getPrefs(userId)), ...p };
  await pool.query(
    `INSERT INTO public.community_notification_prefs
       (user_id, in_app, email, push, new_posts, announcements, replies, reminders)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (user_id) DO UPDATE SET
       in_app = EXCLUDED.in_app, email = EXCLUDED.email, push = EXCLUDED.push,
       new_posts = EXCLUDED.new_posts, announcements = EXCLUDED.announcements,
       replies = EXCLUDED.replies, reminders = EXCLUDED.reminders`,
    [
      userId,
      merged.in_app,
      merged.email,
      merged.push,
      merged.new_posts,
      merged.announcements,
      merged.replies,
      merged.reminders,
    ],
  );
  return getPrefs(userId);
}

export async function savePushSubscription(
  userId: string,
  sub: { endpoint: string; p256dh: string; auth: string },
  userAgent: string | null,
) {
  // One row per browser endpoint; if another account used this browser before, it moves to this one
  await pool.query(
    `INSERT INTO public.community_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET
       user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       user_agent = EXCLUDED.user_agent, created_at = now()`,
    [userId, sub.endpoint, sub.p256dh, sub.auth, userAgent?.slice(0, 300) ?? null],
  );
}

export async function deletePushSubscription(userId: string, endpoint: string) {
  await pool.query(
    `DELETE FROM public.community_push_subscriptions WHERE user_id = $1 AND endpoint = $2`,
    [userId, endpoint],
  );
}

/** Admin: delivery health for the last 7 days. */
export async function deliveryStats() {
  const { rows } = await pool.query(
    `SELECT channel, status, count(*)::int AS n
       FROM public.community_deliveries
      WHERE created_at > now() - interval '7 days'
      GROUP BY channel, status`,
  );
  const { rows: recentFailures } = await pool.query(
    `SELECT d.channel, d.error, d.attempts, d.created_at, n.title, u.email
       FROM public.community_deliveries d
       JOIN public.community_notifications n ON n.id = d.notification_id
       JOIN public.users u ON u.id = n.user_id
      WHERE d.status = 'failed'
      ORDER BY d.created_at DESC
      LIMIT 10`,
  );
  return {
    by_status: rows,
    recent_failures: recentFailures,
    email_available: emailConfigured(),
    push_available: pushConfigured(),
  };
}
