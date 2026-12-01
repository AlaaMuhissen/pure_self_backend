import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
process.env.BUNNY_STREAM_API_KEY = "api-key-123";
process.env.BUNNY_STREAM_LIBRARY_ID = "4242";
process.env.BUNNY_STREAM_TOKEN_KEY = "token-key-xyz";
process.env.BUNNY_STREAM_WEBHOOK_SECRET = "readonly-secret";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

// ── Fake Bunny API ──
const bunnyVideos = new Map<string, { status: number; length: number; encodeProgress: number }>();
const calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input);
  if (!url.startsWith("https://video.bunnycdn.com/")) return realFetch(input, init);
  assert.equal(init.headers.AccessKey, "api-key-123");
  calls.push(`${init.method ?? "GET"} ${url.replace("https://video.bunnycdn.com", "")}`);
  const m = url.match(/\/library\/4242\/videos(?:\/([^/?]+))?$/);
  if (!m) return new Response("nope", { status: 404 });
  if ((init.method ?? "GET") === "POST" && !m[1]) {
    const guid = crypto.randomUUID();
    bunnyVideos.set(guid, { status: 6, length: 0, encodeProgress: 0 });
    return Response.json({ guid, title: JSON.parse(init.body).title });
  }
  const v = bunnyVideos.get(m[1]!);
  if (!v) return new Response("", { status: 404 });
  if (init.method === "DELETE") { bunnyVideos.delete(m[1]!); return Response.json({ success: true }); }
  return Response.json({ guid: m[1], title: "t", ...v });
}) as typeof fetch;

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const videos = await import("../../src/services/community/videos.service");
  const posts = await import("../../src/services/community/posts.service");
  const members = await import("../../src/services/community/members.service");
  const comments = await import("../../src/services/community/comments.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { bunnyWebhookHandler } = await import("../../src/controllers/admin/communityVideo.controller");
  const { runCommunityJobs } = await import("../../src/services/community/jobs.service");

  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_video_categories; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL, max_concurrent_streams=1; DELETE FROM users");
  const mk = async (c: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), a = await mk("a"), e = await mk("e");
  const actor = { userId: admin, ip: null };
  for (const [u, s, en] of [["a", -5, 25], ["e", -40, -10]] as const) {
    const { id } = await members.addMemberByEmail(`${u}@x.com`, actor);
    await members.recordPayment(id, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() + s * 864e5), ends_at: new Date(Date.now() + en * 864e5) }, actor);
  }
  await pool.query("UPDATE community_members SET status='expired' WHERE user_id=$1", [e]);

  // Categories
  const cat = await videos.saveCategory({ name: "تنفس", position: 1 }, actor);
  await assert.rejects(videos.saveCategory({ name: "تنفس", position: 2 }, actor), /exists/);

  // Create: Bunny video + post + upload credentials with the documented signature
  const created = await videos.createVideoPost({ title: "تمرين التنفس", body: "<p>وصف</p><script>x</script>", status: "published", publish_at: null, pinned: false, comments_enabled: true, notify_on_publish: true, category_id: cat.id, cover_path: null }, actor);
  const up = created.upload;
  assert.equal(up.endpoint, "https://video.bunnycdn.com/tusupload"); assert.equal(up.library_id, "4242");
  assert.equal(up.signature, sha(`4242api-key-123${up.expire}${up.video_id}`));
  assert.ok(up.expire > Date.now() / 1000 + 3600);
  await assert.rejects(videos.createVideoPost({ title: "x", body: "", status: "draft", pinned: false, comments_enabled: true, notify_on_publish: true, category_id: null, cover_path: "posts/2026-11/0b6f4b1e-1111-4222-8333-444455556666.pdf" }, actor), /Invalid file/);

  // Not ready: hidden from members everywhere
  const A = await getCommunityAccess(a);
  assert.equal((await videos.getLibrary(A, { category_id: null, q: "", limit: 24, offset: 0 })).items.length, 0);
  assert.equal((await posts.getFeed(A, { limit: 10, type: "all" })).items.length, 0);
  await assert.rejects(videos.startPlayback(A, created.video_id, null, null), /Not found/);

  // Webhook: bad signature rejected; good one triggers a re-read from the API
  const v = bunnyVideos.get(up.video_id)!; v.status = 3; v.length = 287; v.encodeProgress = 100;
  const body = JSON.stringify({ VideoLibraryId: 4242, VideoGuid: up.video_id, Status: 3 });
  const res = () => { const r: any = { code: 200, body: null, status(c: number) { this.code = c; return this; }, json(b: any) { this.body = b; return this; } }; return r; };
  let r = res(); await bunnyWebhookHandler({ rawBody: Buffer.from(body), body: JSON.parse(body), headers: { "x-bunnystream-signature": "deadbeef" } } as any, r);
  assert.equal(r.code, 401);
  const sig = createHmac("sha256", "readonly-secret").update(body).digest("hex");
  r = res(); await bunnyWebhookHandler({ rawBody: Buffer.from(body), body: JSON.parse(body), headers: { "x-bunnystream-signature": sig, "x-bunnystream-signature-version": "v1", "x-bunnystream-signature-algorithm": "hmac-sha256" } } as any, r);
  assert.equal(r.code, 200);
  const otherLib = JSON.stringify({ VideoLibraryId: 1, VideoGuid: up.video_id, Status: 3 });
  r = res(); await bunnyWebhookHandler({ rawBody: Buffer.from(otherLib), body: JSON.parse(otherLib), headers: { "x-bunnystream-signature": createHmac("sha256", "readonly-secret").update(otherLib).digest("hex") } } as any, r);
  assert.equal(r.code, 400);
  const adminV = await videos.getAdminVideo(created.video_id);
  assert.equal(adminV.video_status, "ready"); assert.equal(adminV.duration_seconds, 287); assert.ok(!adminV.body.includes("script"));

  // Now visible in library and feed (feed item carries video info)
  const lib = await videos.getLibrary(A, { category_id: cat.id, q: "", limit: 24, offset: 0 });
  assert.equal(lib.items.length, 1); assert.equal(lib.categories.length, 1);
  const feed = await posts.getFeed(A, { limit: 10, type: "video" });
  assert.equal(feed.items.length, 1); assert.equal((feed.items[0] as any).video.id, created.video_id);
  assert.equal((await videos.getLibrary(A, { category_id: null, q: "nothing", limit: 24, offset: 0 })).items.length, 0);

  // Play: signed embed URL with the documented token
  const p1 = await videos.startPlayback(A, created.video_id, "1.1.1.1", "phone");
  const u1 = new URL(p1.player_url);
  assert.equal(u1.origin + u1.pathname, `https://iframe.mediadelivery.net/embed/4242/${up.video_id}`);
  assert.equal(u1.searchParams.get("token"), sha(`token-key-xyz${up.video_id}${u1.searchParams.get("expires")}`));
  assert.equal(p1.watermark, "a@x.com"); assert.equal(p1.start_seconds, 0);

  // Progress, resume, then a second device replaces the first
  await videos.saveProgress(A, created.video_id, { session_id: p1.session_id, position_seconds: 120, duration_seconds: null, ended: false });
  const p2 = await videos.startPlayback(A, created.video_id, "2.2.2.2", "laptop");
  assert.equal(p2.start_seconds, 120);
  await assert.rejects(videos.saveProgress(A, created.video_id, { session_id: p1.session_id, position_seconds: 130, duration_seconds: null, ended: false }), /another device/);
  await videos.saveProgress(A, created.video_id, { session_id: p2.session_id, position_seconds: 150, duration_seconds: null, ended: false });
  let cw = await videos.getContinueWatching(A); assert.equal(cw.length, 1); assert.equal((cw[0] as any).position_seconds, 150);

  // Allow 2 devices: no replacement
  await pool.query("UPDATE community_settings SET max_concurrent_streams = 2");
  const p3 = await videos.startPlayback(A, created.video_id, "3.3.3.3", "tablet");
  await videos.saveProgress(A, created.video_id, { session_id: p2.session_id, position_seconds: 151, duration_seconds: null, ended: false });
  await videos.saveProgress(A, created.video_id, { session_id: p3.session_id, position_seconds: 152, duration_seconds: null, ended: false });
  await pool.query("UPDATE community_settings SET max_concurrent_streams = 1");

  // Timed-out device can resume only when no other device is playing
  await videos.endPlayback(A, p3.session_id);
  await pool.query("UPDATE community_playback_sessions SET last_seen_at = now() - interval '5 minutes' WHERE id=$1", [p2.session_id]);
  await runCommunityJobs();
  await videos.saveProgress(A, created.video_id, { session_id: p2.session_id, position_seconds: 160, duration_seconds: null, ended: false });
  const p4 = await videos.startPlayback(A, created.video_id, null, null); // replaces p2
  await pool.query("UPDATE community_playback_sessions SET ended_at = now(), ended_reason='timeout' WHERE id=$1", [p2.session_id]);
  await assert.rejects(videos.saveProgress(A, created.video_id, { session_id: p2.session_id, position_seconds: 1, duration_seconds: null, ended: false }), /another device/);

  // Completion at 90% and never undone
  let pr = await videos.saveProgress(A, created.video_id, { session_id: p4.session_id, position_seconds: 260, duration_seconds: 287, ended: false });
  assert.equal(pr.completed, true);
  pr = await videos.saveProgress(A, created.video_id, { session_id: p4.session_id, position_seconds: 10, duration_seconds: 287, ended: false });
  const prog = (await pool.query("select completed, position_seconds from community_video_progress where user_id=$1", [a])).rows[0];
  assert.equal(prog.completed, true); assert.equal(prog.position_seconds, 10);
  cw = await videos.getContinueWatching(A); assert.equal(cw.length, 0, "completed videos leave Continue watching");
  assert.equal((await videos.startPlayback(A, created.video_id, null, null)).start_seconds, 0, "completed videos start from the beginning");

  // Someone else's session id is rejected
  const E = await getCommunityAccess(e);
  await assert.rejects(videos.saveProgress(E, created.video_id, { session_id: p4.session_id, position_seconds: 1, duration_seconds: null, ended: false }), /Not found/);

  // Expired member: video published after her paid time is locked and can't play
  const lockedLib = await videos.getLibrary(E, { category_id: null, q: "", limit: 24, offset: 0 });
  assert.equal(lockedLib.items[0].locked, true); assert.equal((lockedLib.items[0] as any).cover_url, undefined);
  await assert.rejects(videos.startPlayback(E, created.video_id, null, null), /locked/);

  // Revoking a member ends her playback
  const p5 = await videos.startPlayback(A, created.video_id, null, null);
  const am = (await pool.query("select id from community_members where user_id=$1", [a])).rows[0].id;
  await members.suspendMember(am, { mode: "block_all", reason: "test" }, actor);
  await assert.rejects(videos.saveProgress(A, created.video_id, { session_id: p5.session_id, position_seconds: 1, duration_seconds: null, ended: false }), /another device/);
  await members.reactivateMember(am, actor);

  // Comments and likes work on video posts (same post machinery)
  const A2 = await getCommunityAccess(a);
  await comments.createComment(A2, created.post_id, { body: "جميل" });
  await posts.setPostLike(A2, created.post_id, true);

  // Scheduler re-checks videos still processing
  const c2 = await videos.createVideoPost({ title: "second", body: "", status: "draft", pinned: false, comments_enabled: true, notify_on_publish: true, category_id: null, cover_path: null }, actor);
  bunnyVideos.get(c2.upload.video_id)!.status = 2;
  await pool.query("UPDATE community_videos SET created_at = now() - interval '5 minutes' WHERE id=$1", [c2.video_id]);
  let jobs = await runCommunityJobs(); assert.equal(jobs.syncedVideos, 1);
  assert.equal((await videos.getAdminVideo(c2.video_id)).video_status, "processing");
  jobs = await runCommunityJobs(); assert.equal(jobs.syncedVideos, 0, "not re-checked within 2 minutes");
  bunnyVideos.get(c2.upload.video_id)!.status = 5;
  await videos.syncVideo(c2.video_id); assert.equal((await videos.getAdminVideo(c2.video_id)).video_status, "failed");
  const retry = await videos.retryUpload(c2.video_id); assert.equal(retry.video_id, c2.upload.video_id);
  await assert.rejects(videos.retryUpload(created.video_id), /already processed/);

  // Admin list + sharing signals
  const al = await videos.listAdminVideos({ q: "", category_id: null, limit: 30, offset: 0 });
  assert.equal(al.total, 2); const first = al.items.find((x: any) => x.id === created.video_id);
  assert.equal(first.completions, 1); assert.equal(first.comment_count, 1); assert.equal(first.like_count, 1);
  const sharing = await videos.sharingSignals(); assert.equal(sharing.length, 1); assert.ok(sharing[0].replaced >= 3);

  // Delete removes the Bunny video too; video posts can't be deleted through the post editor
  await assert.rejects(posts.deletePost(created.post_id, actor), /video library/);
  await videos.deleteVideoPost(created.video_id, actor);
  assert.ok(!bunnyVideos.has(up.video_id)); assert.ok(calls.some(c => c.startsWith("DELETE")));
  await assert.rejects(videos.getAdminVideo(created.video_id), /Not found/);

  // Text-only admin list excludes videos
  await posts.createPost({ type: "post", title: "text", body: "", status: "draft", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, actor);
  const textOnly = await posts.listAdminPosts({ status: "all", type: "text", q: "", limit: 30, offset: 0 });
  assert.ok(textOnly.items.every((p: any) => p.type !== "video") && textOnly.total === 1);

  console.log("ALL VIDEO TESTS PASSED"); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
