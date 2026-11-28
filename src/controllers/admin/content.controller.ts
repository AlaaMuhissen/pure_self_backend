/**
 * @file admin/content.controller.ts
 * @description
 *   Admin content API. Handlers validate input, upload files, and delegate
 *   all SQL to services/admin/content.service.ts. Errors bubble to the
 *   global error handler (see middleware/error.middleware.ts).
 */

import type { Request, Response } from "express";
import { getAuth } from "@clerk/express";
import { z } from "zod";
import { pool } from "../../db/supabase";
import { assertAdmin } from "../../libs/user";
import { withTransaction } from "../../db/transaction";
import {
  CreateContentSchema,
  PatchContentSchema,
  PutContentSchema,
} from "../../schemas/content.schema";
import { uploadToSupabase, extractFiles, parseBody } from "../../libs/supabase-storage";
import {
  listContentItems,
  getContentRow,
  getDetailsRow,
  insertContent,
  patchContentBase,
  patchDetails,
  replaceContent,
  deleteContentById,
} from "../../services/admin/content.service";

async function ensureAdmin(req: Request) {
  const { userId } = getAuth(req);
  if (!userId) throw new Error("Unauthorized");
  await assertAdmin(userId);
}

async function uploadPdfIfAny(type: string, pdfFile?: Express.Multer.File) {
  if ((type === "book" || type === "article") && pdfFile) {
    return uploadToSupabase(pdfFile.buffer, pdfFile.mimetype, `${type}s`);
  }
  return null;
}

async function uploadImageIfAny(imageFile?: Express.Multer.File) {
  return imageFile ? uploadToSupabase(imageFile.buffer, imageFile.mimetype, "images") : null;
}

/** GET /admin/content */
export async function listContent(req: Request, res: Response) {
  await ensureAdmin(req);
  const items = await listContentItems();
  return res.json({ ok: true, items });
}

/** GET /admin/content/:id (base row + details) */
export async function getContent(req: Request, res: Response) {
  await ensureAdmin(req);
  const contentId = z.string().uuid().parse(req.params.id);

  const client = await pool.connect();
  try {
    const base = await getContentRow(client, contentId);
    if (!base) return res.status(404).json({ error: "Not found" });
    const details = await getDetailsRow(client, base.type, contentId);
    return res.json({ ok: true, item: { ...base, details } });
  } finally {
    client.release();
  }
}

/** POST /admin/content (multipart or JSON: item, details, image, pdf) */
export async function createContent(req: Request, res: Response) {
  await ensureAdmin(req);

  const b = CreateContentSchema.parse(parseBody(req));
  const { pdfFile, imageFile } = extractFiles(req);

  // A file upload wins over a pasted URL
  const imageUrl = (await uploadImageIfAny(imageFile)) ?? b.image_url ?? null;
  const pdfUrl = (await uploadPdfIfAny(b.type, pdfFile)) ?? b.pdf_url ?? null;

  const contentId = await withTransaction((client) => insertContent(client, b, imageUrl, pdfUrl));
  return res.status(201).json({ ok: true, contentId, image_url: imageUrl, pdf_url: pdfUrl });
}

/** PATCH /admin/content/:id (partial update; type cannot change) */
export async function patchContent(req: Request, res: Response) {
  await ensureAdmin(req);
  const contentId = z.string().uuid().parse(req.params.id);
  const patch = PatchContentSchema.parse(parseBody(req));
  const { imageFile, pdfFile } = extractFiles(req);

  const result = await withTransaction(async (client) => {
    const current = await getContentRow(client, contentId);
    if (!current) return null;

    const imageUrl = (await uploadImageIfAny(imageFile)) ?? patch.image_url;
    const pdfUrl = await uploadPdfIfAny(current.type, pdfFile);

    await patchContentBase(client, contentId, patch, imageUrl);
    await patchDetails(client, current.type, contentId, patch, pdfUrl);

    const updated = await getContentRow(client, contentId);
    const details = await getDetailsRow(client, current.type, contentId);
    return { ...updated, details };
  });

  if (!result) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item: result });
}

/** PUT /admin/content/:id (full replace; type cannot change) */
export async function putContent(req: Request, res: Response) {
  await ensureAdmin(req);
  const contentId = z.string().uuid().parse(req.params.id);
  const body = PutContentSchema.parse(parseBody(req));
  const { imageFile, pdfFile } = extractFiles(req);

  const result = await withTransaction(async (client) => {
    const current = await getContentRow(client, contentId);
    if (!current) return { status: 404 as const };
    if (body.type !== current.type) return { status: 400 as const };

    const imageUrl = (await uploadImageIfAny(imageFile)) ?? body.image_url ?? null;
    const pdfUrl = await uploadPdfIfAny(body.type, pdfFile);

    await replaceContent(client, contentId, body, imageUrl, pdfUrl);

    const updated = await getContentRow(client, contentId);
    const details = await getDetailsRow(client, body.type, contentId);
    return { status: 200 as const, item: { ...updated, details } };
  });

  if (result.status === 404) return res.status(404).json({ error: "Not found" });
  if (result.status === 400) {
    return res.status(400).json({ error: "Changing content type is not supported" });
  }
  return res.json({ ok: true, item: result.item });
}

/** DELETE /admin/content/:id */
export async function deleteContent(req: Request, res: Response) {
  await ensureAdmin(req);
  const contentId = z.string().uuid().parse(req.params.id);
  const deleted = await deleteContentById(contentId);
  if (!deleted) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true });
}
