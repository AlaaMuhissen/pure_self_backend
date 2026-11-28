/**
 * @file community.routes.ts
 * @description Public and member routes of the paid community.
 *
 *   GET  /community/landing
 *   GET  /community/me
 *   POST /community/join
 */
import { Router } from "express";
import { clerkAuth } from "../middleware/clerkAuth.middleware";
import { communityReadLimiter, communityStrictLimiter } from "../middleware/rateLimit.middleware";
import { joinHandler, landingHandler, meHandler } from "../controllers/community.controller";

export const communityRouter = Router();

communityRouter.get("/landing", communityReadLimiter, landingHandler);
communityRouter.get("/me", communityReadLimiter, clerkAuth, meHandler);
communityRouter.post("/join", communityStrictLimiter, clerkAuth, joinHandler);
