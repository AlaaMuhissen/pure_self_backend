/**
 * @file admin/specialists.controller.ts
 * @description
 *   Admin CRUD on specialist profiles. Creating a profile also gives the
 *   user the `specialist` role; deleting it moves them back to `user`.
 */

import type { Request, Response } from "express";
import { z } from "zod";
import { getClerkUserId, assertAdmin } from "../../libs/user";
import { withTransaction } from "../../db/transaction";
import { CreateSpecialistSchema, PatchSpecialistSchema } from "../../schemas/specialists.schema";
import {
  upsertSpecialist,
  listAllSpecialists,
  getSpecialistByIdAdmin,
  patchSpecialistAdmin,
  deleteSpecialistAdmin,
} from "../../services/admin/specialists.service";

const Uuid = z.string().uuid();

async function ensureAdmin(req: Request) {
  await assertAdmin(getClerkUserId(req));
}

/** POST /admin/specialists */
export async function createOrUpdateSpecialistHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const body = CreateSpecialistSchema.parse(req.body);
  const item = await withTransaction((c) => upsertSpecialist(c, body));
  return res.status(201).json({ ok: true, item });
}

/** GET /admin/specialists */
export async function listSpecialistsAdminHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  return res.json({ ok: true, items: await listAllSpecialists() });
}

/** GET /admin/specialists/:userId */
export async function getSpecialistAdminHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const item = await getSpecialistByIdAdmin(Uuid.parse(req.params.userId));
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** PATCH /admin/specialists/:userId */
export async function patchSpecialistAdminHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const userId = Uuid.parse(req.params.userId);
  const patch = PatchSpecialistSchema.parse(req.body);
  const item = await withTransaction((c) => patchSpecialistAdmin(c, userId, patch));
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** DELETE /admin/specialists/:userId */
export async function deleteSpecialistAdminHandler(req: Request, res: Response) {
  await ensureAdmin(req);
  const userId = Uuid.parse(req.params.userId);
  const deleted = await withTransaction((c) => deleteSpecialistAdmin(c, userId));
  if (!deleted) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true });
}
