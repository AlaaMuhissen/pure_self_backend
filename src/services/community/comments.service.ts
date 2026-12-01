/**
 * @file comments.service.ts
 * @description Comments with one level of replies, comment likes, reports,
 *   the admin moderation queue and comment bans.
 *
 *   Rules:
 *   - Only active members (and admins) can comment or like; banned members
 *     can still read but not comment or like.
 *   - A reply to a reply is attached to the top-level comment, so threads
 *     stay one level deep.
 *   - Staff (admin or specialist) can pin one top-level comment per post; it
 *     is listed first.
 *   - Authors can edit within 15 minutes and delete any time. Deleting or
 *     hiding never removes the row: a removed comment that has replies shows
 *     as a placeholder so the thread still makes sense.
 */
import { pool } from "../../db/supabase";
import { withTransaction } from "../../db/transaction";
import { badRequest, HttpError } from "../../libs/httpError";
import { logAudit } from "./audit.service";
import type { CommunityAccess } from "./entitlement.service";
import type { Actor } from "./members.service";
import { assertCanInteract, assertReadable } from "./posts.service";

export const EDIT_WINDOW_MINUTES = 15;

type CommentRow = {
  id: string;
  post_id: string;
  user_id: string;
  parent_id: string | null;
  body: string;
  status: "visible" | "hidden" | "deleted";
  edited_at: Date | null;
  created_at: Date;
  pinned_at: Date | null;
  author_name: string | null;
  author_image: string | null;
  author_role: string;
  like_count: number;
  liked_by_me: boolean;
  reported_by_me: boolean;
};

const COMMENT_SELECT = `
  SELECT c.id, c.post_id, c.user_id, c.parent_id, c.body, c.status, c.edited_at, c.created_at, c.pinned_at,
         u.name AS author_name, u.profile_image AS author_image, u.role AS author_role,
         (SELECT count(*)::int FROM public.community_comment_likes l WHERE l.comment_id = c.id) AS like_count,
         EXISTS (SELECT 1 FROM public.community_comment_likes l
                  WHERE l.comment_id = c.id AND l.user_id = $2) AS liked_by_me,
         EXISTS (SELECT 1 FROM public.community_comment_reports r
                  WHERE r.comment_id = c.id AND r.reporter_id = $2) AS reported_by_me
    FROM public.community_comments c
    JOIN public.users u ON u.id = c.user_id`;

function shape(c: CommentRow, access: CommunityAccess) {
  const removed = c.status !== "visible";
  const mine = c.user_id === access.userId;
  const ageMin = (Date.now() - c.created_at.getTime()) / 60_000;
  return {
    id: c.id,
    parent_id: c.parent_id,
    // Admins still see what a hidden comment said; members see a placeholder.
    body: removed && !access.isAdmin ? null : c.body,
    status: c.status,
    created_at: c.created_at,
    edited_at: c.edited_at,
    author: {
      name: c.author_name ?? "عضوة",
      image: c.author_image,
      is_admin: c.author_role === "admin",
      is_specialist: c.author_role === "specialist",
      is_me: mine,
    },
    like_count: c.like_count,
    liked_by_me: c.liked_by_me,
    reported_by_me: c.reported_by_me,
    pinned: Boolean(c.pinned_at),
    can_pin: access.isStaff && !removed && c.parent_id === null,
    can_edit: mine && !removed && ageMin <= EDIT_WINDOW_MINUTES,
    can_delete: !removed && (mine || access.isAdmin),
  };
}

