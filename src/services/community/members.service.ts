/**
 * @file members.service.ts
 * @description Community membership: join requests, the admin's member list,
 *   payments and periods, suspension and revocation, private notes and the
 *   overview numbers. Every admin change writes an audit row in the same
 *   transaction as the change.
 */
import type { PoolClient } from "pg";
import { pool } from "../../db/supabase";
import { withTransaction } from "../../db/transaction";
import { APP_TIMEZONE } from "../../config/app";
import { HttpError, badRequest, conflict } from "../../libs/httpError";
import { logAudit } from "./audit.service";
import {
  recalcMember,
  cutoffFor,
  readablePostSql,
  type MemberRow,
  type MemberStatus,
} from "./entitlement.service";
import { buildWhatsappLink, getSettings } from "./settings.service";

const DAY_MS = 86_400_000;

export type Actor = { userId: string; ip: string | null };

type UserBasics = {
  id: string;
  name: string | null;
  email: string | null;
  username: string | null;
};

async function getUserBasics(
  userId: string,
  db: PoolClient | typeof pool = pool,
): Promise<UserBasics> {
  const { rows } = await db.query<UserBasics>(
    `SELECT id, name, email, username FROM public.users WHERE id = $1`,
    [userId],
  );
  if (!rows[0]) throw new Error("User not found");
  return rows[0];
}

async function lockMember(client: PoolClient, memberId: string): Promise<MemberRow> {
  const { rows } = await client.query<MemberRow>(
    `SELECT * FROM public.community_members WHERE id = $1 FOR UPDATE`,
    [memberId],
  );
  if (!rows[0]) throw new Error("Not found");
  return rows[0];
}

