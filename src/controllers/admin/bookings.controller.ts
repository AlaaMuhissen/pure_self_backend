/**
 * @file admin/bookings.controller.ts
 * @description Admin booking management. Every handler asserts the admin role.
 */

import type { Request, Response } from "express";
import { z } from "zod";
import { getClerkUserId, assertAdmin } from "../../libs/user";
import { withTransaction } from "../../db/transaction";
import { getAllBookings, setBookingStatus, deleteBooking } from "../../services/booking.service";
import { SetStatusSchema } from "../booking.controller";

async function ensureAdmin(req: Request) {
  await assertAdmin(getClerkUserId(req));
}

/** GET /admin/bookings */
export async function adminListBookingsHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  return res.json({ ok: true, items: await getAllBookings() });
}

/** PATCH /admin/bookings/:id/status (override, no calendar/email side effects) */
export async function adminSetBookingStatusHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const bookingId = z.string().uuid().parse(req.params.id);
  const { status } = SetStatusSchema.parse(req.body);

  const booking = await withTransaction((c) => setBookingStatus(c, bookingId, status));
  if (!booking) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, booking });
}

/** DELETE /admin/bookings/:id */
export async function adminDeleteBookingHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const bookingId = z.string().uuid().parse(req.params.id);
  const deleted = await withTransaction((c) => deleteBooking(c, bookingId));
  if (!deleted) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true });
}
