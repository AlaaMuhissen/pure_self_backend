/**
 * @file patient.routes.ts
 * @description
 *   `patientRouter` — wiring only.
 *
 *   Resulting endpoints:
 *     GET   /profile
 *     PATCH /profile
 *     GET   /reports
 *     GET   /reports/:id
 */

import { Router }      from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import {
  getOwnProfileHandler,
  patchOwnProfileHandler,
  listOwnReportsHandler,
  getOwnReportHandler,
} from "../controllers/patient.controller";

export const patientRouter = Router();

patientRouter.get  ("/profile", requireSignedIn, getOwnProfileHandler);
patientRouter.patch("/profile", requireSignedIn, patchOwnProfileHandler);

patientRouter.get("/reports",     requireSignedIn, listOwnReportsHandler);
patientRouter.get("/reports/:id", requireSignedIn, getOwnReportHandler);