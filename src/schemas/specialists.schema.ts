/**
 * @file specialists.schema.ts
 * @description Zod schemas for the specialists domain (admin CRUD + self-service).
 */

import { z } from "zod";

const TagsSchema = z.array(z.string().trim().min(1).max(40)).max(20);

// ── Specialist profile (admin CRUD) ──────────────────────────────────────────

export const CreateSpecialistSchema = z.object({
  user_id: z.string().uuid(),
  available: z.boolean().default(true),
  bio: z.string().max(600).optional().nullable(),
  tags: TagsSchema.default([]),
  hourly_price: z.coerce.number().min(0).default(0),
});

export const PatchSpecialistSchema = z.object({
  available: z.boolean().optional(),
  bio: z.string().max(600).optional().nullable(),
  tags: TagsSchema.optional(),
  hourly_price: z.coerce.number().min(0).optional(),
});

// ── Patient profile (managed by the specialist) ──────────────────────────────

export const PatchPatientBySpecialistSchema = z.object({
  notes: z.string().max(5000).optional().nullable(),
  default_session_link: z.string().url().optional().nullable(),
});

// ── Session reports ──────────────────────────────────────────────────────────

export const CreateReportSchema = z.object({
  booking_id: z.string().uuid().optional().nullable(),
  report_date: z.coerce.date().optional(), // defaults to now() in SQL
  summary: z.string().trim().min(1).max(10000),
  recommendations: z.string().max(10000).optional().nullable(),
});

export const PatchReportSchema = z.object({
  report_date: z.coerce.date().optional(),
  summary: z.string().trim().min(1).max(10000).optional(),
  recommendations: z.string().max(10000).optional().nullable(),
});
