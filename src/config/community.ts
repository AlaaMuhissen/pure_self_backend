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

// ── Video (Bunny Stream) ────────────────────────────────────────────────────

/** Library API key (Stream > library > API). Server only. */
export const BUNNY_STREAM_API_KEY = process.env.BUNNY_STREAM_API_KEY || "";

/** Numeric video library ID. */
export const BUNNY_STREAM_LIBRARY_ID = process.env.BUNNY_STREAM_LIBRARY_ID || "";

/** Embed view token key (library > Security > Token authentication key). */
export const BUNNY_STREAM_TOKEN_KEY = process.env.BUNNY_STREAM_TOKEN_KEY || "";

/** Webhook signing secret: the library's Read-Only API key. */
export const BUNNY_STREAM_WEBHOOK_SECRET = process.env.BUNNY_STREAM_WEBHOOK_SECRET || "";

/** How long a signed player URL can be opened. The video keeps playing after it expires. */
export const PLAYER_URL_SECONDS = 5 * 60;

/** How long the browser may keep uploading a video file. */
export const UPLOAD_URL_SECONDS = 6 * 60 * 60;

/** A video counts as watched from this share of its length. */
export const COMPLETION_RATIO = 0.9;

export function videoConfigured(): boolean {
  return Boolean(BUNNY_STREAM_API_KEY && BUNNY_STREAM_LIBRARY_ID && BUNNY_STREAM_TOKEN_KEY);
}
