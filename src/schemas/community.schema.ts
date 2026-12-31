/**
 * @file community.schema.ts
 * @description Zod schemas for community request bodies and query strings.
 */
import { z } from "zod";

export const Uuid = z.string().uuid();

const trimmed = (max: number) => z.string().trim().max(max);

export const JoinSchema = z.object({
  accept_terms: z.literal(true, { error: "You must accept the community terms" }),
});

export const MemberListQuery = z.object({
  status: z
    .enum(["all", "pending", "active", "expiring", "expired", "suspended", "revoked", "rejected"])
    .default("all"),
  q: trimmed(100).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

/** The account picked from the list, or her email or username. */
export const AddMemberSchema = z
  .object({
    user_id: z.string().uuid().optional(),
    identifier: z.string().trim().min(2).max(254).optional(),
    email: z.string().trim().min(2).max(254).optional(),
  })
  .refine((v) => v.user_id || v.identifier || v.email, {
    message: "Pick an account, or give an email or username",
  })
  .transform((v) => ({ user_id: v.user_id, identifier: v.identifier || v.email }));

export const UserSearchQuery = z.object({
  q: trimmed(100).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/** Opens access without a payment (a gift, a trial, a partner). */
export const GrantAccessSchema = z
  .object({
    starts_at: z.coerce.date().optional(),
    ends_at: z.coerce.date().optional(),
    reason: trimmed(500).optional().nullable(),
  })
  .refine((v) => !v.starts_at || !v.ends_at || v.ends_at > v.starts_at, {
    message: "ends_at must be after starts_at",
    path: ["ends_at"],
  });

export const RecordPaymentSchema = z
  .object({
    amount: z.coerce.number().min(0).max(100_000),
    currency: z.string().trim().min(2).max(8),
    // "whatsapp" is kept so older clients keep working
    /** What "other" is (required when method is "other"). */
    method_detail: trimmed(100).optional().nullable(),
    method: z.enum(["bit", "paybox", "bank_transfer", "cash", "other", "whatsapp"]).default("bit"),
    paid_at: z.coerce.date().optional(),
    reference: trimmed(200).nullish(),
    notes: trimmed(1000).nullish(),
    starts_at: z.coerce.date().optional(),
    ends_at: z.coerce.date().optional(),
    /** Email the member a receipt (only when the amount is above zero). */
    send_receipt: z.boolean().default(true),
  })
  .refine((v) => v.method !== "other" || Boolean(v.method_detail?.trim()), {
    message: "Write what the other payment method is",
    path: ["method_detail"],
  })
  .refine((v) => !v.starts_at || !v.ends_at || v.ends_at > v.starts_at, {
    message: "ends_at must be after starts_at",
    path: ["ends_at"],
  });

export const RejectSchema = z.object({
  reason: trimmed(500).optional().nullable(),
});

export const UpdatePaymentSchema = z
  .object({
    amount: z.coerce.number().min(0).max(1_000_000),
    currency: z.string().trim().length(3),
    method: z.enum(["bit", "paybox", "bank_transfer", "cash", "other", "whatsapp"]),
    method_detail: trimmed(100).nullable(),
    paid_at: z.coerce.date(),
    reference: trimmed(200).nullable(),
    notes: trimmed(1000).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

export const UpdatePeriodSchema = z
  .object({ starts_at: z.coerce.date(), ends_at: z.coerce.date() })
  .partial()
  .refine((v) => v.starts_at || v.ends_at, { message: "Nothing to change" });

export const VoidPaymentSchema = z.object({
  reason: z.string().trim().min(2).max(500),
  /** Also delete the subscription period this payment paid for. */
  void_periods: z.boolean().default(true),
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
    welcome_email_subject: trimmed(150).min(2),
    rejected_whatsapp_message: trimmed(1000),
    welcome_email_text: trimmed(5000).min(10),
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
  target_type: z.enum(["member", "settings", "post", "comment", "video", "user"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

// ─────────────────────────────────────────────────────────────────────────────
// Posts, comments, moderation (Phase 2)
// ─────────────────────────────────────────────────────────────────────────────

const MediaSchema = z.object({
  storage_path: z.string().max(200),
  kind: z.enum(["image", "file"]),
  file_name: trimmed(200).nullish(),
  mime_type: trimmed(100).nullish(),
  size_bytes: z.coerce.number().int().min(0).nullish(),
});

export const PostSchema = z.object({
  type: z.enum(["post", "announcement"]).default("post"),
  title: z.string().trim().min(1).max(200),
  body: z.string().max(100_000).default(""),
  status: z.enum(["draft", "scheduled", "published", "archived"]),
  publish_at: z.coerce.date().nullish(),
  pinned: z.boolean().default(false),
  comments_enabled: z.boolean().default(true),
  notify_on_publish: z.boolean().default(true),
  media: z.array(MediaSchema).max(12).default([]),
});

export const AdminPostsQuery = z.object({
  status: z.enum(["all", "draft", "scheduled", "published", "archived"]).default("all"),
  type: z.enum(["all", "text", "post", "announcement", "video"]).default("all"),
  q: trimmed(100).default(""),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

export const FeedQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(30).default(10),
  type: z.enum(["all", "post", "announcement", "video"]).default("all"),
});

export const CommentsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

export const CommentSchema = z.object({
  body: z.string().trim().min(1).max(2000),
  parent_id: Uuid.nullish(),
});

export const EditCommentSchema = z.object({
  body: z.string().trim().min(1).max(2000),
});

export const ReportSchema = z.object({
  reason: trimmed(500).nullish(),
});

export const ModerationQuery = z.object({
  filter: z.enum(["reported", "hidden", "recent"]).default("reported"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export const ModerateSchema = z.object({
  action: z.enum(["hide", "restore", "delete", "dismiss"]),
  reason: trimmed(500).nullish(),
});

export const BanSchema = z.object({
  user_id: Uuid,
  reason: z.string().trim().min(2).max(500),
  until: z.coerce.date().nullish(),
});

// ─────────────────────────────────────────────────────────────────────────────
// Videos (Phase 3)
// ─────────────────────────────────────────────────────────────────────────────

export const VideoPostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().max(100_000).default(""),
  status: z.enum(["draft", "scheduled", "published", "archived"]),
  publish_at: z.coerce.date().nullish(),
  pinned: z.boolean().default(false),
  comments_enabled: z.boolean().default(true),
  notify_on_publish: z.boolean().default(true),
  category_id: Uuid.nullable().default(null),
  cover_path: z.string().max(200).nullable().default(null),
});

export const AdminVideosQuery = z.object({
  q: trimmed(100).default(""),
  category_id: Uuid.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

export const LibraryQuery = z.object({
  category_id: Uuid.optional(),
  q: trimmed(100).default(""),
  limit: z.coerce.number().int().min(1).max(48).default(24),
  offset: z.coerce.number().int().min(0).default(0),
});

export const CategorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  position: z.coerce.number().int().min(0).max(1000).default(0),
});

export const ProgressSchema = z.object({
  session_id: Uuid,
  position_seconds: z.coerce
    .number()
    .min(0)
    .max(24 * 3600),
  duration_seconds: z.coerce
    .number()
    .min(0)
    .max(24 * 3600)
    .nullish(),
  ended: z.boolean().default(false),
});

export const EndPlaybackSchema = z.object({ session_id: Uuid });

// ─────────────────────────────────────────────────────────────────────────────
// Notifications (Phase 4)
// ─────────────────────────────────────────────────────────────────────────────

export const NotificationsQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.coerce.date().optional(),
});

export const MarkReadSchema = z.union([
  z.object({ all: z.literal(true) }),
  z.object({ ids: z.array(Uuid).min(1).max(100) }),
]);

export const PrefsSchema = z
  .object({
    email: z.boolean(),
    push: z.boolean(),
    new_posts: z.boolean(),
    announcements: z.boolean(),
    replies: z.boolean(),
    reminders: z.boolean(),
  })
  .partial();

export const PushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(1000)
    .refine((u) => u.startsWith("https://"), "Push endpoint must be https"),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});

export const PushUnsubscribeSchema = z.object({ endpoint: z.string().url().max(1000) });

export const CustomNotificationSchema = z.object({
  audience: z.enum(["all", "active", "expiring", "expired", "pending", "non_members", "everyone"]),
  title: z.string().trim().min(2).max(120),
  body: z.string().trim().max(500).default(""),
  link: z.string().trim().max(300).nullish(),
});

export const AnalyticsQuery = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "from must be a date (YYYY-MM-DD)"),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "to must be a date (YYYY-MM-DD)"),
});

// ── Calendar events ──────────────────────────────────────────────

/** Meeting links must be https; anything else (http, javascript:) is refused. */
const MeetingUrl = z
  .string()
  .trim()
  .max(500)
  .url()
  .refine((u) => u.startsWith("https://"), {
    message: "The meeting link must start with https://",
  });

export const EventSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().trim().max(4000).default(""),
    starts_at: z.coerce.date(),
    ends_at: z.coerce.date(),
    meeting_url: MeetingUrl,
    host_name: trimmed(120).nullish(),
    /** Tell members by email about this change (create and edit). Default yes. */
    notify: z.boolean().default(true),
  })
  .refine((e) => e.ends_at > e.starts_at, {
    message: "The event must end after it starts",
    path: ["ends_at"],
  })
  .refine((e) => e.ends_at.getTime() - e.starts_at.getTime() <= 12 * 3600_000, {
    message: "An event can last at most 12 hours",
    path: ["ends_at"],
  });

export const EventsQuery = z.object({
  /** Start of the range (inclusive). Default: the start of the current month. */
  from: z.coerce.date().optional(),
  /** End of the range (exclusive). Default: from + 62 days. */
  to: z.coerce.date().optional(),
});

export const AdminEventsQuery = z.object({
  when: z.enum(["upcoming", "past", "all"]).default("upcoming"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
