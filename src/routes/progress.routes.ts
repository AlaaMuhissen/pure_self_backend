/**
 * @file progress.routes.ts
 *
 *   POST /progress                    upsert progress for one item + log a history event
 *   GET  /progress/continue?limit=    recently touched items ("continue where you left off")
 *   GET  /progress/:contentId         progress for one item
 *   GET  /progress/:contentId/history timeline for one item
 */

import { Router } from "express";
import { requireSignedIn } from "../middleware/auth.middleware";
import {
  upsertProgressHandler,
  getProgressHandler,
  getContinueHandler,
  getHistoryHandler,
} from "../controllers/progress.controller";

export const progressRouter = Router();

progressRouter.post("/", requireSignedIn, upsertProgressHandler);
progressRouter.get("/continue", requireSignedIn, getContinueHandler);
progressRouter.get("/:contentId", requireSignedIn, getProgressHandler);
progressRouter.get("/:contentId/history", requireSignedIn, getHistoryHandler);