async function endOpenPlayback(client: PoolClient, userId: string) {
  await client.query(
    `UPDATE public.community_playback_sessions
        SET ended_at = now(), ended_reason = 'revoked'
      WHERE user_id = $1 AND ended_at IS NULL`,
    [userId],
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Member-facing
// ─────────────────────────────────────────────────────────────────────────────

export type MyMembership = {
  status: MemberStatus | "none";
  is_admin: boolean;
  is_specialist: boolean;
  has_access: boolean;
  can_interact: boolean;
  entitled_until: Date | null;
  access_cutoff: Date | null;
  days_left: number | null;
  expiring_soon: boolean;
  requested_at: Date | null;
  joined_at: Date | null;
  terms_accepted: boolean;
  suspend_mode: MemberRow["suspend_mode"];
  renew_whatsapp_link: string | null;
  join_whatsapp_link: string | null;
  contact_whatsapp_link: string | null;
  /** Her own video progress: ready videos she can open, and how many she finished. */
  progress: { videos_available: number; videos_completed: number } | null;
};

export async function getMyMembership(userId: string): Promise<MyMembership> {
  const [user, settings] = await Promise.all([getUserBasics(userId), getSettings()]);
  const { rows } = await pool.query<MemberRow & { role: string }>(
    `SELECT u.role, m.*
       FROM public.users u
       LEFT JOIN public.community_members m ON m.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  const isAdmin = row?.role === "admin";
  const isStaff = isAdmin || row?.role === "specialist";
  const member = row?.id ? (row as MemberRow) : null;

  const now = Date.now();
  const until = member?.entitled_until ?? null;
  const daysLeft =
    member?.status === "active" && until
      ? Math.max(0, Math.ceil((until.getTime() - now) / DAY_MS))
      : null;
  const cutoff = cutoffFor(member);
  const hasAccess = isStaff || cutoff !== null;

  let progress: MyMembership["progress"] = null;
  if (hasAccess) {
    const { rows: pr } = await pool.query<{ available: number; completed: number }>(
      `SELECT count(*)::int AS available,
              count(*) FILTER (WHERE g.completed)::int AS completed
         FROM public.community_posts p
         JOIN public.community_videos v ON v.post_id = p.id AND v.status = 'ready'
         LEFT JOIN public.community_video_progress g ON g.video_id = v.id AND g.user_id = $3
        WHERE ${readablePostSql("$1", "$2")}`,
      [isStaff ? "infinity" : cutoff, member?.id ?? null, userId],
    );
    progress = { videos_available: pr[0].available, videos_completed: pr[0].completed };
  }

  return {
    status: member?.status ?? "none",
    is_admin: isAdmin,
    is_specialist: row?.role === "specialist",
    has_access: hasAccess,
    can_interact: isStaff || member?.status === "active",
    entitled_until: until,
    access_cutoff: cutoff,
    days_left: daysLeft,
    expiring_soon: daysLeft !== null && daysLeft <= settings.expiry_warning_days,
    requested_at: member?.requested_at ?? null,
    joined_at: member?.joined_at ?? null,
    terms_accepted: Boolean(member?.terms_accepted_at),
    suspend_mode: member?.suspend_mode ?? null,
    renew_whatsapp_link: member
      ? buildWhatsappLink(settings, settings.renew_whatsapp_message, user)
      : null,
    // Not a member yet (or waiting): the join message. The page opens it as a
    // plain link, so phones and in-app browsers never block it.
    join_whatsapp_link:
      !member || member.status === "pending"
        ? buildWhatsappLink(settings, settings.whatsapp_message, user)
        : null,
    // Rejected request: "contact the team" instead of the join button
    contact_whatsapp_link:
      member?.status === "rejected"
        ? buildWhatsappLink(settings, settings.rejected_whatsapp_message, user)
        : null,
    progress,
  };
}

/**
 * Saves (or refreshes) a join request and returns the WhatsApp link the
 * member opens to arrange payment. Never changes an existing status: only
 * the admin activates, suspends or revokes.
 */
export async function requestToJoin(userId: string, ip: string | null) {
  const [user, settings] = await Promise.all([getUserBasics(userId), getSettings()]);

  const member = await withTransaction(async (client) => {
    const { rows } = await client.query<MemberRow>(
      `INSERT INTO public.community_members (user_id, status, requested_at, terms_accepted_at)
       VALUES ($1, 'pending', now(), now())
       ON CONFLICT (user_id) DO UPDATE
         SET requested_at = now(),
             terms_accepted_at = COALESCE(public.community_members.terms_accepted_at, now())
       RETURNING *`,
      [userId],
    );
    await logAudit(
      {
        actorId: userId,
        action: "member.join_request",
        targetType: "member",
        targetId: rows[0].id,
        ip,
      },
      client,
    );
    return rows[0];
  });

  const isRenewal = member.status === "active" || member.status === "expired";
  // A rejected request stays rejected; she gets the "contact the team" message
  const link = buildWhatsappLink(
    settings,
    member.status === "rejected"
      ? settings.rejected_whatsapp_message
      : isRenewal
        ? settings.renew_whatsapp_message
        : settings.whatsapp_message,
    user,
  );
  // link is null when the admin has not set a WhatsApp number yet; the
  // request is still saved and shows up in the admin's pending list.
  return { status: member.status, whatsapp_link: link, is_renewal: isRenewal };
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin: lists and details
// ─────────────────────────────────────────────────────────────────────────────

export type MemberFilter =
  "all" | "rejected" | "pending" | "active" | "expiring" | "expired" | "suspended" | "revoked";

export async function listMembers(opts: {
  filter: MemberFilter;
  q: string;
  limit: number;
  offset: number;
}) {
  const settings = await getSettings();
  const params: unknown[] = [settings.expiry_warning_days];
  const where: string[] = [];

  if (opts.filter === "expiring") {
    where.push(`m.status = 'active' AND m.entitled_until <= now() + make_interval(days => $1)`);
  } else if (opts.filter !== "all") {
    params.push(opts.filter);
    where.push(`m.status = $${params.length}`);
  }
  if (opts.q) {
    params.push(`%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const i = params.length;
    where.push(`(u.name ILIKE $${i} OR u.email ILIKE $${i} OR u.username ILIKE $${i})`);
  }
  params.push(opts.limit, opts.offset);
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const { rows } = await pool.query(
    `SELECT m.id, m.user_id, m.status, m.entitled_until, m.requested_at, m.joined_at,
            m.suspend_mode, m.status_reason, m.created_at,
            u.name, u.email, u.username, u.profile_image,
            (m.status = 'active' AND m.entitled_until <= now() + make_interval(days => $1)) AS expiring_soon,
            lp.paid_at AS last_paid_at, lp.amount::float8 AS last_amount, lp.currency AS last_currency,
            -- New: first subscription (at most one paid period so far), not a renewal
            ((SELECT count(*) FROM public.community_periods pe
               WHERE pe.member_id = m.id AND pe.voided_at IS NULL) <= 1) AS is_new,
            count(*) OVER () AS total
       FROM public.community_members m
       JOIN public.users u ON u.id = m.user_id
       LEFT JOIN LATERAL (
         SELECT paid_at, amount, currency FROM public.community_payments
          WHERE member_id = m.id AND voided_at IS NULL
          ORDER BY paid_at DESC LIMIT 1
       ) lp ON true
       ${whereSql}
      ORDER BY
        CASE m.status WHEN 'pending' THEN 0 ELSE 1 END,
        COALESCE(m.requested_at, m.created_at) DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  const total = rows[0] ? Number(rows[0].total) : 0;
  return { total, items: rows.map(({ total: _t, ...r }) => r) };
}

export async function getMemberDetail(memberId: string) {
  const { rows } = await pool.query(
    `SELECT m.*, u.name, u.email, u.username, u.profile_image, u.created_at AS user_created_at,
            ((SELECT count(*) FROM public.community_periods pe
               WHERE pe.member_id = m.id AND pe.voided_at IS NULL) <= 1) AS is_new
       FROM public.community_members m
       JOIN public.users u ON u.id = m.user_id
      WHERE m.id = $1`,
    [memberId],
  );
  if (!rows[0]) throw new Error("Not found");

  const [periods, payments, notes, activity] = await Promise.all([
    pool.query(
      `SELECT p.id, p.starts_at, p.ends_at, p.payment_id, p.voided_at, p.void_reason, p.created_at,
              u.name AS created_by_name
         FROM public.community_periods p
         LEFT JOIN public.users u ON u.id = p.created_by
        WHERE p.member_id = $1
        ORDER BY p.starts_at DESC`,
      [memberId],
    ),
    pool.query(
      `SELECT p.id, p.amount::float8 AS amount, p.currency, p.method, p.reference, p.notes,
              p.paid_at, p.voided_at, p.void_reason, p.created_at, u.name AS recorded_by_name,
              p.receipt_no, p.receipt_sent_at, p.method_detail
         FROM public.community_payments p
         LEFT JOIN public.users u ON u.id = p.recorded_by
        WHERE p.member_id = $1
        ORDER BY p.paid_at DESC`,
      [memberId],
    ),
    pool.query(
      `SELECT n.id, n.body, n.created_at, u.name AS author_name
         FROM public.community_admin_notes n
         LEFT JOIN public.users u ON u.id = n.author_id
        WHERE n.member_id = $1
        ORDER BY n.created_at DESC`,
      [memberId],
    ),
    pool.query(
      `SELECT a.id, a.action, a.created_at, u.name AS actor_name
         FROM public.community_audit_log a
         LEFT JOIN public.users u ON u.id = a.actor_id
        WHERE a.target_type = 'member' AND a.target_id = $1
        ORDER BY a.created_at DESC
        LIMIT 50`,
      [memberId],
    ),
  ]);

  return {
    member: rows[0],
    periods: periods.rows,
    payments: payments.rows,
    notes: notes.rows,
    activity: activity.rows,
  };
}

/**
 * Adds someone who arranged payment without pressing Join. Finds her by
 * email or by username (sign-up asks only for a username, so many accounts
 * have no email).
 */
export async function addMemberByEmail(identifier: string, actor: Actor) {
  const value = identifier.trim().replace(/^@/, "");
  const byEmail = value.includes("@");
  const { rows: users } = await pool.query<{ id: string }>(
    byEmail
      ? `SELECT id FROM public.users WHERE lower(email) = lower($1) LIMIT 1`
      : `SELECT id FROM public.users WHERE lower(username) = lower($1) LIMIT 1`,
    [value],
  );
  if (!users[0]) throw new Error("User not found");
  return addMemberByUserId(users[0].id, actor);
}

/**
 * Accounts the admin can pick when adding a member: search by name,
 * username or email. Shows whether each one is already a member and
 * whether she has an email (no email means no welcome or receipt emails).
 */
export async function searchUsersForMembership(q: string, limit: number) {
  const term = q.trim().replace(/^@/, "");
  const like = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const { rows } = await pool.query<{
    id: string;
    name: string | null;
    username: string | null;
    email: string | null;
    profile_image: string | null;
    created_at: Date | null;
    member_id: string | null;
    member_status: string | null;
  }>(
    `SELECT u.id, u.name, u.username, u.email, u.profile_image, u.created_at,
            m.id AS member_id, m.status AS member_status
       FROM public.users u
       LEFT JOIN public.community_members m ON m.user_id = u.id
      WHERE u.role = 'user'
        AND ($1 = '' OR u.name ILIKE $2 OR u.username ILIKE $2 OR u.email ILIKE $2)
      ORDER BY (m.id IS NOT NULL), u.created_at DESC NULLS LAST
      LIMIT $3`,
    [term, like, limit],
  );
  return rows.map((r) => ({ ...r, has_email: Boolean(r.email) }));
}

/** Adds an account picked from the list. */
export async function addMemberByUserId(userId: string, actor: Actor) {
  const { rows: users } = await pool.query<{ id: string }>(
    `SELECT id FROM public.users WHERE id = $1`,
    [userId],
  );
  if (!users[0]) throw new Error("User not found");

  return withTransaction(async (client) => {
    const { rows } = await client.query<MemberRow & { inserted: boolean }>(
      `INSERT INTO public.community_members (user_id, status)
       VALUES ($1, 'pending')
       ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
       RETURNING *, (xmax = 0) AS inserted`,
      [users[0].id],
    );
    if (rows[0].inserted) {
      await logAudit(
        {
          actorId: actor.userId,
          action: "member.create",
          targetType: "member",
          targetId: rows[0].id,
          ip: actor.ip,
        },
        client,
      );
    }
    return { id: rows[0].id, created: rows[0].inserted };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin: payments and periods
// ─────────────────────────────────────────────────────────────────────────────

export type PaymentInput = {
  amount: number;
  currency: string;
  method: "bit" | "paybox" | "bank_transfer" | "cash" | "other" | "whatsapp";
  method_detail?: string | null;
  paid_at?: Date;
  reference?: string | null;
  notes?: string | null;
  starts_at?: Date;
  ends_at?: Date;
};

/**
 * Records a payment and the period it pays for, in one transaction.
 * Without explicit dates the period continues from the current end (so an
 * early renewal loses no days) or starts now, and lasts period_days.
 */
export async function recordPayment(memberId: string, input: PaymentInput, actor: Actor) {
  const settings = await getSettings();

  return withTransaction(async (client) => {
    const member = await lockMember(client, memberId);
    if (member.status === "revoked") throw conflict("Membership is revoked. Reactivate it first.");

    // Use the database clock: recalcMember compares periods with now() in
    // this same transaction, so a start time from the app server's clock
    // (a few ms later) would leave a brand-new period "not started yet".
    const { rows: clock } = await client.query<{ now: Date }>("SELECT now() AS now");
    const now = clock[0].now;
    const startsAt =
      input.starts_at ??
      (member.entitled_until && member.entitled_until > now ? member.entitled_until : now);
    const endsAt = input.ends_at ?? new Date(startsAt.getTime() + settings.period_days * DAY_MS);
    if (endsAt <= startsAt) throw badRequest("The period must end after it starts");

    const { rows: pay } = await client.query<{ id: string }>(
      `INSERT INTO public.community_payments
         (member_id, amount, currency, method, paid_at, reference, notes, recorded_by, method_detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id`,
      [
        memberId,
        input.amount,
        input.currency.toUpperCase(),
        input.method,
        input.paid_at ?? now,
        input.reference ?? null,
        input.notes ?? null,
        actor.userId,
        input.method === "other" ? input.method_detail?.trim() || null : null,
      ],
    );
    const { rows: period } = await client.query<{ id: string }>(
      `INSERT INTO public.community_periods (member_id, payment_id, starts_at, ends_at, created_by)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [memberId, pay[0].id, startsAt, endsAt, actor.userId],
    );

    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "payment.record",
        targetType: "member",
        targetId: memberId,
        before: { status: member.status, entitled_until: member.entitled_until },
        after: {
          status: after.status,
          entitled_until: after.entitled_until,
          payment_id: pay[0].id,
          period_id: period[0].id,
          amount: input.amount,
          currency: input.currency.toUpperCase(),
          starts_at: startsAt,
          ends_at: endsAt,
        },
        ip: actor.ip,
      },
      client,
    );
    return {
      payment_id: pay[0].id,
      period_id: period[0].id,
      became_active: member.status !== "active" && after.status === "active",
      member: after,
    };
  });
}

