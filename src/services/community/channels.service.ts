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

/** Brand colors, the same as the site: strong burgundy on beige */
const BURGUNDY = "#860f23";
const BURGUNDY_DARK = "#530c18";
const BEIGE = "#f6ebe1";
const LINE = "#ead7cc";
const MUTED = "#7a4a4f";
const INK = "#2e0a12";

/**
 * Body text as one block per line. Gmail drops the dir of <html> and <body>,
 * so every block carries its own: dir="auto" keeps an English line ("Welcome
 * to Our Community! 🤍") in the right order, and text-align keeps it on the
 * right with the Arabic lines.
 */
function bodyHtml(body: string): string {
  return body
    .split(/\r?\n/)
    .map((line) =>
      line.trim()
        ? `<div dir="auto" style="text-align:right;margin:0 0 2px">${esc(line)}</div>`
        : `<div style="height:12px;line-height:12px">&nbsp;</div>`,
    )
    .join("");
}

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
  /** The body is the whole letter (the welcome): no greeting or title line. */
  plain?: boolean;
  /** A short line under the buttons ("if you already paid, ignore this"). */
  note?: string | null;
}) {
  const url = siteLink(n.link);
  const action = n.action && n.action.url.startsWith("https://") ? n.action : null;
  const prefs = siteLink("/community/notifications");
  const greeting = n.name ? `مرحبًا ${esc(n.name)}،` : "مرحبًا،";
  const linkLabel = n.linkLabel || "فتح في الموقع";
  const details = n.details?.length
    ? `<table role="presentation" dir="rtl" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 18px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate;overflow:hidden">${n.details
        .map(
          ([k, v], i) =>
            `<tr><td style="padding:9px 14px;color:${MUTED};font-size:13px;white-space:nowrap;text-align:right;${i ? `border-top:1px solid ${LINE};` : ""}">${esc(k)}</td><td style="padding:9px 14px;font-weight:bold;text-align:right;${i ? `border-top:1px solid ${LINE};` : ""}"><span dir="auto">${esc(v)}</span></td></tr>`,
        )
        .join("")}</table>`
    : "";
  const button = (href: string, label: string, solid: boolean) =>
    `<a href="${esc(href)}" style="display:inline-block;margin:0 0 8px 8px;${
      solid
        ? `background:${BURGUNDY};color:#ffffff;border:1px solid ${BURGUNDY};`
        : `background:#ffffff;color:${BURGUNDY};border:1px solid ${BURGUNDY};`
    }text-decoration:none;padding:11px 26px;border-radius:100px;font-weight:bold">${esc(label)}</a>`;
  const head = n.plain
    ? ""
    : `<div dir="rtl" style="text-align:right;margin:0 0 10px">${greeting}</div>
          <div dir="auto" style="text-align:right;margin:0 0 10px;font-size:19px;font-weight:bold;color:${BURGUNDY_DARK}">${esc(n.title)}</div>`;
  const html = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:${BEIGE};font-family:Tahoma,Arial,sans-serif;color:${INK}">
  <table role="presentation" dir="rtl" width="100%" cellpadding="0" cellspacing="0" style="background:${BEIGE};padding:24px 12px">
    <tr><td align="center">
      <table role="presentation" dir="rtl" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid ${LINE}">
        <tr><td dir="ltr" style="background:${BURGUNDY};padding:22px 24px;color:#ffffff;font-family:Georgia,'Times New Roman',serif;font-size:22px;letter-spacing:3px;text-align:center">LUBNA SPACE</td></tr>
        <tr><td dir="rtl" style="padding:26px 24px;text-align:right;line-height:1.9;font-size:15px;color:${INK}">
          ${head}
          ${n.body ? `<div dir="rtl" style="margin:0 0 18px">${bodyHtml(n.body)}</div>` : ""}
          ${details}
          <div dir="rtl" style="text-align:right">${action ? button(action.url, action.label, true) : ""}${button(url, linkLabel, !action)}</div>
          ${n.note ? `<div dir="rtl" style="text-align:right;margin-top:14px;font-size:13px;color:${MUTED}">${esc(n.note)}</div>` : ""}
        </td></tr>
        <tr><td dir="rtl" style="padding:14px 24px;border-top:1px solid ${LINE};background:${BEIGE};font-size:12px;color:${MUTED};text-align:right">
          وصلكِ هذا البريد من مجتمع Lubna Space.
          <a href="${esc(prefs)}" style="color:${BURGUNDY}">إعدادات التنبيهات</a>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body></html>`;
  const detailText = n.details?.length ? `\n${n.details.map(([k, v]) => `${k}: ${v}`).join("\n")}\n` : "";
  const text = `${n.plain ? "" : `${greeting}\n\n${n.title}\n`}${n.body}\n${detailText}\n${action ? `${action.label}: ${action.url}\n` : ""}${linkLabel}: ${url}\n${n.note ? `\n${n.note}\n` : ""}\nإعدادات التنبيهات: ${prefs}`;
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
