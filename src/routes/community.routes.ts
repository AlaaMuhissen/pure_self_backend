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
 *   POST   /community/comments/:id/pin      DELETE same   (admin or specialist)
 *   GET    /community/notifications?limit=&before=
 *   GET    /community/notifications/unread
 *   POST   /community/notifications/read    { all: true } or { ids: [...] }
 *   GET    /community/notification-prefs    PUT same
 *   GET    /community/push/key              VAPID public key (null when push is off)
 *   POST   /community/push-subscriptions    { endpoint, keys: { p256dh, auth } }
 *   DELETE /community/push-subscriptions    { endpoint }
 *   GET    /community/videos?category_id=&q=&limit=&offset=
 *   GET    /community/videos/continue
 *   GET    /community/videos/:id
 *   POST   /community/videos/:id/play       -> session, signed player URL, watermark, resume point
 *   PUT    /community/videos/:id/progress   { session_id, position_seconds, duration_seconds?, ended }
 *   POST   /community/videos/:id/stop       { session_id }
 *   GET    /community/events?from=&to=      calendar (active members and staff)
 *   GET    /community/events/upcoming       next 3 events
 *   GET    /community/events/:id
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
  pinCommentHandler,
  postHandler,
  reportCommentHandler,
} from "../controllers/communityContent.controller";
import {
  getPrefsHandler,
  listHandler as listNotificationsHandler,
  pushKeyHandler,
  readHandler,
  savePrefsHandler,
  subscribeHandler,
  unreadHandler,
  unsubscribeHandler,
} from "../controllers/communityNotifications.controller";
import {
  continueHandler,
  libraryHandler,
  playHandler,
  progressHandler,
  stopHandler,
  videoHandler,
} from "../controllers/communityVideo.controller";
import { joinHandler, landingHandler, meHandler } from "../controllers/community.controller";
import {
  getEventHandler,
  listEventsHandler,
  upcomingEventsHandler,
} from "../controllers/communityEvents.controller";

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
communityRouter.post("/comments/:id/pin", ...write, pinCommentHandler);
communityRouter.delete("/comments/:id/pin", ...write, pinCommentHandler);

communityRouter.get("/videos", ...read, libraryHandler);
communityRouter.get("/videos/continue", ...read, continueHandler);
communityRouter.get("/videos/:id", ...read, videoHandler);
communityRouter.post("/videos/:id/play", ...write, playHandler);
// Progress is sent every few seconds while watching: counted as a read
communityRouter.put("/videos/:id/progress", ...read, progressHandler);
communityRouter.post("/videos/:id/stop", ...read, stopHandler);

communityRouter.get("/notifications", ...read, listNotificationsHandler);
communityRouter.get("/notifications/unread", ...read, unreadHandler);
communityRouter.post("/notifications/read", ...read, readHandler);
communityRouter.get("/notification-prefs", ...read, getPrefsHandler);
communityRouter.put("/notification-prefs", ...write, savePrefsHandler);
communityRouter.get("/push/key", communityReadLimiter, pushKeyHandler);
communityRouter.post("/push-subscriptions", ...write, subscribeHandler);
communityRouter.delete("/push-subscriptions", ...write, unsubscribeHandler);

communityRouter.get("/events", ...read, listEventsHandler);
communityRouter.get("/events/upcoming", ...read, upcomingEventsHandler);
communityRouter.get("/events/:id", ...read, getEventHandler);