/**
 * Opens access without recording a payment (a gift, a trial, a partner):
 * a period with no payment, starting now or when the current one ends.
 * The reason, if given, is kept as a private note.
 */
export async function grantAccess(
  memberId: string,
  input: { starts_at?: Date; ends_at?: Date; reason?: string | null },
  actor: Actor,
) {
  const settings = await getSettings();
  return withTransaction(async (client) => {
    const member = await lockMember(client, memberId);
    if (member.status === "revoked") throw conflict("Membership is revoked. Reactivate it first.");
    const { rows: clock } = await client.query<{ now: Date }>("SELECT now() AS now");
    const now = clock[0].now;
    const startsAt =
      input.starts_at ??
      (member.entitled_until && member.entitled_until > now ? member.entitled_until : now);
    const endsAt = input.ends_at ?? new Date(startsAt.getTime() + settings.period_days * DAY_MS);
    if (endsAt <= startsAt) throw badRequest("The period must end after it starts");

    const { rows: period } = await client.query<{ id: string }>(
      `INSERT INTO public.community_periods (member_id, payment_id, starts_at, ends_at, created_by)
       VALUES ($1, NULL, $2, $3, $4)
       RETURNING id`,
      [memberId, startsAt, endsAt, actor.userId],
    );
    const reason = input.reason?.trim();
    if (reason) {
      await client.query(
        `INSERT INTO public.community_admin_notes (member_id, author_id, body) VALUES ($1, $2, $3)`,
        [memberId, actor.userId, `تفعيل بدون دفعة: ${reason}`],
      );
    }
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "period.grant",
        targetType: "member",
        targetId: memberId,
        before: { status: member.status, entitled_until: member.entitled_until },
        after: {
          status: after.status,
          entitled_until: after.entitled_until,
          period_id: period[0].id,
          starts_at: startsAt,
          ends_at: endsAt,
          reason: reason || null,
        },
        ip: actor.ip,
      },
      client,
    );
    return {
      period_id: period[0].id,
      became_active: member.status !== "active" && after.status === "active",
      member: after,
    };
  });
}

