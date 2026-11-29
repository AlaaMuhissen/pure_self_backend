/**
 * @file posts.service.ts
 * @description Community posts: the admin editor (create, edit, schedule,
 *   pin, archive, delete) and the member feed, post page, likes and views.
 *
 *   Members never get the body or files of a post they are not entitled to:
 *   locked posts come back with their title and date only, so a lapsed
 *   member can see what she is missing without seeing it.
 */
import { pool } from "../../db/supabase";
import { withTransaction } from "../../db/transaction";
import { badRequest, HttpError } from "../../libs/httpError";
import { htmlToText, sanitizePostHtml } from "../../libs/sanitize";
import { logAudit } from "./audit.service";
import { type CommunityAccess, readablePostSql } from "./entitlement.service";
import { isCommunityPath, removePaths, signPaths } from "./storage.service";
import type { Actor } from "./members.service";

export type PostType = "post" | "announcement" | "video";
export type PostStatus = "draft" | "scheduled" | "published" | "archived";

export type MediaInput = {
  storage_path: string;
  kind: "image" | "file";
  file_name?: string | null;
  mime_type?: string | null;
  size_bytes?: number | null;
};

export type PostInput = {
  type: "post" | "announcement";
  title: string;
  body: string;
  status: "draft" | "scheduled" | "published" | "archived";
  publish_at?: Date | null;
  pinned: boolean;
  comments_enabled: boolean;
  notify_on_publish: boolean;
  media: MediaInput[];
};

type MediaRow = {
  id: string;
  post_id: string;
  kind: "image" | "file";
  storage_path: string;
  file_name: string | null;
  mime_type: string | null;
  size_bytes: number | null;
  position: number;
};

async function mediaFor(postIds: string[]) {
  if (postIds.length === 0)
    return new Map<string, (Omit<MediaRow, "storage_path"> & { url: string })[]>();
  const { rows } = await pool.query<MediaRow>(
    `SELECT id, post_id, kind, storage_path, file_name, mime_type, size_bytes::int AS size_bytes, position
       FROM public.community_post_media
      WHERE post_id = ANY($1::uuid[])
      ORDER BY post_id, position`,
    [postIds],
  );
  const urls = await signPaths(rows.map((r) => r.storage_path));
  const map = new Map<string, (Omit<MediaRow, "storage_path"> & { url: string })[]>();
  rows.forEach((r, i) => {
    const rest: Omit<MediaRow, "storage_path"> & { storage_path?: string } = { ...r };
    delete rest.storage_path; // members never see storage paths, only signed URLs
    const list = map.get(r.post_id) ?? [];
    list.push({ ...rest, url: urls[i] });
    map.set(r.post_id, list);
  });
  return map;
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin
// Video posts (type 'video') are created in Phase 3 from the video library;
// this editor handles posts and announcements and keeps a video post's type.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Normalises status and publish time:
 *   draft      → publish_at kept as the planned time (may be null)
 *   scheduled  → publish_at required and in the future (else it publishes now)
 *   published  → publish_at defaults to now; a future time becomes "scheduled"
 */
function normaliseSchedule(
  input: Pick<PostInput, "status" | "publish_at">,
  existing?: { publish_at: Date | null },
) {
  const now = new Date();
  let { status } = input;
  let publishAt =
    input.publish_at === undefined ? (existing?.publish_at ?? null) : input.publish_at;

  if (status === "scheduled") {
    if (!publishAt) throw badRequest("A scheduled post needs a publish time");
    if (publishAt <= now) status = "published";
  } else if (status === "published") {
    if (!publishAt) publishAt = now;
    else if (publishAt > now) status = "scheduled";
  }
  return { status, publishAt };
}

function validateMedia(media: MediaInput[]) {
  if (media.length > 12) throw badRequest("A post can have at most 12 files");
  for (const m of media) {
    if (!isCommunityPath(m.storage_path)) throw badRequest("Invalid file reference");
  }
}

async function replaceMedia(client: import("pg").PoolClient, postId: string, media: MediaInput[]) {
  const { rows: old } = await client.query<{ storage_path: string }>(
    `DELETE FROM public.community_post_media WHERE post_id = $1 RETURNING storage_path`,
    [postId],
  );
  for (const [i, m] of media.entries()) {
    await client.query(
      `INSERT INTO public.community_post_media
         (post_id, kind, storage_path, file_name, mime_type, size_bytes, position)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        postId,
        m.kind,
        m.storage_path,
        m.file_name ?? null,
        m.mime_type ?? null,
        m.size_bytes ?? null,
        i,
      ],
    );
  }
  const kept = new Set(media.map((m) => m.storage_path));
  return old.map((o) => o.storage_path).filter((p) => !kept.has(p));
}

export async function createPost(input: PostInput, actor: Actor) {
  validateMedia(input.media);
  const { status, publishAt } = normaliseSchedule(input);
  const body = sanitizePostHtml(input.body);

  const id = await withTransaction(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.community_posts
         (type, title, body, status, publish_at, pinned, pinned_at, comments_enabled,
          notify_on_publish, author_id, archived_at)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $6 THEN now() END, $7, $8, $9,
               CASE WHEN $4 = 'archived' THEN now() END)
       RETURNING id`,
      [
        input.type,
        input.title,
        body,
        status,
        publishAt,
        input.pinned,
        input.comments_enabled,
        input.notify_on_publish,
        actor.userId,
      ],
    );
    await replaceMedia(client, rows[0].id, input.media);
    await logAudit(
      {
        actorId: actor.userId,
        action: "post.create",
        targetType: "post",
        targetId: rows[0].id,
        after: { title: input.title, type: input.type, status, publish_at: publishAt },
        ip: actor.ip,
      },
      client,
    );
    return rows[0].id;
  });
  return getAdminPost(id);
}

