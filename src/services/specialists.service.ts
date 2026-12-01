/**
 * @file specialists.service.ts
 * @description
 *   Data access for the public specialist listing and the specialist's
 *   self-service area (patients, patient notes, session reports).
 *   Admin CRUD lives in services/admin/specialists.service.ts.
 */

import type { PoolClient } from "pg";
import { pool } from "../db/supabase";
import type { z } from "zod";
import type {
  CreateReportSchema,
  PatchReportSchema,
  PatchPatientBySpecialistSchema,
} from "../schemas/specialists.schema";

type CreateReportInput = z.infer<typeof CreateReportSchema>;
type PatchReportInput = z.infer<typeof PatchReportSchema>;
type PatchPatientInput = z.infer<typeof PatchPatientBySpecialistSchema>;
type Db = PoolClient | typeof pool;

// ─────────────────────────────────────────────────────────────────────────────
// Public listing (no email addresses)
// ─────────────────────────────────────────────────────────────────────────────

const PUBLIC_SPECIALIST_COLUMNS = `
  s.user_id, s.available, s.bio, s.tags, s.hourly_price,
  u.name, u.profile_image, u.palette_id`;

export async function listAvailableSpecialists() {
  const { rows } = await pool.query(
    `select ${PUBLIC_SPECIALIST_COLUMNS}
     from public.specialists s
     join public.users u on u.id = s.user_id
     where s.available = true
     order by u.created_at desc;`,
  );
  return rows;
}

export async function getSpecialistProfile(userId: string) {
  const { rows } = await pool.query(
    `select ${PUBLIC_SPECIALIST_COLUMNS}
     from public.specialists s
     join public.users u on u.id = s.user_id
     where s.user_id = $1
     limit 1;`,
    [userId],
  );
  return rows[0] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Patients
// A patient belongs to a specialist when there is a `specialist_patients`
// row OR at least one booking between them.
// ─────────────────────────────────────────────────────────────────────────────

const LINKED_PATIENT_IDS = `
  select patient_id from public.specialist_patients where specialist_id = $1
  union
  select user_id from public.bookings where specialist_id = $1`;

export async function listOwnPatients(specialistId: string) {
  const { rows } = await pool.query(
    `select
       u.id as patient_id, u.name, u.email, u.profile_image,
       (select count(*)::int from public.session_reports r
         where r.specialist_id = $1 and r.patient_id = u.id) as reports_count
     from (${LINKED_PATIENT_IDS}) p
     join public.users u on u.id = p.patient_id
     order by u.name nulls last;`,
    [specialistId],
  );
  return rows;
}

export async function patientLinkExists(db: Db, specialistId: string, patientId: string) {
  const { rows } = await db.query(
    `select 1 from (${LINKED_PATIENT_IDS}) p where p.patient_id = $2 limit 1;`,
    [specialistId, patientId],
  );
  return rows.length > 0;
}

export async function getOwnPatientDetail(patientId: string) {
  const { rows } = await pool.query(
    `select u.id, u.name, u.email, u.profile_image,
            pp.notes, pp.default_session_link
     from public.users u
     left join public.patient_profiles pp on pp.user_id = u.id
     where u.id = $1
     limit 1;`,
    [patientId],
  );
  return rows[0] ?? null;
}

/** Specialist-owned notes + session link for a patient. */
export async function upsertPatientProfile(
  client: PoolClient,
  patientId: string,
  specialistId: string,
  patch: PatchPatientInput,
) {
  const { rows } = await client.query(
    `insert into public.patient_profiles (user_id, specialist_id, notes, default_session_link)
     values ($1, $2, $3, $4)
     on conflict (user_id) do update set
       specialist_id        = $2,
       notes                = coalesce($3, patient_profiles.notes),
       default_session_link = coalesce($4, patient_profiles.default_session_link),
       updated_at           = now()
     returning user_id, specialist_id, notes, default_session_link;`,
    [patientId, specialistId, patch.notes ?? null, patch.default_session_link ?? null],
  );
  return rows[0];
}

// ─────────────────────────────────────────────────────────────────────────────
// Session reports
// ─────────────────────────────────────────────────────────────────────────────

const REPORT_COLUMNS = `id, patient_id, specialist_id, booking_id, report_date,
                        summary, recommendations, created_at`;

export async function listReportsForOwnPatient(specialistId: string, patientId: string) {
  const { rows } = await pool.query(
    `select ${REPORT_COLUMNS}
     from public.session_reports
     where patient_id = $1 and specialist_id = $2
     order by report_date desc, created_at desc;`,
    [patientId, specialistId],
  );
  return rows;
}

export async function getOwnReport(reportId: string, specialistId: string) {
  const { rows } = await pool.query(
    `select r.id, r.patient_id, r.specialist_id, r.booking_id, r.report_date,
            r.summary, r.recommendations, r.created_at,
            u.name as patient_name
     from public.session_reports r
     join public.users u on u.id = r.patient_id
     where r.id = $1 and r.specialist_id = $2
     limit 1;`,
    [reportId, specialistId],
  );
  return rows[0] ?? null;
}

/** True if the booking is between this specialist and this patient. */
export async function bookingBelongsToPair(
  db: Db,
  bookingId: string,
  specialistId: string,
  patientId: string,
) {
  const { rows } = await db.query(
    `select 1 from public.bookings
     where id = $1 and specialist_id = $2 and user_id = $3 limit 1;`,
    [bookingId, specialistId, patientId],
  );
  return rows.length > 0;
}

export async function createReportForOwnPatient(
  db: Db,
  patientId: string,
  specialistId: string,
  input: CreateReportInput,
) {
  const { rows } = await db.query(
    `insert into public.session_reports
       (patient_id, specialist_id, booking_id, report_date, summary, recommendations)
     values ($1, $2, $3, coalesce($4, now()), $5, $6)
     returning ${REPORT_COLUMNS};`,
    [
      patientId,
      specialistId,
      input.booking_id ?? null,
      input.report_date ?? null,
      input.summary,
      input.recommendations ?? null,
    ],
  );
  return rows[0];
}

export async function updateOwnReport(
  db: Db,
  reportId: string,
  specialistId: string,
  patch: PatchReportInput,
) {
  const { rows } = await db.query(
    `update public.session_reports
     set report_date     = coalesce($2, report_date),
         summary         = coalesce($3, summary),
         recommendations = case when $4::boolean then $5 else recommendations end
     where id = $1 and specialist_id = $6
     returning ${REPORT_COLUMNS};`,
    [
      reportId,
      patch.report_date ?? null,
      patch.summary ?? null,
      patch.recommendations !== undefined,
      patch.recommendations ?? null,
      specialistId,
    ],
  );
  return rows[0] ?? null;
}

export async function deleteOwnReport(reportId: string, specialistId: string): Promise<boolean> {
  const { rowCount } = await pool.query(
    `delete from public.session_reports where id = $1 and specialist_id = $2;`,
    [reportId, specialistId],
  );
  return (rowCount ?? 0) > 0;
}
