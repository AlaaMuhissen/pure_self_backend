/**
 * @file communityEvents.controller.ts
 * @description The community calendar: member reads and staff writes.
 *
 *   A change members should hear about leaves a notice on the event; it is
 *   sent in the background right away, with the first emails, instead of
 *   waiting for the next scheduler run (which also sends it if this fails).
 */
import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import { AdminEventsQuery, EventSchema, EventsQuery, Uuid } from "../schemas/community.schema";
import { getCommunityAccess } from "../services/community/entitlement.service";
import { inBackground } from "../services/community/background";
import { processDeliveries } from "../services/community/notifications.service";
import {
  announcePendingEvents,
  cancelEvent,
  createEvent,
  deleteEvent,
  getEvent,
  listAdminEvents,
  listEvents,
  updateEvent,
  upcomingEvents,
} from "../services/community/events.service";

async function access(req: AuthedRequest) {
  const id = req.auth?.userId;
  if (!id) throw new Error("Unauthorized");
  return getCommunityAccess(id);
}

function staff(req: AuthedRequest) {
  const userId = req.auth?.userId;
  if (!userId) throw new Error("Unauthorized");
  return { userId, ip: req.ip ?? null, isAdmin: req.auth?.role === "admin" };
}

/** Sends the waiting notice now and the first emails, without waiting for the scheduler. */
function tellNow() {
  inBackground("event notify", async () => {
    await announcePendingEvents();
    await processDeliveries();
  });
}

// ── Members ──────────────────────────────────────────────────────

export async function listEventsHandler(req: AuthedRequest, res: Response) {
  const q = EventsQuery.parse(req.query);
  res.json({ success: true, data: await listEvents(await access(req), q) });
}

export async function upcomingEventsHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await upcomingEvents(await access(req)) });
}

export async function getEventHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getEvent(await access(req), Uuid.parse(req.params.id)) });
}

// ── Staff ────────────────────────────────────────────────────────

export async function adminListEventsHandler(req: AuthedRequest, res: Response) {
  res.json({
    success: true,
    data: await listAdminEvents(staff(req), AdminEventsQuery.parse(req.query)),
  });
}

export async function createEventHandler(req: AuthedRequest, res: Response) {
  const actor = staff(req);
  const { event, shouldNotify } = await createEvent(EventSchema.parse(req.body), actor);
  if (shouldNotify) tellNow();
  res.status(201).json({ success: true, data: { ...event, notified: shouldNotify } });
}

export async function updateEventHandler(req: AuthedRequest, res: Response) {
  const actor = staff(req);
  const { event, shouldNotify } = await updateEvent(
    Uuid.parse(req.params.id),
    EventSchema.parse(req.body),
    actor,
  );
  if (shouldNotify) tellNow();
  res.json({ success: true, data: { ...event, notified: shouldNotify } });
}

export async function cancelEventHandler(req: AuthedRequest, res: Response) {
  const actor = staff(req);
  const { event, shouldNotify } = await cancelEvent(Uuid.parse(req.params.id), actor);
  if (shouldNotify) tellNow();
  res.json({ success: true, data: { ...event, notified: shouldNotify } });
}

export async function deleteEventHandler(req: AuthedRequest, res: Response) {
  await deleteEvent(Uuid.parse(req.params.id), staff(req));
  res.json({ success: true });
}
