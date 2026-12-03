/**
 * @file events.service.ts
 * @description The community calendar.
 *
 *   Admins and specialists add live sessions with a Zoom, Google Meet or
 *   other https meeting link. Active members (and staff) see them in the
 *   calendar; other members see nothing.
 *
 *   Members are told by notification (in-app, email with a calendar invite,
 *   push, following their preferences):
 *   - when an event is added            (event_new)
 *   - when its time, link or title change (event_updated, invite replaced)
 *   - when it is cancelled              (event_cancelled, invite removed)
 *   - about 24 hours before it starts   (event_reminder, from the scheduler)
 *
 *   Specialists can change only the events they added; admins can change all.
 */
import { pool } from "../../db/supabase";
import { badRequest, HttpError } from "../../libs/httpError";
import type { CommunityAccess } from "./entitlement.service";
import type { Actor } from "./members.service";
import { logAudit } from "./audit.service";
import { notify, type NotificationKind } from "./notifications.service";
import { eventWhen, meetingProvider, type EventRow } from "./eventEmail";

export type EventInput = {
  title: string;
  description: string;
  starts_at: Date;
  ends_at: Date;
  meeting_url: string;
  host_name?: string | null;
  notify: boolean;
};

type FullRow = EventRow & {
  created_by: string | null;
  creator_name: string | null;
  notified_at: Date | null;
  cancelled_at: Date | null;
  created_at: Date;
};

const SELECT = `
  SELECT e.id, e.title, e.description, e.starts_at, e.ends_at, e.meeting_url, e.host_name,
         e.status, e.sequence, e.created_by, u.name AS creator_name, e.notified_at,
         e.cancelled_at, e.created_at
    FROM public.community_events e
    LEFT JOIN public.users u ON u.id = e.created_by`;

/** Page link members land on from a notification or email. */
export const eventLink = (id: string) => `/community?view=events&event=${id}`;

function shape(e: FullRow, viewer: { userId: string; isAdmin: boolean; isStaff: boolean }) {
  const canEdit = viewer.isAdmin || (viewer.isStaff && e.created_by === viewer.userId);
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    starts_at: e.starts_at,
    ends_at: e.ends_at,
    meeting_url: e.meeting_url,
    provider: meetingProvider(e.meeting_url),
    host_name: e.host_name ?? e.creator_name,
    status: e.status,
    cancelled_at: e.cancelled_at,
    can_edit: canEdit,
  };
}

export type CommunityEvent = ReturnType<typeof shape>;

/** Active members and staff; everyone else gets locked: true and no events. */
export function canSeeEvents(acc: CommunityAccess): boolean {
  return acc.isStaff || acc.member?.status === "active";
}

/** Events overlapping [from, to), oldest first. Cancelled ones are kept so members see the change. */
export async function listEvents(acc: CommunityAccess, range: { from?: Date; to?: Date }) {
  if (!canSeeEvents(acc)) return { locked: true, items: [] as CommunityEvent[] };
  const now = new Date();
  const from = range.from ?? new Date(now.getFullYear(), now.getMonth(), 1);
  const to = range.to ?? new Date(from.getTime() + 62 * 86_400_000);
  if (to <= from) throw badRequest("The range must end after it starts");
  if (to.getTime() - from.getTime() > 400 * 86_400_000) throw badRequest("The range is too long");
  const { rows } = await pool.query<FullRow>(
    `${SELECT}
      WHERE e.ends_at > $1 AND e.starts_at < $2
      ORDER BY e.starts_at, e.created_at
      LIMIT 500`,
    [from, to],
  );
  return { locked: false, items: rows.map((r) => shape(r, acc)) };
}

/** The next few upcoming events (for the community home). */
export async function upcomingEvents(acc: CommunityAccess, limit = 3) {
  if (!canSeeEvents(acc)) return { locked: true, items: [] as CommunityEvent[] };
  const { rows } = await pool.query<FullRow>(
    `${SELECT}
      WHERE e.status = 'scheduled' AND e.ends_at > now()
      ORDER BY e.starts_at
      LIMIT $1`,
    [limit],
  );
  return { locked: false, items: rows.map((r) => shape(r, acc)) };
}

export async function getEvent(acc: CommunityAccess, id: string) {
  if (!canSeeEvents(acc)) throw new HttpError(403, "Active membership required");
  const { rows } = await pool.query<FullRow>(`${SELECT} WHERE e.id = $1`, [id]);
  if (!rows[0]) throw new Error("Not found");
  return shape(rows[0], acc);
}

// ─────────────────────────────────────────────────────────────────────────────
// Staff
// ─────────────────────────────────────────────────────────────────────────────

type Staff = Actor & { isAdmin: boolean };
const staffViewer = (a: Staff) => ({ userId: a.userId, isAdmin: a.isAdmin, isStaff: true });

