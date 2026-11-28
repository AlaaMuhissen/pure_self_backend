/**
 * @file specialists.routes.ts
 *
 *   Public:
 *     GET    /specialist
 *     GET    /specialist/:userId
 *   Signed in:
 *     GET    /specialist/:userId/bookings?date=   busy times for one day
 *   Specialist only:
 *     GET    /specialist/patients
 *     GET    /specialist/patients/:patientId
 *     PATCH  /specialist/patients/:patientId/profile
 *     GET    /specialist/patients/:patientId/reports
 *     POST   /specialist/patients/:patientId/reports
 *     GET    /specialist/reports/:id
 *     PATCH  /specialist/reports/:id
 *     DELETE /specialist/reports/:id
 *     GET    /specialist/bookings          (same as /sessions/bookings)
 *     PATCH  /specialist/bookings/:id      (same handler as /bookings/:id/status)
 *
 *   The catch-all /:userId routes must stay last.
 */

import { Router } from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import {
  listSpecialistsHandler,
  getSpecialistProfileHandler,
  getSpecialistDayBookingsHandler,
  listMyPatientsHandler,
  getMyPatientHandler,
  patchMyPatientProfileHandler,
  listMyPatientReportsHandler,
  createMyPatientReportHandler,
  getMyReportHandler,
  patchMyReportHandler,
  deleteMyReportHandler,
} from "../controllers/specialists.controller";
import { getSelfBookingsHandler } from "../controllers/specialistSelf.controller";
import { updateBookingStatusHandler } from "../controllers/booking.controller";

export const specialistsRouter = Router();

specialistsRouter.get("/patients", requireSignedIn, listMyPatientsHandler);
specialistsRouter.get("/patients/:patientId", requireSignedIn, getMyPatientHandler);
specialistsRouter.patch("/patients/:patientId/profile", requireSignedIn, patchMyPatientProfileHandler);
specialistsRouter.get("/patients/:patientId/reports", requireSignedIn, listMyPatientReportsHandler);
specialistsRouter.post("/patients/:patientId/reports", requireSignedIn, createMyPatientReportHandler);

specialistsRouter.get("/reports/:id", requireSignedIn, getMyReportHandler);
specialistsRouter.patch("/reports/:id", requireSignedIn, patchMyReportHandler);
specialistsRouter.delete("/reports/:id", requireSignedIn, deleteMyReportHandler);

specialistsRouter.get("/bookings", requireSignedIn, getSelfBookingsHandler);
specialistsRouter.patch("/bookings/:id", requireSignedIn, updateBookingStatusHandler);

specialistsRouter.get("/", listSpecialistsHandler);

specialistsRouter.get("/:userId/bookings", requireSignedIn, getSpecialistDayBookingsHandler);
specialistsRouter.get("/:userId", getSpecialistProfileHandler);
