/**
 * @file specialistSelf.routes.ts
 * @description Used by the specialist "Sessions" page.
 *
 *   GET   /sessions/bookings       own bookings with patient name/image
 *   PATCH /sessions/bookings/:id   status change (same handler as /bookings/:id/status)
 */

import { Router } from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import { getSelfBookingsHandler } from "../controllers/specialistSelf.controller";
import { updateBookingStatusHandler } from "../controllers/booking.controller";

export const specialistSelfRouter = Router();

specialistSelfRouter.get("/bookings", requireSignedIn, getSelfBookingsHandler);
specialistSelfRouter.patch("/bookings/:id", requireSignedIn, updateBookingStatusHandler);
