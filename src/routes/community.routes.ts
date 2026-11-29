/**
 * @file community.routes.ts
 * @description Public and member routes of the paid community.
 *
 *   GET    /community/landing
 *   GET    /community/me
 *   POST   /community/join
 *   GET    /community/feed?cursor=&limit=&type=
 *   GET    /community/posts/:id
 *   POST   /community/posts/:id/like        DELETE same
 *   GET    /community/posts/:id/comments?limit=&offset=
 *   POST   /community/posts/:id/comments    { body, parent_id? }
 *   PATCH  /community/comments/:id          { body }   (author, first 15 minutes)
 *   DELETE /community/comments/:id                     (author or admin)
 *   POST   /community/comments/:id/like     DELETE same
 *   POST   /community/comments/:id/report   { reason? }
 */
import { Router } from "express";
import { clerkAuth } from "../middleware/clerkAuth.middleware";
import {
  communityReadLimiter,
  communityStrictLimiter,
  communityWriteLimiter,
} from "../middleware/rateLimit.middleware";
import {
  createCommentHandler,
  deleteCommentHandler,
  editCommentHandler,
  feedHandler,
  likeCommentHandler,
  likePostHandler,
  listCommentsHandler,
  postHandler,
  reportCommentHandler,
} from "../controllers/communityContent.controller";
import { joinHandler, landingHandler, meHandler } from "../controllers/community.controller";

export const communityRouter = Router();

communityRouter.get("/landing", communityReadLimiter, landingHandler);
communityRouter.get("/me", communityReadLimiter, clerkAuth, meHandler);
communityRouter.post("/join", communityStrictLimiter, clerkAuth, joinHandler);

const read = [communityReadLimiter, clerkAuth];
const write = [communityWriteLimiter, clerkAuth];

communityRouter.get("/feed", ...read, feedHandler);
communityRouter.get("/posts/:id", ...read, postHandler);
communityRouter.post("/posts/:id/like", ...write, likePostHandler);
communityRouter.delete("/posts/:id/like", ...write, likePostHandler);
communityRouter.get("/posts/:id/comments", ...read, listCommentsHandler);
communityRouter.post("/posts/:id/comments", ...write, createCommentHandler);
communityRouter.patch("/comments/:id", ...write, editCommentHandler);
communityRouter.delete("/comments/:id", ...write, deleteCommentHandler);
communityRouter.post("/comments/:id/like", ...write, likeCommentHandler);
communityRouter.delete("/comments/:id/like", ...write, likeCommentHandler);
communityRouter.post("/comments/:id/report", ...write, reportCommentHandler);
