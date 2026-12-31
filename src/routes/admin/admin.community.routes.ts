/**
 * @file admin.community.routes.ts
 * @description Admin routes of the paid community. Every route requires an
 *   admin (checked against public.users.role on each request).
 *
 *   GET    /admin/community/overview
 *   GET    /admin/community/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD
 *   GET    /admin/community/members?status=&q=&limit=&offset=
 *   GET    /admin/community/users?q=&limit=          accounts to pick when adding a member
 *   POST   /admin/community/members                 { user_id } or { identifier: email or username }
 *   GET    /admin/community/members/:id
 *   POST   /admin/community/members/:id/payments    record payment + period (+ welcome, receipt)
 *   POST   /admin/community/members/:id/periods     open access without a payment (+ welcome)
 *   PATCH  /admin/community/members/:id/periods/:periodId     change the dates
 *   PATCH  /admin/community/members/:id/payments/:paymentId   edit a payment
 *   POST   /admin/community/members/:id/payments/:paymentId/void   delete a payment (+ its period)
 *   POST   /admin/community/members/:id/reject      reject a pending request
 *   POST   /admin/community/members/:id/unreject    undo the rejection
 *   POST   /admin/community/members/:id/payments/:paymentId/receipt   send the receipt again
 *   GET    /admin/community/members/:id/payments/:paymentId/receipt   the receipt (for the PDF)
 *   GET    /admin/community/members/:id/welcome     the welcome message (for the PDF)
 *   POST   /admin/community/members/:id/welcome     email the welcome again
 *   POST   /admin/community/members/:id/periods/:periodId/void
 *   POST   /admin/community/members/:id/suspend     { mode, reason }
 *   POST   /admin/community/members/:id/revoke      { reason }
 *   POST   /admin/community/members/:id/reactivate
 *   POST   /admin/community/members/:id/notes       { body }
 *   GET    /admin/community/settings
 *   PUT    /admin/community/settings
 *   GET    /admin/community/audit-log?target_type=&limit=&offset=
 *
 *   Admin and specialist (staffCommunityRouter): posts, uploads, videos,
 *   listing categories. Everything else below is admin only.
 *
 *   GET    /admin/community/posts?status=&type=&q=&limit=&offset=
 *   POST   /admin/community/posts
 *   GET    /admin/community/posts/:id
 *   PUT    /admin/community/posts/:id
 *   DELETE /admin/community/posts/:id
 *   POST   /admin/community/uploads                 multipart, field "file"
 *   GET    /admin/community/comments?filter=reported|hidden|recent
 *   POST   /admin/community/comments/:id/moderate   { action, reason? }
 *   GET    /admin/community/bans
 *   POST   /admin/community/bans                    { user_id, reason, until? }
 *   DELETE /admin/community/bans/:id
 *   GET    /admin/community/members/:id/extras      ban status + grantable posts
 *   POST   /admin/community/members/:id/grants/:postId   DELETE same
 *
 *   GET    /admin/community/videos/config           is Bunny configured?
 *   GET    /admin/community/videos?q=&category_id=
 *   POST   /admin/community/videos                  -> post + Bunny video + upload credentials
 *   GET    /admin/community/videos/:id
 *   PUT    /admin/community/videos/:id
 *   DELETE /admin/community/videos/:id
 *   POST   /admin/community/videos/:id/upload       new upload credentials (retry)
 *   POST   /admin/community/videos/:id/sync         re-read status from Bunny
 *   GET    /admin/community/video-categories        POST same, PUT/DELETE /:id
 *   GET    /admin/community/events?when=upcoming|past|all   (admin and specialist)
 *   POST   /admin/community/events                  { title, description, starts_at, ends_at, meeting_url, host_name?, notify }
 *   PUT    /admin/community/events/:id              same body
 *   POST   /admin/community/events/:id/cancel
 *   DELETE /admin/community/events/:id              only if members were not told, or it is over
 *   GET    /admin/community/sharing                 accounts that look shared
 *   GET    /admin/community/members/:id/playback    last plays of one member
 *   POST   /admin/community/notifications           { audience, title, body, link? }
 *   GET    /admin/community/notifications/stats     deliveries in the last 7 days
 */