/** Rejects a join request (pending only). The reason is private to the admins. */
export async function rejectRequest(
  memberId: string,
  reason: string | null | undefined,
  actor: Actor,
) {
  return withTransaction(async (client) => {
    const member = await lockMember(client, memberId);
    if (member.status !== "pending") throw conflict("Only a pending request can be rejected");
    const { rows } = await client.query<MemberRow>(
      `UPDATE public.community_members SET status = 'rejected', status_reason = $2
        WHERE id = $1 RETURNING *`,
      [memberId, reason?.trim() || null],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.reject",
        targetType: "member",
        targetId: memberId,
        after: { reason: reason?.trim() || null },
        ip: actor.ip,
      },
      client,
    );
    return rows[0];
  });
}

/** Undoes a rejection: the request is pending again. */
export async function unrejectRequest(memberId: string, actor: Actor) {
  return withTransaction(async (client) => {
    const member = await lockMember(client, memberId);
    if (member.status !== "rejected") throw conflict("The request is not rejected");
    await client.query(
      `UPDATE public.community_members SET status = 'pending', status_reason = NULL WHERE id = $1`,
      [memberId],
    );
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.unreject",
        targetType: "member",
        targetId: memberId,
        ip: actor.ip,
      },
      client,
    );
    return after;
  });
}

