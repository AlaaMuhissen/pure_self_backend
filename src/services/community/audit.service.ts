/**
 * @file audit.service.ts
 * @description Writes one row to community_audit_log for every admin change to
 *   members, payments, periods, content, moderation and settings.
 *   Pass the transaction client when the change runs inside a transaction, so
 *   the audit row commits or rolls back together with the change.
 */
import type { Pool, PoolClient } from "pg";
import { pool } from "../../db/supabase";

export type AuditEntry = {
  actorId: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
};

export async function logAudit(entry: AuditEntry, db: Pool | PoolClient = pool): Promise<void> {
  await db.query(
    `INSERT INTO public.community_audit_log
       (actor_id, action, target_type, target_id, before, after, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      entry.actorId,
      entry.action,
      entry.targetType,
      entry.targetId ?? null,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.ip ?? null,
    ],
  );
}