import { Router } from "express";
import type { NextFunction, Response } from "express";
import { clerkAuth, type AuthedRequest } from "../../middleware/clerkAuth.middleware";
import { communityAdminLimiter } from "../../middleware/rateLimit.middleware";
import {
  adminListEventsHandler,
  cancelEventHandler,
  createEventHandler,
  deleteEventHandler,
  updateEventHandler,
} from "../../controllers/communityEvents.controller";
import {
  addMemberHandler,
  addNoteHandler,
  auditLogHandler,
  getSettingsHandler,
  listMembersHandler,
  memberDetailHandler,
  overviewHandler,
  analyticsHandler,
  reactivateHandler,
  recordPaymentHandler,
  grantAccessHandler,
  rejectHandler,
  unrejectHandler,
  updatePaymentHandler,
  voidPaymentHandler,
  updatePeriodHandler,
  resendReceiptHandler,
  receiptDocumentHandler,
  welcomeDocumentHandler,
  resendWelcomeHandler,
  searchUsersHandler,
  revokeHandler,
  suspendHandler,
  updateSettingsHandler,
  voidPeriodHandler,
  sendNotificationHandler,
  notificationStatsHandler,
} from "../../controllers/admin/community.controller";
import {
  banHandler,
  createPostHandler,
  deletePostHandler,
  getPostHandler,
  grantHandler,
  liftBanHandler,
  listBansHandler,
  listPostsHandler,
  memberExtrasHandler,
  moderateHandler,
  moderationListHandler,
  updatePostHandler,
  uploadHandler,
} from "../../controllers/admin/communityContent.controller";
import { communityUpload } from "../../services/community/storage.service";
import {
  createCategoryHandler,
  createVideoHandler,
  deleteCategoryHandler,
  deleteVideoHandler,
  getVideoHandler,
  listCategoriesHandler,
  listVideosHandler,
  memberPlaybackHandler,
  retryUploadHandler,
  sharingHandler,
  syncVideoHandler,
  updateCategoryHandler,
  updateVideoHandler,
  videoStatusHandler,
} from "../../controllers/admin/communityVideo.controller";

function requireAdmin(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.auth?.role !== "admin") {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }
  next();
}

function requireStaff(req: AuthedRequest, res: Response, next: NextFunction) {
  if (req.auth?.role !== "admin" && req.auth?.role !== "specialist") {
    res.status(403).json({ success: false, error: "Forbidden" });
    return;
  }
  next();
}

/**
 * Content routes shared by admins and specialists. Mounted before the
 * admin-only router on the same prefix; middleware is attached per route so
 * requests for other paths pass through untouched. Specialists may edit and
 * delete only their own posts and videos (checked in the handlers).
 */
export const staffCommunityRouter = Router();
const staff = [communityAdminLimiter, clerkAuth, requireStaff];

staffCommunityRouter.get("/posts", ...staff, listPostsHandler);
staffCommunityRouter.post("/posts", ...staff, createPostHandler);
staffCommunityRouter.get("/posts/:id", ...staff, getPostHandler);
staffCommunityRouter.put("/posts/:id", ...staff, updatePostHandler);
staffCommunityRouter.delete("/posts/:id", ...staff, deletePostHandler);
staffCommunityRouter.post("/uploads", ...staff, communityUpload, uploadHandler);
staffCommunityRouter.get("/videos/config", ...staff, videoStatusHandler);
staffCommunityRouter.get("/videos", ...staff, listVideosHandler);
staffCommunityRouter.post("/videos", ...staff, createVideoHandler);
staffCommunityRouter.get("/videos/:id", ...staff, getVideoHandler);
staffCommunityRouter.put("/videos/:id", ...staff, updateVideoHandler);
staffCommunityRouter.delete("/videos/:id", ...staff, deleteVideoHandler);
staffCommunityRouter.post("/videos/:id/upload", ...staff, retryUploadHandler);
staffCommunityRouter.post("/videos/:id/sync", ...staff, syncVideoHandler);
staffCommunityRouter.get("/video-categories", ...staff, listCategoriesHandler);
staffCommunityRouter.get("/events", ...staff, adminListEventsHandler);
staffCommunityRouter.post("/events", ...staff, createEventHandler);
staffCommunityRouter.put("/events/:id", ...staff, updateEventHandler);
staffCommunityRouter.post("/events/:id/cancel", ...staff, cancelEventHandler);
staffCommunityRouter.delete("/events/:id", ...staff, deleteEventHandler);

