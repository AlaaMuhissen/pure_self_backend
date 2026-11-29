/**
 * @file admin/communityVideo.controller.ts
 * @description Admin endpoints for videos, categories and sharing signals,
 *   plus the Bunny Stream webhook.
 */
import type { Request, Response } from "express";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import {
  AdminVideosQuery,
  CategorySchema,
  Uuid,
  VideoPostSchema,
} from "../../schemas/community.schema";
import type { Actor } from "../../services/community/members.service";
import { verifyWebhook, libraryId } from "../../services/community/bunny.service";
import { videoConfigured } from "../../config/community";
import {
  createVideoPost,
  deleteCategory,
  deleteVideoPost,
  getAdminVideo,
  listAdminVideos,
  listCategories,
  memberPlaybackLog,
  retryUpload,
  saveCategory,
  sharingSignals,
  syncByGuid,
  syncVideo,
  updateVideoPost,
} from "../../services/community/videos.service";
import { pool } from "../../db/supabase";
import { HttpError } from "../../libs/httpError";
import { inBackground } from "../../services/community/background";
import { announceNewPosts } from "../../services/community/notifications.service";

/** Specialists may change only videos they uploaded; admins may change any. */
async function assertCanEditVideo(req: AuthedRequest, videoId: string) {
  if (req.auth?.role === "admin") return;
  const { rows } = await pool.query<{ author_id: string | null }>(
    `SELECT p.author_id FROM public.community_videos v
       JOIN public.community_posts p ON p.id = v.post_id WHERE v.id = $1`,
    [videoId],
  );
  if (!rows[0]) throw new Error("Not found");
  if (rows[0].author_id !== req.auth?.userId)
    throw new HttpError(403, "You can only edit your own videos");
}

function withCanEdit<T extends { author_id?: string | null }>(req: AuthedRequest, item: T) {
  return { ...item, can_edit: req.auth?.role === "admin" || item.author_id === req.auth?.userId };
}

function actor(req: AuthedRequest): Actor {
  const userId = req.auth?.userId;
  if (!userId) throw new Error("Unauthorized");
  return { userId, ip: req.ip ?? null };
}

const toInput = (b: ReturnType<typeof VideoPostSchema.parse>) => ({
  ...b,
  publish_at: b.publish_at ?? null,
});

export async function videoStatusHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: { configured: videoConfigured() } });
}

export async function listVideosHandler(req: AuthedRequest, res: Response) {
  const q = AdminVideosQuery.parse(req.query);
  const data = await listAdminVideos({ ...q, category_id: q.category_id ?? null });
  res.json({ success: true, data: { ...data, items: data.items.map((i) => withCanEdit(req, i)) } });
}

export async function getVideoHandler(req: AuthedRequest, res: Response) {
  res.json({
    success: true,
    data: withCanEdit(req, await getAdminVideo(Uuid.parse(req.params.id))),
  });
}

export async function createVideoHandler(req: AuthedRequest, res: Response) {
  const body = VideoPostSchema.parse(req.body);
  res.status(201).json({ success: true, data: await createVideoPost(toInput(body), actor(req)) });
}

export async function updateVideoHandler(req: AuthedRequest, res: Response) {
  const body = VideoPostSchema.parse(req.body);
  const id = Uuid.parse(req.params.id);
  await assertCanEditVideo(req, id);
  const data = await updateVideoPost(id, toInput(body), actor(req));
  res.json({ success: true, data: withCanEdit(req, data) });
  if (data.status === "published") inBackground("announce", announceNewPosts);
}

export async function deleteVideoHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  await assertCanEditVideo(req, id);
  await deleteVideoPost(id, actor(req));
  res.json({ success: true });
}

export async function retryUploadHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  await assertCanEditVideo(req, id);
  res.json({ success: true, data: await retryUpload(id) });
}

export async function syncVideoHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  const synced = await syncVideo(id);
  res.json({ success: true, data: withCanEdit(req, await getAdminVideo(id)) });
  if (synced?.status === "ready") inBackground("announce", announceNewPosts);
}

export async function listCategoriesHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await listCategories() });
}

export async function createCategoryHandler(req: AuthedRequest, res: Response) {
  const body = CategorySchema.parse(req.body);
  res.status(201).json({ success: true, data: await saveCategory(body, actor(req)) });
}

export async function updateCategoryHandler(req: AuthedRequest, res: Response) {
  const body = CategorySchema.parse(req.body);
  res.json({
    success: true,
    data: await saveCategory({ ...body, id: Uuid.parse(req.params.id) }, actor(req)),
  });
}

export async function deleteCategoryHandler(req: AuthedRequest, res: Response) {
  await deleteCategory(Uuid.parse(req.params.id), actor(req));
  res.json({ success: true });
}

export async function sharingHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await sharingSignals() });
}

export async function memberPlaybackHandler(req: AuthedRequest, res: Response) {
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM public.community_members WHERE id = $1`,
    [Uuid.parse(req.params.id)],
  );
  if (!rows[0]) throw new Error("Not found");
  res.json({ success: true, data: await memberPlaybackLog(rows[0].user_id) });
}

/**
 * POST /internal/webhooks/video (Bunny Stream).
 * Verifies the signature when a secret is set, then re-reads the video from
 * the API; the payload itself is never trusted. Always answers quickly.
 */
export async function bunnyWebhookHandler(req: Request, res: Response) {
  const raw = (req as Request & { rawBody?: Buffer }).rawBody;
  const headers = Object.fromEntries(
    Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), Array.isArray(v) ? v[0] : v]),
  ) as Record<string, string | undefined>;

  if (!verifyWebhook(raw, headers)) {
    res.status(401).json({ success: false, error: "Invalid signature" });
    return;
  }
  const body = req.body as { VideoLibraryId?: number | string; VideoGuid?: string };
  const guid = typeof body?.VideoGuid === "string" ? body.VideoGuid : "";
  if (!/^[0-9a-f-]{36}$/i.test(guid) || String(body.VideoLibraryId ?? "") !== libraryId()) {
    res.status(400).json({ success: false, error: "Invalid payload" });
    return;
  }
  try {
    const v = await syncByGuid(guid);
    if (v?.status === "ready") inBackground("announce", announceNewPosts);
  } catch (e) {
    // Unknown video or temporary API error: the scheduler re-checks pending videos
    console.error("[bunny webhook]", e instanceof Error ? e.message : e);
  }
  res.json({ success: true });
}
