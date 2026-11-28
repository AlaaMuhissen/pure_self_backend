/**
 * @file booking.controller.ts
 * @description
 *   User- and specialist-facing booking handlers.
 *
 *   `updateBookingStatusHandler` is the single place where a specialist
 *   changes a booking's status. Every specialist route that updates a
 *   booking uses it, so the calendar event and confirmation email always
 *   happen the same way.
 */

import type { Request, Response } from "express";
import { getAuth } from "@clerk/express";
import { z } from "zod";
import { pool } from "../db/supabase";
import { withTransaction } from "../db/transaction";
import { BOOKING_MAX_MINUTES, BOOKING_MAX_PENDING_PER_USER } from "../config/app";
import { createCalendarEvent, deleteCalendarEvent } from "../libs/googleCalendar";
import { sendBookingConfirmation } from "../libs/mailer";
import {
  getAppUserByClerkId,
  getBookingById,
  getBookingWithParties,
  getBookingsByUserId,
  getBookingsBySpecialistId,
  getSpecialistDayAvailability,
  lockAvailableSpecialist,
  hasConflict,
  countFuturePending,
  canUserCancel,
  createBooking,
  setBookingCalendar,
  setBookingStatus,
  FINAL_STATUSES,
} from "../services/booking.service";

// ─────────────────────────────────────────────────────────────────────────────
// Schemas
// ─────────────────────────────────────────────────────────────────────────────

export const CreateBookingSchema = z.object({
  specialist_id: z.string().uuid(),
  starts_at: z.string().datetime(),
  ends_at: z.string().datetime(),
});

/** Statuses a specialist (or admin) may set. */
export const SetStatusSchema = z.object({
  status: z.enum(["pending", "confirmed", "rejected", "cancelled", "completed"]),
});

/** Thrown inside a transaction to abort it with an HTTP response. */
class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function clerkIdOrThrow(req: Request): string {
  const { userId } = getAuth(req);
  if (!userId) throw new HttpError(401, "Unauthorized");
  return userId;
}

function sendHttpError(res: Response, e: unknown) {
  if (e instanceof HttpError) return res.status(e.status).json({ error: e.message });
  throw e; // let the global error handler deal with it
}

// ─────────────────────────────────────────────────────────────────────────────
// User handlers
// ─────────────────────────────────────────────────────────────────────────────

/** POST /bookings: create a pending booking after checking all booking rules. */
export async function createBookingHandler(req: Request, res: Response) {
  try {
    const clerkId = clerkIdOrThrow(req);
    const body = CreateBookingSchema.parse(req.body);

    const starts = new Date(body.starts_at);
    const ends = new Date(body.ends_at);
    const minutes = (ends.getTime() - starts.getTime()) / 60000;

    if (minutes <= 0) throw new HttpError(400, "ends_at must be after starts_at");
    if (minutes > BOOKING_MAX_MINUTES) throw new HttpError(400, "Booking is too long");
    if (starts.getTime() <= Date.now()) throw new HttpError(400, "Cannot book a time in the past");

    const booking = await withTransaction(async (client) => {
      const appUser = await getAppUserByClerkId(client, clerkId);
      if (!appUser) throw new HttpError(404, "User not found");
      if (appUser.id === body.specialist_id) throw new HttpError(400, "Cannot book yourself");

      if (!(await lockAvailableSpecialist(client, body.specialist_id))) {
        throw new HttpError(400, "Specialist is not available");
      }
      if ((await countFuturePending(client, appUser.id)) >= BOOKING_MAX_PENDING_PER_USER) {
        throw new HttpError(429, "Too many pending bookings");
      }
      if (await hasConflict(client, body.specialist_id, body.starts_at, body.ends_at)) {
        throw new HttpError(409, "This time slot is no longer available");
      }

      return createBooking(client, {
        userId: appUser.id,
        specialistId: body.specialist_id,
        startsAt: body.starts_at,
        endsAt: body.ends_at,
      });
    });

    return res.status(201).json({ ok: true, booking });
  } catch (e) {
    return sendHttpError(res, e);
  }
}

/** GET /bookings/my */
export async function getMyBookingsHandler(req: Request, res: Response) {
  try {
    const appUser = await getAppUserByClerkId(pool, clerkIdOrThrow(req));
    if (!appUser) throw new HttpError(404, "User not found");
    const items = await getBookingsByUserId(appUser.id);
    return res.json({ ok: true, items });
  } catch (e) {
    return sendHttpError(res, e);
  }
}

/** GET /bookings/:id: owner, specialist or admin only. */
export async function getBookingHandler(req: Request, res: Response) {
  try {
    const bookingId = z.string().uuid().parse(req.params.id);
    const appUser = await getAppUserByClerkId(pool, clerkIdOrThrow(req));
    if (!appUser) throw new HttpError(404, "User not found");

    const booking = await getBookingById(pool, bookingId);
    if (!booking) throw new HttpError(404, "Not found");

    const allowed =
      booking.user_id === appUser.id ||
      booking.specialist_id === appUser.id ||
      appUser.role === "admin";
    if (!allowed) throw new HttpError(403, "Forbidden");

    return res.json({ ok: true, booking });
  } catch (e) {
    return sendHttpError(res, e);
  }
}

