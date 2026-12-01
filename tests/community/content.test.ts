import assert from "node:assert/strict";
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const posts = await import("../../src/services/community/posts.service");
  const comments = await import("../../src/services/community/comments.service");
  const members = await import("../../src/services/community/members.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { sanitizePostHtml, htmlToText } = await import("../../src/libs/sanitize");
  const { isCommunityPath } = await import("../../src/services/community/storage.service");

  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_bans; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL; DELETE FROM users");
  const mk = async (c: string, name: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$2,$3,$4) RETURNING id", [c, name, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "Admin", "admin"), a = await mk("a", "Active"), e = await mk("e", "Expired"), o = await mk("o", "Outsider");
  const actor = { userId: admin, ip: null };

  // Sanitizer
  const dirty = `<h1>T</h1><p onclick="x()">Hi <b>b</b> <script>alert(1)</script><a href="javascript:alert(1)">bad</a> <a href="https://ok.com">ok</a></p><img src=x onerror=alert(1)>`;
  const clean = sanitizePostHtml(dirty);
  assert.ok(!/script|onclick|onerror|javascript|<img/.test(clean), clean);
  assert.ok(clean.includes('<h2>T</h2>') && clean.includes('<strong>b</strong>') && clean.includes('rel="noopener noreferrer nofollow"'), clean);
  assert.equal(htmlToText("<p>a</p><p>b</p>"), "a b");
  assert.ok(isCommunityPath("posts/2026-11/0b6f4b1e-1111-4222-8333-444455556666.jpg"));
  assert.ok(!isCommunityPath("../secret.pdf") && !isCommunityPath("posts/2026-11/x.jpg"));

  // Members: active one; expired one whose period ended 10 days ago
  for (const [u, start, end] of [[a, -5, 25], [e, -40, -10]] as const) {
    const { id } = await members.addMemberByEmail(`${u === a ? "a" : "e"}@x.com`, actor);
    await members.recordPayment(id, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() + start * 864e5), ends_at: new Date(Date.now() + end * 864e5) }, actor);
  }
  await pool.query("UPDATE community_members SET status='expired' WHERE user_id=$1", [e]);

  // Posts: old (20d), new (2d), pinned announcement (1d), draft, scheduled future, scheduled past
  const P = (title: string, extra: any = {}) => posts.createPost({ type: "post", title, body: "<p>body</p>", status: "published", pinned: false, comments_enabled: true, notify_on_publish: true, media: [], ...extra }, actor);
  const old = await P("old", { publish_at: new Date(Date.now() - 20 * 864e5) });
  const recent = await P("recent", { publish_at: new Date(Date.now() - 2 * 864e5) });
  const ann = await P("announce", { type: "announcement", pinned: true, publish_at: new Date(Date.now() - 864e5) });
  await P("draft", { status: "draft" });
  const fut = await P("future", { status: "scheduled", publish_at: new Date(Date.now() + 864e5) });
  assert.equal(fut.status, "scheduled");
  const pubFuture = await P("pub-future", { status: "published", publish_at: new Date(Date.now() + 864e5) });
  assert.equal(pubFuture.status, "scheduled", "published with a future time becomes scheduled");
  const schedPast = await P("sched-past", { status: "scheduled", publish_at: new Date(Date.now() - 1000) });
  assert.equal(schedPast.status, "published", "scheduled in the past publishes now");
  await assert.rejects(P("x", { status: "scheduled", publish_at: null }), /publish time/);
  await assert.rejects(P("x", { media: [{ storage_path: "../etc/passwd", kind: "file" }] }), /Invalid file/);

  // Feed for active: pinned first, then newest; drafts and future hidden
  const A = await getCommunityAccess(a);
  let f = await posts.getFeed(A, { limit: 10, type: "all" });
  assert.deepEqual(f.pinned.map((p: any) => p.title), ["announce"]);
  assert.deepEqual(f.items.map((p: any) => p.title), ["sched-past", "recent", "old"]);
  assert.ok(f.items.every((p: any) => !p.locked && p.body === "<p>body</p>"));

  // Paging with cursor
  f = await posts.getFeed(A, { limit: 2, type: "all" });
  assert.equal(f.items.length, 2); assert.ok(f.next_cursor);
  const f2 = await posts.getFeed(A, { limit: 2, type: "all", cursor: f.next_cursor! });
  assert.deepEqual(f2.items.map((p: any) => p.title), ["old"]); assert.equal(f2.pinned.length, 0); assert.equal(f2.next_cursor, null);
  await assert.rejects(posts.getFeed(A, { limit: 2, type: "all", cursor: "garbage" }), /Invalid cursor/);

  // Expired member: old readable, newer ones locked (no body); pinned list only readable
  const E = await getCommunityAccess(e);
  f = await posts.getFeed(E, { limit: 10, type: "all" });
  assert.equal(f.pinned.length, 0);
  const byTitle = Object.fromEntries(f.items.map((p: any) => [p.title, p]));
  assert.equal(byTitle.old.locked, false); assert.equal(byTitle.recent.locked, true); assert.equal(byTitle.announce.locked, true);
  assert.equal(byTitle.recent.body, undefined);
  const lockedPost = await posts.getMemberPost(E, recent.id);
  assert.equal(lockedPost.locked, true); assert.equal((lockedPost as any).body, undefined);

  // Outsider: no access at all
  const O = await getCommunityAccess(o);
  await assert.rejects(posts.getFeed(O, { limit: 10, type: "all" }), /membership required/);

  // Views recorded once
  await posts.getMemberPost(A, old.id); await posts.getMemberPost(A, old.id);
  assert.equal((await posts.getAdminPost(old.id)).view_count, 1);

  // Likes
  let l = await posts.setPostLike(A, old.id, true); assert.equal(l.like_count, 1);
  l = await posts.setPostLike(A, old.id, true); assert.equal(l.like_count, 1, "idempotent");
  await assert.rejects(posts.setPostLike(E, old.id, true), /active members/);
  l = await posts.setPostLike(A, old.id, false); assert.equal(l.like_count, 0);
  const adminAccess = await getCommunityAccess(admin);
  await assert.rejects(posts.setPostLike(A, (await posts.getAdminPost(fut.id)).id, true), /locked|Not found/);

  // Comments: thread one level deep
  const c1 = await comments.createComment(A, old.id, { body: "  first  " });
  assert.equal(c1.body, "first"); assert.equal(c1.can_edit, true);
  const r1 = await comments.createComment(adminAccess, old.id, { body: "admin reply", parent_id: c1.id });
  assert.equal(r1.parent_id, c1.id); assert.equal(r1.author.is_admin, true);
  const r2 = await comments.createComment(A, old.id, { body: "reply to reply", parent_id: r1.id });
  assert.equal(r2.parent_id, c1.id, "reply to a reply attaches to the top-level comment");
  await assert.rejects(comments.createComment(A, old.id, { body: "x", parent_id: (await comments.createComment(A, recent.id, { body: "other post" })).id }), /reply target/);
  await assert.rejects(comments.createComment(E, old.id, { body: "x" }), /active members/);

  let list = await comments.listComments(A, old.id, { limit: 30, offset: 0 });
  assert.equal(list.items.length, 1); assert.equal(list.items[0].replies.length, 2);

  // Edit window and permissions
  const edited = await comments.editComment(A, c1.id, "first (edited)"); assert.ok(edited.edited_at);
  await assert.rejects(comments.editComment(adminAccess, c1.id, "hack"), /Forbidden/);
  await pool.query("UPDATE community_comments SET created_at = now() - interval '20 minutes' WHERE id=$1", [c1.id]);
  await assert.rejects(comments.editComment(A, c1.id, "late"), /15 minutes/);

  // Comment likes and reports
  const cl = await comments.setCommentLike(A, r1.id, true); assert.equal(cl.like_count, 1);
  await assert.rejects(comments.reportComment(A, c1.id, null), /own comment/);
  await comments.reportComment(A, r1.id, "test");
  let mod = await comments.listModeration({ filter: "reported", limit: 50, offset: 0 });
  assert.equal(mod.total, 1); assert.equal(mod.items[0].open_reports, 1);

  // Moderation: hide top-level with visible replies => placeholder for members
  await comments.moderateComment(c1.id, "hide", "spam", actor);
  list = await comments.listComments(A, old.id, { limit: 30, offset: 0 });
  assert.equal(list.items[0].status, "hidden"); assert.equal(list.items[0].body, null); assert.equal(list.items[0].replies.length, 2);
  const adminList = await comments.listComments(adminAccess, old.id, { limit: 30, offset: 0 });
  assert.equal(adminList.items[0].body, "first (edited)", "admin still sees hidden text");
  await comments.moderateComment(r1.id, "dismiss", null, actor);
  mod = await comments.listModeration({ filter: "reported", limit: 50, offset: 0 }); assert.equal(mod.total, 0);
  await comments.moderateComment(c1.id, "restore", null, actor);

  // Member deletes own reply; hidden from list
  await comments.deleteOwnComment(A, r2.id);
  list = await comments.listComments(A, old.id, { limit: 30, offset: 0 });
  assert.equal(list.items[0].replies.length, 1);
  await assert.rejects(comments.deleteOwnComment(E, r1.id), /Forbidden/);

  // Comments disabled
  await posts.updatePost(recent.id, { type: "post", title: "recent", body: "<p>b</p>", status: "published", pinned: false, comments_enabled: false, notify_on_publish: true, media: [] }, actor);
  await assert.rejects(comments.createComment(A, recent.id, { body: "x" }), /closed/);
  await comments.createComment(adminAccess, recent.id, { body: "admin can still comment" });

  // Bans
  await comments.banUser(a, { reason: "rude", until: null }, actor);
  await assert.rejects(comments.createComment(A, old.id, { body: "x" }), /right now/);
  await assert.rejects(posts.setPostLike(A, old.id, true), /right now/);
  assert.ok((await posts.getFeed(A, { limit: 10, type: "all" })).items.length > 0, "banned can still read");
  await assert.rejects(comments.banUser(admin, { reason: "x", until: null }, actor), /Admins/);
  await assert.rejects(comments.banUser(a, { reason: "x", until: new Date(Date.now() - 1000) }, actor), /future/);
  const bans = await comments.listBans(); assert.equal(bans.length, 1);
  await comments.liftBan(bans[0].id, actor);
  await comments.createComment(A, old.id, { body: "back" });
  await comments.banUser(a, { reason: "temp", until: new Date(Date.now() + 1000) }, actor);
  await new Promise(r => setTimeout(r, 1200));
  await comments.createComment(A, old.id, { body: "ban expired" });

  // Grants: expired member gets one locked post
  const em = (await pool.query("select id from community_members where user_id=$1", [e])).rows[0].id;
  const grantable = await posts.listGrantablePosts(em);
  assert.ok(grantable.some((g: any) => g.id === recent.id));
  await posts.setGrant(em, recent.id, true, actor);
  assert.equal((await posts.getMemberPost(await getCommunityAccess(e), recent.id)).locked, false);
  await posts.setGrant(em, recent.id, false, actor);
  assert.equal((await posts.getMemberPost(await getCommunityAccess(e), recent.id)).locked, true);

  // Admin list, update keeps pinned_at, archive hides from feed, delete
  const al = await posts.listAdminPosts({ status: "all", type: "all", q: "", limit: 50, offset: 0 });
  assert.equal(al.items[0].pinned, true); assert.ok(al.items.find((p: any) => p.title === "draft"));
  assert.equal(al.items.find((p: any) => p.title === "old").excerpt, "body");
  await posts.updatePost(old.id, { type: "post", title: "old", body: "<p>b</p>", status: "archived", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, actor);
  f = await posts.getFeed(A, { limit: 10, type: "all" });
  assert.ok(!f.items.some((p: any) => p.title === "old"));
  await posts.deletePost(old.id, actor);
  await assert.rejects(posts.getAdminPost(old.id), /Not found/);

  // Jobs publish due scheduled posts
  await pool.query("UPDATE community_posts SET publish_at = now() - interval '1 second' WHERE id=$1", [fut.id]);
  const { runCommunityJobs } = await import("../../src/services/community/jobs.service");
  const j = await runCommunityJobs(); assert.ok(j.publishedPostIds.includes(fut.id));

  const audit = await pool.query("select action, count(*)::int n from community_audit_log group by action order by action");
  console.log(audit.rows.map((r: any) => `${r.action}:${r.n}`).join(" "));
  console.log("ALL CONTENT TESTS PASSED");
  await pool.end();
})().catch(async (e) => { console.error(e); process.exit(1); });
