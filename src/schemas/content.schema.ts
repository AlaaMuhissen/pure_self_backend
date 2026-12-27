/**
 * @file content.schema.ts
 * @description Zod schemas and shared types for the content domain (admin CRUD).
 */

import { z } from "zod";
import { DEFAULT_CURRENCY } from "../config/app";

export const ContentType = z.enum(["video", "book", "article", "session"]);

const BaseSchema = z.object({
  type: ContentType,
  title: z.string().min(1),
  description: z.string().optional().nullable(),
  image_url: z.string().url().optional().nullable(),
  price: z.coerce.number().min(0).optional().nullable(),
  currency: z.string().min(1).optional().nullable().default(DEFAULT_CURRENCY),
  is_free: z.coerce.boolean().default(false),
  preview_body: z.string().optional().nullable(),
  content_body: z.string().optional().nullable(),
  is_published: z.coerce.boolean().default(true),
});

const DetailsSchema = z.object({
  video_url: z.string().url().optional().nullable(),
  video_seconds: z.coerce.number().int().min(0).optional().nullable(),
  provider: z.string().optional().nullable(),
  source_url: z.string().url().optional().nullable(),
  reading_minutes: z.coerce.number().int().min(0).optional().nullable(),
  author: z.string().optional().nullable(),
  pdf_url: z.string().url().optional().nullable(),
  pages: z.coerce.number().int().min(0).optional().nullable(),
  isbn: z.string().optional().nullable(),
  therapist_id: z.string().uuid().optional().nullable(),
  session_minutes: z.coerce.number().int().min(0).optional().nullable(),
  meeting_type: z.enum(["zoom", "in_person"]).optional().nullable(),
});

export const CreateContentSchema = BaseSchema.merge(DetailsSchema);
/**
 * PATCH changes only the fields that are sent. The create defaults
 * (currency, is_free, is_published) are left out on purpose: Zod 4 fills
 * defaults even in .partial(), so a title-only edit would publish a draft
 * and reset its price settings.
 */
export const PatchContentSchema = BaseSchema.omit({ type: true })
  .extend({
    currency: z.string().min(1).optional().nullable(),
    is_free: z.coerce.boolean().optional(),
    is_published: z.coerce.boolean().optional(),
  })
  .partial()
  .merge(DetailsSchema.partial());
export const PutContentSchema = BaseSchema.merge(DetailsSchema);
export const ContentIdSchema = z.object({ id: z.string().uuid() });

export type CreateContentInput = z.infer<typeof CreateContentSchema>;
export type PatchContentInput = z.infer<typeof PatchContentSchema>;
export type PutContentInput = z.infer<typeof PutContentSchema>;


// ─────────────────────────────────────────────────────────────────────────────
// Row type
// ─────────────────────────────────────────────────────────────────────────────

export type ContentRow = {
  id:           string;
  type:         "video" | "book" | "article" | "session";
  title:        string;
  description:  string | null;
  image_url:    string | null;
  price:        string | null;
  currency:     string;
  is_free:      boolean;
  preview_body: string | null;
  content_body: string | null;
  is_published: boolean;
  created_at:   string;
};

/** Maps a content type to its details table name and primary key column. */
export function detailsTable(type: ContentRow["type"]) {
  switch (type) {
    case "video":   return { table: "public.content_video_details",   pk: "content_id" };
    case "book":    return { table: "public.content_book_details",    pk: "content_id" };
    case "article": return { table: "public.content_article_details", pk: "content_id" };
    case "session": return { table: "public.content_session_details", pk: "content_id" };
  }
}