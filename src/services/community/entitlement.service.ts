/**
 * @file entitlement.service.ts
 * @description The single source of truth for who can see community content.
 *
 *   Rules (see the implementation plan, "Subscription lifecycle"):
 *   1. entitled_until = latest end of a non-voided paid period.
 *   2. A published post is readable when publish_at <= now() and
 *      publish_at <= the member's access cutoff, or when the admin granted it.
 *   3. While a period covers today the cutoff is in the future, so everything
 *      published so far is readable. When it lapses the cutoff freezes at the
 *      last paid moment: older posts stay, newer posts lock.
 *   4. Suspension (keep_past) freezes the cutoff at the suspension time;
 *      suspension (block_all) and revocation remove access entirely.
 *   5. Admins and specialists (staff) see everything, without a membership.
 *
 *   Every read and write route calls getCommunityAccess(); the frontend only
 *   mirrors what the API already enforces.
 */
import type { PoolClient } from "pg";
import { pool } from "../../db/supabase";

export type MemberStatus = "pending" | "active" | "expired" | "suspended" | "revoked" | "rejected";

export type MemberRow = {
  id: string;
  user_id: string;
  status: MemberStatus;
  entitled_until: Date | null;
  suspend_mode: "keep_past" | "block_all" | null;
  suspended_at: Date | null;
  status_reason: string | null;
  requested_at: Date | null;
  joined_at: Date | null;
  terms_accepted_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type CommunityAccess = {
  userId: string;
  isAdmin: boolean;
  /** Specialists write posts and videos and can pin comments. */
  isSpecialist: boolean;
  /** Admin or specialist: full access, can always interact. */
  isStaff: boolean;
  member: MemberRow | null;
  /** Posts published on or before this moment are readable. null = none. */
  cutoff: Date | null;
  /** Can like and comment (active member, or admin), ignoring comment bans. */
  canInteract: boolean;
};

/** Access cutoff for a member row, per rules 1 to 4. */
export function cutoffFor(member: MemberRow | null): Date | null {
  if (!member || !member.entitled_until) return null;
  switch (member.status) {
    case "active":
    case "expired":
      return member.entitled_until;
    case "suspended":
      if (member.suspend_mode !== "keep_past" || !member.suspended_at) return null;
      return member.suspended_at < member.entitled_until
        ? member.suspended_at
        : member.entitled_until;
    default:
      return null;
  }
}

/** Resolves access for an internal users.id. */
export async function getCommunityAccess(userId: string): Promise<CommunityAccess> {
  const { rows } = await pool.query<MemberRow & { role: string }>(
    `SELECT u.role, m.*
       FROM public.users u
       LEFT JOIN public.community_members m ON m.user_id = u.id
      WHERE u.id = $1`,
    [userId],
  );
  const row = rows[0];
  if (!row) throw new Error("User not found");

  const isAdmin = row.role === "admin";
  const isSpecialist = row.role === "specialist";
  const isStaff = isAdmin || isSpecialist;
  const member = row.id ? (row as MemberRow) : null;

  if (isStaff) {
    return {
      userId,
      isAdmin,
      isSpecialist,
      isStaff,
      member,
      cutoff: new Date(8640000000000000),
      canInteract: true,
    };
  }
  return {
    userId,
    isAdmin,
    isSpecialist,
    isStaff,
    member,
    cutoff: cutoffFor(member),
    canInteract: member?.status === "active",
  };
}

/**
 * SQL condition for "this post is readable". Use with the post table aliased
 * as `p` and two parameters: the access cutoff and the member id (either may
 * be null).
 *
 *   WHERE ${readablePostSql("$1", "$2")}
 */
export function readablePostSql(cutoffParam: string, memberIdParam: string): string {
  return `(
    p.status = 'published'
    AND p.publish_at <= now()
    AND (
      (${cutoffParam}::timestamptz IS NOT NULL AND p.publish_at <= ${cutoffParam}::timestamptz)
      OR EXISTS (
        SELECT 1 FROM public.community_grants g
         WHERE g.post_id = p.id AND g.member_id = ${memberIdParam}::uuid
      )
    )
  )`;
}

/**
 * Recomputes entitled_until and the status of one member from her periods.
 * Call inside the transaction that changed her periods. Suspended and revoked
 * members keep their status; only the stored date is refreshed.
 */
export async function recalcMember(client: PoolClient, memberId: string): Promise<MemberRow> {
  const { rows } = await client.query<MemberRow>(
    `SELECT * FROM public.community_members WHERE id = $1 FOR UPDATE`,
    [memberId],
  );
  const member = rows[0];
  if (!member) throw new Error("Not found");

  const { rows: agg } = await client.query<{
    entitled_until: Date | null;
    covering: boolean;
    lapsed: boolean;
  }>(
    `SELECT max(ends_at) AS entitled_until,
            bool_or(starts_at <= now() AND ends_at > now()) AS covering,
            max(ends_at) <= now() AS lapsed
       FROM public.community_periods
      WHERE member_id = $1 AND voided_at IS NULL`,
    [memberId],
  );
  const entitledUntil = agg[0]?.entitled_until ?? null;
  const covering = Boolean(agg[0]?.covering);

  let status: MemberStatus = member.status;
  if (status !== "suspended" && status !== "revoked") {
    if (covering) status = "active"; // a payment or a grant also ends a rejection
    else if (status === "rejected") status = "rejected";
    else if (agg[0]?.lapsed) status = "expired";
    else status = "pending"; // no periods, or only a future one
  }

  const { rows: updated } = await client.query<MemberRow>(
    `UPDATE public.community_members
        SET entitled_until = $2,
            status = $3,
            joined_at = CASE WHEN $3 = 'active' THEN COALESCE(joined_at, now()) ELSE joined_at END,
            status_reason = CASE WHEN status = 'rejected' AND $3 <> 'rejected' THEN NULL ELSE status_reason END
      WHERE id = $1
      RETURNING *`,
    [memberId, entitledUntil, status],
  );
  return updated[0];
}
