/**
 * @file videos.service.ts
 * @description The video library.
 *
 *   A video is a community post of type 'video' plus one community_videos
 *   row, so it shows in the feed and the library, and reuses likes,
 *   comments, scheduling and the access rules without duplication.
 *
 *   Members only ever see videos whose processing is finished. Playback:
 *   1. GET play: access check, then a playback session is opened and any
 *      sessions over the allowed number of devices are ended ("replaced");
 *      the API returns a player URL signed for a few minutes, the member's
 *      watermark text and where she stopped last time.
 *   2. PUT progress every few seconds with the session id: saves the
 *      position and keeps the session alive. A replaced session gets 409,
 *      and the player stops, so one paid account can't be shared.
 */
import { pool } from "../../db/supabase";
import { withTransaction } from "../../db/transaction";
import { badRequest, HttpError } from "../../libs/httpError";
import { COMPLETION_RATIO, PLAYBACK_SESSION_TIMEOUT_SECONDS } from "../../config/community";
import { logAudit } from "./audit.service";
import { type CommunityAccess, readablePostSql } from "./entitlement.service";
import { getSettings } from "./settings.service";
import { requireCommunityAccess } from "./posts.service";
import { isCommunityPath, removePaths, signPaths } from "./storage.service";
import { sanitizePostHtml, htmlToText } from "../../libs/sanitize";
import * as bunny from "./bunny.service";
import type { Actor } from "./members.service";

export type VideoStatus = "uploading" | "processing" | "ready" | "failed";

export type VideoPostInput = {
  title: string;
  body: string;
  status: "draft" | "scheduled" | "published" | "archived";
  publish_at?: Date | null;
  pinned: boolean;
  comments_enabled: boolean;
  notify_on_publish: boolean;
  category_id: string | null;
  cover_path: string | null;
};

function normaliseSchedule(
  status: VideoPostInput["status"],
  publishAt: Date | null | undefined,
  existing?: Date | null,
) {
  const now = new Date();
  let s = status;
  let at = publishAt === undefined ? (existing ?? null) : publishAt;
  if (s === "scheduled") {
    if (!at) throw badRequest("A scheduled post needs a publish time");
    if (at <= now) s = "published";
  } else if (s === "published") {
    if (!at) at = now;
    else if (at > now) s = "scheduled";
  }
  return { status: s, publishAt: at };
}

function checkCover(path: string | null) {
  if (path && (!isCommunityPath(path) || path.endsWith(".pdf")))
    throw badRequest("Invalid file reference");
}

