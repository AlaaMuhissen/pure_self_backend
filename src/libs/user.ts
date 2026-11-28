import { getAuth } from "@clerk/express";
import type { Request } from "express";
import { pool } from "../db/supabase";

/** Clerk user id from the request. Throws "Unauthorized" if signed out. */
export function getClerkUserId(req: Request): string {
  const auth = getAuth(req);
  if (!auth?.userId) throw new Error("Unauthorized");
  return auth.userId;
}

/** Internal `users.id` for a Clerk user. Throws "User not found" if missing. */
export async function getDbUserId(clerkUserId: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM public.users WHERE clerk_user_id = $1 LIMIT 1`,
    [clerkUserId],
  );
  if (!rows[0]) throw new Error("User not found");
  return rows[0].id;
}

/** Throws "Forbidden" unless the Clerk user has the admin role. */
export async function assertAdmin(clerkUserId: string): Promise<void> {
  const { rows } = await pool.query<{ role: string }>(
    `SELECT role FROM public.users WHERE clerk_user_id = $1 LIMIT 1`,
    [clerkUserId],
  );
  if (!rows[0]) throw new Error("User not found");
  if (rows[0].role !== "admin") throw new Error("Forbidden");
}

/**
 * Throws "Forbidden" unless the user has a specialist profile.
 * Does not require `available = true`: a specialist who paused new bookings
 * must still be able to manage her existing sessions and reports.
 */
export async function assertSpecialist(userId: string): Promise<void> {
  const { rows } = await pool.query(
    `SELECT user_id FROM public.specialists WHERE user_id = $1 LIMIT 1`,
    [userId],
  );
  if (!rows[0]) throw new Error("Forbidden");
}
