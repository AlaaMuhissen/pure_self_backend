/**
 * @file users.service.ts
 * @description Data access for the local `users` table.
 */

import { pool } from "../db/supabase";
import type { User } from "../types";

/**
 * Creates the user on first sign-in, or refreshes the Clerk-owned fields
 * (email, name, username, image) on later calls. Role and subscription are
 * never touched here.
 */
export async function upsertUser(params: {
  clerk_user_id: string;
  email: string | null;
  name: string | null;
  username: string | null;
  profile_image: string | null;
}): Promise<User> {
  const { rows } = await pool.query<User>(
    `INSERT INTO public.users (clerk_user_id, email, name, username, profile_image)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (clerk_user_id) DO UPDATE SET
       email         = EXCLUDED.email,
       name          = COALESCE(public.users.name, EXCLUDED.name),
       username      = EXCLUDED.username,
       profile_image = COALESCE(EXCLUDED.profile_image, public.users.profile_image)
     RETURNING *`,
    [params.clerk_user_id, params.email, params.name, params.username, params.profile_image],
  );
  return rows[0];
}

type ClerkUserLike = {
  id: string;
  username: string | null;
  firstName: string | null;
  fullName: string | null;
  imageUrl: string;
  primaryEmailAddressId: string | null;
  emailAddresses: { id: string; emailAddress: string }[];
};

/** Saves a Clerk user into `users` (create or refresh). */
export function upsertClerkUser(user: ClerkUserLike): Promise<User> {
  const primaryEmail =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ?? null;
  return upsertUser({
    clerk_user_id: user.id,
    email: primaryEmail,
    name: user.fullName ?? user.firstName ?? user.username ?? null,
    username: user.username ?? null,
    profile_image: user.imageUrl ?? null,
  });
}

/** Returns `{ role, subscription_active }` for a Clerk user, or `null`. */
export async function getUserAccessByClerkId(clerkUserId: string) {
  const { rows } = await pool.query(
    `SELECT role, subscription_active FROM public.users WHERE clerk_user_id = $1 LIMIT 1`,
    [clerkUserId],
  );
  return rows[0] ?? null;
}
