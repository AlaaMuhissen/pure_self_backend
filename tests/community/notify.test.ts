import assert from "node:assert/strict";
import * as webpush from "web-push";
const keys = webpush.generateVAPIDKeys();
Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "مجتمع أنا <c@ana.test>", VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:a@b.c", PUBLIC_APP_URL: "https://ana.test" });

// Fake Resend
const emails: any[] = []; let resendFail = 0;
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(input);
  if (url === "https://api.resend.com/emails") {
    assert.equal(init.headers.Authorization, "Bearer re_test");
    if (resendFail > 0) { resendFail--; return new Response("rate limited", { status: 429 }); }
    emails.push(JSON.parse(init.body)); return Response.json({ id: "e" + emails.length });
  }
  return real(input, init);
}) as typeof fetch;
// Fake push service
const pushes: any[] = []; const gone = new Set<string>();

(async () => {
  const channels = await import("../../src/services/community/channels.service");
  (channels.pushClient as any).send = async (sub: any, payload: string) => {
    if (gone.has(sub.endpoint)) { const e: any = new Error("Gone"); e.statusCode = 410; throw e; }
    pushes.push({ endpoint: sub.endpoint, ...JSON.parse(payload) });
  };
  const { pool } = await import("../../src/db/supabase");
  const N = await import("../../src/services/community/notifications.service");
  const members = await import("../../src/services/community/members.service");
  const posts = await import("../../src/services/community/posts.service");
  const comments = await import("../../src/services/community/comments.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { runCommunityJobs } = await import("../../src/services/community/jobs.service");
  const { renderEmail } = await import("../../src/services/community/channels.service");

  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_notifications; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL, expiry_warning_days=7; DELETE FROM users");
  const mk = async (c: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), sp = await mk("sp", "specialist"), a = await mk("a"), b = await mk("b"), e = await mk("e"), p = await mk("p");
  const actor = { userId: admin, ip: null };

  // Email template escapes user text and only links inside the site
  const r = renderEmail({ title: "<script>x</script>", body: "a & b", link: "https://evil.com", name: "<b>" });
  assert.ok(!r.html.includes("<script>") && r.html.includes("&lt;script&gt;") && r.html.includes("https://ana.test/community") && !r.html.includes("evil.com"));

  // Activation notification (account message: ignores prefs)
  await N.savePrefs(a, { reminders: false, new_posts: true });
  const { id: am } = await members.addMemberByEmail("a@x.com", actor);
  const pay = await members.recordPayment(am, { amount: 30, currency: "USD", method: "cash" }, actor);
  assert.equal(pay.became_active, true);
  await N.notifyActivated(am);
  let list = await N.listMyNotifications(a, { limit: 20 }); assert.equal(list.unread, 1); assert.equal(list.items[0].kind, "membership_activated");

  // Members: b active (push on), e expired, p pending
  const { id: bm } = await members.addMemberByEmail("b@x.com", actor);
  await members.recordPayment(bm, { amount: 30, currency: "USD", method: "cash" }, actor);
  await N.savePushSubscription(b, { endpoint: "https://push.example/b1", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" }, "phone");
  await N.savePushSubscription(b, { endpoint: "https://push.example/b2-old", p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" }, "old");
  gone.add("https://push.example/b2-old");
  const { id: em } = await members.addMemberByEmail("e@x.com", actor);
  await members.recordPayment(em, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() - 40 * 864e5), ends_at: new Date(Date.now() - 864e5) }, actor);
  await members.addMemberByEmail("p@x.com", actor);

  // New post by the specialist: active members + admin notified, not the author, not expired/pending
  const post = await posts.createPost({ type: "post", title: "نصيحة اليوم", body: "<p>x</p>", status: "published", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, { userId: sp, ip: null });
  const [n1, n2] = await Promise.all([N.announceNewPosts(), N.announceNewPosts()]);
  assert.equal(n1 + n2, 3, "a, b, admin; exactly once even when run twice at the same time");
  for (const [u, expect] of [[a, 2], [b, 1], [admin, 1], [sp, 0], [e, 0], [p, 0]] as const) {
    assert.equal((await N.listMyNotifications(u, { limit: 20 })).items.length, expect, `user ${u}`);
  }
  assert.equal(await N.announceNewPosts(), 0, "never announced twice");

  // A post with notify off, a draft, an old backdated post: no notifications
  await posts.createPost({ type: "post", title: "quiet", body: "", status: "published", pinned: false, comments_enabled: true, notify_on_publish: false, media: [] }, actor);
  await posts.createPost({ type: "post", title: "old", body: "", status: "published", publish_at: new Date(Date.now() - 5 * 864e5), pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, actor);
  assert.equal(await N.announceNewPosts(), 0);

  // Preferences: b turns new posts off; announcement still goes (separate toggle) and forces push
  await N.savePrefs(b, { new_posts: false, push: false });
  await posts.createPost({ type: "post", title: "p2", body: "", status: "published", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, actor);
  await posts.createPost({ type: "announcement", title: "إعلان مهم", body: "", status: "published", pinned: false, comments_enabled: true, notify_on_publish: true, media: [] }, actor);
  await N.announceNewPosts();
  const bItems = (await N.listMyNotifications(b, { limit: 20 })).items.map((x: any) => x.kind);
  assert.deepEqual(bItems.sort(), ["announcement", "new_post"].sort(), "b: first post + announcement, not p2");

  // Deliveries: emails rendered and sent via Resend, push to live devices, dead device removed
  const d1 = await N.processDeliveries(100);
  assert.ok(d1.sent > 0 && d1.failed === 0);
  assert.ok(emails.every((m: any) => m.from === "مجتمع أنا <c@ana.test>" && m.html.includes('dir="rtl"')));
  assert.ok(emails.some((m: any) => m.to[0] === "a@x.com" && m.subject === "تم تفعيل عضويتكِ في المجتمع"));
  assert.ok(pushes.some((x: any) => x.endpoint === "https://push.example/b1" && x.title === "إعلان جديد" && x.url.startsWith("https://ana.test/community/posts/")));
  assert.equal(pushes.filter((x: any) => x.title === "منشور جديد في المجتمع" && x.endpoint.includes("/b1")).length, 1, "first post pushed before b turned push off");
  assert.equal((await pool.query("select count(*)::int n from community_push_subscriptions where endpoint like '%b2-old'")).rows[0].n, 0, "gone device deleted");
  assert.equal((await N.processDeliveries(100)).sent, 0, "nothing sent twice");

  // Retry with backoff on a temporary email error, then success
  await N.notify([a], { kind: "custom", title: "retry me", body: "" });
  resendFail = 1;
  let d = await N.processDeliveries(100); assert.equal(d.failed, 1);
  await pool.query("UPDATE community_deliveries SET next_attempt_at = now() WHERE status='pending'");
  d = await N.processDeliveries(100); assert.equal(d.sent, 1);
  // Gives up after MAX attempts
  await N.notify([a], { kind: "custom", title: "always fails", body: "" });
  resendFail = 99;
  for (let i = 0; i < 6; i++) { await pool.query("UPDATE community_deliveries SET next_attempt_at = now() WHERE status='pending'"); await N.processDeliveries(100); }
  assert.equal((await pool.query("select status, attempts from community_deliveries d join community_notifications n on n.id=d.notification_id where n.title='always fails'")).rows[0].status, "failed");
  resendFail = 0;

  // Push skipped when already read in the app
  await N.savePrefs(b, { push: true });
  await N.notify([b], { kind: "custom", title: "seen already", body: "" });
  await N.markRead(b, "all");
  const before = pushes.length; await N.processDeliveries(100); assert.equal(pushes.length, before);

  // Replies: notify parent author; staff reply is admin_reply; self-reply nothing
  const A = await getCommunityAccess(a), SP = await getCommunityAccess(sp);
  const c = await comments.createComment(A, post.id, { body: "سؤال" });
  const r1 = await comments.createComment(SP, post.id, { body: "جواب", parent_id: c.id });
  await N.notifyReply(r1.id);
  const r2 = await comments.createComment(A, post.id, { body: "شكرًا", parent_id: c.id });
  await N.notifyReply(r2.id);
  const aKinds = (await N.listMyNotifications(a, { limit: 50 })).items.map((x: any) => x.kind);
  assert.equal(aKinds.filter((k: string) => k === "admin_reply").length, 1); assert.equal(aKinds.filter((k: string) => k === "comment_reply").length, 0);

  // Renewal reminders: once per period, also with reminders off (account message); expired e gets "ended" in the app
  await pool.query("UPDATE community_periods SET ends_at = now() + interval '3 days' WHERE member_id IN ($1,$2) AND voided_at IS NULL", [am, bm]);
  const { withTransaction } = await import("../../src/db/transaction"); const { recalcMember } = await import("../../src/services/community/entitlement.service");
  for (const id of [am, bm, em]) await withTransaction((cl: any) => recalcMember(cl, id));
  const jobs = await runCommunityJobs();
  assert.ok((jobs.notificationsCreated ?? 0) >= 2);
  assert.equal((await N.listMyNotifications(b, { limit: 50 })).items.filter((x: any) => x.kind === "expiring_soon").length, 1);
  assert.equal((await N.listMyNotifications(a, { limit: 50 })).items.filter((x: any) => x.kind === "expiring_soon").length, 1);
  assert.equal((await N.listMyNotifications(e, { limit: 50 })).items.filter((x: any) => x.kind === "expired").length, 1);
  await runCommunityJobs();
  assert.equal((await N.listMyNotifications(b, { limit: 50 })).items.filter((x: any) => x.kind === "expiring_soon").length, 1, "once only");

  // Admin custom message to a group; link must stay on the site
  await assert.rejects(N.sendCustom({ audience: "all", title: "t", body: "", link: "https://evil.com" }, actor), /starting with/);
  const sent = await N.sendCustom({ audience: "expired", title: "عرض خاص", body: "جددي الآن", link: "/community" }, actor);
  assert.equal(sent.recipients, 1);
  const pend = await N.sendCustom({ audience: "pending", title: "أكملي التسجيل", body: "", link: null }, actor);
  assert.equal(pend.recipients, 1);

  // Mark read and paging
  const all = await N.listMyNotifications(a, { limit: 2 }); assert.equal(all.items.length, 2);
  const older = await N.listMyNotifications(a, { limit: 50, before: new Date(all.items[1].created_at) });
  assert.ok(older.items.every((x: any) => new Date(x.created_at) < new Date(all.items[1].created_at)));
  assert.equal(await N.markRead(a, [all.items[0].id]), all.unread - 1);
  assert.equal(await N.markRead(a, "all"), 0);
  const stats = await N.deliveryStats(); assert.ok(stats.by_status.length > 0 && stats.email_available && stats.push_available);
  console.log(`ALL NOTIFICATION TESTS PASSED (${emails.length} emails, ${pushes.length} pushes)`); await pool.end();
})().catch(err => { console.error(err); process.exit(1); });
