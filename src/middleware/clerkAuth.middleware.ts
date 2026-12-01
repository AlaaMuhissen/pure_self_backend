import type { Request, Response, NextFunction } from "express";
import { getAuth } from "@clerk/express";

import { pool } from "../db/supabase";

export type AuthedRequest = Request & {
  auth?: {
    clerkUserId: string;
    userId: string;
    role: string;
  };
};

/**
 * Requires a Clerk session AND an existing row in `public.users`.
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

    const user = rows[0];
    if (!user) {
      return res.status(404).json({ success: false, error: "User not found" });
    }

    req.auth = { clerkUserId, userId: user.id, role: user.role };
    next();
  } catch (e) {
    next(e);
  }
}
