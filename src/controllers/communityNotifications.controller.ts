/**
 * @file communityNotifications.controller.ts
 * @description The member's notification bell, preferences and push devices.
 *   Works for any signed-in user (a pending member gets "membership activated").
 */
import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import {
  MarkReadSchema,
  NotificationsQuery,
  PrefsSchema,
  PushSubscriptionSchema,
  PushUnsubscribeSchema,
} from "../schemas/community.schema";
import {
  deletePushSubscription,
  getPrefs,
  listMyNotifications,
  markRead,
  savePrefs,
  savePushSubscription,
  unreadCount,
} from "../services/community/notifications.service";
import { VAPID_PUBLIC_KEY } from "../config/community";

function uid(req: AuthedRequest): string {
  const id = req.auth?.userId;
  if (!id) throw new Error("Unauthorized");
  return id;
}

export async function listHandler(req: AuthedRequest, res: Response) {
  const q = NotificationsQuery.parse(req.query);
  res.json({ success: true, data: await listMyNotifications(uid(req), q) });
}

export async function unreadHandler(req: AuthedRequest, res: Response) {
  res
    .set("Cache-Control", "no-store")
    .json({ success: true, data: { unread: await unreadCount(uid(req)) } });
}

export async function readHandler(req: AuthedRequest, res: Response) {
  const body = MarkReadSchema.parse(req.body);
  const unread = await markRead(uid(req), "all" in body ? "all" : body.ids);
  res.json({ success: true, data: { unread } });
}

export async function getPrefsHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getPrefs(uid(req)) });
}

export async function savePrefsHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await savePrefs(uid(req), PrefsSchema.parse(req.body)) });
}

export async function pushKeyHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: { public_key: VAPID_PUBLIC_KEY || null } });
}

export async function subscribeHandler(req: AuthedRequest, res: Response) {
  const s = PushSubscriptionSchema.parse(req.body);
  await savePushSubscription(
    uid(req),
    { endpoint: s.endpoint, ...s.keys },
    req.get("user-agent") ?? null,
  );
  res.status(201).json({ success: true });
}

export async function unsubscribeHandler(req: AuthedRequest, res: Response) {
  const { endpoint } = PushUnsubscribeSchema.parse(req.body);
  await deletePushSubscription(uid(req), endpoint);
  res.json({ success: true });
}
