/**
 * @file content.routes.ts
 * @description
 *   Public content browsing + reviews. Read-only for content: all content
 *   writes go through the admin router (/admin/content), which checks the
 *   admin role.
 *
 *   Route order: static paths (/ratings) and /:id/reviews* must be declared
 *   before the plain /:id handler.
 */

import { Router } from "express";
import { clerkAuth } from "../middleware/clerkAuth.middleware";
import { optionalClerkAuth } from "../middleware/auth.middleware";
import {
  listContentHandler,
  listRatingsHandler,
  getContentHandler,
} from "../controllers/content.controller";
import {
  getReviewsHandler,
  createReviewHandler,
  updateOwnReviewHandler,
  deleteOwnReviewHandler,
  deleteReviewAsAdminHandler,
} from "../controllers/reviews.controller";

const router = Router();

router.get("/", listContentHandler);
router.get("/ratings", listRatingsHandler);

router.get("/:id/reviews", getReviewsHandler);
router.post("/:id/reviews", clerkAuth, createReviewHandler);
router.put("/:id/reviews/mine", clerkAuth, updateOwnReviewHandler);
router.delete("/:id/reviews/mine", clerkAuth, deleteOwnReviewHandler);
router.delete("/:id/reviews/:reviewId", clerkAuth, deleteReviewAsAdminHandler);

router.get("/:id", optionalClerkAuth, getContentHandler);

export default router;
