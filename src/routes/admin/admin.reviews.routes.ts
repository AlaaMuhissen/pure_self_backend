/**
 * @file admin/admin.reviews.routes.ts
 *
 *   GET /admin/reviews   every review with its content title/type (admin only)
 *
 *   Deleting a review: DELETE /content/:id/reviews/:reviewId
 */

import { Router } from "express";
import type { Request, Response } from "express";
import { pool } from "../../db/supabase";
import { clerkAuth, type AuthedRequest } from "../../middleware/clerkAuth.middleware";

export const adminReviewsRouter = Router();

adminReviewsRouter.get("/", clerkAuth, async (req: Request, res: Response) => {
  if ((req as AuthedRequest).auth?.role !== "admin") {
    return res.status(403).json({ error: "Admins only" });
  }

  const [reviews, content] = await Promise.all([
    pool.query(
      `SELECT r.id, r.content_id, r.user_id, r.internal_user_id, r.display_name,
              r.rating, r.comment, r.created_at, r.updated_at,
              c.title AS content_title, c.type AS content_type
       FROM public.content_reviews r
       JOIN public.content_items c ON c.id = r.content_id
       ORDER BY r.created_at DESC`,
    ),
    pool.query(`SELECT COUNT(*)::int AS n FROM public.content_items`),
  ]);

  return res.json({ ok: true, items: reviews.rows, totalContent: content.rows[0].n });
});
