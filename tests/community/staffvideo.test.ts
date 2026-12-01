import assert from "node:assert/strict";
process.env.BUNNY_STREAM_API_KEY = "k"; process.env.BUNNY_STREAM_LIBRARY_ID = "1"; process.env.BUNNY_STREAM_TOKEN_KEY = "t";
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input); if (!url.includes("video.bunnycdn.com")) return real(input, init);
  if (init.method === "POST") return Response.json({ guid: crypto.randomUUID() });
  return Response.json({ status: 3, length: 100, encodeProgress: 100 });
}) as typeof fetch;
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const videos = await import("../../src/services/community/videos.service");
  const h = await import("../../src/controllers/admin/communityVideo.controller");
  await pool.query("DELETE FROM community_posts; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL; DELETE FROM users");
  const mk = async (c: string, role: string) => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), sp1 = await mk("sp1", "specialist"), sp2 = await mk("sp2", "specialist");
  const v = await videos.createVideoPost({ title: "sp1 video", body: "", status: "draft", pinned: false, comments_enabled: true, notify_on_publish: false, category_id: null, cover_path: null }, { userId: sp1, ip: null });
  const req = (userId: string, role: string, extra: any = {}) => ({ auth: { userId, role }, params: { id: v.video_id }, body: { title: "hacked", status: "draft" }, ...extra } as any);
  const res = () => ({ json(b: any) { this.body = b; return this; }, status() { return this; }, set() { return this; } } as any);
  for (const fn of [h.updateVideoHandler, h.deleteVideoHandler, h.retryUploadHandler]) {
    await assert.rejects(fn(req(sp2, "specialist"), res()), /your own videos/, fn.name);
  }
  assert.equal((await videos.getAdminVideo(v.video_id)).title, "sp1 video");
  const r1 = res(); await h.updateVideoHandler(req(sp1, "specialist", { body: { title: "own edit", status: "draft" } }), r1);
  assert.equal(r1.body.data.title, "own edit"); assert.equal(r1.body.data.can_edit, true);
  const r2 = res(); await h.updateVideoHandler(req(admin, "admin", { body: { title: "admin edit", status: "draft" } }), r2);
  assert.equal(r2.body.data.title, "admin edit");
  const r3 = res(); await h.listVideosHandler({ auth: { userId: sp2, role: "specialist" }, query: {} } as any, r3);
  assert.equal(r3.body.data.items[0].can_edit, false);
  console.log("STAFF VIDEO OWNERSHIP PASSED"); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
