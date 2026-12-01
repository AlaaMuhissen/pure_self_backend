/**
 * @file content.service.ts
 * @description
 *   Data access for public content browsing (read-only).
 *   Admin writes live in services/admin/content.service.ts.
 */

import { pool } from "../db/supabase";
import { type ContentRow, detailsTable } from "../schemas/content.schema";

/** Columns safe to return in public lists (no content_body). */
const PUBLIC_LIST_COLUMNS = `
  id, type, title, description, image_url, price, currency,
  is_free, preview_body, is_published, created_at`;

export interface ContentListFilters {
  type?: string;
  freeOnly?: string;
  q?: string;
  limit: number;
  offset: number;
}

/** Returns a filtered, paginated list of PUBLISHED content items. */
export async function listContent(filters: ContentListFilters) {
  const where: string[] = ["is_published = true"];
  const params: unknown[] = [];

  if (filters.type) {
    params.push(filters.type);
    where.push(`type = $${params.length}`);
  }
  if (filters.freeOnly === "true") {
    where.push(`(is_free = true OR COALESCE(price, 0) = 0)`);
  }
  if (filters.q) {
    params.push(`%${filters.q}%`);
    where.push(`(title ILIKE $${params.length} OR COALESCE(description,'') ILIKE $${params.length})`);
  }

  params.push(filters.limit, filters.offset);
  const sql = `
    SELECT ${PUBLIC_LIST_COLUMNS}
    FROM public.content_items
    WHERE ${where.join(" AND ")}
    ORDER BY created_at DESC
    LIMIT $${params.length - 1} OFFSET $${params.length}`;

  const { rows } = await pool.query(sql, params);
  return rows;
}

/** Fetches a single content item by ID. Returns `null` if not found. */
export async function getContentItem(contentId: string): Promise<ContentRow | null> {
  const { rows } = await pool.query<ContentRow>(
    `SELECT * FROM public.content_items WHERE id = $1`,
    [contentId],
  );
  return rows[0] ?? null;
}

/** Fetches the type-specific details row for a content item. */
export async function getContentDetails(contentId: string, type: ContentRow["type"]) {
  const { table } = detailsTable(type);
  const { rows } = await pool.query(`SELECT * FROM ${table} WHERE content_id = $1`, [contentId]);
  return rows[0] ?? null;
}

/** Rating summary (average + count) for every content item that has reviews. */
export async function listAllRatings() {
  const { rows } = await pool.query(
    `SELECT content_id,
            ROUND(AVG(rating)::numeric, 1)::float AS avg_rating,
            COUNT(*)::int AS review_count
     FROM public.content_reviews
     GROUP BY content_id`,
  );
  return rows as { content_id: string; avg_rating: number; review_count: number }[];
}