type PaymentPatch = Partial<{
  amount: number;
  currency: string;
  method: PaymentInput["method"];
  method_detail: string | null;
  paid_at: Date;
  reference: string | null;
  notes: string | null;
}>;

/** Edits a payment that is not deleted. The receipt number stays the same. */
export async function updatePayment(
  memberId: string,
  paymentId: string,
  patch: PaymentPatch,
  actor: Actor,
) {
  return withTransaction(async (client) => {
    await lockMember(client, memberId);
    const { rows: cur } = await client.query(
      `SELECT amount::float8 AS amount, currency, method, method_detail, paid_at, reference, notes
         FROM public.community_payments
        WHERE id = $1 AND member_id = $2 AND voided_at IS NULL FOR UPDATE`,
      [paymentId, memberId],
    );
    if (!cur[0]) throw new HttpError(404, "Payment not found");
    const next = { ...cur[0], ...patch };
    if (patch.currency) next.currency = patch.currency.toUpperCase();
    if (next.method !== "other") next.method_detail = null;
    else if (!next.method_detail?.trim())
      throw badRequest("Write what the other payment method is");
    await client.query(
      `UPDATE public.community_payments
          SET amount = $3, currency = $4, method = $5, method_detail = $6, paid_at = $7,
              reference = $8, notes = $9
        WHERE id = $1 AND member_id = $2`,
      [
        paymentId,
        memberId,
        next.amount,
        next.currency,
        next.method,
        next.method_detail,
        next.paid_at,
        next.reference,
        next.notes,
      ],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "payment.update",
        targetType: "member",
        targetId: memberId,
        before: { payment_id: paymentId, ...cur[0] },
        after: { payment_id: paymentId, ...next },
        ip: actor.ip,
      },
      client,
    );
    return { payment_id: paymentId };
  });
}