async function coverUrls(rows: { id: string; cover_path: string | null }[]) {
  const withCover = rows.filter((r) => r.cover_path);
  const urls = await signPaths(withCover.map((r) => r.cover_path!));
  const map = new Map<string, string>();
  withCover.forEach((r, i) => map.set(r.id, urls[i]));
  return map;
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Creates the post, the Bunny video and the local video row, then returns
 * pre-signed upload credentials for the browser. Members never see the post
 * until processing is finished, whatever its publish status.
 */
export async function createVideoPost(input: VideoPostInput, actor: Actor) {
  checkCover(input.cover_path);
  const { status, publishAt } = normaliseSchedule(input.status, input.publish_at);
  const guid = await bunny.createVideo(input.title);

  try {
    const ids = await withTransaction(async (client) => {
      const { rows: post } = await client.query<{ id: string }>(
        `INSERT INTO public.community_posts
           (type, title, body, status, publish_at, pinned, pinned_at, comments_enabled,
            notify_on_publish, author_id, archived_at)
         VALUES ('video', $1, $2, $3, $4, $5, CASE WHEN $5 THEN now() END, $6, $7, $8,
                 CASE WHEN $3 = 'archived' THEN now() END)
         RETURNING id`,
        [
          input.title,
          sanitizePostHtml(input.body),
          status,
          publishAt,
          input.pinned,
          input.comments_enabled,
          input.notify_on_publish,
          actor.userId,
        ],
      );
      const { rows: video } = await client.query<{ id: string }>(
        `INSERT INTO public.community_videos (post_id, provider, provider_video_id, status, category_id, cover_path)
         VALUES ($1, 'bunny', $2, 'uploading', $3, $4)
         RETURNING id`,
        [post[0].id, guid, input.category_id, input.cover_path],
      );
      await logAudit(
        {
          actorId: actor.userId,
          action: "video.create",
          targetType: "video",
          targetId: video[0].id,
          after: { title: input.title, status, publish_at: publishAt },
          ip: actor.ip,
        },
        client,
      );
      return { postId: post[0].id, videoId: video[0].id };
    });
    return { post_id: ids.postId, video_id: ids.videoId, upload: bunny.uploadCredentials(guid) };
  } catch (e) {
    await bunny.deleteVideo(guid); // don't leave an orphan on Bunny
    throw e;
  }
}

/** Fresh upload credentials, for retrying a failed or interrupted upload. */
export async function retryUpload(videoId: string) {
  const { rows } = await pool.query<{ provider_video_id: string; status: VideoStatus }>(
    `SELECT provider_video_id, status FROM public.community_videos WHERE id = $1`,
    [videoId],
  );
  if (!rows[0]) throw new Error("Not found");
  if (rows[0].status === "ready") throw new HttpError(409, "This video is already processed");
  await pool.query(`UPDATE public.community_videos SET status = 'uploading' WHERE id = $1`, [
    videoId,
  ]);
  return bunny.uploadCredentials(rows[0].provider_video_id);
}

export async function updateVideoPost(videoId: string, input: VideoPostInput, actor: Actor) {
  checkCover(input.cover_path);
  const removed = await withTransaction(async (client) => {
    const { rows } = await client.query<{
      post_id: string;
      cover_path: string | null;
      publish_at: Date | null;
      title: string;
      status: string;
    }>(
      `SELECT v.post_id, v.cover_path, p.publish_at, p.title, p.status
         FROM public.community_videos v JOIN public.community_posts p ON p.id = v.post_id
        WHERE v.id = $1 FOR UPDATE`,
      [videoId],
    );
    const before = rows[0];
    if (!before) throw new Error("Not found");
    const { status, publishAt } = normaliseSchedule(
      input.status,
      input.publish_at,
      before.publish_at,
    );
    await client.query(
      `UPDATE public.community_posts
          SET title = $2, body = $3, status = $4, publish_at = $5, pinned = $6,
              pinned_at = CASE WHEN $6 AND NOT pinned THEN now() WHEN NOT $6 THEN NULL ELSE pinned_at END,
              comments_enabled = $7, notify_on_publish = $8,
              archived_at = CASE WHEN $4 = 'archived' THEN COALESCE(archived_at, now()) ELSE NULL END
        WHERE id = $1`,
      [
        before.post_id,
        input.title,
        sanitizePostHtml(input.body),
        status,
        publishAt,
        input.pinned,
        input.comments_enabled,
        input.notify_on_publish,
      ],
    );
    await client.query(
      `UPDATE public.community_videos SET category_id = $2, cover_path = $3 WHERE id = $1`,
      [videoId, input.category_id, input.cover_path],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "video.update",
        targetType: "video",
        targetId: videoId,
        before: { title: before.title, status: before.status, publish_at: before.publish_at },
        after: { title: input.title, status, publish_at: publishAt },
        ip: actor.ip,
      },
      client,
    );
    return before.cover_path && before.cover_path !== input.cover_path ? [before.cover_path] : [];
  });
  await removePaths(removed);
  return getAdminVideo(videoId);
}

