/**
 * @file admin/users.controller.ts
 * @description Admin user management: search, subscription, per-content access.
 *   Errors (including "Forbidden" from assertAdmin) go to the global handler.
 */

import type { Response } from "express";
import { z } from "zod";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { assertAdmin } from "../../libs/user";
import {
  searchUsers,
  updateUserSubscription,
  getUserContentAccess,
  grantContentAccess,
  revokeContentAccess,
} from "../../services/admin/users.service";

const Uuid = z.string().uuid();

const PatchContentAccessSchema = z.object({
  content_id: Uuid,
  has_access: z.boolean(),
});

const UpdateSubscriptionSchema = z.object({
  subscription_active: z.boolean(),
});

async function ensureAdmin(req: AuthedRequest) {
  const clerkId = req.auth?.clerkUserId;
  if (!clerkId) throw new Error("Unauthorized");
  await assertAdmin(clerkId);
}

/** GET /admin/users/search?q=… */
export async function searchUsersHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  return res.json({ success: true, data: await searchUsers(q) });
}

/** PATCH /admin/users/:id/subscription */
export async function updateSubscriptionHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  const userId = Uuid.parse(req.params.id);
  const body = UpdateSubscriptionSchema.parse(req.body);

  const user = await updateUserSubscription(userId, body.subscription_active);
  if (!user) return res.status(404).json({ success: false, error: "User not found" });
  return res.json({ success: true, data: user });
}

/** POST /admin/users/:userId/content/:contentId/access */
export async function grantAccessHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  const data = await grantContentAccess(Uuid.parse(req.params.userId), Uuid.parse(req.params.contentId));
  return res.json({ success: true, data });
}

/** DELETE /admin/users/:userId/content/:contentId/access */
export async function revokeAccessHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  await revokeContentAccess(Uuid.parse(req.params.userId), Uuid.parse(req.params.contentId));
  return res.json({ success: true });
}

/** GET /admin/users/:userId/content-access */
export async function getContentAccessHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  return res.json({ success: true, data: await getUserContentAccess(Uuid.parse(req.params.userId)) });
}

/** PATCH /admin/users/:userId/content-access  { content_id, has_access } */
export async function patchContentAccessHandler(req: AuthedRequest, res: Response) {
  await ensureAdmin(req);
  const userId = Uuid.parse(req.params.userId);
  const body = PatchContentAccessSchema.parse(req.body);

  if (body.has_access) {
    return res.json({ success: true, data: await grantContentAccess(userId, body.content_id) });
  }
  await revokeContentAccess(userId, body.content_id);
  return res.json({ success: true, data: null });
}
