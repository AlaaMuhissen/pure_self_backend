/**
 * @file admin/content.service.ts
 * @description
 *   Data access for admin CRUD on `content_items` and its type-specific
 *   detail tables (video / article / book / session).
 *
 *   Functions that take a `PoolClient` are meant to run inside a transaction
 *   opened by the caller. No HTTP logic lives here.
 */

import type { PoolClient } from "pg";
import { pool } from "../../db/supabase";
import { DEFAULT_CURRENCY } from "../../config/app";
import type {
  CreateContentInput,
  PatchContentInput,
  PutContentInput,
} from "../../schemas/content.schema";

type ContentType = "video" | "book" | "article" | "session";

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

/** Returns all content items (drafts included), newest first. */
export async function listContentItems() {
  const { rows } = await pool.query(
    `select id, type, title, description, image_url,
            price, currency, is_free, is_published, created_at
     from public.content_items
     order by created_at desc;`,
  );
  return rows;
}

/** Fetches a single content item row. Returns `null` when not found. */
export async function getContentRow(client: PoolClient, contentId: string) {
  const { rows } = await client.query(
    `select id, type, title, description, image_url,
            price, currency, is_free,
            preview_body, content_body,
            is_published, created_at
     from public.content_items
     where id = $1 limit 1;`,
    [contentId],
  );
  return rows[0] ?? null;
}

