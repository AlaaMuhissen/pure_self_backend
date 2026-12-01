/**
 * @file admin/stats.service.ts
 * @description
 *   Data-access layer for admin dashboard statistics.
 */

import { pool } from "../../db/supabase";
import { APP_TIMEZONE } from "../../config/app";

/** Returns the total number of users with an active subscription. */
export async function countActiveSubscribers(): Promise<number> {
  const { rows } = await pool.query(
    `select count(*)::int as total
     from public.users
     where subscription_active = true;`,
  );
  return rows[0].total;
}

/**
 * Returns the number of confirmed/completed bookings scheduled for "today",
 * where "today" is calculated in APP_TIMEZONE.
 */
export async function countTodaySessions(): Promise<number> {
  const { rows } = await pool.query(
    `select count(*)::int as total
     from public.bookings
     where
       status in ('confirmed', 'completed')
       and (starts_at at time zone $1)::date = (now() at time zone $1)::date;`,
    [APP_TIMEZONE],
  );
  return rows[0].total;
}