/** Top-level comments oldest first (paged), each with all its replies. */
export async function listComments(
  access: CommunityAccess,
  postId: string,
  opts: { limit: number; offset: number },
) {
  await assertReadable(access, postId);

  // Top-level comments that are visible, or removed but with visible replies
  const { rows: top } = await pool.query<CommentRow & { total: string }>(
    `${COMMENT_SELECT}
      WHERE c.post_id = $1 AND c.parent_id IS NULL
        AND (c.status = 'visible' OR $5::boolean OR EXISTS (
              SELECT 1 FROM public.community_comments r
               WHERE r.parent_id = c.id AND r.status = 'visible'))
      ORDER BY (c.pinned_at IS NOT NULL AND c.status = 'visible') DESC, c.created_at ASC
      LIMIT $3 OFFSET $4`,
    [postId, access.userId, opts.limit, opts.offset, access.isAdmin],
  );
  const ids = top.map((t) => t.id);
  const { rows: replies } = ids.length
    ? await pool.query<CommentRow>(
        `${COMMENT_SELECT}
          WHERE c.parent_id = ANY($1::uuid[]) AND (c.status = 'visible' OR $3::boolean)
          ORDER BY c.created_at ASC`,
        [ids, access.userId, access.isAdmin],
      )
    : { rows: [] as CommentRow[] };

  const { rows: count } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.community_comments
      WHERE post_id = $1 AND parent_id IS NULL AND status = 'visible'`,
    [postId],
  );

  const byParent = new Map<string, ReturnType<typeof shape>[]>();
  for (const r of replies) {
    const list = byParent.get(r.parent_id!) ?? [];
    list.push(shape(r, access));
    byParent.set(r.parent_id!, list);
  }
  return {
    total_threads: count[0].n,
    items: top.map((t) => ({ ...shape(t, access), replies: byParent.get(t.id) ?? [] })),
    has_more: top.length === opts.limit,
  };
}

/**
 * The first comments of each post for the feed, the way they read on the post
 * page: pinned first, then oldest first, each followed by its replies, cut
 * at `perPost` comments. Only visible comments; the caller passes only posts
 * the member can read.
 */
export async function previewComments(
  access: CommunityAccess,
  postIds: string[],
  perPost = 3,
): Promise<Map<string, ReturnType<typeof shape>[]>> {
  const out = new Map<string, ReturnType<typeof shape>[]>();
  if (postIds.length === 0) return out;

  const { rows: top } = await pool.query<CommentRow>(
    `SELECT * FROM (
       ${COMMENT_SELECT}
        WHERE c.post_id = ANY($1::uuid[]) AND c.parent_id IS NULL AND c.status = 'visible'
     ) t
     WHERE t.id IN (
       SELECT id FROM (
         SELECT c.id, row_number() OVER (
                  PARTITION BY c.post_id
                  ORDER BY (c.pinned_at IS NOT NULL) DESC, c.created_at ASC) AS n
           FROM public.community_comments c
          WHERE c.post_id = ANY($1::uuid[]) AND c.parent_id IS NULL AND c.status = 'visible'
       ) r WHERE r.n <= $3)
     ORDER BY t.post_id, (t.pinned_at IS NOT NULL) DESC, t.created_at ASC`,
    [postIds, access.userId, perPost],
  );
  const topIds = top.map((t) => t.id);
  const { rows: replies } = topIds.length
    ? await pool.query<CommentRow>(
        `${COMMENT_SELECT}
          WHERE c.parent_id = ANY($1::uuid[]) AND c.status = 'visible'
          ORDER BY c.created_at ASC`,
        [topIds, access.userId],
      )
    : { rows: [] as CommentRow[] };

  const repliesOf = new Map<string, CommentRow[]>();
  for (const r of replies) {
    const list = repliesOf.get(r.parent_id!) ?? [];
    list.push(r);
    repliesOf.set(r.parent_id!, list);
  }
  for (const t of top) {
    const list = out.get(t.post_id) ?? [];
    for (const c of [t, ...(repliesOf.get(t.id) ?? [])]) {
      if (list.length < perPost) list.push(shape(c, access));
    }
    out.set(t.post_id, list);
  }
  return out;
}

async function getComment(id: string, viewer: CommunityAccess) {
  const { rows } = await pool.query<CommentRow>(`${COMMENT_SELECT} WHERE c.id = $1`, [
    id,
    viewer.userId,
  ]);
  if (!rows[0]) throw new Error("Not found");
  return rows[0];
}

export async function createComment(
  access: CommunityAccess,
  postId: string,
  input: { body: string; parent_id?: string | null },
) {
  await assertCanInteract(access);
  const post = await assertReadable(access, postId);
  if (!post.comments_enabled && !access.isStaff)
    throw new HttpError(403, "Comments are closed on this post");

  const body = input.body.trim();
  if (!body) throw badRequest("Comment is empty");

  let parentId: string | null = null;
  if (input.parent_id) {
    const { rows } = await pool.query<{
      id: string;
      post_id: string;
      parent_id: string | null;
      status: string;
    }>(`SELECT id, post_id, parent_id, status FROM public.community_comments WHERE id = $1`, [
      input.parent_id,
    ]);
    const parent = rows[0];
    if (!parent || parent.post_id !== postId) throw badRequest("Invalid reply target");
    parentId = parent.parent_id ?? parent.id; // keep threads one level deep
  }

  const { rows } = await pool.query<{ id: string }>(
    `INSERT INTO public.community_comments (post_id, user_id, parent_id, body)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [postId, access.userId, parentId, body],
  );
  return shape(await getComment(rows[0].id, access), access);
}

