/**
 * @file admin/community.controller.ts
 * @description Admin endpoints for community members, payments, settings,
 *   overview and audit log. Routes are guarded by clerkAuth + requireAdmin.
 */
import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/clerkAuth.middleware";
import {
  AddMemberSchema,
  RejectSchema,
  UpdatePaymentSchema,
  UpdatePeriodSchema,
  VoidPaymentSchema,
  GrantAccessSchema,
  UserSearchQuery,
  AuditQuery,
  MemberListQuery,
  NoteSchema,
  RecordPaymentSchema,
  RevokeSchema,
  SettingsSchema,
  SuspendSchema,
  Uuid,
  VoidPeriodSchema,
} from "../../schemas/community.schema";
import {
  addMemberByEmail,
  addMemberByUserId,
  grantAccess,
  rejectRequest,
  unrejectRequest,
  updatePayment,
  updatePeriod,
  voidPayment,
  searchUsersForMembership,
  addNote,
  getMemberDetail,
  getOverview,
  listAuditLog,
  listMembers,
  reactivateMember,
  recordPayment,
  revokeMember,
  suspendMember,
  voidPeriod,
  type Actor,
} from "../../services/community/members.service";
import { getSettings, updateSettings } from "../../services/community/settings.service";
import { inBackground } from "../../services/community/background";
import {
  deliveryStats,
  processDeliveries,
  sendCustom,
} from "../../services/community/notifications.service";
import {
  notifyMembershipStarted,
  receiptDocument,
  resendReceipt,
  resendWelcome,
  sendReceipt,
  welcomeDocument,
} from "../../services/community/memberEmails.service";
import { CustomNotificationSchema } from "../../schemas/community.schema";
import { getAnalytics } from "../../services/community/analytics.service";
import { AnalyticsQuery } from "../../schemas/community.schema";

function actor(req: AuthedRequest): Actor {
  const userId = req.auth?.userId;
  if (!userId) throw new Error("Unauthorized");
  return { userId, ip: req.ip ?? null };
}

export async function overviewHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getOverview() });
}

export async function analyticsHandler(req: AuthedRequest, res: Response) {
  const q = AnalyticsQuery.parse(req.query);
  res.json({ success: true, data: await getAnalytics(q.from, q.to) });
}

export async function listMembersHandler(req: AuthedRequest, res: Response) {
  const q = MemberListQuery.parse(req.query);
  res.json({
    success: true,
    data: await listMembers({ filter: q.status, q: q.q, limit: q.limit, offset: q.offset }),
  });
}

export async function memberDetailHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getMemberDetail(Uuid.parse(req.params.id)) });
}

export async function addMemberHandler(req: AuthedRequest, res: Response) {
  const { user_id, identifier } = AddMemberSchema.parse(req.body);
  const result = user_id
    ? await addMemberByUserId(user_id, actor(req))
    : await addMemberByEmail(identifier!, actor(req));
  res.status(result.created ? 201 : 200).json({ success: true, data: result });
}

export async function recordPaymentHandler(req: AuthedRequest, res: Response) {
  const body = RecordPaymentSchema.parse(req.body);
  const memberId = Uuid.parse(req.params.id);
  const result = await recordPayment(memberId, body, actor(req));
  res.status(201).json({ success: true, data: result });
  // Welcome (first time) or "active again", then the receipt, sent right away.
  // Each step on its own: a failing welcome must not stop the receipt.
  inBackground("member emails", async () => {
    if (result.became_active) {
      await notifyMembershipStarted(memberId).catch((e) => console.error("[payment] welcome", e));
    }
    if (body.send_receipt && body.amount > 0) {
      await sendReceipt(result.payment_id, memberId).catch((e) => console.error("[payment] receipt", e));
    }
    await processDeliveries(50);
  });
}

export async function rejectHandler(req: AuthedRequest, res: Response) {
  const { reason } = RejectSchema.parse(req.body ?? {});
  res.json({ success: true, data: await rejectRequest(Uuid.parse(req.params.id), reason, actor(req)) });
}

export async function unrejectHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await unrejectRequest(Uuid.parse(req.params.id), actor(req)) });
}

export async function updatePaymentHandler(req: AuthedRequest, res: Response) {
  const patch = UpdatePaymentSchema.parse(req.body);
  const data = await updatePayment(Uuid.parse(req.params.id), Uuid.parse(req.params.paymentId), patch, actor(req));
  res.json({ success: true, data });
}

export async function voidPaymentHandler(req: AuthedRequest, res: Response) {
  const { reason, void_periods } = VoidPaymentSchema.parse(req.body);
  const data = await voidPayment(
    Uuid.parse(req.params.id),
    Uuid.parse(req.params.paymentId),
    { reason, voidPeriods: void_periods },
    actor(req),
  );
  res.json({ success: true, data });
}