export const adminCommunityRouter = Router();

adminCommunityRouter.use(communityAdminLimiter, clerkAuth, requireAdmin);

adminCommunityRouter.get("/overview", overviewHandler);
adminCommunityRouter.get("/analytics", analyticsHandler);

adminCommunityRouter.get("/members", listMembersHandler);
adminCommunityRouter.post("/members", addMemberHandler);
adminCommunityRouter.get("/members/:id", memberDetailHandler);
adminCommunityRouter.post("/members/:id/payments", recordPaymentHandler);
adminCommunityRouter.post("/members/:id/periods", grantAccessHandler);
adminCommunityRouter.patch("/members/:id/periods/:periodId", updatePeriodHandler);
adminCommunityRouter.patch("/members/:id/payments/:paymentId", updatePaymentHandler);
adminCommunityRouter.post("/members/:id/payments/:paymentId/void", voidPaymentHandler);
adminCommunityRouter.post("/members/:id/reject", rejectHandler);
adminCommunityRouter.post("/members/:id/unreject", unrejectHandler);
adminCommunityRouter.post("/members/:id/payments/:paymentId/receipt", resendReceiptHandler);
adminCommunityRouter.get("/members/:id/payments/:paymentId/receipt", receiptDocumentHandler);
adminCommunityRouter.get("/members/:id/welcome", welcomeDocumentHandler);
adminCommunityRouter.post("/members/:id/welcome", resendWelcomeHandler);
adminCommunityRouter.get("/users", searchUsersHandler);
adminCommunityRouter.post("/members/:id/periods/:periodId/void", voidPeriodHandler);
adminCommunityRouter.post("/members/:id/suspend", suspendHandler);
adminCommunityRouter.post("/members/:id/revoke", revokeHandler);
adminCommunityRouter.post("/members/:id/reactivate", reactivateHandler);
adminCommunityRouter.post("/members/:id/notes", addNoteHandler);

adminCommunityRouter.get("/settings", getSettingsHandler);
adminCommunityRouter.put("/settings", updateSettingsHandler);

adminCommunityRouter.get("/audit-log", auditLogHandler);

adminCommunityRouter.get("/comments", moderationListHandler);
adminCommunityRouter.post("/comments/:id/moderate", moderateHandler);
adminCommunityRouter.get("/bans", listBansHandler);
adminCommunityRouter.post("/bans", banHandler);
adminCommunityRouter.delete("/bans/:id", liftBanHandler);

adminCommunityRouter.get("/members/:id/extras", memberExtrasHandler);
adminCommunityRouter.post("/members/:id/grants/:postId", grantHandler);
adminCommunityRouter.delete("/members/:id/grants/:postId", grantHandler);

adminCommunityRouter.post("/video-categories", createCategoryHandler);
adminCommunityRouter.put("/video-categories/:id", updateCategoryHandler);
adminCommunityRouter.delete("/video-categories/:id", deleteCategoryHandler);
adminCommunityRouter.get("/sharing", sharingHandler);
adminCommunityRouter.get("/members/:id/playback", memberPlaybackHandler);

adminCommunityRouter.post("/notifications", sendNotificationHandler);
adminCommunityRouter.get("/notifications/stats", notificationStatsHandler);