export async function deleteVideoPost(videoId: string, actor: Actor) {
  const info = await withTransaction(async (client) => {
    const { rows } = await client.query<{
      post_id: string;
      provider_video_id: string;
      cover_path: string | null;
      title: string;
    }>(
      `SELECT v.post_id, v.provider_video_id, v.cover_path, p.title
         FROM public.community_videos v JOIN public.community_posts p ON p.id = v.post_id
        WHERE v.id = $1 FOR UPDATE`,
      [videoId],
    );
    if (!rows[0]) throw new Error("Not found");
    const { rows: media } = await client.query<{ storage_path: string }>(
      `SELECT storage_path FROM public.community_post_media WHERE post_id = $1`,
      [rows[0].post_id],
    );
    await client.query(`DELETE FROM public.community_posts WHERE id = $1`, [rows[0].post_id]);
    await logAudit(
      {
        actorId: actor.userId,
        action: "video.delete",
        targetType: "video",
        targetId: videoId,
        before: { title: rows[0].title },
        ip: actor.ip,
      },
      client,
    );
    return {
      ...rows[0],
      paths: [
        ...media.map((m) => m.storage_path),
        ...(rows[0].cover_path ? [rows[0].cover_path] : []),
      ],
    };
  });
  await bunny.deleteVideo(info.provider_video_id);
  await removePaths(info.paths);
}

/** Re-reads one video from Bunny and stores its status, length and progress. */
export async function syncVideo(videoId: string) {
  const { rows } = await pool.query<{ provider_video_id: string; status: VideoStatus }>(
    `SELECT provider_video_id, status FROM public.community_videos WHERE id = $1`,
    [videoId],
  );
  if (!rows[0]) throw new Error("Not found");
  return syncByGuid(rows[0].provider_video_id);
}

export async function syncByGuid(guid: string) {
  const v = await bunny.getVideo(guid);
  const status = bunny.mapStatus(v.status);
  const { rows } = await pool.query<{ id: string; status: VideoStatus }>(
    `UPDATE public.community_videos
        SET status = $2,
            duration_seconds = CASE WHEN $3 > 0 THEN $3 ELSE duration_seconds END,
            encode_progress = LEAST(100, GREATEST(0, $4)),
            last_checked_at = now()
      WHERE provider = 'bunny' AND provider_video_id = $1
      RETURNING id, status`,
    [guid, status, Math.round(v.length || 0), Math.round(v.encodeProgress || 0)],
  );
  return rows[0] ?? null;
}

