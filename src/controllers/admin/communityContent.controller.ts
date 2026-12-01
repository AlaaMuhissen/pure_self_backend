/**
 * @file admin/communityContent.controller.ts
 * @description Admin endpoints for community posts, uploads, moderation,
 *   bans and one-off post grants.
 */
import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { badRequest, HttpError } from "../../libs/httpError";
import {
  AdminPostsQuery,
  BanSchema,
  ModerateSchema,
  ModerationQuery,
  PostSchema,
  Uuid,
} from "../../schemas/community.schema";
import type { Actor } from "../../services/community/members.service";
import {
  createPost,
  deletePost,
  getAdminPost,
  listAdminPosts,
  listGrantablePosts,
  setGrant,
  updatePost,
} from "../../services/community/posts.service";
import { uploadCommunityFile } from "../../services/community/storage.service";
import {
  banUser,
  getActiveBan,
  liftBan,
  listBans,
  listModeration,
  moderateComment,
} from "../../services/community/comments.service";
import { pool } from "../../db/supabase";
import { inBackground } from "../../services/community/background";
import { announceNewPosts } from "../../services/community/notifications.service";

function actor(req: AuthedRequest): Actor {
  const userId = req.auth?.userId;
  if (!userId) throw new Error("Unauthorized");
  return { userId, ip: req.ip ?? null };
}

/** Specialists may change only posts they wrote; admins may change any. */
export async function assertCanEditPost(req: AuthedRequest, postId: string) {
  if (req.auth?.role === "admin") return;
  const { rows } = await pool.query<{ author_id: string | null }>(
    `SELECT author_id FROM public.community_posts WHERE id = $1`,
    [postId],
  );
  if (!rows[0]) throw new Error("Not found");
  if (rows[0].author_id !== req.auth?.userId)
    throw new HttpError(403, "You can only edit your own posts");
}

/** Adds can_edit for the caller to each listed post. */
function withCanEdit<T extends { author_id?: string | null }>(req: AuthedRequest, item: T) {
  const isAdmin = req.auth?.role === "admin";
  return { ...item, can_edit: isAdmin || item.author_id === req.auth?.userId };
}

// ── Posts ────────────────────────────────────────────────────────────────────

export async function listPostsHandler(req: AuthedRequest, res: Response) {
  const data = await listAdminPosts(AdminPostsQuery.parse(req.query));
  res.json({ success: true, data: { ...data, items: data.items.map((i) => withCanEdit(req, i)) } });
}

export async function getPostHandler(req: AuthedRequest, res: Response) {
  res.json({
    success: true,
    data: withCanEdit(req, await getAdminPost(Uuid.parse(req.params.id))),
  });
}

export async function createPostHandler(req: AuthedRequest, res: Response) {
  const input = PostSchema.parse(req.body);
  const data = await createPost(input, actor(req));
  res.status(201).json({ success: true, data });
  if (data.status === "published") inBackground("announce", announceNewPosts);
}

export async function updatePostHandler(req: AuthedRequest, res: Response) {
  const input = PostSchema.parse(req.body);
  const id = Uuid.parse(req.params.id);
  await assertCanEditPost(req, id);
  const data = await updatePost(id, input, actor(req));
  res.json({ success: true, data: withCanEdit(req, data) });
  if (data.status === "published") inBackground("announce", announceNewPosts);
}

export async function deletePostHandler(req: AuthedRequest, res: Response) {
  const id = Uuid.parse(req.params.id);
  await assertCanEditPost(req, id);
  await deletePost(id, actor(req));
  res.json({ success: true });
}

export async function uploadHandler(req: AuthedRequest, res: Response) {
  if (!req.file) throw badRequest("No file uploaded");
  res.status(201).json({ success: true, data: await uploadCommunityFile(req.file) });
}

// ── Moderation ───────────────────────────────────────────────────────────────

export async function moderationListHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await listModeration(ModerationQuery.parse(req.query)) });
}

export async function moderateHandler(req: AuthedRequest, res: Response) {
  const { action, reason } = ModerateSchema.parse(req.body);
  await moderateComment(Uuid.parse(req.params.id), action, reason ?? null, actor(req));
  res.json({ success: true });
}

export async function listBansHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await listBans() });
}

export async function banHandler(req: AuthedRequest, res: Response) {
  const body = BanSchema.parse(req.body);
  const data = await banUser(
    body.user_id,
    { reason: body.reason, until: body.until ?? null },
    actor(req),
  );
  res.status(201).json({ success: true, data });
}

export async function liftBanHandler(req: AuthedRequest, res: Response) {
  await liftBan(Uuid.parse(req.params.id), actor(req));
  res.json({ success: true });
}

// ── Member extras: ban status and grants ─────────────────────────────────────

async function memberUserId(memberId: string): Promise<string> {
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT user_id FROM public.community_members WHERE id = $1`,
    [memberId],
  );
  if (!rows[0]) throw new Error("Not found");
  return rows[0].user_id;
}

export async function memberExtrasHandler(req: AuthedRequest, res: Response) {
  const memberId = Uuid.parse(req.params.id);
  const userId = await memberUserId(memberId);
  const [ban, grantable] = await Promise.all([getActiveBan(userId), listGrantablePosts(memberId)]);
  res.json({ success: true, data: { user_id: userId, ban, grantable_posts: grantable } });
}

export async function grantHandler(req: AuthedRequest, res: Response) {
  const memberId = Uuid.parse(req.params.id);
  const postId = Uuid.parse(req.params.postId);
  await setGrant(memberId, postId, req.method === "POST", actor(req));
  res.json({ success: true });
}