/** Deletes (voids) a payment and, by default, the period it paid for. */
export async function voidPayment(
  memberId: string,
  paymentId: string,
  opts: { reason: string; voidPeriods: boolean },
  actor: Actor,
) {
  return withTransaction(async (client) => {
    await lockMember(client, memberId);
    const { rows } = await client.query(
      `UPDATE public.community_payments
          SET voided_at = now(), voided_by = $3, void_reason = $4
        WHERE id = $1 AND member_id = $2 AND voided_at IS NULL
        RETURNING id`,
      [paymentId, memberId, actor.userId, opts.reason],
    );
    if (!rows[0]) throw new HttpError(404, "Payment not found");
    if (opts.voidPeriods) {
      await client.query(
        `UPDATE public.community_periods
            SET voided_at = now(), voided_by = $2, void_reason = $3
          WHERE payment_id = $1 AND voided_at IS NULL`,
        [paymentId, actor.userId, opts.reason],
      );
    }
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "payment.void",
        targetType: "member",
        targetId: memberId,
        after: {
          payment_id: paymentId,
          periods_voided: opts.voidPeriods,
          reason: opts.reason,
          status: after.status,
          entitled_until: after.entitled_until,
        },
        ip: actor.ip,
      },
      client,
    );
    return after;
  });
}

/** Changes the dates of a period that is not deleted; the status follows. */
export async function updatePeriod(
  memberId: string,
  periodId: string,
  patch: { starts_at?: Date; ends_at?: Date },
  actor: Actor,
) {
  return withTransaction(async (client) => {
    const member = await lockMember(client, memberId);
    const { rows: cur } = await client.query<{ starts_at: Date; ends_at: Date }>(
      `SELECT starts_at, ends_at FROM public.community_periods
        WHERE id = $1 AND member_id = $2 AND voided_at IS NULL FOR UPDATE`,
      [periodId, memberId],
    );
    if (!cur[0]) throw new HttpError(404, "Period not found");
    const startsAt = patch.starts_at ?? cur[0].starts_at;
    const endsAt = patch.ends_at ?? cur[0].ends_at;
    if (endsAt <= startsAt) throw badRequest("The period must end after it starts");
    await client.query(
      `UPDATE public.community_periods SET starts_at = $2, ends_at = $3 WHERE id = $1`,
      [periodId, startsAt, endsAt],
    );
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "period.update",
        targetType: "member",
        targetId: memberId,
        before: { period_id: periodId, ...cur[0], status: member.status },
        after: {
          period_id: periodId,
          starts_at: startsAt,
          ends_at: endsAt,
          status: after.status,
          entitled_until: after.entitled_until,
        },
        ip: actor.ip,
      },
      client,
    );
    return {
      became_active: member.status !== "active" && after.status === "active",
      member: after,
    };
  });
}

