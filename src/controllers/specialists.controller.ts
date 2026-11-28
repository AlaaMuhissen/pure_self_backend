/**
 * @file specialists.controller.ts
 * @description
 *   Public specialist listing/profile, plus the specialist's own patients,
 *   patient notes and session reports. Errors bubble to the global handler.
 */

import type { Request, Response } from "express";
import { z } from "zod";
import { pool } from "../db/supabase";
import { withTransaction } from "../db/transaction";
import { getClerkUserId, getDbUserId, assertSpecialist } from "../libs/user";
import {
  CreateReportSchema,
  PatchReportSchema,
  PatchPatientBySpecialistSchema,
} from "../schemas/specialists.schema";
import {
  listAvailableSpecialists,
  getSpecialistProfile,
  listOwnPatients,
  patientLinkExists,
  getOwnPatientDetail,
  upsertPatientProfile,
  listReportsForOwnPatient,
  getOwnReport,
  bookingBelongsToPair,
  createReportForOwnPatient,
  updateOwnReport,
  deleteOwnReport,
} from "../services/specialists.service";
import { getSpecialistDayAvailability } from "../services/booking.service";

const Uuid = z.string().uuid();

async function specialistIdFromReq(req: Request): Promise<string> {
  const specialistId = await getDbUserId(getClerkUserId(req));
  await assertSpecialist(specialistId);
  return specialistId;
}

async function assertLinkedPatient(specialistId: string, patientId: string) {
  if (!(await patientLinkExists(pool, specialistId, patientId))) throw new Error("Forbidden");
}

// ── Public ───────────────────────────────────────────────────────────────────

/** GET /specialist */
export async function listSpecialistsHandler(_req: Request, res: Response) {
  return res.json({ ok: true, items: await listAvailableSpecialists() });
}

/** GET /specialist/:userId */
export async function getSpecialistProfileHandler(req: Request, res: Response) {
  const item = await getSpecialistProfile(Uuid.parse(req.params.userId));
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** GET /specialist/:userId/bookings?date=YYYY-MM-DD (busy times only) */
export async function getSpecialistDayBookingsHandler(req: Request, res: Response) {
  const userId = Uuid.parse(req.params.userId);
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).parse(req.query.date);
  return res.json({ ok: true, items: await getSpecialistDayAvailability(userId, date) });
}

// ── Patients ─────────────────────────────────────────────────────────────────

/** GET /specialist/patients */
export async function listMyPatientsHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  return res.json({ ok: true, items: await listOwnPatients(specialistId) });
}

/** GET /specialist/patients/:patientId */
export async function getMyPatientHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const patientId = Uuid.parse(req.params.patientId);
  await assertLinkedPatient(specialistId, patientId);

  const item = await getOwnPatientDetail(patientId);
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** PATCH /specialist/patients/:patientId/profile */
export async function patchMyPatientProfileHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const patientId = Uuid.parse(req.params.patientId);
  const patch = PatchPatientBySpecialistSchema.parse(req.body);
  await assertLinkedPatient(specialistId, patientId);

  const item = await withTransaction((c) => upsertPatientProfile(c, patientId, specialistId, patch));
  return res.json({ ok: true, item });
}

// ── Reports ──────────────────────────────────────────────────────────────────

/** GET /specialist/patients/:patientId/reports */
export async function listMyPatientReportsHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const patientId = Uuid.parse(req.params.patientId);
  await assertLinkedPatient(specialistId, patientId);
  return res.json({ ok: true, items: await listReportsForOwnPatient(specialistId, patientId) });
}

/** POST /specialist/patients/:patientId/reports */
export async function createMyPatientReportHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const patientId = Uuid.parse(req.params.patientId);
  const body = CreateReportSchema.parse(req.body);
  await assertLinkedPatient(specialistId, patientId);

  if (body.booking_id && !(await bookingBelongsToPair(pool, body.booking_id, specialistId, patientId))) {
    return res.status(400).json({ error: "Invalid booking_id for this patient" });
  }

  const item = await createReportForOwnPatient(pool, patientId, specialistId, body);
  return res.status(201).json({ ok: true, item });
}

/** GET /specialist/reports/:id */
export async function getMyReportHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const item = await getOwnReport(Uuid.parse(req.params.id), specialistId);
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** PATCH /specialist/reports/:id */
export async function patchMyReportHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const reportId = Uuid.parse(req.params.id);
  const patch = PatchReportSchema.parse(req.body);

  const item = await updateOwnReport(pool, reportId, specialistId, patch);
  if (!item) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true, item });
}

/** DELETE /specialist/reports/:id */
export async function deleteMyReportHandler(req: Request, res: Response) {
  const specialistId = await specialistIdFromReq(req);
  const deleted = await deleteOwnReport(Uuid.parse(req.params.id), specialistId);
  if (!deleted) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true });
}