export async function updatePeriodHandler(req: AuthedRequest, res: Response) {
  const patch = UpdatePeriodSchema.parse(req.body);
  const memberId = Uuid.parse(req.params.id);
  const result = await updatePeriod(memberId, Uuid.parse(req.params.periodId), patch, actor(req));
  res.json({ success: true, data: result });
  if (result.became_active) {
    inBackground("member emails", async () => {
      await notifyMembershipStarted(memberId);
      await processDeliveries(50);
    });
  }
}

export async function grantAccessHandler(req: AuthedRequest, res: Response) {
  const body = GrantAccessSchema.parse(req.body);
  const memberId = Uuid.parse(req.params.id);
  const result = await grantAccess(memberId, body, actor(req));
  res.status(201).json({ success: true, data: result });
  if (result.became_active) {
    inBackground("member emails", async () => {
      await notifyMembershipStarted(memberId);
      await processDeliveries(50);
    });
  }
}

export async function searchUsersHandler(req: AuthedRequest, res: Response) {
  const { q, limit } = UserSearchQuery.parse(req.query);
  res.json({ success: true, data: await searchUsersForMembership(q, limit) });
}

export async function receiptDocumentHandler(req: AuthedRequest, res: Response) {
  const doc = await receiptDocument(Uuid.parse(req.params.paymentId), Uuid.parse(req.params.id));
  res.json({
    success: true,
    data: {
      kind: doc.kind,
      title: doc.title,
      body: doc.body,
      details: doc.details,
      name: doc.name,
      receipt_no: doc.receipt_no,
    },
  });
}

export async function welcomeDocumentHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await welcomeDocument(Uuid.parse(req.params.id)) });
}

export async function resendWelcomeHandler(req: AuthedRequest, res: Response) {
  const result = await resendWelcome(Uuid.parse(req.params.id), actor(req));
  res.json({ success: true, data: result });
  inBackground("welcome", () => processDeliveries(50));
}

export async function resendReceiptHandler(req: AuthedRequest, res: Response) {
  const result = await resendReceipt(
    Uuid.parse(req.params.id),
    Uuid.parse(req.params.paymentId),
    actor(req),
  );
  res.json({ success: true, data: result });
  inBackground("receipt", () => processDeliveries(50));
}

export async function voidPeriodHandler(req: AuthedRequest, res: Response) {
  const body = VoidPeriodSchema.parse(req.body);
  const member = await voidPeriod(
    Uuid.parse(req.params.id),
    Uuid.parse(req.params.periodId),
    { reason: body.reason, voidPayment: body.void_payment },
    actor(req),
  );
  res.json({ success: true, data: member });
}

export async function suspendHandler(req: AuthedRequest, res: Response) {
  const body = SuspendSchema.parse(req.body);
  res.json({
    success: true,
    data: await suspendMember(Uuid.parse(req.params.id), body, actor(req)),
  });
}

export async function revokeHandler(req: AuthedRequest, res: Response) {
  const { reason } = RevokeSchema.parse(req.body);
  res.json({
    success: true,
    data: await revokeMember(Uuid.parse(req.params.id), reason, actor(req)),
  });
}

export async function reactivateHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await reactivateMember(Uuid.parse(req.params.id), actor(req)) });
}

export async function addNoteHandler(req: AuthedRequest, res: Response) {
  const { body } = NoteSchema.parse(req.body);
  res
    .status(201)
    .json({ success: true, data: await addNote(Uuid.parse(req.params.id), body, actor(req)) });
}

export async function getSettingsHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getSettings() });
}

export async function updateSettingsHandler(req: AuthedRequest, res: Response) {
  const patch = SettingsSchema.parse(req.body);
  const a = actor(req);
  res.json({ success: true, data: await updateSettings(patch, a.userId, a.ip) });
}

export async function auditLogHandler(req: AuthedRequest, res: Response) {
  const q = AuditQuery.parse(req.query);
  res.json({
    success: true,
    data: await listAuditLog({ targetType: q.target_type, limit: q.limit, offset: q.offset }),
  });
}

export async function sendNotificationHandler(req: AuthedRequest, res: Response) {
  const body = CustomNotificationSchema.parse(req.body);
  const data = await sendCustom({ ...body, link: body.link || null }, actor(req));
  res.status(201).json({ success: true, data });
  // Start sending now instead of waiting for the next scheduler run
  inBackground("deliveries", () => processDeliveries(200));
}

export async function notificationStatsHandler(_req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await deliveryStats() });
}
