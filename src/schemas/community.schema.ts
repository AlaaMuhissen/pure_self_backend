/**
 * @file community.schema.ts
 * @description Zod schemas for community request bodies and query strings.
 */
import { z } from "zod";

export const Uuid = z.string().uuid();

const trimmed = (max: number) => z.string().trim().max(max);

export const JoinSchema = z.object({
  accept_terms: z.literal(true, {
    errorMap: () => ({ message: "You must accept the community terms" }),
  }),
});

export const MemberListQuery = z.object({
  status: z
    .enum(["all", "pending", "active", "expiring", "expired", "suspended", "revoked"])
    .default("all"),
  q: trimmed(100).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export const AddMemberSchema = z.object({
  email: z.string().trim().email().max(254),
});

export const RecordPaymentSchema = z
  .object({
    amount: z.coerce.number().min(0).max(100_000),
    currency: z.string().trim().min(2).max(8),
    method: z.enum(["whatsapp", "cash", "bank_transfer", "other"]).default("whatsapp"),
    paid_at: z.coerce.date().optional(),
    reference: trimmed(200).nullish(),
    notes: trimmed(1000).nullish(),
    starts_at: z.coerce.date().optional(),
    ends_at: z.coerce.date().optional(),
  })
  .refine((v) => !v.starts_at || !v.ends_at || v.ends_at > v.starts_at, {
    message: "ends_at must be after starts_at",
    path: ["ends_at"],
  });

export const VoidPeriodSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  void_payment: z.boolean().default(false),
});

export const SuspendSchema = z.object({
  mode: z.enum(["keep_past", "block_all"]),
  reason: z.string().trim().min(2).max(500),
});

export const RevokeSchema = z.object({
  reason: z.string().trim().min(2).max(500),
});

export const NoteSchema = z.object({
  body: z.string().trim().min(1).max(4000),
});

export const SettingsSchema = z
  .object({
    price: z.coerce.number().min(0).max(100_000),
    currency: z
      .string()
      .trim()
      .min(2)
      .max(8)
      .transform((s) => s.toUpperCase()),
    period_days: z.coerce.number().int().min(1).max(366),
    whatsapp_number: z
      .string()
      .trim()
      .max(32)
      .regex(/^\+?[\d\s-]*$/, "Use digits only, with an optional leading +")
      .nullable()
      .transform((s) => (s ? s : null)),
    whatsapp_message: trimmed(1000),
    renew_whatsapp_message: trimmed(1000),
    expiry_warning_days: z.coerce.number().int().min(0).max(60),
    max_concurrent_streams: z.coerce.number().int().min(1).max(5),
    landing_content: z.object({
      title: trimmed(120).optional(),
      subtitle: trimmed(400).optional(),
      benefits: z.array(trimmed(160).min(1)).max(12).optional(),
    }),
    terms_text: trimmed(6000),
  })
  .partial();

export const AuditQuery = z.object({
  target_type: z.enum(["member", "settings", "post", "comment", "video"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
