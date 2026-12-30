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
import { APP_TIMEZONE } from "../../config/app";
import { badRequest, notFound } from "../../libs/httpError";
import { notify, notifyActivated } from "./notifications.service";
import type { Actor } from "./members.service";
import { logAudit } from "./audit.service";

const dayFmt = new Intl.DateTimeFormat("ar-u-ca-gregory-nu-latn", {
  timeZone: APP_TIMEZONE,
  day: "numeric",
  month: "long",
  year: "numeric",
});

const METHOD_LABEL: Record<string, string> = {
  whatsapp: "واتساب",
  cash: "نقدًا",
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

/**
 * Sends the welcome to active members who never got one. With ids, only
 * those members. Returns the ids that were welcomed.
 */
export async function sendWelcomes(memberIds?: string[]): Promise<string[]> {
  const { rows } = await pool.query<{
    id: string;
    user_id: string;
    entitled_until: Date | null;
  }>(
    `UPDATE public.community_members
        SET welcome_sent_at = now()
      WHERE status = 'active' AND welcome_sent_at IS NULL
        ${memberIds ? "AND id = ANY($1::uuid[])" : ""}
      RETURNING id, user_id, entitled_until`,
    memberIds ? [memberIds] : [],
  );
  for (const m of rows) {
    const until = m.entitled_until
      ? `عضويتكِ فعّالة الآن حتى ${dayFmt.format(m.entitled_until)}.`
      : "عضويتكِ فعّالة الآن.";
    await notify([m.user_id], {
      kind: "membership_welcome",
      title: "أهلًا بكِ في المجتمع",
      body: [
        `يسعدنا انضمامكِ! ${until}`,
        "",
        "ماذا ينتظركِ في الداخل:",
        "• فيديوهات ومنشورات من المختصات",
        "• لقاءات مباشرة في التقويم، تصلكِ دعوتها بالبريد",
        "• مساحة للأسئلة والتعليقات مع العضوات",
        "",
        "يمكنكِ الدخول في أي وقت من الزر بالأسفل.",
      ].join("\n"),
      link: "/community",
      data: { member_id: m.id, email: { link_label: "الدخول إلى المجتمع" } },
      forcePush: true,
      alwaysEmail: true,
    });
  }
  return rows.map((r) => r.id);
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
 * Queues the receipt of one payment. Throws for a voided or free payment.
 * Sending again is allowed (the admin can resend); receipt_sent_at keeps
 * the last time.
 */
export async function sendReceipt(paymentId: string, memberId?: string): Promise<string> {
  const { rows } = await pool.query<{
    receipt_no: string;
    amount: number;
    currency: string;
    method: string;
    reference: string | null;
    paid_at: Date;
    user_id: string;
    name: string | null;
    email: string | null;
    starts_at: Date | null;
    ends_at: Date | null;
  }>(
    `UPDATE public.community_payments p
        SET receipt_sent_at = now()
       FROM public.community_members m
       JOIN public.users u ON u.id = m.user_id
      WHERE p.id = $1 AND m.id = p.member_id AND p.voided_at IS NULL AND p.amount > 0
        AND ($2::uuid IS NULL OR p.member_id = $2::uuid)
      RETURNING p.receipt_no, p.amount::float8 AS amount, p.currency, p.method, p.reference,
                p.paid_at, m.user_id, u.name, u.email,
                (SELECT min(pe.starts_at) FROM public.community_periods pe
                  WHERE pe.payment_id = p.id AND pe.voided_at IS NULL) AS starts_at,
                (SELECT max(pe.ends_at) FROM public.community_periods pe
                  WHERE pe.payment_id = p.id AND pe.voided_at IS NULL) AS ends_at`,
    [paymentId, memberId ?? null],
  );
  const r = rows[0];
  if (!r) {
    const { rows: exists } = await pool.query(
      `SELECT 1 FROM public.community_payments WHERE id = $1 AND ($2::uuid IS NULL OR member_id = $2::uuid)`,
      [paymentId, memberId ?? null],
    );
    if (!exists[0]) throw notFound("Payment not found");
    throw badRequest("No receipt for a voided or free payment");
  }

  const no = receiptNumber(r.receipt_no);
  const details: [string, string][] = [
    ["رقم الإيصال", no],
    ["تاريخ الدفع", dayFmt.format(r.paid_at)],
    ["الاسم", r.name || r.email || "-"],
    ["البيان", "اشتراك في المجتمع"],
    ["المبلغ", money(r.amount, r.currency)],
    ["طريقة الدفع", METHOD_LABEL[r.method] ?? r.method],
  ];
  if (r.reference) details.push(["رقم المرجع", r.reference]);
  if (r.starts_at && r.ends_at) {
    details.push(["مدة الاشتراك", `${dayFmt.format(r.starts_at)} - ${dayFmt.format(r.ends_at)}`]);
  }

  await notify([r.user_id], {
    kind: "payment_receipt",
    title: `إيصال الدفع ${no}`,
    body: "شكرًا لكِ! استلمنا دفعتكِ، وهذه تفاصيلها. احتفظي بهذا البريد كإيصال.",
    link: "/community",
    data: { payment_id: paymentId, email: { details, link_label: "الدخول إلى المجتمع" } },
    alwaysEmail: true,
  });
  return no;
}

/** Admin action: send the receipt of a payment again. */
export async function resendReceipt(memberId: string, paymentId: string, actor: Actor) {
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
