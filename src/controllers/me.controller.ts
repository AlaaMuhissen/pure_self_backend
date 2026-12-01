/**
 * @file me.controller.ts
 * @description
 *   Handlers for the authenticated user's own profile.
 *
 *   GET /me syncs the Clerk user into the local `users` table (upsert) and
 *   returns the row. PATCH /me updates local profile fields and pushes
 *   name/username changes to Clerk.
 */

import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import { clerk } from "../config/clerk";
import { getUserAccessByClerkId, upsertUser } from "../services/users.service";
import { updateMyProfile, hasUpdatableFields } from "../services/me.service";
import { listPurchasedContentIds } from "../services/contentAccess.service";
import { UpdateMyProfileSchema } from "../schemas/user.schema";

/** GET /me */
export async function getMeHandler(req: AuthedRequest, res: Response) {
  const clerkUserId = req.auth!.clerkUserId;
  const user = await clerk.users.getUser(clerkUserId);

  const primaryEmail =
    user.emailAddresses.find((e) => e.id === user.primaryEmailAddressId)?.emailAddress ?? null;

  const dbUser = await upsertUser({
    clerk_user_id: user.id,
    email: primaryEmail,
    name: user.fullName ?? user.firstName ?? user.username ?? null,
    username: user.username ?? null,
    profile_image: user.imageUrl ?? null,
  });

  return res.json({ success: true, data: dbUser });
}

/** PATCH /me */
export async function patchMeHandler(req: AuthedRequest, res: Response) {
  const clerkUserId = req.auth!.clerkUserId;
  const parsed = UpdateMyProfileSchema.safeParse(req.body);
  if (!parsed.success) {
    const first = parsed.error.errors[0];
    return res.status(400).json({ success: false, error: first?.message ?? "Validation error" });
  }
  const body = parsed.data;

  if (!hasUpdatableFields(body)) {
    return res.status(400).json({ success: false, error: "No fields to update" });
  }

  // Clerk stores first/last name separately: split on the first space
  if (body.name !== undefined || body.username !== undefined) {
    try {
      const [firstName, ...rest] = body.name?.split(" ") ?? [];
      await clerk.users.updateUser(clerkUserId, {
        firstName: body.name !== undefined ? firstName : undefined,
        lastName: body.name !== undefined ? rest.join(" ") || undefined : undefined,
        username: body.username || undefined,
      });
    } catch (error: unknown) {
      const e = error as { errors?: { longMessage?: string; message?: string }[] };
      const clerkMsg = e.errors?.[0]?.longMessage || e.errors?.[0]?.message;
      return res.status(422).json({ success: false, error: clerkMsg ?? "Profile update failed" });
    }
  }

  const updated = await updateMyProfile(clerkUserId, body);
  if (!updated) return res.status(404).json({ success: false, error: "User not found" });

  return res.json({ success: true, data: updated });
}

/** GET /me/access */
export async function getMyAccessHandler(req: AuthedRequest, res: Response) {
  const dbUser = await getUserAccessByClerkId(req.auth!.clerkUserId);
  if (!dbUser) return res.status(404).json({ error: "User not found" });
  return res.json({ role: dbUser.role, subscription_active: dbUser.subscription_active });
}

/** GET /me/content-access */
export async function getMyContentAccessHandler(req: AuthedRequest, res: Response) {
  const ids = await listPurchasedContentIds(req.auth!.userId);
  return res.json({ success: true, items: ids });
}
