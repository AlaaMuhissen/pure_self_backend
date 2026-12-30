/**
 * @file community.ts (config)
 * @description Environment-driven settings for the paid community module.
 *   Price, currency, WhatsApp number and texts live in the community_settings
 *   table instead, so the admin can change them without a deploy.
 */

/** Shared secret the external scheduler sends as `Authorization: Bearer <secret>`. */
export const CRON_SECRET = process.env.CRON_SECRET || "";

/** Private Supabase Storage bucket for post images and attachments. */
export const COMMUNITY_BUCKET = process.env.COMMUNITY_BUCKET || "community-private";

/** Lifetime of signed links to images and files. */
export const SIGNED_FILE_URL_SECONDS = 10 * 60;

/** Public site URL, used for links in emails and notifications. */
export const PUBLIC_APP_URL = (
  process.env.PUBLIC_APP_URL || "https://pure-self.vercel.app"
).replace(/\/+$/, "");

/** A playback session with no heartbeat for this long is treated as closed. */
export const PLAYBACK_SESSION_TIMEOUT_SECONDS = 90;