/** Scheduler fallback when a webhook is missed: re-check videos still in progress. */
export async function syncPendingVideos(limit = 10) {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM public.community_videos
      WHERE status IN ('uploading', 'processing')
        AND created_at < now() - interval '1 minute'
        AND (last_checked_at IS NULL OR last_checked_at < now() - interval '2 minutes')
      ORDER BY last_checked_at NULLS FIRST
      LIMIT $1`,
    [limit],
  );
  let synced = 0;
  for (const r of rows) {
    try {
      await syncVideo(r.id);
      synced++;
    } catch (e) {
      await pool.query(`UPDATE public.community_videos SET last_checked_at = now() WHERE id = $1`, [
        r.id,
      ]);
      console.error("[videos] sync failed", r.id, e instanceof Error ? e.message : e);
    }
  }
  return synced;
}

const ADMIN_VIDEO_SELECT = `
  SELECT v.id, v.post_id, p.author_id, u.name AS author_name, v.status AS video_status, v.duration_seconds, v.encode_progress, v.category_id,
         v.cover_path, v.created_at, c.name AS category_name,
         p.title, p.body, p.status, p.publish_at, p.pinned, p.comments_enabled, p.notify_on_publish,
         (SELECT count(*)::int FROM public.community_post_views pv WHERE pv.post_id = p.id) AS view_count,
         (SELECT count(*)::int FROM public.community_video_progress vp WHERE vp.video_id = v.id) AS watchers,
         (SELECT count(*)::int FROM public.community_video_progress vp WHERE vp.video_id = v.id AND vp.completed) AS completions,
         (SELECT count(*)::int FROM public.community_likes l WHERE l.post_id = p.id) AS like_count,
         (SELECT count(*)::int FROM public.community_comments cm WHERE cm.post_id = p.id AND cm.status = 'visible') AS comment_count
    FROM public.community_videos v
    JOIN public.community_posts p ON p.id = v.post_id
    LEFT JOIN public.community_video_categories c ON c.id = v.category_id
    LEFT JOIN public.users u ON u.id = p.author_id`;

export async function getAdminVideo(videoId: string) {
  const { rows } = await pool.query(`${ADMIN_VIDEO_SELECT} WHERE v.id = $1`, [videoId]);
  if (!rows[0]) throw new Error("Not found");
  const covers = await coverUrls([{ id: rows[0].id, cover_path: rows[0].cover_path }]);
  return { ...rows[0], cover_url: covers.get(rows[0].id) ?? null };
}

export async function listAdminVideos(opts: {
  q: string;
  category_id: string | null;
  limit: number;
  offset: number;
}) {
  const params: unknown[] = [];
  const where: string[] = [];
  if (opts.q) {
    params.push(`%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where.push(`p.title ILIKE $${params.length}`);
  }
  if (opts.category_id) {
    params.push(opts.category_id);
    where.push(`v.category_id = $${params.length}`);
  }
  params.push(opts.limit, opts.offset);
  const { rows } = await pool.query(
    `${ADMIN_VIDEO_SELECT.replace("SELECT v.id", "SELECT count(*) OVER () AS total, v.id")}
     ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
     ORDER BY v.created_at DESC
     LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const covers = await coverUrls(rows);
  return {
    total: rows[0] ? Number(rows[0].total) : 0,
    items: rows.map(({ total: _t, body, ...r }) => ({
      ...r,
      excerpt: htmlToText(body).slice(0, 140),
      cover_url: covers.get(r.id) ?? null,
    })),
  };
}

// Categories

export async function listCategories() {
  const { rows } = await pool.query(
    `SELECT c.id, c.name, c.position,
            (SELECT count(*)::int FROM public.community_videos v WHERE v.category_id = c.id) AS video_count
       FROM public.community_video_categories c
      ORDER BY c.position, c.name`,
  );
  return rows;
}

export async function saveCategory(
  input: { id?: string; name: string; position: number },
  actor: Actor,
) {
  try {
    const { rows } = input.id
      ? await pool.query(
          `UPDATE public.community_video_categories SET name = $2, position = $3 WHERE id = $1 RETURNING id`,
          [input.id, input.name, input.position],
        )
      : await pool.query(
          `INSERT INTO public.community_video_categories (name, position) VALUES ($1, $2) RETURNING id`,
          [input.name, input.position],
        );
    if (!rows[0]) throw new Error("Not found");
    await logAudit({
      actorId: actor.userId,
      action: input.id ? "category.update" : "category.create",
      targetType: "video",
      targetId: rows[0].id,
      after: { name: input.name },
      ip: actor.ip,
    });
    return rows[0];
  } catch (e) {
    if ((e as { code?: string }).code === "23505")
      throw new HttpError(409, "A category with this name exists");
    throw e;
  }
}

export async function deleteCategory(id: string, actor: Actor) {
  const { rowCount } = await pool.query(
    `DELETE FROM public.community_video_categories WHERE id = $1`,
    [id],
  );
  if (!rowCount) throw new Error("Not found");
  await logAudit({
    actorId: actor.userId,
    action: "category.delete",
    targetType: "video",
    targetId: id,
    ip: actor.ip,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Members
// ─────────────────────────────────────────────────────────────────────────────

type LibraryRow = {
  id: string;
  post_id: string;
  title: string;
  body: string;
  publish_at: Date;
  duration_seconds: number | null;
  category_id: string | null;
  category_name: string | null;
  cover_path: string | null;
  readable: boolean;
  position_seconds: number | null;
  completed: boolean | null;
  progress_updated_at: Date | null;
};

const LIBRARY_SELECT = `
  SELECT v.id, v.post_id, p.title, p.body, p.publish_at, v.duration_seconds, v.category_id,
         c.name AS category_name, v.cover_path,
         ${readablePostSql("$1", "$2")} AS readable,
         vp.position_seconds, vp.completed, vp.updated_at AS progress_updated_at
    FROM public.community_videos v
    JOIN public.community_posts p ON p.id = v.post_id
    LEFT JOIN public.community_video_categories c ON c.id = v.category_id
    LEFT JOIN public.community_video_progress vp ON vp.video_id = v.id AND vp.user_id = $3
   WHERE v.status = 'ready' AND p.status = 'published' AND p.publish_at <= now()`;

async function shapeLibrary(rows: LibraryRow[]) {
  const covers = await coverUrls(rows.filter((r) => r.readable));
  return rows.map((r) =>
    r.readable
      ? {
          id: r.id,
          post_id: r.post_id,
          title: r.title,
          excerpt: htmlToText(r.body).slice(0, 160),
          publish_at: r.publish_at,
          duration_seconds: r.duration_seconds,
          category_id: r.category_id,
          category_name: r.category_name,
          cover_url: covers.get(r.id) ?? null,
          position_seconds: r.position_seconds ?? 0,
          completed: Boolean(r.completed),
          locked: false as const,
        }
      : {
          id: r.id,
          post_id: r.post_id,
          title: r.title,
          publish_at: r.publish_at,
          duration_seconds: r.duration_seconds,
          category_name: r.category_name,
          locked: true as const,
        },
  );
}

export async function getLibrary(
  access: CommunityAccess,
  opts: { category_id: string | null; q: string; limit: number; offset: number },
) {
  requireCommunityAccess(access);
  const params: unknown[] = [access.cutoff, access.member?.id ?? null, access.userId];
  let extra = "";
  if (opts.category_id) {
    params.push(opts.category_id);
    extra += ` AND v.category_id = $${params.length}`;
  }
  if (opts.q) {
    params.push(`%${opts.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    extra += ` AND p.title ILIKE $${params.length}`;
  }
  params.push(opts.limit + 1, opts.offset);
  const { rows } = await pool.query<LibraryRow>(
    `${LIBRARY_SELECT} ${extra}
      ORDER BY p.publish_at DESC, v.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const { rows: cats } = await pool.query(
    `SELECT c.id, c.name FROM public.community_video_categories c
      WHERE EXISTS (SELECT 1 FROM public.community_videos v
                      JOIN public.community_posts p ON p.id = v.post_id
                     WHERE v.category_id = c.id AND v.status = 'ready'
                       AND p.status = 'published' AND p.publish_at <= now())
      ORDER BY c.position, c.name`,
  );
  return {
    categories: cats,
    items: await shapeLibrary(rows.slice(0, opts.limit)),
    has_more: rows.length > opts.limit,
  };
}

/** Started but not finished, most recent first. */
export async function getContinueWatching(access: CommunityAccess) {
  requireCommunityAccess(access);
  const { rows } = await pool.query<LibraryRow>(
    `${LIBRARY_SELECT}
        AND vp.position_seconds > 5 AND NOT vp.completed
      ORDER BY vp.updated_at DESC
      LIMIT 10`,
    [access.cutoff, access.member?.id ?? null, access.userId],
  );
  return (await shapeLibrary(rows)).filter((r) => !r.locked);
}

/** Video details for the player page (no player URL: that comes from play). */
export async function getMemberVideo(access: CommunityAccess, videoId: string) {
  requireCommunityAccess(access);
  const { rows } = await pool.query<LibraryRow>(`${LIBRARY_SELECT} AND v.id = $4`, [
    access.cutoff,
    access.member?.id ?? null,
    access.userId,
    videoId,
  ]);
  if (!rows[0]) throw new Error("Not found");
  const [shaped] = await shapeLibrary(rows);
  return shaped;
}

export async function startPlayback(
  access: CommunityAccess,
  videoId: string,
  ip: string | null,
  userAgent: string | null,
) {
  requireCommunityAccess(access);
  const { rows } = await pool.query<
    LibraryRow & { provider_video_id: string; email: string | null }
  >(
    `SELECT x.*, v2.provider_video_id, u.email
       FROM (${LIBRARY_SELECT} AND v.id = $4) x
       JOIN public.community_videos v2 ON v2.id = x.id
       JOIN public.users u ON u.id = $3`,
    [access.cutoff, access.member?.id ?? null, access.userId, videoId],
  );
  const v = rows[0];
  if (!v) throw new Error("Not found");
  if (!v.readable) throw new HttpError(403, "This post is locked");

  const start =
    v.position_seconds &&
    !v.completed &&
    (!v.duration_seconds || v.position_seconds < v.duration_seconds - 5)
      ? v.position_seconds
      : 0;

  const settings = await getSettings();
  const sessionId = await withTransaction(async (client) => {
    // Serialise playback starts per member so two devices can't both win
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('playback:' || $1))`, [
      access.userId,
    ]);
    await client.query(
      `UPDATE public.community_playback_sessions
          SET ended_at = now(), ended_reason = 'timeout'
        WHERE user_id = $1 AND ended_at IS NULL
          AND last_seen_at < now() - make_interval(secs => $2)`,
      [access.userId, PLAYBACK_SESSION_TIMEOUT_SECONDS],
    );
    // Keep the newest (max - 1) open sessions; end the rest
    await client.query(
      `UPDATE public.community_playback_sessions
          SET ended_at = now(), ended_reason = 'replaced'
        WHERE id IN (
          SELECT id FROM public.community_playback_sessions
           WHERE user_id = $1 AND ended_at IS NULL
           ORDER BY last_seen_at DESC
           OFFSET $2)`,
      [access.userId, Math.max(0, settings.max_concurrent_streams - 1)],
    );
    const { rows: s } = await client.query<{ id: string }>(
      `INSERT INTO public.community_playback_sessions
         (user_id, video_id, ip, user_agent, last_position, last_report_at)
       VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
      [access.userId, videoId, ip, userAgent?.slice(0, 300) ?? null, start],
    );
    await client.query(
      `INSERT INTO public.community_post_views (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [v.post_id, access.userId],
    );
    return s[0].id;
  });

  const player = bunny.embedUrl(v.provider_video_id);
  return {
    session_id: sessionId,
    player_url: player.url,
    expires: player.expires,
    start_seconds: start,
    watermark: v.email ?? access.userId.slice(0, 8),
    heartbeat_seconds: 15,
  };
}

