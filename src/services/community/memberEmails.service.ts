/**
 * @file memberEmails.service.ts
 * @description Account emails to a member: a welcome when her membership
 *   starts for the first time, and a receipt for a payment the admin records.
 *
 *   Both go through notify(), so they also appear in the bell, are sent by
 *   the delivery queue with retries, and use the usual email template. They
 *   are account messages: they go even if the member turned email off.
 *
 *   The welcome goes out once per member. welcome_sent_at is set in the same
 *   statement that picks the member, so two callers at the same time (the
 *   admin action and the scheduler) never send two. Members who joined
 *   before this feature count as welcomed (migration 009).
 */
import { pool } from "../../db/supabase";
import { PUBLIC_APP_URL } from "../../config/community";
import { APP_TIMEZONE } from "../../config/app";
import { badRequest, notFound } from "../../libs/httpError";
import { notify, notifyActivated } from "./notifications.service";
import type { Actor } from "./members.service";
import { logAudit } from "./audit.service";
import { getSettings } from "./settings.service";

const dayFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", {
  timeZone: APP_TIMEZONE,
  day: "numeric",
  month: "long",
  year: "numeric",
});

const METHOD_LABEL: Record<string, string> = {
  whatsapp: "واتساب",
  cash: "نقدًا",
  bit: "Bit",
  paybox: "PayBox",
  bank_transfer: "تحويل بنكي",
  other: "أخرى",
  provider: "بوابة دفع",
};

/** LS-000012 */
export function receiptNumber(n: number | string): string {
  return `LS-${String(n).padStart(6, "0")}`;
}

/** 30 USD, 49.90 ILS */
function money(amount: number, currency: string): string {
  const v = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  return `${v} ${currency}`;
}

/** What the welcome and the receipt say, shared by the email and the PDF. */
export type MemberDocument = {
  kind: "welcome" | "receipt";
  title: string;
  body: string;
  details: [string, string][];
  name: string | null;
  /** Receipt number, receipts only. */
  receipt_no?: string;
  /** The body is the whole letter (the welcome): no greeting or title line. */
  plain?: boolean;
};

const COMMUNITY_URL = () => new URL("/community", PUBLIC_APP_URL).toString();

/** Used only if the admin cleared the welcome text in Settings. */
const FALLBACK_WELCOME = [
  "عزيزتي،",
  "",
  "يسعدنا انضمامكِ إلى المجتمع! عضويتكِ فعّالة حتى {until}.",
  "",
  "رابط الدخول إلى المجتمع:",
  "{link}",
].join("\n");

/** The welcome as the admin wrote it in Settings, with {link}, {name}, {until} filled in. */
async function welcomeFor(m: {
  name: string | null;
  username?: string | null;
  entitled_until: Date | null;
}): Promise<{ subject: string; body: string }> {
  const settings = await getSettings();
  const text = settings.welcome_email_text?.trim() || FALLBACK_WELCOME;
  const body = text
    .replace(/\{link\}/g, COMMUNITY_URL())
    .replace(/\{name\}/g, m.name || m.username || "")
    .replace(/\{until\}/g, m.entitled_until ? dayFmt.format(m.entitled_until) : "");
  return { subject: settings.welcome_email_subject || "Welcome to Our Community! 🤍", body };
}

async function queueWelcome(m: {
  id: string;
  user_id: string;
  name: string | null;
  username: string | null;
  entitled_until: Date | null;
}) {
  const w = await welcomeFor(m);
  return notify([m.user_id], {
    kind: "membership_welcome",
    title: w.subject,
    body: w.body,
    link: "/community",
    data: { member_id: m.id, email: { link_label: "الدخول إلى المجتمع", plain: true } },
    forcePush: true,
    alwaysEmail: true,
  });
}

/**
 * Sends the welcome to active members who never got one. With ids, only
 * those members. Returns the ids that were welcomed.
 */
export async function sendWelcomes(memberIds?: string[]): Promise<string[]> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    entitled_until: Date | null;
    name: string | null;
    username: string | null;
  }>(
    `WITH w AS (
       UPDATE public.community_members
          SET welcome_sent_at = now()
        WHERE status = 'active' AND welcome_sent_at IS NULL
          ${memberIds ? "AND id = ANY($1::uuid[])" : ""}
        RETURNING id, user_id, entitled_until)
     SELECT w.*, u.name, u.username FROM w JOIN public.users u ON u.id = w.user_id`,
    memberIds ? [memberIds] : [],
  );
  for (const m of rows) await queueWelcome(m);
  return rows.map((r) => r.id);
}

async function memberWithUser(memberId: string) {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    entitled_until: Date | null;
    status: string;
    name: string | null;
    username: string | null;
    email: string | null;
  }>(
    `SELECT m.id, m.user_id, m.entitled_until, m.status, u.name, u.username, u.email
       FROM public.community_members m JOIN public.users u ON u.id = m.user_id
      WHERE m.id = $1`,
    [memberId],
  );
  if (!rows[0]) throw notFound("Member not found");
  return rows[0];
}