/** Voids a period (and optionally its payment). Nothing is deleted. */
export async function voidPeriod(
  memberId: string,
  periodId: string,
  opts: { reason: string; voidPayment: boolean },
  actor: Actor,
) {
  return withTransaction(async (client) => {
    await lockMember(client, memberId);
    const { rows } = await client.query<{ id: string; payment_id: string | null }>(
      `UPDATE public.community_periods
          SET voided_at = now(), voided_by = $3, void_reason = $4
        WHERE id = $1 AND member_id = $2 AND voided_at IS NULL
        RETURNING id, payment_id`,
      [periodId, memberId, actor.userId, opts.reason],
    );
    if (!rows[0]) throw new Error("Not found");

    if (opts.voidPayment && rows[0].payment_id) {
      await client.query(
        `UPDATE public.community_payments
            SET voided_at = now(), voided_by = $2, void_reason = $3
          WHERE id = $1 AND voided_at IS NULL`,
        [rows[0].payment_id, actor.userId, opts.reason],
      );
    }
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "period.void",
        targetType: "member",
        targetId: memberId,
        after: {
          period_id: periodId,
          payment_voided: opts.voidPayment,
          reason: opts.reason,
          status: after.status,
          entitled_until: after.entitled_until,
        },
        ip: actor.ip,
      },
      client,
    );
    return after;
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin: state changes
// ─────────────────────────────────────────────────────────────────────────────

export async function suspendMember(
  memberId: string,
  opts: { mode: "keep_past" | "block_all"; reason: string },
  actor: Actor,
) {
  return withTransaction(async (client) => {
    const before = await lockMember(client, memberId);
    if (before.status === "revoked") throw conflict("Membership is revoked");
    const { rows } = await client.query<MemberRow>(
      `UPDATE public.community_members
          SET status = 'suspended', suspend_mode = $2, suspended_at = now(), status_reason = $3
        WHERE id = $1
        RETURNING *`,
      [memberId, opts.mode, opts.reason],
    );
    await endOpenPlayback(client, before.user_id);
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.suspend",
        targetType: "member",
        targetId: memberId,
        before: { status: before.status },
        after: { status: "suspended", mode: opts.mode, reason: opts.reason },
        ip: actor.ip,
      },
      client,
    );
    return rows[0];
  });
}

export async function revokeMember(memberId: string, reason: string, actor: Actor) {
  return withTransaction(async (client) => {
    const before = await lockMember(client, memberId);
    const { rows } = await client.query<MemberRow>(
      `UPDATE public.community_members
          SET status = 'revoked', suspend_mode = NULL, suspended_at = NULL, status_reason = $2
        WHERE id = $1
        RETURNING *`,
      [memberId, reason],
    );
    await endOpenPlayback(client, before.user_id);
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.revoke",
        targetType: "member",
        targetId: memberId,
        before: { status: before.status },
        after: { status: "revoked", reason },
        ip: actor.ip,
      },
      client,
    );
    return rows[0];
  });
}

/** Lifts a suspension or revocation; the status then follows the periods. */
export async function reactivateMember(memberId: string, actor: Actor) {
  return withTransaction(async (client) => {
    const before = await lockMember(client, memberId);
    if (before.status !== "suspended" && before.status !== "revoked") {
      throw conflict("Membership is not suspended or revoked");
    }
    await client.query(
      `UPDATE public.community_members
          SET status = 'pending', suspend_mode = NULL, suspended_at = NULL, status_reason = NULL
        WHERE id = $1`,
      [memberId],
    );
    const after = await recalcMember(client, memberId);
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.reactivate",
        targetType: "member",
        targetId: memberId,
        before: { status: before.status },
        after: { status: after.status },
        ip: actor.ip,
      },
      client,
    );
    return after;
  });
}

