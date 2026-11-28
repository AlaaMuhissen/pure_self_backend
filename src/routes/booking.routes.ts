/**
 * @file booking.routes.ts
 *
 *   POST   /bookings                      create (patient)
 *   GET    /bookings/my                   own bookings (patient)
 *   GET    /bookings/specialist/list      own bookings (specialist)
 *   GET    /bookings/specialist/:id/day   busy times for one day (public, times only)
 *   GET    /bookings/:id                  owner / specialist / admin
 *   PATCH  /bookings/:id/cancel           patient cancels
 *   PATCH  /bookings/:id/status           specialist changes status
 *
 *   Static segments are declared before /:id.
 */

import { Router } from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import {
  createBookingHandler,
  getMyBookingsHandler,
  getBookingHandler,
  cancelBookingHandler,
  getSpecialistBookingsHandler,
  getSpecialistDayHandler,
  updateBookingStatusHandler,
} from "../controllers/booking.controller";

export const bookingsRouter = Router();

bookingsRouter.post("/", requireSignedIn, createBookingHandler);
bookingsRouter.get("/my", requireSignedIn, getMyBookingsHandler);

bookingsRouter.get("/specialist/list", requireSignedIn, getSpecialistBookingsHandler);
bookingsRouter.get("/specialist/:id/day", getSpecialistDayHandler);

bookingsRouter.get("/:id", requireSignedIn, getBookingHandler);
bookingsRouter.patch("/:id/cancel", requireSignedIn, cancelBookingHandler);
bookingsRouter.patch("/:id/status", requireSignedIn, updateBookingStatusHandler);