/** The welcome as a document (for the admin's PDF). */
export async function welcomeDocument(memberId: string): Promise<MemberDocument> {
  const m = await memberWithUser(memberId);
  if (m.status !== "active") throw badRequest("The membership is not active");
  const w = await welcomeFor(m);
  return { kind: "welcome", title: w.subject, body: w.body, details: [], name: m.name || m.username, plain: true };
}

/** Admin action: email the welcome again. */
export async function resendWelcome(memberId: string, actor: Actor) {
  const m = await memberWithUser(memberId);
  if (m.status !== "active") throw badRequest("The membership is not active");
  if (!m.email) throw badRequest("This account has no email address");
  await pool.query(`UPDATE public.community_members SET welcome_sent_at = now() WHERE id = $1`, [m.id]);
  await queueWelcome(m);
  await logAudit({
    actorId: actor.userId,
    action: "member.welcome_resend",
    targetType: "member",
    targetId: m.id,
    ip: actor.ip,
  });
  return { sent: true };
}

/**
 * After a membership became active: the welcome the first time, otherwise
 * the short "your membership is active again" message.
 */
export async function notifyMembershipStarted(memberId: string): Promise<void> {
  const welcomed = await sendWelcomes([memberId]);
  if (welcomed.length === 0) await notifyActivated(memberId);
}

/**
 * The receipt of one payment as a document. Throws for a voided or free
 * payment, and 404 if it is not this member's.
 */
export async function receiptDocument(
  paymentId: string,
  memberId?: string,
): Promise<MemberDocument & { user_id: string }> {
  const { rows } = await pool.query<{
    receipt_no: string;
    amount: number;
    currency: string;
    method: string;
    method_detail: string | null;
    reference: string | null;
    paid_at: Date;
    voided_at: Date | null;
    user_id: string;
    name: string | null;
    username: string | null;
    email: string | null;
    starts_at: Date | null;
    ends_at: Date | null;
  }>(
    `SELECT p.receipt_no, p.amount::float8 AS amount, p.currency, p.method, p.method_detail, p.reference,
            p.paid_at, p.voided_at, m.user_id, u.name, u.username, u.email,
            (SELECT min(pe.starts_at) FROM public.community_periods pe
              WHERE pe.payment_id = p.id AND pe.voided_at IS NULL) AS starts_at,
            (SELECT max(pe.ends_at) FROM public.community_periods pe
              WHERE pe.payment_id = p.id AND pe.voided_at IS NULL) AS ends_at
       FROM public.community_payments p
       JOIN public.community_members m ON m.id = p.member_id
       JOIN public.users u ON u.id = m.user_id
      WHERE p.id = $1 AND ($2::uuid IS NULL OR p.member_id = $2::uuid)`,
    [paymentId, memberId ?? null],
  );
  const r = rows[0];
  if (!r) throw notFound("Payment not found");
  if (r.voided_at || !(r.amount > 0)) throw badRequest("No receipt for a voided or free payment");

  const no = receiptNumber(r.receipt_no);
  const details: [string, string][] = [
    ["رقم الإيصال", no],
    ["تاريخ الدفع", dayFmt.format(r.paid_at)],
    ["الاسم", r.name || r.username || r.email || "-"],
    ["البيان", "اشتراك في المجتمع"],
    ["المبلغ", money(r.amount, r.currency)],
    ["طريقة الدفع", r.method === "other" && r.method_detail ? r.method_detail : METHOD_LABEL[r.method] ?? r.method],
  ];
  if (r.reference) details.push(["رقم المرجع", r.reference]);
  if (r.starts_at && r.ends_at) {
    details.push(["مدة الاشتراك", `${dayFmt.format(r.starts_at)} - ${dayFmt.format(r.ends_at)}`]);
  }
  return {
    kind: "receipt",
    title: `إيصال الدفع ${no}`,
    body: "شكرًا لكِ! استلمنا دفعتكِ، وهذه تفاصيلها. احتفظي بهذا الإيصال.",
    details,
    name: r.name || r.username,
    receipt_no: no,
    user_id: r.user_id,
  };
}

/**
 * Queues the receipt email of one payment. Sending again is allowed (the
 * admin can resend); receipt_sent_at keeps the last time.
 */
export async function sendReceipt(paymentId: string, memberId?: string): Promise<string> {
  const doc = await receiptDocument(paymentId, memberId);
  await pool.query(`UPDATE public.community_payments SET receipt_sent_at = now() WHERE id = $1`, [
    paymentId,
  ]);
  await notify([doc.user_id], {
    kind: "payment_receipt",
    title: doc.title,
    body: doc.body,
    link: "/community",
    data: { payment_id: paymentId, email: { details: doc.details, link_label: "الدخول إلى المجتمع" } },
    alwaysEmail: true,
  });
  return doc.receipt_no!;
}

/** Admin action: send the receipt of a payment again. */
export async function resendReceipt(memberId: string, paymentId: string, actor: Actor) {
  if (!(await memberWithUser(memberId)).email) throw badRequest("This account has no email address");
  const receipt_no = await sendReceipt(paymentId, memberId);
  await logAudit({
    actorId: actor.userId,
    action: "payment.receipt_resend",
    targetType: "member",
    targetId: memberId,
    after: { payment_id: paymentId, receipt_no },
    ip: actor.ip,
  });
  return { receipt_no };
}
