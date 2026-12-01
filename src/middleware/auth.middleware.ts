/**
 * @file auth.middleware.ts
 * @description
 *   Lightweight Clerk guards. `clerkMiddleware()` runs globally in app.ts, so
 *   every request already has its Clerk session (cookie or Bearer token)
 *   resolved by the time these run.
 *
 *   - requireSignedIn   → 401 JSON when there is no Clerk session
 *   - optionalClerkAuth → never blocks; sets req.auth.clerkUserId when signed in
 *   - clerkSessionOnly  → like requireSignedIn, but also sets req.auth.clerkUserId.
 *                         Used by GET /me, which must work before the user has
 *                         a row in our own `users` table (first sign-in).
 *
 *   `clerkAuth` (clerkAuth.middleware.ts) is the stricter guard that also
 *   resolves the internal user id and role from the database.
 */

import { getAuth } from "@clerk/express";
import type { Request, Response, NextFunction } from "express";

type ClerkOnlyRequest = Request & { auth?: { clerkUserId: string } };

function unauthorized(res: Response) {
  return res.status(401).json({ success: false, error: "Unauthorized" });
}

export function requireSignedIn(req: Request, res: Response, next: NextFunction) {
  const { userId } = getAuth(req);
  if (!userId) return unauthorized(res);
  next();
}

export function clerkSessionOnly(req: Request, res: Response, next: NextFunction) {
  const { userId } = getAuth(req);
  if (!userId) return unauthorized(res);
  (req as ClerkOnlyRequest).auth = { clerkUserId: userId };
  next();
}

export function optionalClerkAuth(req: Request, _res: Response, next: NextFunction) {
  const { userId } = getAuth(req);
  if (userId) (req as ClerkOnlyRequest).auth = { clerkUserId: userId };
  next();
}
