import type { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";

import { pool } from "../db/supabase";
import { clerk } from "../config/clerk";
import { upsertClerkUser } from "../services/users.service";

async function createFromClerk(clerkUserId: string): Promise<{ id: string; role: string } | null> {
  try {
    const row = await upsertClerkUser(await clerk.users.getUser(clerkUserId));
    return { id: row.id, role: row.role ?? "user" };
  } catch (e) {
    console.error("[auth] could not save new user", e instanceof Error ? e.message : e);
    return null;
  }
}

export type AuthedRequest = Request & {
  auth?: {
    clerkUserId: string;
    userId: string;
    role: string;
  };
};

/**
 * Requires a Clerk session and a row in `public.users` (created from Clerk
 * on the first request if GET /me has not done it yet).
 * Attaches `{ clerkUserId, userId, role }` to `req.auth`.
 */
export async function clerkAuth(req: AuthedRequest, res: Response, next: NextFunction) {
  try {
    const { userId: clerkUserId } = getAuth(req);
    if (!clerkUserId) {
      return res.status(401).json({ success: false, error: "Unauthorized" });
    }

    const { rows } = await pool.query<{ id: string; role: string }>(
      `SELECT id, role FROM public.users WHERE clerk_user_id = $1 LIMIT 1`,
      [clerkUserId],
    );

    let user = rows[0];
    if (!user) {
      // A brand-new account: the page may call the API before GET /me has
      // saved her. Save her now instead of answering 404.
      const created = await createFromClerk(clerkUserId);
      if (!created) return res.status(404).json({ success: false, error: "User not found" });
      user = created;
    }

    req.auth = { clerkUserId, userId: user.id, role: user.role };
    next();
  } catch (e) {
    next(e);
  }
}