export async function editComment(access: CommunityAccess, id: string, body: string) {
  const c = await getComment(id, access);
  if (c.user_id !== access.userId) throw new HttpError(403, "Forbidden");
  if (c.status !== "visible") throw new Error("Not found");
  if ((Date.now() - c.created_at.getTime()) / 60_000 > EDIT_WINDOW_MINUTES) {
    throw new HttpError(409, "Comments can only be edited in the first 15 minutes");
  }
  await assertCanInteract(access);
  const text = body.trim();
  if (!text) throw badRequest("Comment is empty");
  await pool.query(
    `UPDATE public.community_comments SET body = $2, edited_at = now() WHERE id = $1`,
    [id, text],
  );
  return shape(await getComment(id, access), access);
}

export async function deleteOwnComment(access: CommunityAccess, id: string) {
  const c = await getComment(id, access);
  const mine = c.user_id === access.userId;
  if (!mine && !access.isAdmin) throw new HttpError(403, "Forbidden");
  if (c.status === "deleted") return;
  await withTransaction(async (client) => {
    await client.query(
      `UPDATE public.community_comments SET status = 'deleted', pinned_at = NULL, pinned_by = NULL WHERE id = $1`,
      [id],
    );
    if (!mine) {
      await client.query(
        `UPDATE public.community_comment_reports SET resolved_at = now(), resolved_by = $2
          WHERE comment_id = $1 AND resolved_at IS NULL`,
        [id, access.userId],
      );
      await logAudit(
        {
          actorId: access.userId,
          action: "comment.delete",
          targetType: "comment",
          targetId: id,
          before: { body: c.body, author: c.author_name },
        },
        client,
      );
    }
  });
}

