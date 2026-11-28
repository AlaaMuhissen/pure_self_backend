/**
 * @file app.ts (config)
 * @description Platform-wide settings read from the environment, with defaults.
 */

/** IANA time zone used for "today" stats, day availability, emails and calendar events. */
export const APP_TIMEZONE = process.env.APP_TIMEZONE || "Asia/Riyadh";

/** Google Calendar that booking events are written to (service account must have access). */
export const GOOGLE_CALENDAR_ID = process.env.GOOGLE_CALENDAR_ID || "Pureself11@gmail.com";

/** Default currency for new content items. */
export const DEFAULT_CURRENCY = process.env.DEFAULT_CURRENCY || "JD";

/** Booking rules */
export const BOOKING_MAX_MINUTES = 180;
export const BOOKING_MAX_PENDING_PER_USER = 3;
