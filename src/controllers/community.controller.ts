/**
 * @file community.controller.ts
 * @description Public and member endpoints of the community.
 *
 *   GET  /community/landing   anyone: price, texts, terms
 *   GET  /community/me        signed in: membership status and access
 *   POST /community/join      signed in: join (or renewal) request + WhatsApp link
 */
import type { Response } from "express";
import type { AuthedRequest } from "../middleware/clerkAuth.middleware";
import { JoinSchema } from "../schemas/community.schema";
import { getSettings, whatsappDigits } from "../services/community/settings.service";
import { getMyMembership, requestToJoin } from "../services/community/members.service";

function authUserId(req: AuthedRequest): string {
  const id = req.auth?.userId;
  if (!id) throw new Error("Unauthorized");
  return id;
}

export async function landingHandler(_req: AuthedRequest, res: Response) {
  const s = await getSettings();
  res.json({
    success: true,
    data: {
      price: s.price,
      currency: s.currency,
      period_days: s.period_days,
      landing_content: s.landing_content,
      terms_text: s.terms_text,
      whatsapp_available: whatsappDigits(s) !== null,
    },
  });
}

export async function meHandler(req: AuthedRequest, res: Response) {
  res.json({ success: true, data: await getMyMembership(authUserId(req)) });
}

export async function joinHandler(req: AuthedRequest, res: Response) {
  JoinSchema.parse(req.body);
  const data = await requestToJoin(authUserId(req), req.ip ?? null);
  res.json({ success: true, data });
}