export async function setCommentLike(access: CommunityAccess, id: string, liked: boolean) {
  await assertCanInteract(access);
  const c = await getComment(id, access);
  if (c.status !== "visible") throw new Error("Not found");
  await assertReadable(access, c.post_id);
  if (liked) {
    await pool.query(
      `INSERT INTO public.community_comment_likes (comment_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [id, access.userId],
    );
  } else {
    await pool.query(
      `DELETE FROM public.community_comment_likes WHERE comment_id = $1 AND user_id = $2`,
      [id, access.userId],
    );
  }
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM public.community_comment_likes WHERE comment_id = $1`,
    [id],
  );
  return { liked, like_count: rows[0].n };
}

export async function reportComment(access: CommunityAccess, id: string, reason: string | null) {
  const c = await getComment(id, access);
  if (c.status !== "visible") throw new Error("Not found");
  if (c.user_id === access.userId) throw badRequest("You can't report your own comment");
  await assertReadable(access, c.post_id);
  await pool.query(
    `INSERT INTO public.community_comment_reports (comment_id, reporter_id, reason)
     VALUES ($1, $2, $3)
     ON CONFLICT (comment_id, reporter_id) DO UPDATE SET reason = EXCLUDED.reason, created_at = now(),
       resolved_at = NULL, resolved_by = NULL`,
    [id, access.userId, reason],
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin moderation
// ─────────────────────────────────────────────────────────────────────────────

export async function listModeration(opts: {
  filter: "reported" | "hidden" | "recent";
  limit: number;
  offset: number;
}) {
  const where =
    opts.filter === "reported"
      ? `EXISTS (SELECT 1 FROM public.community_comment_reports r WHERE r.comment_id = c.id AND r.resolved_at IS NULL)`
      : opts.filter === "hidden"
        ? `c.status = 'hidden'`
        : `c.status = 'visible'`;
  const { rows } = await pool.query(
    `SELECT c.id, c.body, c.status, c.created_at, c.edited_at, c.parent_id, c.hidden_reason,
            c.user_id, u.name AS author_name, u.email AS author_email, u.role AS author_role,
            p.id AS post_id, p.title AS post_title,
            m.id AS member_id,
            (SELECT count(*)::int FROM public.community_comment_reports r
              WHERE r.comment_id = c.id AND r.resolved_at IS NULL) AS open_reports,
            (SELECT json_agg(json_build_object('reason', r.reason, 'reporter', ru.name, 'created_at', r.created_at)
                             ORDER BY r.created_at DESC)
               FROM public.community_comment_reports r
               JOIN public.users ru ON ru.id = r.reporter_id
              WHERE r.comment_id = c.id AND r.resolved_at IS NULL) AS reports,
            EXISTS (SELECT 1 FROM public.community_bans b
                     WHERE b.user_id = c.user_id AND b.lifted_at IS NULL
                       AND (b.until IS NULL OR b.until > now())) AS author_banned,
            count(*) OVER () AS total
       FROM public.community_comments c
       JOIN public.users u ON u.id = c.user_id
       JOIN public.community_posts p ON p.id = c.post_id
       LEFT JOIN public.community_members m ON m.user_id = c.user_id
      WHERE ${where}
      ORDER BY ${opts.filter === "reported" ? "open_reports DESC, " : ""}c.created_at DESC
      LIMIT $1 OFFSET $2`,
    [opts.limit, opts.offset],
  );
  const total = rows[0] ? Number(rows[0].total) : 0;
  return { total, items: rows.map(({ total: _t, ...r }) => r) };
}

export async function moderateComment(
  id: string,
  action: "hide" | "restore" | "delete" | "dismiss",
  reason: string | null,
  actor: Actor,
) {
  await withTransaction(async (client) => {
    const { rows } = await client.query<{ status: string; body: string; user_id: string }>(
      `SELECT status, body, user_id FROM public.community_comments WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const c = rows[0];
    if (!c) throw new Error("Not found");

    if (action === "hide") {
      await client.query(
        `UPDATE public.community_comments SET status = 'hidden', hidden_by = $2, hidden_reason = $3,
                pinned_at = NULL, pinned_by = NULL WHERE id = $1`,
        [id, actor.userId, reason],
      );
    } else if (action === "restore") {
      await client.query(
        `UPDATE public.community_comments SET status = 'visible', hidden_by = NULL, hidden_reason = NULL WHERE id = $1`,
        [id],
      );
    } else if (action === "delete") {
      await client.query(
        `UPDATE public.community_comments SET status = 'deleted', pinned_at = NULL, pinned_by = NULL WHERE id = $1`,
        [id],
      );
    }
    // Every moderation decision closes the open reports on that comment
    await client.query(
      `UPDATE public.community_comment_reports SET resolved_at = now(), resolved_by = $2
        WHERE comment_id = $1 AND resolved_at IS NULL`,
      [id, actor.userId],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: `comment.${action}`,
        targetType: "comment",
        targetId: id,
        before: { status: c.status, body: c.body },
        after: { reason },
        ip: actor.ip,
      },
      client,
    );
  });
}

export async function listBans() {
  const { rows } = await pool.query(
    `SELECT b.id, b.user_id, b.reason, b.until, b.created_at, u.name, u.email, cu.name AS created_by_name
       FROM public.community_bans b
       JOIN public.users u ON u.id = b.user_id
       LEFT JOIN public.users cu ON cu.id = b.created_by
      WHERE b.lifted_at IS NULL AND (b.until IS NULL OR b.until > now())
      ORDER BY b.created_at DESC`,
  );
  return rows;
}

export async function banUser(
  userId: string,
  input: { reason: string; until: Date | null },
  actor: Actor,
) {
  if (input.until && input.until <= new Date())
    throw badRequest("The ban end must be in the future");
  return withTransaction(async (client) => {
    const { rows: u } = await client.query<{ role: string }>(
      `SELECT role FROM public.users WHERE id = $1`,
      [userId],
    );
    if (!u[0]) throw new Error("User not found");
    if (u[0].role === "admin") throw badRequest("Admins can't be banned");
    // One active ban per user: lift the old one before adding the new one
    await client.query(
      `UPDATE public.community_bans SET lifted_at = now(), lifted_by = $2
        WHERE user_id = $1 AND lifted_at IS NULL`,
      [userId, actor.userId],
    );
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO public.community_bans (user_id, reason, until, created_by)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [userId, input.reason, input.until, actor.userId],
    );
    const { rows: m } = await client.query<{ id: string }>(
      `SELECT id FROM public.community_members WHERE user_id = $1`,
      [userId],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.ban",
        targetType: m[0] ? "member" : "user",
        targetId: m[0]?.id ?? userId,
        after: { reason: input.reason, until: input.until },
        ip: actor.ip,
      },
      client,
    );
    return { id: rows[0].id };
  });
}

export async function liftBan(banId: string, actor: Actor) {
  await withTransaction(async (client) => {
    const { rows } = await client.query<{ user_id: string }>(
      `UPDATE public.community_bans SET lifted_at = now(), lifted_by = $2
        WHERE id = $1 AND lifted_at IS NULL
        RETURNING user_id`,
      [banId, actor.userId],
    );
    if (!rows[0]) throw new Error("Not found");
    const { rows: m } = await client.query<{ id: string }>(
      `SELECT id FROM public.community_members WHERE user_id = $1`,
      [rows[0].user_id],
    );
    await logAudit(
      {
        actorId: actor.userId,
        action: "member.unban",
        targetType: m[0] ? "member" : "user",
        targetId: m[0]?.id ?? rows[0].user_id,
        ip: actor.ip,
      },
      client,
    );
  });
}

/** Active ban for one user, for the member panel. */
export async function getActiveBan(userId: string) {
  const { rows } = await pool.query(
    `SELECT id, reason, until, created_at FROM public.community_bans
      WHERE user_id = $1 AND lifted_at IS NULL AND (until IS NULL OR until > now())
      ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}

/**
 * Pins (or unpins) a top-level comment. Staff only. Pinning replaces the
 * post's previous pin, so there is never more than one.
 */
export async function setCommentPin(access: CommunityAccess, id: string, pinned: boolean) {
  if (!access.isStaff) throw new HttpError(403, "Forbidden");
  const c = await getComment(id, access);
  if (c.parent_id) throw badRequest("Only top-level comments can be pinned");
  if (pinned && c.status !== "visible") throw new Error("Not found");
  await withTransaction(async (client) => {
    if (pinned) {
      await client.query(
        `UPDATE public.community_comments SET pinned_at = NULL, pinned_by = NULL
          WHERE post_id = $1 AND pinned_at IS NOT NULL AND id <> $2`,
        [c.post_id, id],
      );
      await client.query(
        `UPDATE public.community_comments SET pinned_at = COALESCE(pinned_at, now()), pinned_by = $2 WHERE id = $1`,
        [id, access.userId],
      );
    } else {
      await client.query(
        `UPDATE public.community_comments SET pinned_at = NULL, pinned_by = NULL WHERE id = $1`,
        [id],
      );
    }
    await logAudit(
      {
        actorId: access.userId,
        action: pinned ? "comment.pin" : "comment.unpin",
        targetType: "comment",
        targetId: id,
        after: { post_id: c.post_id },
      },
      client,
    );
  });
  return { pinned };
}
