/**
 * @file channels.service.ts
 * @description Delivery channels for community notifications.
 *
 *   Email: Resend when RESEND_API_KEY and EMAIL_FROM are set, otherwise the
 *   existing Gmail mailer. Templates are Arabic and right-to-left, and every
 *   email links to the member's notification settings.
 *
 *   Push: Web Push with VAPID keys. A subscription the browser has dropped
 *   (404/410) is deleted so it is never retried.
 */
import * as webpush from "web-push";
import {
  EMAIL_FROM,
  PUBLIC_APP_URL,
  RESEND_API_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_PUBLIC_KEY,
  VAPID_SUBJECT,
} from "../../config/community";
import { sendHtmlEmail } from "../../libs/mailer";
import type { EmailAttachment } from "./eventEmail";
import { pool } from "../../db/supabase";

export function pushConfigured(): boolean {
  return Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
}

export function emailConfigured(): boolean {
  return Boolean(
    (RESEND_API_KEY && EMAIL_FROM) || (process.env.MAIL_USER && process.env.MAIL_PASS),
  );
}

/** Push sender. Kept on an object so tests can replace it (web-push 4 is ESM and its exports are read-only). */
export const pushClient = {
  send: (...args: Parameters<typeof webpush.sendNotification>) => webpush.sendNotification(...args),
};

let vapidReady = false;
function ensureVapid() {
  if (!vapidReady && pushConfigured()) {
    webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    vapidReady = true;
  }
}

const esc = (v: string) =>
  v.replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );

/** Absolute link inside the site; refuses anything that isn't a path. */
export function siteLink(link: string | null | undefined): string {
  const path = link && link.startsWith("/") && !link.startsWith("//") ? link : "/community";
  return `${PUBLIC_APP_URL}${path}`;
}

/** Brand colors, from the Lubna Space logo */
const WINE = "#5c1a24";
const BLUSH = "#f7ece9";
const LINE = "#ecd9d4";
const MUTED = "#8a5a60";

export function renderEmail(n: {
  title: string;
  body: string;
  link: string | null;
  name: string | null;
  /** An extra button to an outside https page (the meeting link of an event). */
  action?: { label: string; url: string } | null;
  /** Label of the button that opens the site. */
  linkLabel?: string;
  /** Label and value rows shown as a table (a receipt). */
  details?: [string, string][] | null;
}) {
  const url = siteLink(n.link);
  const action = n.action && n.action.url.startsWith("https://") ? n.action : null;
  const prefs = siteLink("/community/notifications");
  const greeting = n.name ? `مرحبًا ${esc(n.name)}،` : "مرحبًا،";
  const linkLabel = n.linkLabel || "فتح في الموقع";
  const details = n.details?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate;overflow:hidden">${n.details
        .map(
          ([k, v], i) =>
            `<tr><td style="padding:9px 14px;color:${MUTED};font-size:13px;white-space:nowrap;${i ? `border-top:1px solid ${LINE};` : ""}">${esc(k)}</td><td style="padding:9px 14px;font-weight:bold;${i ? `border-top:1px solid ${LINE};` : ""}"><span dir="auto">${esc(v)}</span></td></tr>`,
        )
        .join("")}</table>`
    : "";
  const button = (href: string, label: string, solid: boolean) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:0 0 8px 8px;${
      solid
        ? `background:${WINE};color:#ffffff;`
        : `background:#ffffff;color:${WINE};border:1px solid ${WINE};`
    }text-decoration:none;padding:11px 24px;border-radius:100px;font-weight:bold">${esc(label)}</a>`;
  const html = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:${BLUSH};font-family:Tahoma,Arial,sans-serif;color:#3a1218">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${BLUSH};padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid ${LINE}">
        <tr><td dir="ltr" style="background:${WINE};padding:20px 24px;color:#f7e6e1;font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:3px;text-align:center">LUBNA SPACE</td></tr>
        <tr><td style="padding:24px;text-align:right;line-height:1.9;font-size:15px">
          <p style="margin:0 0 10px">${greeting}</p>
          <p style="margin:0 0 6px;font-size:18px;font-weight:bold">${esc(n.title)}</p>
          ${n.body ? `<p style="margin:0 0 18px;white-space:pre-line">${esc(n.body)}</p>` : ""}
          ${details}
          ${action ? button(action.url, action.label, true) : ""}${button(url, linkLabel, !action)}
        </td></tr>
        <tr><td style="padding:14px 24px;border-top:1px solid ${LINE};font-size:12px;color:${MUTED};text-align:right">
          وصلكِ هذا البريد لأنكِ عضوة في مجتمع Lubna Space.
          <a href="${esc(prefs)}" style="color:${WINE}">إعدادات التنبيهات</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  const detailText = n.details?.length ? `\n${n.details.map(([k, v]) => `${k}: ${v}`).join("\n")}\n` : "";
  const text = `${greeting}\n\n${n.title}\n${n.body}\n${detailText}\n${action ? `${action.label}: ${action.url}\n` : ""}${linkLabel}: ${url}\n\nإعدادات التنبيهات: ${prefs}`;
  return { html, text };
}

export async function sendEmail(
  to: string,
  subject: string,
  html: string,
  text: string,
  attachments: EmailAttachment[] = [],
) {
  if (RESEND_API_KEY && EMAIL_FROM) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: EMAIL_FROM,
        to: [to],
        subject,
        html,
        text,
        ...(attachments.length
          ? {
              attachments: attachments.map((a) => ({
                filename: a.filename,
                content: Buffer.from(a.content, "utf8").toString("base64"),
                content_type: a.contentType,
              })),
            }
          : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend ${res.status}: ${body.slice(0, 200)}`);
    }
    return;
  }
  await sendHtmlEmail({ to, subject, html, text, attachments });
}

export type PushPayload = { title: string; body: string; url: string; tag?: string };

/**
 * Sends to every device of one member. Returns how many devices got it.
 * Throws only when every device failed for a reason worth retrying.
 */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<number> {
  ensureVapid();
  if (!vapidReady) throw new Error("Push is not configured");
  const { rows } = await pool.query<{ id: string; endpoint: string; p256dh: string; auth: string }>(
    `SELECT id, endpoint, p256dh, auth FROM public.community_push_subscriptions WHERE user_id = $1`,
    [userId],
  );
  if (rows.length === 0) return 0;

  let sent = 0;
  let retryable: unknown = null;
  for (const s of rows) {
    try {
      await pushClient.send(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify(payload),
        { TTL: 24 * 3600, timeout: 15_000 },
      );
      sent++;
      await pool.query(
        `UPDATE public.community_push_subscriptions SET last_used_at = now() WHERE id = $1`,
        [s.id],
      );
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) {
        await pool.query(`DELETE FROM public.community_push_subscriptions WHERE id = $1`, [s.id]);
      } else {
        retryable = e;
      }
    }
  }
  if (sent === 0 && retryable) throw retryable;
  return sent;
}
