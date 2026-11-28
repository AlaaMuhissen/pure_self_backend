/**
 * @file specialistSelf.controller.ts
 * @description GET /sessions/bookings: the specialist's own bookings.
 */

import type { Request, Response } from "express";
import { getClerkUserId, getDbUserId, assertSpecialist } from "../libs/user";
import { getBookingsBySpecialistId } from "../services/booking.service";

export async function getSelfBookingsHandler(req: Request, res: Response) {
  const specialistId = await getDbUserId(getClerkUserId(req));
  await assertSpecialist(specialistId);
  const items = await getBookingsBySpecialistId(specialistId);
  return res.json({ ok: true, items });
}
