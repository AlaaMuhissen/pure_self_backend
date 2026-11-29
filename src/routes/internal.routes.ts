/**
 * @file internal.routes.ts
 * @description Endpoints called by infrastructure, never by the website.
 *
 *   POST /internal/cron/community
 *     Header: Authorization: Bearer <CRON_SECRET>
 *     Runs the community scheduler (scheduled posts, membership expiry,
 *     stale playback sessions). Call it every 5 minutes from an external cron
 *     such as cron-job.org or a GitHub Actions schedule.
 *
 *   POST /internal/webhooks/video
 *     Bunny Stream webhook (set it in the video library settings). Signed
 *     with X-BunnyStream-Signature when BUNNY_STREAM_WEBHOOK_SECRET is set.
 */
import { timingSafeEqual } from "crypto";
import { Router } from "express";
import type { Request, Response } from "express";
import { CRON_SECRET } from "../config/community";
import { runCommunityJobs } from "../services/community/jobs.service";
import { bunnyWebhookHandler } from "../controllers/admin/communityVideo.controller";

export const internalRouter = Router();

function hasValidSecret(req: Request): boolean {
  if (!CRON_SECRET || CRON_SECRET.length < 24) return false;
  const header = req.get("authorization") ?? "";
  const given = Buffer.from(header.replace(/^Bearer\s+/i, ""));
  const expected = Buffer.from(CRON_SECRET);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

internalRouter.post("/cron/community", async (req: Request, res: Response) => {
  if (!CRON_SECRET || CRON_SECRET.length < 24) {
    res.status(503).json({ success: false, error: "Scheduler is not configured" });
    return;
  }
  if (!hasValidSecret(req)) {
    res.status(401).json({ success: false, error: "Unauthorized" });
    return;
  }
  const result = await runCommunityJobs();
  res.json({ success: true, data: result });
});

internalRouter.post("/webhooks/video", bunnyWebhookHandler);
