/**
 * @file admin/stats.controller.ts
 * @description Admin dashboard counters (mounted under /me/stats/*).
 */

import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { countActiveSubscribers, countTodaySessions } from "../../services/admin/stats.service";

function isAdmin(req: AuthedRequest) {
  return req.auth?.role === "admin";
}

/** GET /me/stats/subscribers */
export async function getSubscriberStatsHandler(req: AuthedRequest, res: Response) {
  if (!isAdmin(req)) return res.status(403).json({ error: "Admins only" });
  return res.json({ ok: true, total: await countActiveSubscribers() });
}

/** GET /me/stats/today-sessions: confirmed/completed sessions today (APP_TIMEZONE) */
export async function getTodaySessionsStatsHandler(req: AuthedRequest, res: Response) {
  if (!isAdmin(req)) return res.status(403).json({ error: "Admins only" });
  return res.json({ ok: true, total: await countTodaySessions() });
}