export async function saveProgress(
  access: CommunityAccess,
  videoId: string,
  input: {
    session_id: string;
    position_seconds: number;
    duration_seconds: number | null;
    ended: boolean;
  },
) {
  const { rows } = await pool.query<{
    ended_at: Date | null;
    ended_reason: string | null;
    video_id: string;
  }>(
    `SELECT ended_at, ended_reason, video_id FROM public.community_playback_sessions
      WHERE id = $1 AND user_id = $2`,
    [input.session_id, access.userId],
  );
  const s = rows[0];
  if (!s || s.video_id !== videoId) throw new Error("Not found");
  if (s.ended_at && s.ended_reason !== "timeout") {
    // Another device took over, or the membership was suspended/revoked
    throw new HttpError(409, "Playback continued on another device");
  }
  if (s.ended_reason === "timeout") {
    // A device that went quiet (sleep, bad network) may resume only if no
    // other device started playing in the meantime.
    const { rows: others } = await pool.query(
      `SELECT 1 FROM public.community_playback_sessions
        WHERE user_id = $1 AND id <> $2 AND ended_at IS NULL LIMIT 1`,
      [access.userId, input.session_id],
    );
    if (others.length) throw new HttpError(409, "Playback continued on another device");
  }

  const { rows: dur } = await pool.query<{ duration_seconds: number | null }>(
    `SELECT duration_seconds FROM public.community_videos WHERE id = $1`,
    [videoId],
  );
  const duration = dur[0]?.duration_seconds || input.duration_seconds || null;
  const position = Math.max(0, Math.floor(input.position_seconds));
  const completed = input.ended || (duration ? position >= duration * COMPLETION_RATIO : false);

  await pool.query(
    `UPDATE public.community_playback_sessions
        SET last_seen_at = now(),
            -- Count forward movement only, and never more than the real time
            -- since the last report (+2 s slack), so pauses and skips don't count
            watched_seconds = watched_seconds + CASE
              WHEN last_position IS NOT NULL AND last_report_at IS NOT NULL AND $2::int > last_position
              THEN LEAST($2::int - last_position,
                         floor(extract(epoch FROM now() - last_report_at))::int + 2)
              ELSE 0 END,
            last_position = $2::int,
            last_report_at = now(),
            ended_at = CASE WHEN ended_reason = 'timeout' THEN NULL ELSE ended_at END,
            ended_reason = CASE WHEN ended_reason = 'timeout' THEN NULL ELSE ended_reason END
      WHERE id = $1`,
    [input.session_id, position],
  );
  // Never lose a completion; keep the latest position for resume
  await pool.query(
    `INSERT INTO public.community_video_progress
       (user_id, video_id, position_seconds, duration_seconds, completed, completed_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 THEN now() END, now())
     ON CONFLICT (user_id, video_id) DO UPDATE SET
       position_seconds = EXCLUDED.position_seconds,
       duration_seconds = COALESCE(EXCLUDED.duration_seconds, community_video_progress.duration_seconds),
       completed = community_video_progress.completed OR EXCLUDED.completed,
       completed_at = COALESCE(community_video_progress.completed_at, EXCLUDED.completed_at),
       updated_at = now()`,
    [access.userId, videoId, position, duration, completed],
  );
  return { completed };
}

