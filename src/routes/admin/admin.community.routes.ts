/**
 * @file admin.community.routes.ts
 * @description Admin routes of the paid community. Every route requires an
 *   admin (checked against public.users.role on each request).
 *
 *   GET    /admin/community/overview
 *   GET    /admin/community/members?status=&q=&limit=&offset=
 *   POST   /admin/community/members                 { email }
 *   GET    /admin/community/members/:id
 *   POST   /admin/community/members/:id/payments    record payment + period
 *   POST   /admin/community/members/:id/periods/:periodId/void
 *   POST   /admin/community/members/:id/suspend     { mode, reason }
 *   POST   /admin/community/members/:id/revoke      { reason }
 *   POST   /admin/community/members/:id/reactivate
 *   POST   /admin/community/members/:id/notes       { body }
 *   GET    /admin/community/settings
 *   PUT    /admin/community/settings
 *   GET    /admin/community/audit-log?target_type=&limit=&offset=
 */
import { Router } from "express";
import type { NextFunction, Response } from "express";
import { clerkAuth, type AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { communityAdminLimiter } from "../../middleware/rateLimit.middleware";
import {
  addMemberHandler,
  addNoteHandler,
  auditLogHandler,
  getSettingsHandler,
  listMembersHandler,
  memberDetailHandler,
  overviewHandler,
  reactivateHandler,
  recordPaymentHandler,
  revokeHandler,
  suspendHandler,
  updateSettingsHandler,
  voidPeriodHandler,
} from "../../controllers/admin/community.controller";

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.auth?.role !== "admin") {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }
  next();
}

export const adminCommunityRouter = Router();

adminCommunityRouter.use(communityAdminLimiter, clerkAuth, requireAdmin);

adminCommunityRouter.get("/overview", overviewHandler);

adminCommunityRouter.get("/members", listMembersHandler);
adminCommunityRouter.post("/members", addMemberHandler);
adminCommunityRouter.get("/members/:id", memberDetailHandler);
adminCommunityRouter.post("/members/:id/payments", recordPaymentHandler);
adminCommunityRouter.post("/members/:id/periods/:periodId/void", voidPeriodHandler);
adminCommunityRouter.post("/members/:id/suspend", suspendHandler);
adminCommunityRouter.post("/members/:id/revoke", revokeHandler);
adminCommunityRouter.post("/members/:id/reactivate", reactivateHandler);
adminCommunityRouter.post("/members/:id/notes", addNoteHandler);

adminCommunityRouter.get("/settings", getSettingsHandler);
adminCommunityRouter.put("/settings", updateSettingsHandler);

adminCommunityRouter.get("/audit-log", auditLogHandler);
