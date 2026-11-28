/**
 * @file content.controller.ts
 * @description
 *   Public content browsing. Only published items are listed, and the list
 *   never includes `content_body`. The full body and the type-specific
 *   details (video URL, PDF URL, ...) are returned by GET /content/:id only
 *   when the caller has access.
 */

import type { Response } from "express";
import { z } from "zod";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import { canAccessContent } from "../services/contentAccess.service";
import {
  listContent,
  getContentItem,
  getContentDetails,
  listAllRatings,
} from "../services/content.service";
import { getAppUserByClerkId } from "../services/reviews.service";

const ALLOWED_TYPES = new Set(["video", "book", "article", "session"]);

/** GET /content: published items only, without content_body. */
export async function listContentHandler(req: AuthedRequest, res: Response) {
  const type = req.query.type ? String(req.query.type) : undefined;
  const freeOnly = req.query.freeOnly ? String(req.query.freeOnly) : undefined;
  const q = req.query.q ? String(req.query.q) : undefined;

  const rawLimit = Number(req.query.limit ?? 20);
  const rawOffset = Number(req.query.offset ?? 0);
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 20;
  const offset = Number.isFinite(rawOffset) ? Math.max(rawOffset, 0) : 0;

  if (type && !ALLOWED_TYPES.has(type)) {
    return res.status(400).json({ success: false, error: "Invalid type" });
  }

  const rows = await listContent({ type, freeOnly, q, limit, offset });
  return res.json({ success: true, data: rows, limit, offset });
}

/** GET /content/ratings: rating summary for every content item in one call. */
export async function listRatingsHandler(_req: AuthedRequest, res: Response) {
  const items = await listAllRatings();
  return res.json({ success: true, items });
}

/** GET /content/:id: preview for everyone, full item + details only with access. */
export async function getContentHandler(req: AuthedRequest, res: Response) {
  const contentId = z.string().uuid().parse(req.params.id);

  const item = await getContentItem(contentId);
  if (!item) return res.status(404).json({ success: false, error: "Not found" });

  const clerkUserId = req.auth?.clerkUserId;
  const appUser = clerkUserId ? await getAppUserByClerkId(clerkUserId, true) : null;
  const isAdmin = appUser?.role === "admin";

  // Drafts are only visible to admins
  if (!item.is_published && !isAdmin) {
    return res.status(404).json({ success: false, error: "Not found" });
  }

  const preview = {
    id: item.id,
    type: item.type,
    title: item.title,
    description: item.description,
    image_url: item.image_url,
    price: item.price,
    currency: item.currency,
    is_free: item.is_free,
    preview_body: item.preview_body,
    is_published: item.is_published,
    created_at: item.created_at,
  };

  // Session details (duration, meeting type) are not secret: they describe the offer
  const publicDetails =
    item.type === "session" ? await getContentDetails(contentId, item.type) : null;

  if (!clerkUserId) {
    return res.json({ success: true, access: false, reason: "unauthenticated", item: preview, details: publicDetails });
  }
  if (!appUser) {
    return res.json({ success: true, access: false, reason: "user_not_registered", item: preview, details: publicDetails });
  }

  const hasAccess = await canAccessContent(appUser.id, contentId);
  if (!hasAccess) {
    return res.json({ success: true, access: false, reason: "no_access", item: preview, details: publicDetails });
  }

  const details = publicDetails ?? (await getContentDetails(contentId, item.type));
  return res.json({ success: true, access: true, item, details });
}