export async function endPlayback(access: CommunityAccess, sessionId: string) {
  await pool.query(
    `UPDATE public.community_playback_sessions
        SET ended_at = now(), ended_reason = 'closed'
      WHERE id = $1 AND user_id = $2 AND ended_at IS NULL`,
    [sessionId, access.userId],
  );
}

/** Accounts that played from many IPs in the last 30 days (possible sharing). */
export async function sharingSignals(limit = 20) {
  const { rows } = await pool.query(
    `SELECT s.user_id, u.name, u.email, m.id AS member_id,
            count(DISTINCT s.ip)::int AS ips,
            count(DISTINCT s.user_agent)::int AS devices,
            count(*) FILTER (WHERE s.ended_reason = 'replaced')::int AS replaced,
            max(s.started_at) AS last_play
       FROM public.community_playback_sessions s
       JOIN public.users u ON u.id = s.user_id
       LEFT JOIN public.community_members m ON m.user_id = s.user_id
      WHERE s.started_at > now() - interval '30 days'
      GROUP BY s.user_id, u.name, u.email, m.id
     HAVING count(DISTINCT s.ip) >= 4 OR count(*) FILTER (WHERE s.ended_reason = 'replaced') >= 3
      ORDER BY replaced DESC, ips DESC
      LIMIT $1`,
    [limit],
  );
  return rows;
}

export async function memberPlaybackLog(userId: string) {
  const { rows } = await pool.query(
    `SELECT s.id, s.ip, s.user_agent, s.started_at, s.last_seen_at, s.ended_reason, p.title
       FROM public.community_playback_sessions s
       JOIN public.community_videos v ON v.id = s.video_id
       JOIN public.community_posts p ON p.id = v.post_id
      WHERE s.user_id = $1
      ORDER BY s.started_at DESC
      LIMIT 30`,
    [userId],
  );
  return rows;
}
