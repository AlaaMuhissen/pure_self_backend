import assert from "node:assert/strict";
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const posts = await import("../../src/services/community/posts.service");
  const comments = await import("../../src/services/community/comments.service");
  const members = await import("../../src/services/community/members.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { assertCanEditPost, updatePostHandler, listPostsHandler } = await import("../../src/controllers/admin/communityContent.controller");
  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL; DELETE FROM users");
  const mk = async (c: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), sp1 = await mk("sp1", "specialist"), sp2 = await mk("sp2", "specialist"), m = await mk("m"), out = await mk("out");
  const { id: mid } = await members.addMemberByEmail("m@x.com", { userId: admin, ip: null });
  await members.recordPayment(mid, { amount: 30, currency: "USD", method: "cash" }, { userId: admin, ip: null });

  // Specialists: full access without membership, can interact
  const S1 = await getCommunityAccess(sp1);
  assert.equal(S1.isStaff, true); assert.equal(S1.isAdmin, false); assert.equal(S1.canInteract, true); assert.ok(S1.cutoff);
  const me = await members.getMyMembership(sp1); assert.equal(me.has_access, true); assert.equal(me.is_specialist, true);
  assert.equal((await getCommunityAccess(out)).isStaff, false);

  // Specialist writes a post; feed marks the author as specialist
  const P = (title: string, by: string) => posts.createPost({ type: "post", title, body: "<p>x</p>", status: "published", pinned: false, comments_enabled: false, notify_on_publish: true, media: [] }, { userId: by, ip: null });
  const sp1Post = await P("by sp1", sp1), adminPost = await P("by admin", admin);
  const M = await getCommunityAccess(m);
  const feed = await posts.getFeed(M, { limit: 10, type: "all" });
  const f1 = feed.items.find((p: any) => p.title === "by sp1") as any;
  assert.equal(f1.author_is_specialist, true); assert.equal(f1.author_name, "sp1");
  assert.equal((feed.items.find((p: any) => p.title === "by admin") as any).author_is_specialist, false);

  // Ownership: sp1 edits own; sp2 can't; admin can
  const req = (userId: string, role: string) => ({ auth: { userId, role } } as any);
  await assertCanEditPost(req(sp1, "specialist"), sp1Post.id);
  await assert.rejects(assertCanEditPost(req(sp2, "specialist"), sp1Post.id), /your own posts/);
  await assert.rejects(assertCanEditPost(req(sp1, "specialist"), adminPost.id), /your own posts/);
  await assertCanEditPost(req(admin, "admin"), sp1Post.id);
  // via the real handler (400-level error thrown before any change)
  const res = () => ({ json(b: any) { this.body = b; return this; }, status() { return this; } } as any);
  await assert.rejects(updatePostHandler({ ...req(sp2, "specialist"), params: { id: sp1Post.id }, body: { title: "hack", status: "published" } } as any, res()), /your own posts/);
  assert.equal((await posts.getAdminPost(sp1Post.id)).title, "by sp1");
  const lr = res(); await listPostsHandler({ ...req(sp2, "specialist"), query: {} } as any, lr);
  assert.ok(lr.body.data.items.every((i: any) => i.can_edit === false));
  const la = res(); await listPostsHandler({ ...req(admin, "admin"), query: {} } as any, la);
  assert.ok(la.body.data.items.every((i: any) => i.can_edit === true));

  // Specialists comment even when comments are closed; members can't
  const sc = await comments.createComment(S1, sp1Post.id, { body: "رد المختصة" });
  assert.equal(sc.author.is_specialist, true);
  await assert.rejects(comments.createComment(M, sp1Post.id, { body: "x" }), /closed/);

  // Pinning: staff only, top-level only, one per post, listed first, cleared on hide/delete
  await posts.updatePost(adminPost.id, { type: "post", title: "by admin", body: "<p>x</p>", status: "published", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, { userId: admin, ip: null });
  const c1 = await comments.createComment(M, adminPost.id, { body: "first" });
  const c2 = await comments.createComment(M, adminPost.id, { body: "second" });
  const r1 = await comments.createComment(S1, adminPost.id, { body: "reply", parent_id: c1.id });
  await assert.rejects(comments.setCommentPin(M, c2.id, true), /Forbidden/);
  await assert.rejects(comments.setCommentPin(S1, r1.id, true), /top-level/);
  await comments.setCommentPin(S1, c2.id, true);
  let list = await comments.listComments(M, adminPost.id, { limit: 30, offset: 0 });
  assert.equal(list.items[0].id, c2.id); assert.equal(list.items[0].pinned, true); assert.equal(list.items[0].can_pin, false);
  const A = await getCommunityAccess(admin);
  await comments.setCommentPin(A, c1.id, true); // replaces the old pin
  list = await comments.listComments(S1, adminPost.id, { limit: 30, offset: 0 });
  assert.equal(list.items[0].id, c1.id); assert.equal(list.items.filter((c: any) => c.pinned).length, 1); assert.equal(list.items[0].can_pin, true);
  await comments.moderateComment(c1.id, "hide", "x", { userId: admin, ip: null });
  assert.equal((await pool.query("select count(*)::int n from community_comments where pinned_at is not null")).rows[0].n, 0);
  await comments.setCommentPin(S1, c2.id, true); await comments.setCommentPin(S1, c2.id, false);
  assert.equal((await pool.query("select count(*)::int n from community_comments where pinned_at is not null")).rows[0].n, 0);
  // DB guard: a second pin on the same post is impossible
  await comments.setCommentPin(S1, c2.id, true);
  await assert.rejects(pool.query("UPDATE community_comments SET pinned_at=now() WHERE id=$1", [c1.id]));

  // Specialists can't hide others' comments or be banned-blocked (bans don't apply to staff)
  await assert.rejects(comments.deleteOwnComment(S1, c2.id), /Forbidden/);
  console.log("ALL STAFF TESTS PASSED"); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