export async function listAdminEvents(
  actor: Staff,
  q: { when: "upcoming" | "past" | "all"; limit: number; offset: number },
) {
  const where = { upcoming: "e.ends_at > now()", past: "e.ends_at <= now()", all: "true" }[q.when];
  const order = q.when === "upcoming" ? "e.starts_at ASC" : "e.starts_at DESC";
  const [{ rows }, { rows: total }] = await Promise.all([
    pool.query<FullRow>(`${SELECT} WHERE ${where} ORDER BY ${order} LIMIT $1 OFFSET $2`, [
      q.limit,
      q.offset,
    ]),
    pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.community_events e WHERE ${where}`,
    ),
  ]);
  return { total: total[0].n, items: rows.map((r) => shape(r, staffViewer(actor))) };
}

async function loadForEdit(id: string, actor: Staff): Promise<FullRow> {
  const { rows } = await pool.query<FullRow>(`${SELECT} WHERE e.id = $1`, [id]);
  const e = rows[0];
  if (!e) throw new Error("Not found");
  if (!actor.isAdmin && e.created_by !== actor.userId) {
    throw new HttpError(403, "You can only change events you added");
  }
  return e;
}

export async function createEvent(input: EventInput, actor: Staff) {
  if (input.ends_at <= new Date()) throw badRequest("The event has already ended");
  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO public.community_events
       (title, description, starts_at, ends_at, meeting_url, host_name, created_by, updated_by,
        pending_notice, pending_notice_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $7,
             CASE WHEN $8 THEN 'event_new' END, CASE WHEN $8 THEN $7::uuid END)
     RETURNING id`,
    [
      input.title,
      input.description,
      input.starts_at,
      input.ends_at,
      input.meeting_url,
      input.host_name || null,
      actor.userId,
      input.notify,
    ],
  );
  const id = rows[0].id;
  await logAudit({
    actorId: actor.userId,
    action: "event.create",
    targetType: "event",
    targetId: id,
    after: { title: input.title, starts_at: input.starts_at, notify: input.notify },
    ip: actor.ip,
  });
  const ev = await loadForEdit(id, actor);
  return { event: shape(ev, staffViewer(actor)), shouldNotify: input.notify };
}

export async function updateEvent(id: string, input: EventInput, actor: Staff) {
  const before = await loadForEdit(id, actor);
  if (before.status === "cancelled") throw badRequest("This event was cancelled");
  // Changes members must hear about; a typo in the description is not one
  const important =
    before.title !== input.title ||
    before.starts_at.getTime() !== input.starts_at.getTime() ||
    before.ends_at.getTime() !== input.ends_at.getTime() ||
    before.meeting_url !== input.meeting_url;
  const timeChanged =
    before.starts_at.getTime() !== input.starts_at.getTime() ||
    before.ends_at.getTime() !== input.ends_at.getTime();
  const tell = input.notify && important && input.ends_at > new Date();

  await pool.query(
    `UPDATE public.community_events
        SET title = $2, description = $3, starts_at = $4, ends_at = $5, meeting_url = $6,
            host_name = $7, updated_by = $8,
            sequence = sequence + CASE WHEN $9 THEN 1 ELSE 0 END,
            reminded_at = CASE WHEN $10 THEN NULL ELSE reminded_at END,
            -- A new event not announced yet stays "new"
            pending_notice = CASE WHEN $9 THEN COALESCE(pending_notice, 'event_updated') ELSE pending_notice END,
            pending_notice_by = CASE WHEN $9 THEN $8::uuid ELSE pending_notice_by END
      WHERE id = $1`,
    [
      id,
      input.title,
      input.description,
      input.starts_at,
      input.ends_at,
      input.meeting_url,
      input.host_name || null,
      actor.userId,
      tell,
      timeChanged,
    ],
  );
  await logAudit({
    actorId: actor.userId,
    action: "event.update",
    targetType: "event",
    targetId: id,
    before: { title: before.title, starts_at: before.starts_at, meeting_url: before.meeting_url },
    after: {
      title: input.title,
      starts_at: input.starts_at,
      meeting_url: input.meeting_url,
      notified: tell,
    },
    ip: actor.ip,
  });
  const ev = await loadForEdit(id, actor);
  return { event: shape(ev, staffViewer(actor)), shouldNotify: tell };
}

export async function cancelEvent(id: string, actor: Staff) {
  const before = await loadForEdit(id, actor);
  if (before.status === "cancelled")
    return { event: shape(before, staffViewer(actor)), shouldNotify: false };
  await pool.query(
    `UPDATE public.community_events
        SET status = 'cancelled', cancelled_at = now(), sequence = sequence + 1, updated_by = $2,
            pending_notice = CASE WHEN $3 THEN 'event_cancelled' END,
            pending_notice_by = CASE WHEN $3 THEN $2::uuid END
      WHERE id = $1`,
    [id, actor.userId, Boolean(before.notified_at) && before.ends_at > new Date()],
  );
  await logAudit({
    actorId: actor.userId,
    action: "event.cancel",
    targetType: "event",
    targetId: id,
    before: { title: before.title, starts_at: before.starts_at },
    ip: actor.ip,
  });
  const ev = await loadForEdit(id, actor);
  // Members are told only if they heard about it and it has not ended
  const shouldNotify = Boolean(before.notified_at) && before.ends_at > new Date();
  return { event: shape(ev, staffViewer(actor)), shouldNotify };
}

export async function deleteEvent(id: string, actor: Staff) {
  const before = await loadForEdit(id, actor);
  if (before.status === "scheduled" && before.ends_at > new Date() && before.notified_at) {
    throw badRequest("Members were told about this event. Cancel it instead, so they know.");
  }
  await pool.query(`DELETE FROM public.community_events WHERE id = $1`, [id]);
  await logAudit({
    actorId: actor.userId,
    action: "event.delete",
    targetType: "event",
    targetId: id,
    before: { title: before.title, starts_at: before.starts_at },
    ip: actor.ip,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Telling members
// ─────────────────────────────────────────────────────────────────────────────

/** Active members and staff, except whoever made the change. */
async function audience(exclude: string | null): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT m.user_id FROM public.community_members m WHERE m.status = 'active'
     UNION
     SELECT u.id FROM public.users u WHERE u.role IN ('admin', 'specialist')`,
  );
  return rows.map((r) => r.user_id).filter((id) => id !== exclude);
}

const TITLES: Record<
  "event_new" | "event_updated" | "event_cancelled" | "event_reminder",
  (t: string) => string
> = {
  event_new: (t) => `لقاء جديد: ${t}`,
  event_updated: (t) => `تغيير في موعد اللقاء: ${t}`,
  event_cancelled: (t) => `أُلغي اللقاء: ${t}`,
  event_reminder: (t) => `تذكير بلقاء: ${t}`,
};

/** Notifies the audience about one event. */
async function announceEvent(
  id: string,
  kind: "event_new" | "event_updated" | "event_cancelled" | "event_reminder",
  exclude: string | null,
): Promise<number> {
  const { rows } = await pool.query<FullRow>(`${SELECT} WHERE e.id = $1`, [id]);
  const e = rows[0];
  if (!e) return 0;
  const lines = [eventWhen(e)];
  if (kind !== "event_cancelled") {
    if (e.host_name) lines.push(`مع ${e.host_name}`);
    if (e.description) lines.push(e.description.slice(0, 600));
  }
  return notify(await audience(exclude), {
    kind: kind as NotificationKind,
    title: TITLES[kind](e.title).slice(0, 200),
    body: lines.join("\n\n"),
    link: eventLink(e.id),
    data: { event_id: e.id },
    forcePush: kind === "event_cancelled",
  });
}

/**
 * Reminders about 24 hours before. Runs from the scheduler; claiming
 * reminded_at in the same statement makes it safe to run twice at once.
 * Skipped when members were told about the event inside the last 24 hours
 * before it (that message already did the job).
 */
export async function sendEventReminders(): Promise<number> {
  const { rows } = await pool.query<{ id: string }>(
    `UPDATE public.community_events
        SET reminded_at = now()
      WHERE id IN (
        SELECT id FROM public.community_events
         WHERE status = 'scheduled' AND reminded_at IS NULL
           AND starts_at > now() AND starts_at <= now() + interval '24 hours'
           AND (notified_at IS NULL OR notified_at < starts_at - interval '24 hours')
         FOR UPDATE SKIP LOCKED)
     RETURNING id`,
  );
  let total = 0;
  for (const r of rows) total += await announceEvent(r.id, "event_reminder", null);
  return total;
}

/**
 * Sends every notice still waiting (added, changed, cancelled). Claiming
 * the notice and setting notified_at in one statement makes each one go out
 * exactly once, even when the request and the scheduler run at the same time.
 * Runs right after a change and on every scheduler run (in case the first
 * try did not happen).
 */
export async function announcePendingEvents(): Promise<number> {
  const { rows } = await pool.query<{
    id: string;
    kind: "event_new" | "event_updated" | "event_cancelled";
    by: string | null;
  }>(
    `UPDATE public.community_events e
        SET pending_notice = NULL, pending_notice_by = NULL, notified_at = now()
       FROM (SELECT id, pending_notice, pending_notice_by FROM public.community_events
              WHERE pending_notice IS NOT NULL
              FOR UPDATE SKIP LOCKED) p
      WHERE e.id = p.id
     RETURNING e.id, p.pending_notice AS kind, p.pending_notice_by AS by`,
  );
  let total = 0;
  for (const r of rows) total += await announceEvent(r.id, r.kind, r.by);
  return total;
}