/** Fetches the type-specific details row for a content item. */
export async function getDetailsRow(client: PoolClient, type: ContentType, contentId: string) {
  const queries: Record<ContentType, string> = {
    video: `select content_id, video_url, video_seconds, provider
            from public.content_video_details where content_id = $1 limit 1;`,
    article: `select content_id, source_url, reading_minutes, author, pdf_url
              from public.content_article_details where content_id = $1 limit 1;`,
    book: `select content_id, pdf_url, pages, isbn
           from public.content_book_details where content_id = $1 limit 1;`,
    session: `select content_id, therapist_id, session_minutes, meeting_type
              from public.content_session_details where content_id = $1 limit 1;`,
  };
  const { rows } = await client.query(queries[type], [contentId]);
  return rows[0] ?? null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Writes
// ─────────────────────────────────────────────────────────────────────────────

/** Inserts a details row for a content item if none exists yet. */
export async function ensureDetailsRow(client: PoolClient, type: ContentType, contentId: string) {
  const queries: Record<ContentType, string> = {
    video: `insert into public.content_video_details (content_id, video_url)
            values ($1, '') on conflict (content_id) do nothing;`,
    article: `insert into public.content_article_details (content_id)
              values ($1) on conflict (content_id) do nothing;`,
    book: `insert into public.content_book_details (content_id)
           values ($1) on conflict (content_id) do nothing;`,
    session: `insert into public.content_session_details (content_id, session_minutes, meeting_type)
              values ($1, 60, 'zoom') on conflict (content_id) do nothing;`,
  };
  await client.query(queries[type], [contentId]);
}

/** Inserts a content item and its details row. Returns the new id. */
export async function insertContent(
  client: PoolClient,
  b: CreateContentInput,
  imageUrl: string | null,
  pdfUrl: string | null,
): Promise<string> {
  const { rows } = await client.query(
    `insert into public.content_items
       (type, title, description, image_url,
        price, currency, is_free,
        preview_body, content_body, is_published)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     returning id;`,
    [
      b.type,
      b.title,
      b.description ?? null,
      imageUrl,
      b.is_free ? 0 : (b.price ?? null),
      b.currency ?? DEFAULT_CURRENCY,
      b.is_free,
      b.preview_body ?? null,
      b.content_body ?? null,
      b.is_published,
    ],
  );
  const contentId = rows[0].id as string;

  if (b.type === "video") {
    await client.query(
      `insert into public.content_video_details (content_id, video_url, video_seconds, provider)
       values ($1,$2,$3,$4);`,
      [contentId, b.video_url ?? "", b.video_seconds ?? null, b.provider ?? null],
    );
  } else if (b.type === "article") {
    await client.query(
      `insert into public.content_article_details
         (content_id, source_url, reading_minutes, author, pdf_url)
       values ($1,$2,$3,$4,$5);`,
      [contentId, b.source_url ?? null, b.reading_minutes ?? null, b.author ?? null, pdfUrl],
    );
  } else if (b.type === "book") {
    await client.query(
      `insert into public.content_book_details (content_id, pdf_url, pages, isbn)
       values ($1,$2,$3,$4);`,
      [contentId, pdfUrl, b.pages ?? null, b.isbn ?? null],
    );
  } else {
    await client.query(
      `insert into public.content_session_details
         (content_id, therapist_id, session_minutes, meeting_type)
       values ($1,$2,$3,$4);`,
      [contentId, b.therapist_id ?? null, b.session_minutes ?? 60, b.meeting_type ?? "zoom"],
    );
  }

  return contentId;
}

/** Partial update of the base row. `undefined`/`null` fields keep their value. */
export async function patchContentBase(
  client: PoolClient,
  contentId: string,
  patch: PatchContentInput,
  imageUrl: string | null | undefined,
) {
  const price = patch.is_free === true ? 0 : (patch.price ?? null);

  await client.query(
    `update public.content_items
     set title        = coalesce($2,  title),
         description  = coalesce($3,  description),
         image_url    = coalesce($4,  image_url),
         price        = coalesce($5,  price),
         currency     = coalesce($6,  currency),
         is_free      = coalesce($7,  is_free),
         preview_body = coalesce($8,  preview_body),
         content_body = coalesce($9,  content_body),
         is_published = coalesce($10, is_published)
     where id = $1;`,
    [
      contentId,
      patch.title ?? null,
      patch.description ?? null,
      imageUrl ?? null,
      price,
      patch.currency ?? null,
      typeof patch.is_free === "boolean" ? patch.is_free : null,
      patch.preview_body ?? null,
      patch.content_body ?? null,
      typeof patch.is_published === "boolean" ? patch.is_published : null,
    ],
  );
}

/**
 * Partial update of the type-specific details row (creates it if missing).
 * `null` values keep the existing value.
 *
 * @param pdfUrl  New Supabase URL when a fresh PDF was uploaded, else `null`.
 */
export async function patchDetails(
  client: PoolClient,
  type: ContentType,
  contentId: string,
  patch: PatchContentInput,
  pdfUrl: string | null,
) {
  await ensureDetailsRow(client, type, contentId);

  if (type === "video") {
    await client.query(
      `update public.content_video_details
       set video_url     = coalesce($2, video_url),
           video_seconds = coalesce($3, video_seconds),
           provider      = coalesce($4, provider)
       where content_id = $1;`,
      [contentId, patch.video_url?.trim() || null, patch.video_seconds ?? null, patch.provider ?? null],
    );
  } else if (type === "article") {
    await client.query(
      `update public.content_article_details
       set source_url      = coalesce($2, source_url),
           reading_minutes = coalesce($3, reading_minutes),
           author          = coalesce($4, author),
           pdf_url         = coalesce($5, pdf_url)
       where content_id = $1;`,
      [contentId, patch.source_url ?? null, patch.reading_minutes ?? null, patch.author ?? null, pdfUrl],
    );
  } else if (type === "book") {
    await client.query(
      `update public.content_book_details
       set pdf_url = coalesce($2, pdf_url),
           pages   = coalesce($3, pages),
           isbn    = coalesce($4, isbn)
       where content_id = $1;`,
      [contentId, pdfUrl, patch.pages ?? null, patch.isbn?.trim() || null],
    );
  } else {
    await client.query(
      `update public.content_session_details
       set therapist_id    = coalesce($2, therapist_id),
           session_minutes = coalesce($3, session_minutes),
           meeting_type    = coalesce($4, meeting_type)
       where content_id = $1;`,
      [contentId, patch.therapist_id ?? null, patch.session_minutes ?? null, patch.meeting_type ?? null],
    );
  }
}

/** Full replace of the base row and details (type cannot change). */
export async function replaceContent(
  client: PoolClient,
  contentId: string,
  body: PutContentInput,
  imageUrl: string | null,
  pdfUrl: string | null,
) {
  await client.query(
    `update public.content_items
     set title=$2, description=$3, image_url=$4,
         price=$5, currency=$6, is_free=$7,
         preview_body=$8, content_body=$9, is_published=$10
     where id=$1;`,
    [
      contentId,
      body.title,
      body.description ?? null,
      imageUrl,
      body.is_free ? 0 : (body.price ?? null),
      body.currency ?? DEFAULT_CURRENCY,
      body.is_free,
      body.preview_body ?? null,
      body.content_body ?? null,
      body.is_published,
    ],
  );

  await ensureDetailsRow(client, body.type, contentId);

  if (body.type === "video") {
    await client.query(
      `update public.content_video_details
       set video_url=$2, video_seconds=$3, provider=$4 where content_id=$1;`,
      [contentId, body.video_url ?? "", body.video_seconds ?? null, body.provider ?? null],
    );
  } else if (body.type === "article") {
    await client.query(
      `update public.content_article_details
       set source_url=$2, reading_minutes=$3, author=$4, pdf_url=coalesce($5, pdf_url)
       where content_id=$1;`,
      [contentId, body.source_url ?? null, body.reading_minutes ?? null, body.author ?? null, pdfUrl],
    );
  } else if (body.type === "book") {
    await client.query(
      `update public.content_book_details
       set pages=$2, isbn=$3, pdf_url=coalesce($4, pdf_url)
       where content_id=$1;`,
      [contentId, body.pages ?? null, body.isbn ?? null, pdfUrl],
    );
  } else {
    await client.query(
      `update public.content_session_details
       set therapist_id=$2, session_minutes=$3, meeting_type=$4 where content_id=$1;`,
      [contentId, body.therapist_id ?? null, body.session_minutes ?? 60, body.meeting_type ?? "zoom"],
    );
  }
}

/** Deletes a content item (details rows cascade). Returns `true` if a row was deleted. */
export async function deleteContentById(contentId: string): Promise<boolean> {
  const { rowCount } = await pool.query(`delete from public.content_items where id = $1;`, [contentId]);
  return (rowCount ?? 0) > 0;
}
