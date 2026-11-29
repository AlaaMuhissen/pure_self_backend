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
import webpush from "web-push";
import {
  EMAIL_FROM,
  PUBLIC_APP_URL,
  RESEND_API_KEY,
  VAPID_PRIVATE_KEY,
  VAPID_PUBLIC_KEY,
  VAPID_SUBJECT,
} from "../../config/community";
import { sendHtmlEmail } from "../../libs/mailer";
import { pool } from "../../db/supabase";

export function pushConfigured(): boolean {
  return Boolean(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY);
}

export function emailConfigured(): boolean {
  return Boolean(
    (RESEND_API_KEY && EMAIL_FROM) || (process.env.MAIL_USER && process.env.MAIL_PASS),
  );
}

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

export function renderEmail(n: {
  title: string;
  body: string;
  link: string | null;
  name: string | null;
}) {
  const url = siteLink(n.link);
  const prefs = siteLink("/community/notifications");
  const greeting = n.name ? `مرحبًا ${esc(n.name)}،` : "مرحبًا،";
  const html = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:#fff7f2;font-family:Tahoma,Arial,sans-serif;color:#4a2c1a">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff7f2;padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #f0e2da">
        <tr><td style="background:#7e5646;padding:18px 24px;color:#ffffff;font-size:20px;font-weight:bold;text-align:right">مجتمع أنا</td></tr>
        <tr><td style="padding:24px;text-align:right;line-height:1.9;font-size:15px">
          <p style="margin:0 0 10px">${greeting}</p>
          <p style="margin:0 0 6px;font-size:18px;font-weight:bold">${esc(n.title)}</p>
          ${n.body ? `<p style="margin:0 0 18px;white-space:pre-line">${esc(n.body)}</p>` : ""}
          <a href="${esc(url)}" style="display:inline-block;background:#7e5646;color:#ffffff;text-decoration:none;padding:11px 24px;border-radius:100px;font-weight:bold">فتح في أنا</a>
        </td></tr>
        <tr><td style="padding:14px 24px;border-top:1px solid #f0e2da;font-size:12px;color:#9e7660;text-align:right">
          وصلكِ هذا البريد لأنكِ عضوة في مجتمع أنا.
          <a href="${esc(prefs)}" style="color:#7e5646">إعدادات التنبيهات</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  const text = `${greeting}\n\n${n.title}\n${n.body}\n\n${url}\n\nإعدادات التنبيهات: ${prefs}`;
  return { html, text };
}

export async function sendEmail(to: string, subject: string, html: string, text: string) {
  if (RESEND_API_KEY && EMAIL_FROM) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: EMAIL_FROM, to: [to], subject, html, text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Resend ${res.status}: ${body.slice(0, 200)}`);
    }
    return;
  }
  await sendHtmlEmail({ to, subject, html, text });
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
      await webpush.sendNotification(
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