export async function updatePost(id: string, input: PostInput, actor: Actor) {
  validateMedia(input.media);
  const body = sanitizePostHtml(input.body);

  const removed = await withTransaction(async (client) => {
    const { rows } = await client.query<{
      status: PostStatus;
      publish_at: Date | null;
      pinned: boolean;
      type: PostType;
      title: string;
    }>(
      `SELECT status, publish_at, pinned, type, title FROM public.community_posts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const before = rows[0];
    if (!before) throw new Error("Not found");
    const { status, publishAt } = normaliseSchedule(input, before);

    await client.query(
      `UPDATE public.community_posts
          SET type = CASE WHEN type = 'video' THEN type ELSE $2 END,
              title = $3, body = $4, status = $5, publish_at = $6,
              pinned = $7,
              pinned_at = CASE WHEN $7 AND NOT pinned THEN now() WHEN NOT $7 THEN NULL ELSE pinned_at END,
              comments_enabled = $8, notify_on_publish = $9,
              archived_at = CASE WHEN $5 = 'archived' THEN COALESCE(archived_at, now()) ELSE NULL END
        WHERE id = $1`,
      [
        id,
        input.type,
        input.title,
        body,
        status,
        publishAt,
        input.pinned,
        input.comments_enabled,
        input.notify_on_publish,
      ],
    );
    const removedPaths = await replaceMedia(client, id, input.media);
    await logAudit(
      {
        actorId: actor.userId,
        action: "post.update",
        targetType: "post",
        targetId: id,
        before: {
          title: before.title,
          status: before.status,
          publish_at: before.publish_at,
          pinned: before.pinned,
        },
        after: { title: input.title, status, publish_at: publishAt, pinned: input.pinned },
        ip: actor.ip,
      },
      client,
    );
    return removedPaths;
  });
  await removePaths(removed);
  return getAdminPost(id);
}

export async function deletePost(id: string, actor: Actor) {
  const paths = await withTransaction(async (client) => {
    const { rows } = await client.query<{ title: string; type: PostType }>(
      `SELECT title, type FROM public.community_posts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    if (!rows[0]) throw new Error("Not found");
    if (rows[0].type === "video")
      throw new HttpError(409, "Video posts are deleted from the video library");
    const { rows: media } = await client.query<{ storage_path: string }>(
      `SELECT storage_path FROM public.community_post_media WHERE post_id = $1`,
      [id],
    );
    await client.query(`DELETE FROM public.community_posts WHERE id = $1`, [id]);
    await logAudit(
      {
        actorId: actor.userId,
        action: "post.delete",
        targetType: "post",
        targetId: id,
        before: { title: rows[0].title },
        ip: actor.ip,
      },
      client,
    );
    return media.map((m) => m.storage_path);
  });
  await removePaths(paths);
}

const ADMIN_POST_COLUMNS = `
  p.id, p.author_id, p.type, p.title, p.body, p.status, p.publish_at, p.pinned, p.pinned_at,
  p.comments_enabled, p.notify_on_publish, p.created_at, p.updated_at, p.archived_at,
  u.name AS author_name,
  (SELECT count(*)::int FROM public.community_likes l WHERE l.post_id = p.id) AS like_count,
  (SELECT count(*)::int FROM public.community_comments c WHERE c.post_id = p.id AND c.status = 'visible') AS comment_count,
  (SELECT count(*)::int FROM public.community_post_views v WHERE v.post_id = p.id) AS view_count`;

export async function getAdminPost(id: string) {
  const { rows } = await pool.query(
    `SELECT ${ADMIN_POST_COLUMNS}
       FROM public.community_posts p
       LEFT JOIN public.users u ON u.id = p.author_id
      WHERE p.id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error("Not found");
  const media = await mediaFor([id]);
  const { rows: raw } = await pool.query<{ storage_path: string; id: string }>(
    `SELECT id, storage_path FROM public.community_post_media WHERE post_id = $1`,
    [id],
  );
  const pathById = new Map(raw.map((r) => [r.id, r.storage_path]));
  return {
    ...rows[0],
    // The editor needs storage_path to send the media list back on save.
    media: (media.get(id) ?? []).map((m) => ({ ...m, storage_path: pathById.get(m.id) })),
  };
}

export async function listAdminPosts(opts: {
  status: "all" | PostStatus;
  type: "all" | "text" | PostType;
  q: string;
  limit: number;
  offset: number;
}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.type === "text") where.push(`p.type <> 'video'`);
  if (opts.status !== "all") {
    params.push(opts.status);
    where.push(`p.status = $${params.length}`);
  }
  if (opts.type !== "all" && opts.type !== "text") {
    params.push(opts.type);
    where.push(`p.type = $${params.length}`);
  }
  if (opts.q) {
    params.push(`%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`p.title ILIKE $${params.length}`);
  }
  params.push(opts.limit, opts.offset);
  const { rows } = await pool.query(
    `SELECT ${ADMIN_POST_COLUMNS}, count(*) OVER () AS total
       FROM public.community_posts p
       LEFT JOIN public.users u ON u.id = p.author_id
       ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY p.pinned DESC,
               CASE p.status WHEN 'scheduled' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
               COALESCE(p.publish_at, p.created_at) DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const total = rows[0] ? Number(rows[0].total) : 0;
  return {
    total,
    items: rows.map(({ total: _t, body, ...r }) => ({
      ...r,
      excerpt: htmlToText(body).slice(0, 160),
    })),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Members
// ─────────────────────────────────────────────────────────────────────────────

export function requireCommunityAccess(access: CommunityAccess) {
  if (!access.isStaff && !access.cutoff) throw new HttpError(403, "Community membership required");
}

type FeedRow = {
  id: string;
  type: PostType;
  title: string;
  body: string;
  publish_at: Date;
  pinned: boolean;
  comments_enabled: boolean;
  readable: boolean;
  author_name: string | null;
  author_role: string | null;
  like_count: number;
  comment_count: number;
  liked_by_me: boolean;
  video_id: string | null;
  video_duration: number | null;
  video_cover_path: string | null;
};

function shapeFeedRow(
  r: FeedRow,
  media: Map<string, unknown[]>,
  covers: Map<string, string> = new Map(),
) {
  if (!r.readable) {
    return {
      id: r.id,
      type: r.type,
      title: r.title,
      publish_at: r.publish_at,
      pinned: false,
      locked: true as const,
    };
  }
  return {
    id: r.id,
    type: r.type,
    title: r.title,
    body: r.body,
    publish_at: r.publish_at,
    pinned: r.pinned,
    comments_enabled: r.comments_enabled,
    author_name: r.author_name,
    author_is_specialist: r.author_role === "specialist",
    like_count: r.like_count,
    comment_count: r.comment_count,
    liked_by_me: r.liked_by_me,
    media: media.get(r.id) ?? [],
    video: r.video_id
      ? { id: r.video_id, duration_seconds: r.video_duration, cover_url: covers.get(r.id) ?? null }
      : null,
    locked: false as const,
  };
}

const FEED_SELECT = (cutoff: string, member: string, user: string) => `
  SELECT p.id, p.type, p.title, p.body, p.publish_at, p.pinned, p.comments_enabled,
         ${readablePostSql(cutoff, member)} AS readable,
         vid.id AS video_id, vid.duration_seconds AS video_duration, vid.cover_path AS video_cover_path,
         u.name AS author_name, u.role AS author_role,
         (SELECT count(*)::int FROM public.community_likes l WHERE l.post_id = p.id) AS like_count,
         (SELECT count(*)::int FROM public.community_comments c
           WHERE c.post_id = p.id AND c.status = 'visible') AS comment_count,
         EXISTS (SELECT 1 FROM public.community_likes l
                  WHERE l.post_id = p.id AND l.user_id = ${user}::uuid) AS liked_by_me
    FROM public.community_posts p
    LEFT JOIN public.users u ON u.id = p.author_id
    LEFT JOIN public.community_videos vid ON vid.post_id = p.id`;

/** Video posts stay out of member views until their processing is finished. */
const VIDEO_READY_SQL = `(p.type <> 'video' OR vid.status = 'ready')`;

/** Signed cover URLs for readable video posts, keyed by post id. */
async function videoCovers(rows: FeedRow[]) {
  const withCover = rows.filter((r) => r.video_cover_path);
  const urls = await signPaths(withCover.map((r) => r.video_cover_path!));
  return new Map(withCover.map((r, i) => [r.id, urls[i]]));
}

function encodeCursor(publishAt: Date, id: string) {
  return Buffer.from(`${publishAt.toISOString()}|${id}`).toString("base64url");
}

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [at, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const date = new Date(at);
  if (!id || Number.isNaN(date.getTime()) || !/^[0-9a-f-]{36}$/.test(id))
    throw badRequest("Invalid cursor");
  return { at: date, id };
}

/**
 * Feed: on the first page, readable pinned posts first; then every published
 * post, newest first, with keyset paging. Locked posts are included (title
 * and date only). Video posts appear here too once Phase 3 adds them.
 */
export async function getFeed(
  access: CommunityAccess,
  opts: { cursor?: string; limit: number; type: "all" | PostType },
) {
  requireCommunityAccess(access);
  const memberId = access.member?.id ?? null;
  const base: unknown[] = [access.cutoff, memberId, access.userId];
  // opts.type is validated by Zod; the whitelist keeps the SQL literal safe regardless.
  const TYPES: PostType[] = ["post", "announcement", "video"];
  const typeSql = TYPES.includes(opts.type as PostType) ? `AND p.type = '${opts.type}'` : "";

  let pinned: FeedRow[] = [];
  if (!opts.cursor && opts.type === "all") {
    const res = await pool.query<FeedRow>(
      `SELECT * FROM (${FEED_SELECT("$1", "$2", "$3")}
         WHERE p.status = 'published' AND p.publish_at <= now() AND p.pinned AND ${VIDEO_READY_SQL}) x
        WHERE x.readable
        ORDER BY x.pinned DESC, x.publish_at DESC
        LIMIT 5`,
      base,
    );
    pinned = res.rows;
  }

  const params = [...base, opts.limit + 1];
  let keyset = "";
  if (opts.cursor) {
    const c = decodeCursor(opts.cursor);
    params.push(c.at, c.id);
    keyset = `AND (p.publish_at, p.id) < ($5::timestamptz, $6::uuid)`;
  }
  const pinnedIds = pinned.map((p) => p.id);
  params.push(pinnedIds);
  const excludeIdx = params.length;

  const { rows } = await pool.query<FeedRow>(
    `${FEED_SELECT("$1", "$2", "$3")}
      WHERE p.status = 'published' AND p.publish_at <= now() AND ${VIDEO_READY_SQL}
        ${typeSql} ${keyset}
        AND NOT (p.id = ANY($${excludeIdx}::uuid[]))
      ORDER BY p.publish_at DESC, p.id DESC
      LIMIT $4`,
    params,
  );

  const hasMore = rows.length > opts.limit;
  const page = rows.slice(0, opts.limit);
  const last = page[page.length - 1];
  const readable = [...pinned, ...page].filter((r) => r.readable);
  const media = await mediaFor(readable.map((r) => r.id));
  const covers = await videoCovers(readable);

  return {
    pinned: pinned.map((r) => shapeFeedRow(r, media, covers)),
    items: page.map((r) => shapeFeedRow(r, media, covers)),
    next_cursor: hasMore && last ? encodeCursor(last.publish_at, last.id) : null,
  };
}

/** One post for a member; records the view. Locked posts return title only. */
export async function getMemberPost(access: CommunityAccess, postId: string) {
  requireCommunityAccess(access);
  const { rows } = await pool.query<FeedRow>(
    `${FEED_SELECT("$1", "$2", "$3")}
      WHERE p.id = $4 AND p.status = 'published' AND p.publish_at <= now() AND ${VIDEO_READY_SQL}`,
    [access.cutoff, access.member?.id ?? null, access.userId, postId],
  );
  const row = rows[0];
  if (!row) throw new Error("Not found");
  if (row.readable) {
    await pool.query(
      `INSERT INTO public.community_post_views (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [postId, access.userId],
    );
  }
  const media = row.readable ? await mediaFor([postId]) : new Map();
  const covers = row.readable ? await videoCovers([row]) : new Map<string, string>();
  return shapeFeedRow(row, media, covers);
}

