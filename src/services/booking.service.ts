/**
 * @file booking.service.ts
 * @description
 *   Data access for bookings and specialist availability.
 *   Functions taking a `PoolClient` run inside the caller's transaction.
 *   No HTTP, calendar or email logic lives here.
 */

import type { PoolClient } from "pg";
import { pool } from "../db/supabase";
import { APP_TIMEZONE } from "../config/app";

export interface BookingRow {
  id: string;
  user_id: string;
  specialist_id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  payment_id: string | null;
  payment_status: string | null;
  google_event_id: string | null;
  google_meet_url: string | null;
  calendar_provider: string | null;
  created_at: string;
}

export interface BookingWithParties extends BookingRow {
  patient_email: string | null;
  patient_name: string;
  specialist_name: string;
  specialist_email: string | null;
}

/** Statuses after which a booking can no longer change. */
export const FINAL_STATUSES = new Set(["cancelled", "completed", "rejected"]);

/** Statuses that occupy a slot in the specialist's calendar. */
const ACTIVE_STATUSES = ["pending", "confirmed"];

// ─────────────────────────────────────────────────────────────────────────────
// User lookup
// ─────────────────────────────────────────────────────────────────────────────

export async function getAppUserByClerkId(client: PoolClient | typeof pool, clerkUserId: string) {
  const { rows } = await client.query<{ id: string; role: string }>(
    `SELECT id, role FROM public.users WHERE clerk_user_id = $1 LIMIT 1;`,
    [clerkUserId],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

export async function getBookingById(
  client: PoolClient | typeof pool,
  bookingId: string,
  forUpdate = false,
): Promise<BookingRow | null> {
  const { rows } = await client.query(
    `SELECT * FROM public.bookings WHERE id = $1 LIMIT 1 ${forUpdate ? "FOR UPDATE" : ""};`,
    [bookingId],
  );
  return rows[0] ?? null;
}

/** Booking with patient + specialist display info (for emails/calendar). Locks the row. */
export async function getBookingWithParties(
  client: PoolClient,
  bookingId: string,
): Promise<BookingWithParties | null> {
  const { rows } = await client.query(
    `SELECT b.*,
            u.email  AS patient_email,
            u.name   AS patient_name,
            su.name  AS specialist_name,
            su.email AS specialist_email
     FROM public.bookings b
     JOIN public.users u  ON u.id  = b.user_id
     JOIN public.users su ON su.id = b.specialist_id
     WHERE b.id = $1
     LIMIT 1
     FOR UPDATE OF b;`,
    [bookingId],
  );
  return rows[0] ?? null;
}

/** A user's bookings with the specialist's name and image, newest first. */
export async function getBookingsByUserId(userId: string) {
  const { rows } = await pool.query(
    `SELECT b.id, b.user_id, b.specialist_id, b.starts_at, b.ends_at,
            b.status, b.google_meet_url, b.created_at,
            su.name AS specialist_name, su.profile_image AS specialist_image
     FROM public.bookings b
     JOIN public.users su ON su.id = b.specialist_id
     WHERE b.user_id = $1
     ORDER BY b.starts_at DESC;`,
    [userId],
  );
  return rows;
}

/** A specialist's bookings with the patient's name and image, newest first. */
export async function getBookingsBySpecialistId(specialistId: string) {
  const { rows } = await pool.query(
    `SELECT b.id, b.user_id, b.specialist_id, b.starts_at, b.ends_at, b.status, b.created_at,
            u.name AS user_name, u.profile_image AS user_image
     FROM public.bookings b
     JOIN public.users u ON u.id = b.user_id
     WHERE b.specialist_id = $1
     ORDER BY b.starts_at DESC;`,
    [specialistId],
  );
  return rows;
}

/** All bookings (admin), newest first. */
export async function getAllBookings(): Promise<BookingRow[]> {
  const { rows } = await pool.query(`SELECT * FROM public.bookings ORDER BY created_at DESC;`);
  return rows;
}

/**
 * Unavailable time ranges (active bookings + schedule blocks) for a
 * specialist on one calendar day, where the day is interpreted in
 * APP_TIMEZONE. Only start/end/status are returned (no patient data).
 *
 * @param date `YYYY-MM-DD`
 */
export async function getSpecialistDayAvailability(specialistId: string, date: string) {
  const dayStart = `($2::date)::timestamp AT TIME ZONE $3`;
  const dayEnd = `($2::date + 1)::timestamp AT TIME ZONE $3`;

  const [bookingsRes, blocksRes] = await Promise.all([
    pool.query(
      `SELECT id, starts_at, ends_at, status, 'booking'::text AS source
       FROM public.bookings
       WHERE specialist_id = $1
         AND starts_at < ${dayEnd}
         AND ends_at   > ${dayStart}
         AND status = ANY($4::text[]);`,
      [specialistId, date, APP_TIMEZONE, ACTIVE_STATUSES],
    ),
    pool.query(
      `SELECT id, starts_at, ends_at, block_type AS status, 'block'::text AS source
       FROM public.specialist_schedule_blocks
       WHERE specialist_id = $1
         AND starts_at < ${dayEnd}
         AND ends_at   > ${dayStart};`,
      [specialistId, date, APP_TIMEZONE],
    ),
  ]);

  return [...bookingsRes.rows, ...blocksRes.rows].sort(
    (a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime(),
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Booking rules
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Locks the specialist row (serialises concurrent bookings for the same
 * specialist) and returns whether they exist and accept bookings.
 */
export async function lockAvailableSpecialist(client: PoolClient, specialistId: string) {
  const { rows } = await client.query<{ available: boolean }>(
    `SELECT available FROM public.specialists WHERE user_id = $1 FOR UPDATE;`,
    [specialistId],
  );
  return rows[0]?.available === true;
}

/** True if the range overlaps an active booking or a schedule block. */
export async function hasConflict(
  client: PoolClient,
  specialistId: string,
  startsAt: string,
  endsAt: string,
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM public.bookings
       WHERE specialist_id = $1 AND status = ANY($4::text[])
         AND starts_at < $3::timestamptz AND ends_at > $2::timestamptz
     UNION ALL
     SELECT 1 FROM public.specialist_schedule_blocks
       WHERE specialist_id = $1
         AND starts_at < $3::timestamptz AND ends_at > $2::timestamptz
     LIMIT 1;`,
    [specialistId, startsAt, endsAt, ACTIVE_STATUSES],
  );
  return rows.length > 0;
}

/** Number of future pending bookings a user currently has. */
export async function countFuturePending(client: PoolClient, userId: string): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM public.bookings
     WHERE user_id = $1 AND status = 'pending' AND starts_at > now();`,
    [userId],
  );
  return rows[0].n;
}

/** A user may cancel a pending or confirmed booking that hasn't started yet. */
export function canUserCancel(booking: BookingRow): boolean {
  return (
    (booking.status === "pending" || booking.status === "confirmed") &&
    new Date(booking.starts_at).getTime() > Date.now()
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Writes
// ─────────────────────────────────────────────────────────────────────────────

export async function createBooking(
  client: PoolClient,
  params: { userId: string; specialistId: string; startsAt: string; endsAt: string },
): Promise<BookingRow> {
  const { rows } = await client.query(
    `INSERT INTO public.bookings (user_id, specialist_id, starts_at, ends_at, status)
     VALUES ($1, $2, $3, $4, 'pending')
     RETURNING id, user_id, specialist_id, starts_at, ends_at, status, created_at;`,
    [params.userId, params.specialistId, params.startsAt, params.endsAt],
  );
  return rows[0];
}

/** Sets the status and the calendar fields together. */
export async function setBookingCalendar(
  client: PoolClient,
  bookingId: string,
  status: string,
  calendar: { googleEventId: string | null; googleMeetUrl: string | null; calendarProvider: string | null },
): Promise<void> {
  await client.query(
    `UPDATE public.bookings
     SET status = $1, google_event_id = $2, google_meet_url = $3, calendar_provider = $4
     WHERE id = $5;`,
    [status, calendar.googleEventId, calendar.googleMeetUrl, calendar.calendarProvider, bookingId],
  );
}

export async function setBookingStatus(
  client: PoolClient,
  bookingId: string,
  newStatus: string,
): Promise<BookingRow | null> {
  const { rows } = await client.query(
    `UPDATE public.bookings SET status = $1 WHERE id = $2 RETURNING *;`,
    [newStatus, bookingId],
  );
  return rows[0] ?? null;
}

export async function deleteBooking(client: PoolClient, bookingId: string): Promise<boolean> {
  const { rowCount } = await client.query(`DELETE FROM public.bookings WHERE id = $1;`, [bookingId]);
  return (rowCount ?? 0) > 0;
}
