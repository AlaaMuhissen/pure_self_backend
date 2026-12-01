/**
 * @file me.routes.ts
 * @description The authenticated user's own profile.
 *
 *   GET   /me                  → syncs the Clerk user into `users` (creates the row on first sign-in)
 *   PATCH /me                  → update own name / username / profile image
 *   GET   /me/access           → own role + subscription status
 *   GET   /me/content-access   → ids of content individually granted to me
 *   GET   /me/stats/*          → admin dashboard counters (admin only)
 */

import { Router } from "express";
import { clerkAuth } from "../middleware/clerkAuth.middleware";
import { clerkSessionOnly } from "../middleware/auth.middleware";
import {
  getMeHandler,
  patchMeHandler,
  getMyAccessHandler,
  getMyContentAccessHandler,
} from "../controllers/me.controller";
import {
  getSubscriberStatsHandler,
  getTodaySessionsStatsHandler,
} from "../controllers/admin/stats.controller";

export const meRouter = Router();

// No DB row required: this is the call that creates it
meRouter.get("/", clerkSessionOnly, getMeHandler);

meRouter.patch("/", clerkAuth, patchMeHandler);
meRouter.get("/access", clerkAuth, getMyAccessHandler);
meRouter.get("/content-access", clerkAuth, getMyContentAccessHandler);

meRouter.get("/stats/subscribers", clerkAuth, getSubscriberStatsHandler);
meRouter.get("/stats/today-sessions", clerkAuth, getTodaySessionsStatsHandler);
