/**
 * @file contentAccess.service.ts
 * @description Rules for who may see the full body/details of a content item.
 */

import { pool } from "../db/supabase";

/**
 * A user can access a content item when it is free, when they are an admin
 * or specialist, when they have an active subscription, or when they were
 * granted/purchased that specific item.
 */
export async function canAccessContent(userId: string, contentId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT
       (c.is_free OR COALESCE(c.price, 0) = 0) AS is_free,
       u.subscription_active,
       u.role,
       EXISTS (
         SELECT 1 FROM public.user_content_purchases p
         WHERE p.user_id = u.id AND p.content_id = c.id
       ) AS purchased
     FROM public.users u
     CROSS JOIN public.content_items c
     WHERE u.id = $1 AND c.id = $2`,
    [userId, contentId],
  );

  const row = rows[0];
  if (!row) return false;

  return Boolean(
    row.is_free ||
      row.subscription_active ||
      row.purchased ||
      row.role === "admin" ||
      row.role === "specialist",
  );
}

/** Content ids this user was individually granted or purchased. */
export async function listPurchasedContentIds(userId: string): Promise<string[]> {
  const { rows } = await pool.query<{ content_id: string }>(
    `SELECT content_id FROM public.user_content_purchases WHERE user_id = $1`,
    [userId],
  );
  return rows.map((r) => r.content_id);
}
