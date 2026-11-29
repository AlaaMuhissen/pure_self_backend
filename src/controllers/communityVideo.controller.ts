/**
 * @file communityVideo.controller.ts
 * @description Member endpoints of the video library and player.
 */
import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import { EndPlaybackSchema, LibraryQuery, ProgressSchema, Uuid } from "../schemas/community.schema";
import { getCommunityAccess } from "../services/community/entitlement.service";
import {
  endPlayback,
  getContinueWatching,
  getLibrary,
  getMemberVideo,
  saveProgress,
  startPlayback,
} from "../services/community/videos.service";

async function access(req: AuthedRequest) {
  const id = req.auth?.userId;
  if (!id) throw new Error("Unauthorized");
  return getCommunityAccess(id);
}

export async function libraryHandler(req: AuthedRequest, res: Response) {
  const q = LibraryQuery.parse(req.query);
  const data = await getLibrary(await access(req), { ...q, category_id: q.category_id ?? null });
  res.json({ success: true, data });
}

export async function continueHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getContinueWatching(await access(req)) });
}

export async function videoHandler(req: AuthedRequest, res: Response) {
  res.json({
    success: true,
    data: await getMemberVideo(await access(req), Uuid.parse(req.params.id)),
  });
}

export async function playHandler(req: AuthedRequest, res: Response) {
  const data = await startPlayback(
    await access(req),
    Uuid.parse(req.params.id),
    req.ip ?? null,
    req.get("user-agent") ?? null,
  );
  res.set("Cache-Control", "no-store").json({ success: true, data });
}

export async function progressHandler(req: AuthedRequest, res: Response) {
  const body = ProgressSchema.parse(req.body);
  const data = await saveProgress(await access(req), Uuid.parse(req.params.id), {
    ...body,
    duration_seconds: body.duration_seconds ?? null,
  });
  res.json({ success: true, data });
}

export async function stopHandler(req: AuthedRequest, res: Response) {
  const { session_id } = EndPlaybackSchema.parse(req.body);
  await endPlayback(await access(req), session_id);
  res.json({ success: true });
}
