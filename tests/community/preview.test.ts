import assert from "node:assert/strict";
// The first comments shown under each post in the feed: order, limits,
// replies, likes, removed comments, and locked posts.
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const posts = await import("../../src/services/community/posts.service");
  const comments = await import("../../src/services/community/comments.service");
  const members = await import("../../src/services/community/members.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { feedHandler } = await import("../../src/controllers/communityContent.controller");

  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL; DELETE FROM users");
  const mk = async (c: string, name: string, role = "user") =>
    (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$2,$3,$4) RETURNING id", [c, name, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "آلاء", "admin");
  const reem = await mk("reem", "ريم سالم");
  const noor = await mk("noor", "نور حسن");
  const exp = await mk("exp", "منتهية");
  const actor = { userId: admin, ip: null };

  for (const [u, email, start, end] of [[reem, "reem@x.com", -5, 25], [noor, "noor@x.com", -5, 25], [exp, "exp@x.com", -40, -10]] as const) {
    const { id } = await members.addMemberByEmail(email, actor);
    await members.recordPayment(id, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() + start * 864e5), ends_at: new Date(Date.now() + end * 864e5) }, actor);
    void u;
  }
  await pool.query("UPDATE community_members SET status='expired' WHERE user_id=$1", [exp]);

  const P = (title: string, daysAgo: number) =>
    posts.createPost({ type: "post", title, body: "<p>b</p>", status: "published", pinned: false, comments_enabled: true, notify_on_publish: false, media: [], publish_at: new Date(Date.now() - daysAgo * 864e5) }, actor);
  const busy = await P("busy", 1);
  const quiet = await P("quiet", 2);
  const empty = await P("empty", 3);
  const oldPost = await P("old", 20); // readable by the expired member too

  const R = await getCommunityAccess(reem), N = await getCommunityAccess(noor), A = await getCommunityAccess(admin);
  const at = (c: { id: string }, minAgo: number) =>
    pool.query("UPDATE community_comments SET created_at = now() - make_interval(mins => $2) WHERE id = $1", [c.id, minAgo]);

  // busy: 4 top-level comments; the newest one is pinned; one has 2 replies; one is hidden
  const c1 = await comments.createComment(R, busy.id, { body: "أول تعليق" }); await at(c1, 50);
  const r1 = await comments.createComment(A, busy.id, { body: "ردّ الفريق", parent_id: c1.id }); await at(r1, 45);
  const r2 = await comments.createComment(N, busy.id, { body: "ردّ ثانٍ", parent_id: c1.id }); await at(r2, 44);
  const c2 = await comments.createComment(N, busy.id, { body: "تعليق ثانٍ" }); await at(c2, 40);
  const hidden = await comments.createComment(N, busy.id, { body: "مخفي" }); await at(hidden, 30);
  await comments.moderateComment(hidden.id, "hide", null, actor);
  const c4 = await comments.createComment(R, busy.id, { body: "تعليق مثبّت" }); await at(c4, 10);
  await comments.setCommentPin(A, c4.id, true);
  await comments.setCommentLike(N, c1.id, true);
  await comments.setCommentLike(A, c1.id, true);

  // quiet: one comment; old: one comment
  await comments.createComment(N, quiet.id, { body: "وحيد" });
  await comments.createComment(R, oldPost.id, { body: "قديم" });

  const map = await comments.previewComments(R, [busy.id, quiet.id, empty.id]);
  const busyPrev = map.get(busy.id)!;
  // Pinned first, then oldest with its replies in order, cut at 3; the hidden one never shows
  assert.deepEqual(busyPrev.map((c) => c.body), ["تعليق مثبّت", "أول تعليق", "ردّ الفريق"]);
  assert.equal(busyPrev[0].pinned, true);
  assert.equal(busyPrev[1].like_count, 2);
  assert.equal(busyPrev[1].liked_by_me, false);
  assert.equal(busyPrev[2].parent_id, c1.id);
  assert.equal(busyPrev[2].author.is_admin, true);
  assert.ok(busyPrev.every((c) => c.body !== "مخفي"));
  assert.deepEqual(map.get(quiet.id)!.map((c) => c.body), ["وحيد"]);
  assert.equal(map.get(empty.id), undefined);

  // liked_by_me is per viewer
  const forNoor = await comments.previewComments(N, [busy.id]);
  assert.equal(forNoor.get(busy.id)![1].liked_by_me, true);

  // A smaller limit and an empty request
  assert.equal((await comments.previewComments(R, [busy.id], 1)).get(busy.id)!.length, 1);
  assert.equal((await comments.previewComments(R, [])).size, 0);

  // Through the feed handler: readable posts carry previews, locked posts carry none
  const call = async (userId: string) => {
    let body: any;
    const res: any = { json: (b: any) => { body = b; return res; }, status: () => res };
    await feedHandler({ auth: { userId }, query: {} } as any, res);
    return body.data;
  };
  const feed = await call(reem);
  const byTitle = (d: any, t: string) => [...d.pinned, ...d.items].find((p: any) => p.title === t);
  assert.deepEqual(byTitle(feed, "busy").preview_comments.map((c: any) => c.body), ["تعليق مثبّت", "أول تعليق", "ردّ الفريق"]);
  assert.deepEqual(byTitle(feed, "empty").preview_comments, []);

  const expFeed = await call(exp);
  const lockedBusy = byTitle(expFeed, "busy");
  assert.equal(lockedBusy.locked, true);
  assert.deepEqual(lockedBusy.preview_comments, [], "a locked post never shows its comments");
  assert.deepEqual(byTitle(expFeed, "old").preview_comments.map((c: any) => c.body), ["قديم"]);

  console.log("ALL PREVIEW TESTS PASSED");
  await pool.end();
})().catch((err) => { console.error(err); process.exit(1); });