/** Readable check used by likes and comments. */
export async function assertReadable(access: CommunityAccess, postId: string) {
  requireCommunityAccess(access);
  const { rows } = await pool.query<{ readable: boolean; comments_enabled: boolean }>(
    `SELECT ${readablePostSql("$1", "$2")} AS readable, p.comments_enabled
       FROM public.community_posts p WHERE p.id = $3`,
    [access.cutoff, access.member?.id ?? null, postId],
  );
  if (!rows[0]) throw new Error("Not found");
  if (!rows[0].readable) throw new HttpError(403, "This post is locked");
  return rows[0];
}

export async function hasActiveBan(userId: string): Promise<boolean> {
  const { rows } = await pool.query(
    `SELECT 1 FROM public.community_bans
      WHERE user_id = $1 AND lifted_at IS NULL AND (until IS NULL OR until > now())
      LIMIT 1`,
    [userId],
  );
  return rows.length > 0;
}

export async function assertCanInteract(access: CommunityAccess) {
  if (!access.canInteract) {
    throw new HttpError(403, "Only active members can like and comment");
  }
  if (!access.isStaff && (await hasActiveBan(access.userId))) {
    throw new HttpError(403, "You can't comment or like right now");
  }
}

export async function setPostLike(access: CommunityAccess, postId: string, liked: boolean) {
  await assertCanInteract(access);
  await assertReadable(access, postId);
  if (liked) {
    await pool.query(
      `INSERT INTO public.community_likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [postId, access.userId],
    );
  } else {
    await pool.query(`DELETE FROM public.community_likes WHERE post_id = $1 AND user_id = $2`, [
      postId,
      access.userId,
    ]);
  }
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.community_likes WHERE post_id = $1`,
    [postId],
  );
  return { liked, like_count: rows[0].n };
}

/** Published posts after a member's cutoff: candidates for a one-off grant. */
export async function listGrantablePosts(memberId: string) {
  const { rows } = await pool.query(
    `SELECT p.id, p.title, p.publish_at,
            EXISTS (SELECT 1 FROM public.community_grants g WHERE g.post_id = p.id AND g.member_id = m.id) AS granted
       FROM public.community_members m
       JOIN public.community_posts p
         ON p.status = 'published' AND p.publish_at <= now()
        AND (m.entitled_until IS NULL OR p.publish_at > m.entitled_until)
      WHERE m.id = $1
      ORDER BY p.publish_at DESC
      LIMIT 100`,
    [memberId],
  );
  return rows;
}

export async function setGrant(memberId: string, postId: string, granted: boolean, actor: Actor) {
  await withTransaction(async (client) => {
    if (granted) {
      await client.query(
        `INSERT INTO public.community_grants (member_id, post_id, granted_by)
         VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
        [memberId, postId, actor.userId],
      );
    } else {
      await client.query(
        `DELETE FROM public.community_grants WHERE member_id = $1 AND post_id = $2`,
        [memberId, postId],
      );
    }
    await logAudit(
      {
        actorId: actor.userId,
        action: granted ? "grant.add" : "grant.remove",
        targetType: "member",
        targetId: memberId,
        after: { post_id: postId },
        ip: actor.ip,
      },
      client,
    );
  });
}
