/**
 * @file bunny.service.ts
 * @description Everything that talks to Bunny Stream, in one place.
 *
 *   - createVideo / deleteVideo / getVideo: Stream REST API (AccessKey header)
 *   - uploadCredentials: pre-signed TUS upload, so the browser uploads the
 *     file straight to Bunny and the API key never leaves the server
 *       signature = SHA256_HEX(library_id + api_key + expiration + video_id)
 *   - embedUrl: signed player URL (embed view token authentication)
 *       token = SHA256_HEX(token_key + video_id + expiration)
 *   - verifyWebhook: X-BunnyStream-Signature, HMAC-SHA256 of the raw body
 *     keyed with the library's Read-Only API key (signature version v1)
 *
 *   The webhook payload is never trusted on its own: the handler always
 *   re-reads the video from the API before changing anything.
 */
import { createHash, createHmac, timingSafeEqual } from "crypto";
import {
  BUNNY_STREAM_API_KEY,
  BUNNY_STREAM_LIBRARY_ID,
  BUNNY_STREAM_TOKEN_KEY,
  BUNNY_STREAM_WEBHOOK_SECRET,
  PLAYER_URL_SECONDS,
  UPLOAD_URL_SECONDS,
  videoConfigured,
} from "../../config/community";
import { HttpError } from "../../libs/httpError";

const API = "https://video.bunnycdn.com";
const TUS_ENDPOINT = "https://video.bunnycdn.com/tusupload";
const EMBED = "https://iframe.mediadelivery.net/embed";

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function assertConfigured() {
  if (!videoConfigured()) throw new HttpError(503, "Video hosting is not configured");
}

async function bunny<T>(path: string, init: RequestInit = {}): Promise<T> {
  assertConfigured();
  const res = await fetch(`${API}/library/${BUNNY_STREAM_LIBRARY_ID}${path}`, {
    ...init,
    headers: {
      AccessKey: BUNNY_STREAM_API_KEY,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 404) throw new Error("Not found");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[bunny] ${init.method ?? "GET"} ${path} -> ${res.status} ${text.slice(0, 200)}`);
    throw new HttpError(502, "Video service error");
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

/** Bunny video status codes (same numbers as the webhook). */
export const BUNNY_STATUS = {
  QUEUED: 0,
  PROCESSING: 1,
  ENCODING: 2,
  FINISHED: 3,
  RESOLUTION_FINISHED: 4,
  FAILED: 5,
  PRESIGNED_UPLOAD_STARTED: 6,
  PRESIGNED_UPLOAD_FINISHED: 7,
  PRESIGNED_UPLOAD_FAILED: 8,
} as const;

export type BunnyVideo = {
  guid: string;
  title: string;
  status: number;
  length: number; // seconds
  encodeProgress: number;
};

/** Our status for a Bunny status code. Playable once one resolution is ready. */
export function mapStatus(code: number): "uploading" | "processing" | "ready" | "failed" {
  if (code === BUNNY_STATUS.FINISHED || code === BUNNY_STATUS.RESOLUTION_FINISHED) return "ready";
  if (code === BUNNY_STATUS.FAILED || code === BUNNY_STATUS.PRESIGNED_UPLOAD_FAILED)
    return "failed";
  if (code === BUNNY_STATUS.PRESIGNED_UPLOAD_STARTED) return "uploading";
  return "processing";
}

export async function createVideo(title: string): Promise<string> {
  const v = await bunny<{ guid: string }>("/videos", {
    method: "POST",
    body: JSON.stringify({ title: title.slice(0, 200) }),
  });
  return v.guid;
}

export async function getVideo(guid: string): Promise<BunnyVideo> {
  return bunny<BunnyVideo>(`/videos/${encodeURIComponent(guid)}`);
}

export async function deleteVideo(guid: string): Promise<void> {
  try {
    await bunny(`/videos/${encodeURIComponent(guid)}`, { method: "DELETE" });
  } catch (e) {
    // Already gone on Bunny's side is fine; anything else is logged, not fatal
    if (!(e instanceof Error && e.message === "Not found"))
      console.error("[bunny] delete failed", e);
  }
}

export function uploadCredentials(guid: string) {
  assertConfigured();
  const expire = Math.floor(Date.now() / 1000) + UPLOAD_URL_SECONDS;
  return {
    endpoint: TUS_ENDPOINT,
    library_id: BUNNY_STREAM_LIBRARY_ID,
    video_id: guid,
    expire,
    signature: sha256(`${BUNNY_STREAM_LIBRARY_ID}${BUNNY_STREAM_API_KEY}${expire}${guid}`),
  };
}

/** Signed player URL; the player handles CDN tokens for the stream itself. */
export function embedUrl(guid: string): { url: string; expires: number } {
  assertConfigured();
  const expires = Math.floor(Date.now() / 1000) + PLAYER_URL_SECONDS;
  const token = sha256(`${BUNNY_STREAM_TOKEN_KEY}${guid}${expires}`);
  const qs = new URLSearchParams({
    token,
    expires: String(expires),
    autoplay: "false",
    preload: "true",
    responsive: "true",
  });
  return { url: `${EMBED}/${BUNNY_STREAM_LIBRARY_ID}/${guid}?${qs}`, expires };
}

/**
 * Checks the webhook signature when a secret is configured. Without a secret
 * the webhook is still safe: it only triggers a re-read from the API.
 */
export function verifyWebhook(
  rawBody: Buffer | undefined,
  headers: Record<string, string | undefined>,
): boolean {
  if (!BUNNY_STREAM_WEBHOOK_SECRET) return true;
  if (!rawBody) return false;
  if ((headers["x-bunnystream-signature-version"] ?? "v1") !== "v1") return false;
  const algo = headers["x-bunnystream-signature-algorithm"];
  if (algo && algo.toLowerCase() !== "hmac-sha256") return false;
  const given = (headers["x-bunnystream-signature"] ?? "").toLowerCase();
  const expected = createHmac("sha256", BUNNY_STREAM_WEBHOOK_SECRET).update(rawBody).digest("hex");
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function libraryId(): string {
  return BUNNY_STREAM_LIBRARY_ID;
}
