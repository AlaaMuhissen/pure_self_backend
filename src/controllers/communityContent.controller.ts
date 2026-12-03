/**
 * @file communityContent.controller.ts
 * @description Member endpoints for the community feed, posts, likes and
 *   comments. Each handler resolves the member's access first; the services
 *   enforce what that access allows.
 */
import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import {
  CommentSchema,
  CommentsQuery,
  EditCommentSchema,
  FeedQuery,
  ReportSchema,
  Uuid,
} from "../schemas/community.schema";
import { getCommunityAccess } from "../services/community/entitlement.service";
import { inBackground } from "../services/community/background";
import { notifyReply } from "../services/community/notifications.service";
import { getFeed, getMemberPost, setPostLike } from "../services/community/posts.service";
import {
  previewComments,
  createComment,
  deleteOwnComment,
  editComment,
  listComments,
  reportComment,
  setCommentLike,
  setCommentPin,
} from "../services/community/comments.service";

async function access(req: AuthedRequest) {
  const id = req.auth?.userId;
  if (!id) throw new Error("Unauthorized");
  return getCommunityAccess(id);
}

export async function feedHandler(req: AuthedRequest, res: Response) {
  const q = FeedQuery.parse(req.query);
  const acc = await access(req);
  const feed = await getFeed(acc, q);
  // The first comments of every readable post, shown under it in the feed
  const readable = [...feed.pinned, ...feed.items].filter((p) => !p.locked).map((p) => p.id);
  const previews = await previewComments(acc, readable);
  const withPreview = <T extends { id: string; locked: boolean }>(p: T) => ({
    ...p,
    preview_comments: p.locked ? [] : (previews.get(p.id) ?? []),
  });
  res.json({
    success: true,
    data: { ...feed, pinned: feed.pinned.map(withPreview), items: feed.items.map(withPreview) },
  });
}

export async function postHandler(req: AuthedRequest, res: Response) {
  res.json({
    success: true,
    data: await getMemberPost(await access(req), Uuid.parse(req.params.id)),
  });
}

export async function likePostHandler(req: AuthedRequest, res: Response) {
  const liked = req.method === "POST";
  res.json({
    success: true,
    data: await setPostLike(await access(req), Uuid.parse(req.params.id), liked),
  });
}

export async function listCommentsHandler(req: AuthedRequest, res: Response) {
  const q = CommentsQuery.parse(req.query);
  res.json({
    success: true,
    data: await listComments(await access(req), Uuid.parse(req.params.id), q),
  });
}

export async function createCommentHandler(req: AuthedRequest, res: Response) {
  const body = CommentSchema.parse(req.body);
  const data = await createComment(await access(req), Uuid.parse(req.params.id), body);
  res.status(201).json({ success: true, data });
  if (data.parent_id) inBackground("reply", () => notifyReply(data.id));
}

export async function editCommentHandler(req: AuthedRequest, res: Response) {
  const { body } = EditCommentSchema.parse(req.body);
  res.json({
    success: true,
    data: await editComment(await access(req), Uuid.parse(req.params.id), body),
  });
}

export async function deleteCommentHandler(req: AuthedRequest, res: Response) {
  await deleteOwnComment(await access(req), Uuid.parse(req.params.id));
  res.json({ success: true });
}

export async function likeCommentHandler(req: AuthedRequest, res: Response) {
  const liked = req.method === "POST";
  res.json({
    success: true,
    data: await setCommentLike(await access(req), Uuid.parse(req.params.id), liked),
  });
}

export async function reportCommentHandler(req: AuthedRequest, res: Response) {
  const { reason } = ReportSchema.parse(req.body ?? {});
  await reportComment(await access(req), Uuid.parse(req.params.id), reason ?? null);
  res.status(201).json({ success: true });
}

export async function pinCommentHandler(req: AuthedRequest, res: Response) {
  const pinned = req.method === "POST";
  res.json({
    success: true,
    data: await setCommentPin(await access(req), Uuid.parse(req.params.id), pinned),
  });
}
