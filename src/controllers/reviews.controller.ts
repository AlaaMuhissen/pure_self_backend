/**
 * @file reviews.controller.ts
 * @description
 *   Content reviews: read (public), create/update/delete own (signed in),
 *   delete any (admin). The reviewer's display name comes from her profile,
 *   not from the request body, so nobody can post under someone else's name.
 */

import type { Response } from "express";
import { z } from "zod";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import {
  getAppUserByClerkId,
  getContentAccessInfo,
  canReviewContent,
  getContentReviews,
  createReview,
  updateOwnReview,
  deleteOwnReview,
  deleteReviewByIdAsAdmin,
} from "../services/reviews.service";

const Uuid = z.string().uuid();
const Rating = z.coerce.number().int().min(1).max(5);
const Comment = z.string().trim().max(1000).nullable().optional();

const CreateReviewSchema = z.object({ rating: Rating, comment: Comment });
const UpdateReviewSchema = z.object({ rating: Rating.optional(), comment: Comment });

/** GET /content/:id/reviews?limit=&offset= */
export async function getReviewsHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
  const offset = Math.max(Number(req.query.offset) || 0, 0);

  const { reviews, stats } = await getContentReviews(id, limit, offset);
  return res.json({ reviews, stats });
}

/** POST /content/:id/reviews: only users with access to the content may review it. */
export async function createReviewHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const parsed = CreateReviewSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "rating must be an integer from 1 to 5" });

  const appUser = await getAppUserByClerkId(req.auth!.clerkUserId, true);
  if (!appUser) return res.status(403).json({ error: "User not registered" });

  const content = await getContentAccessInfo(id);
  if (!content) return res.status(404).json({ error: "Content not found" });

  if (!(await canReviewContent(appUser, content))) {
    return res.status(403).json({ error: "You must have access to this content before reviewing it" });
  }

  const { data, error } = await createReview({
    content_id: id,
    clerk_user_id: req.auth!.clerkUserId,
    internal_user_id: appUser.id,
    rating: parsed.data.rating,
    comment: parsed.data.comment ?? null,
    display_name: appUser.name ?? null,
  });

  if (error?.code === "23505") return res.status(409).json({ error: "already_reviewed" });
  if (error) throw error;

  return res.status(201).json({ review: data });
}

/** PUT /content/:id/reviews/mine */
export async function updateOwnReviewHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const parsed = UpdateReviewSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "rating must be an integer from 1 to 5" });

  const appUser = await getAppUserByClerkId(req.auth!.clerkUserId);
  if (!appUser) return res.status(403).json({ error: "User not registered" });

  const { data, error } = await updateOwnReview(id, appUser.id, {
    ...(parsed.data.rating !== undefined && { rating: parsed.data.rating }),
    ...(parsed.data.comment !== undefined && { comment: parsed.data.comment }),
    display_name: appUser.name ?? null,
  });

  if (error && error.code !== "PGRST116") throw error; // PGRST116 = no row matched
  if (!data) return res.status(404).json({ error: "review not found" });

  return res.json({ review: data });
}

/** DELETE /content/:id/reviews/mine */
export async function deleteOwnReviewHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const appUser = await getAppUserByClerkId(req.auth!.clerkUserId);
  if (!appUser) return res.status(403).json({ error: "User not registered" });

  const { error } = await deleteOwnReview(id, appUser.id);
  if (error) throw error;
  return res.json({ success: true });
}

/** DELETE /content/:id/reviews/:reviewId (admin only) */
export async function deleteReviewAsAdminHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const reviewId = Uuid.parse(req.params.reviewId);
  if (req.auth!.role !== "admin") return res.status(403).json({ error: "Admins only" });

  const { error } = await deleteReviewByIdAsAdmin(id, reviewId);
  if (error) throw error;
  return res.json({ success: true });
}
