/**
 * @file admin/specialists.routes.ts
 * @description
 *   `adminSpecialistsRouter` — wiring only.
 *
 *   Resulting endpoints:
 *     POST   /admin/specialists
 *     GET    /admin/specialists
 *     GET    /admin/specialists/:userId
 *     PATCH  /admin/specialists/:userId
 *     DELETE /admin/specialists/:userId
 */

import { Router }      from "express";
import { requireSignedIn } from "../../middleware/auth.middleware";
import {
  createOrUpdateSpecialistHandler,
  listSpecialistsAdminHandler,
  getSpecialistAdminHandler,
  patchSpecialistAdminHandler,
  deleteSpecialistAdminHandler,
} from "../../controllers/admin/specialists.controller";

export const adminSpecialistsRouter = Router();

adminSpecialistsRouter.post  ("/",          requireSignedIn, createOrUpdateSpecialistHandler);
adminSpecialistsRouter.get   ("/",          requireSignedIn, listSpecialistsAdminHandler);
adminSpecialistsRouter.get   ("/:userId",   requireSignedIn, getSpecialistAdminHandler);
adminSpecialistsRouter.patch ("/:userId",   requireSignedIn, patchSpecialistAdminHandler);
adminSpecialistsRouter.delete("/:userId",   requireSignedIn, deleteSpecialistAdminHandler);