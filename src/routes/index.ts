/**
 * @file routes/index.ts
 * @description Main router. Mounts every domain router at its base path.
 *   See README.md for the full endpoint list.
 */

import { Router } from "express";

import contentRoutes from "./content.routes";
import { whyChooseUs } from "./whychooseus.routes";
import { landingPageContent } from "./landingcontent.routes";

import { meRouter } from "./me.routes";
import { specialistProfileRouter } from "./specialistProfile.routes";

import { bookingsRouter } from "./booking.routes";
import { specialistsRouter } from "./specialists.routes";
import { patientRouter } from "./patient.routes";
import { progressRouter } from "./progress.routes";

import { specialistSelfRouter } from "./specialistSelf.routes";
import { specialistScheduleRouter } from "./specialistSchedule.routes";

import { adminContentRouter } from "./admin/admin.content.routes";
import adminUsersRouter from "./admin/admin.users.routes";
import { adminBookingsRouter } from "./admin/admin.bookings.routes";
import { adminSpecialistsRouter } from "./admin/specialists.routes";
import { adminReviewsRouter } from "./admin/admin.reviews.routes";

import { internalRouter } from "./internal.routes";
import { communityRouter } from "./community.routes";
import { adminCommunityRouter, staffCommunityRouter } from "./admin/admin.community.routes";

const router = Router();

router.get("/health", (_req, res) => {
  res.json({ success: true, message: "OK", timestamp: new Date().toISOString() });
});

// Public (some sub-routes require auth)
router.use("/content", contentRoutes);
router.use("/specialist", specialistsRouter);
router.use("/why-choose-us", whyChooseUs);
router.use("/landing", landingPageContent);

// Authenticated
router.use("/me/specialist-profile", specialistProfileRouter);
router.use("/me", meRouter);
router.use("/bookings", bookingsRouter);
router.use("/patient", patientRouter);
router.use("/progress", progressRouter);
router.use("/community", communityRouter);

// Specialist
router.use("/sessions", specialistSelfRouter);
router.use("/specialistSchedules", specialistScheduleRouter);

// Admin
router.use("/admin/users", adminUsersRouter);
router.use("/admin/bookings", adminBookingsRouter);
router.use("/admin/specialists", adminSpecialistsRouter);
router.use("/admin/reviews", adminReviewsRouter);
// Staff routes first: admins and specialists; the rest of /admin/community is admin only
router.use("/admin/community", staffCommunityRouter);
router.use("/admin/community", adminCommunityRouter);
router.use("/admin", adminContentRouter);

// Infrastructure (scheduler); protected by CRON_SECRET, not by Clerk
router.use("/internal", internalRouter);

export default router;