export async function addNote(memberId: string, body: string, actor: Actor) {
  return withTransaction(async (client) => {
    await lockMember(client, memberId);
    const { rows } = await client.query(
      `INSERT INTO public.community_admin_notes (member_id, body, author_id)
       VALUES ($1, $2, $3)
       RETURNING id, body, created_at`,
      [memberId, body, actor.userId],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "note.add",
        targetType: "member",
        targetId: memberId,
        ip: actor.ip,
      },
      client,
    );
    return rows[0];
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin: overview and audit log
// ─────────────────────────────────────────────────────────────────────────────

export async function getOverview() {
  const settings = await getSettings();
  const warn = settings.expiry_warning_days;

  const [counts, revenue, newMembers, pending, expiring] = await Promise.all([
    pool.query<{ status: string; n: number }>(
      `SELECT status, count(*)::int AS n FROM public.community_members GROUP BY status
       UNION ALL
       SELECT 'expiring', count(*)::int FROM public.community_members
        WHERE status = 'active' AND entitled_until <= now() + make_interval(days => $1)`,
      [warn],
    ),
    pool.query<{ currency: string; total: number; payments: number }>(
      `SELECT currency, sum(amount)::float8 AS total, count(*)::int AS payments
         FROM public.community_payments
        WHERE voided_at IS NULL
          AND paid_at >= date_trunc('month', now() AT TIME ZONE $1) AT TIME ZONE $1
        GROUP BY currency
        ORDER BY total DESC`,
      [APP_TIMEZONE],
    ),
    pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.community_members
        WHERE joined_at >= date_trunc('month', now() AT TIME ZONE $1) AT TIME ZONE $1`,
      [APP_TIMEZONE],
    ),
    pool.query(
      `SELECT m.id, m.requested_at, u.name, u.email
         FROM public.community_members m JOIN public.users u ON u.id = m.user_id
        WHERE m.status = 'pending'
        ORDER BY m.requested_at DESC NULLS LAST
        LIMIT 5`,
    ),
    pool.query(
      `SELECT m.id, m.entitled_until, u.name, u.email
         FROM public.community_members m JOIN public.users u ON u.id = m.user_id
        WHERE m.status = 'active' AND m.entitled_until <= now() + make_interval(days => $1)
        ORDER BY m.entitled_until ASC
        LIMIT 5`,
      [warn],
    ),
  ]);

  const byStatus: Record<string, number> = {
    pending: 0,
    active: 0,
    expiring: 0,
    expired: 0,
    suspended: 0,
    revoked: 0,
  };
  for (const r of counts.rows) byStatus[r.status] = r.n;

  return {
    counts: byStatus,
    revenue_this_month: revenue.rows,
    new_members_this_month: newMembers.rows[0]?.n ?? 0,
    pending_requests: pending.rows,
    expiring_soon: expiring.rows,
    settings: { price: settings.price, currency: settings.currency, expiry_warning_days: warn },
  };
}

export async function listAuditLog(opts: { targetType?: string; limit: number; offset: number }) {
  const params: unknown[] = [];
  let where = "";
  if (opts.targetType) {
    params.push(opts.targetType);
    where = `WHERE a.target_type = $1`;
  }
  params.push(opts.limit, opts.offset);
  const { rows } = await pool.query(
    `SELECT a.id, a.action, a.target_type, a.target_id, a.before, a.after, a.created_at,
            u.name AS actor_name, tu.name AS member_name
       FROM public.community_audit_log a
       LEFT JOIN public.users u ON u.id = a.actor_id
       LEFT JOIN public.community_members m
              ON a.target_type = 'member' AND m.id::text = a.target_id
       LEFT JOIN public.users tu ON tu.id = m.user_id
       ${where}
      ORDER BY a.created_at DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  return rows;
}