/** PATCH /bookings/:id/cancel: the patient cancels a future pending/confirmed booking. */
export async function cancelBookingHandler(req: Request, res: Response) {
  try {
    const clerkId = clerkIdOrThrow(req);
    const bookingId = z.string().uuid().parse(req.params.id);

    const { updated, eventId } = await withTransaction(async (client) => {
      const appUser = await getAppUserByClerkId(client, clerkId);
      if (!appUser) throw new HttpError(404, "User not found");

      const booking = await getBookingById(client, bookingId, true);
      if (!booking) throw new HttpError(404, "Not found");
      if (booking.user_id !== appUser.id) throw new HttpError(403, "Forbidden");
      if (!canUserCancel(booking)) {
        throw new HttpError(400, `Cannot cancel when status=${booking.status}`);
      }

      await setBookingCalendar(client, bookingId, "cancelled", {
        googleEventId: null,
        googleMeetUrl: null,
        calendarProvider: null,
      });
      return { updated: { ...booking, status: "cancelled" }, eventId: booking.google_event_id };
    });

    // Outside the transaction: a calendar failure must not undo the cancel
    if (eventId) await deleteCalendarEvent(eventId);

    return res.json({ ok: true, booking: updated });
  } catch (e) {
    return sendHttpError(res, e);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Specialist handlers
// ─────────────────────────────────────────────────────────────────────────────

/** GET /bookings/specialist/list */
export async function getSpecialistBookingsHandler(req: Request, res: Response) {
  try {
    const appUser = await getAppUserByClerkId(pool, clerkIdOrThrow(req));
    if (!appUser) throw new HttpError(404, "User not found");
    const items = await getBookingsBySpecialistId(appUser.id);
    return res.json({ ok: true, items });
  } catch (e) {
    return sendHttpError(res, e);
  }
}

/** GET /bookings/specialist/:id/day?date=YYYY-MM-DD (public: times only) */
export async function getSpecialistDayHandler(req: Request, res: Response) {
  const specialistId = z.string().uuid().parse(req.params.id);
  const date = z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .parse(String(req.query.date ?? ""));

  const items = await getSpecialistDayAvailability(specialistId, date);
  return res.json({ ok: true, items });
}

/**
 * PATCH /bookings/:id/status (also mounted at /sessions/bookings/:id and
 * /specialist/bookings/:id). Only the booking's specialist may call it.
 *
 *   confirmed            → creates the calendar event + emails both sides
 *   rejected / cancelled → deletes the calendar event if there is one
 *   cancelled/completed/rejected bookings are final and can't change.
 */
export async function updateBookingStatusHandler(req: Request, res: Response) {
  try {
    const clerkId = clerkIdOrThrow(req);
    const bookingId = z.string().uuid().parse(req.params.id);
    const { status } = SetStatusSchema.parse(req.body);

    const outcome = await withTransaction(async (client) => {
      const appUser = await getAppUserByClerkId(client, clerkId);
      if (!appUser) throw new HttpError(404, "User not found");

      const row = await getBookingWithParties(client, bookingId);
      if (!row) throw new HttpError(404, "Booking not found");
      if (row.specialist_id !== appUser.id) throw new HttpError(403, "Forbidden");
      if (FINAL_STATUSES.has(row.status)) {
        throw new HttpError(400, "Cannot update a finalized booking");
      }
      if (row.status === status) return { row, email: false };

      if (status === "confirmed" && !row.google_event_id) {
        const cal = await createCalendarEvent({
          patientName: row.patient_name,
          specialistName: row.specialist_name,
          startsAt: row.starts_at,
          endsAt: row.ends_at,
          bookingId,
        });
        await setBookingCalendar(client, bookingId, status, cal);
        return {
          row: { ...row, status, google_event_id: cal.googleEventId, google_meet_url: cal.googleMeetUrl },
          email: true,
        };
      }

      if ((status === "rejected" || status === "cancelled") && row.google_event_id) {
        await deleteCalendarEvent(row.google_event_id);
        await setBookingCalendar(client, bookingId, status, {
          googleEventId: null,
          googleMeetUrl: null,
          calendarProvider: null,
        });
        return { row: { ...row, status, google_event_id: null, google_meet_url: null }, email: false };
      }

      await setBookingStatus(client, bookingId, status);
      return { row: { ...row, status }, email: false };
    });

    if (outcome.email) {
      const r = outcome.row;
      // Fire-and-forget: a failed email must not fail the request
      sendBookingConfirmation({
        eventId: r.google_event_id ?? bookingId,
        patientEmail: r.patient_email,
        patientName: r.patient_name,
        specialistEmail: r.specialist_email,
        specialistName: r.specialist_name,
        startsAt: r.starts_at,
        endsAt: r.ends_at,
        meetUrl: r.google_meet_url,
      }).catch((err) => console.error("Email send failed:", err));
    }

    // Don't send email addresses back in the response
    const booking: Partial<typeof outcome.row> = { ...outcome.row };
    delete booking.patient_email;
    delete booking.specialist_email;
    return res.json({ ok: true, booking });
  } catch (e) {
    return sendHttpError(res, e);
  }
}
