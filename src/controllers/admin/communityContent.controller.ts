/**
 * @file admin/communityContent.controller.ts
 * @description Admin endpoints for community posts, uploads, moderation,
 *   bans and one-off post grants.
 */
import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { badRequest } from "../../libs/httpError";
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

function actor(req: AuthedRequest): Actor {
  const userId = req.auth?.userId;
  if (!userId) throw new Error("Unauthorized");
  return { userId, ip: req.ip ?? null };
}

// ── Posts ────────────────────────────────────────────────────────────────────

export async function listPostsHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await listAdminPosts(AdminPostsQuery.parse(req.query)) });
}

export async function getPostHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getAdminPost(Uuid.parse(req.params.id)) });
}

export async function createPostHandler(req: AuthedRequest, res: Response) {
  const input = PostSchema.parse(req.body);
  res.status(201).json({ success: true, data: await createPost(input, actor(req)) });
}

export async function updatePostHandler(req: AuthedRequest, res: Response) {
  const input = PostSchema.parse(req.body);
  res.json({ success: true, data: await updatePost(Uuid.parse(req.params.id), input, actor(req)) });
}

export async function deletePostHandler(req: AuthedRequest, res: Response) {
  await deletePost(Uuid.parse(req.params.id), actor(req));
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
