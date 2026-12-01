/**
 * @file rateLimit.middleware.ts
 * @description Rate limits for community routes. Signed-in requests are
 *   counted per Clerk user, anonymous ones per IP. Counters are in memory,
 *   which is correct for a single server instance; a shared store (Redis) is
 *   needed only if the API is ever run on several instances.
 */
import { getAuth } from "@clerk/express";
import type { Request } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";

function keyFor(req: Request): string {
  const { userId } = getAuth(req);
  if (userId) return `user:${userId}`;
  return `ip:${ipKeyGenerator(req.ip ?? "unknown")}`;
}

const common = {
  standardHeaders: "draft-7" as const,
  legacyHeaders: false,
  keyGenerator: keyFor,
  message: { success: false, error: "Too many requests, please try again shortly" },
};

/** General reads: 300 requests per 5 minutes. */
export const communityReadLimiter = rateLimit({ ...common, windowMs: 5 * 60_000, limit: 300 });

/** Writes such as likes, comments and reports: 60 per 5 minutes. */
export const communityWriteLimiter = rateLimit({ ...common, windowMs: 5 * 60_000, limit: 60 });

/** Very sensitive actions such as Join: 10 per hour. */
export const communityStrictLimiter = rateLimit({ ...common, windowMs: 60 * 60_000, limit: 10 });

/** Admin routes: generous, but still bounded. */
export const communityAdminLimiter = rateLimit({ ...common, windowMs: 5 * 60_000, limit: 600 });
