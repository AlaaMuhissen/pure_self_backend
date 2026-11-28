/**
 * @file specialistSchedule.routes.ts
 * @description
 *   `specialistScheduleRouter` — wiring only.
 *
 *   Resulting endpoints:
 *     GET    /schedule
 *     GET    /schedule/blocks
 *     POST   /schedule/blocks
 *     DELETE /schedule/blocks/:id
 */

import { Router }      from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import {
  getScheduleHandler,
  listScheduleBlocksHandler,
  createScheduleBlockHandler,
  deleteScheduleBlockHandler,
} from "../controllers/specialistSchedule.controller";

export const specialistScheduleRouter = Router();

specialistScheduleRouter.get   ("/schedule",            requireSignedIn, getScheduleHandler);
specialistScheduleRouter.get   ("/schedule/blocks",     requireSignedIn, listScheduleBlocksHandler);
specialistScheduleRouter.post  ("/schedule/blocks",     requireSignedIn, createScheduleBlockHandler);
specialistScheduleRouter.delete("/schedule/blocks/:id", requireSignedIn, deleteScheduleBlockHandler);