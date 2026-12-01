import assert from "node:assert/strict";
Object.assign(process.env, { BUNNY_STREAM_API_KEY: "k", BUNNY_STREAM_LIBRARY_ID: "4242", BUNNY_STREAM_TOKEN_KEY: "t", BUNNY_STREAM_WEBHOOK_SECRET: "w" });
const DAY = 864e5;

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const members = await import("../../src/services/community/members.service");
  const videos = await import("../../src/services/community/videos.service");
  const { getAnalytics, resolveRange } = await import("../../src/services/community/analytics.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { APP_TIMEZONE } = await import("../../src/config/app");
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;

  await pool.query("DELETE FROM community_posts; DELETE FROM community_members; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by=NULL, expiry_warning_days=7, max_concurrent_streams=2; DELETE FROM users");
  const mk = async (c: string, role = "user") => (await q("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role]))[0].id;
  const admin = await mk("adm", "admin"), sp = await mk("sp", "specialist");
  const users: Record<string, string> = {};
  for (const n of ["a", "b", "c", "d", "e"]) users[n] = await mk(n);
  const actor = { userId: admin, ip: null };
  const now = Date.now();
  const at = (days: number) => new Date(now + days * DAY);

  // Payment history (periods are explicit so the numbers are known)
  const mid: Record<string, string> = {};
  const pay = async (u: string, start: number, end: number, amount = 30, currency = "USD") => {
    mid[u] ??= (await members.addMemberByEmail(`${u}@x.com`, actor)).id;
    return members.recordPayment(mid[u], { amount, currency, method: "cash", paid_at: at(start), starts_at: at(start), ends_at: at(end) }, actor);
  };
  await pay("a", -95, -65); await pay("a", -65, -35); await pay("a", -35, -5); await pay("a", -5, 25);   // loyal
  await pay("b", -80, -50); await pay("b", -50, -20);                                                  // lapsed 20 days ago
  await pay("c", -40, -10, 20, "JOD"); await pay("c", -5, 25, 20, "JOD");                             // came back late
  await pay("d", -10, 20);                                                                              // new
  const voided = await pay("e", -15, 15);                                                               // voided below
  const ePeriod = (await q("SELECT id FROM community_periods WHERE member_id=$1", [mid.e]))[0].id;
  await members.voidPeriod(mid.e, ePeriod, "refund", actor);
  await pool.query("UPDATE community_payments SET voided_at=now() WHERE member_id=$1", [mid.e]);
  void voided;
  // joined_at = first payment day (the service sets it to now on activation)
  for (const u of Object.keys(mid)) await pool.query("UPDATE community_members SET joined_at=(SELECT min(starts_at) FROM community_periods WHERE member_id=$1 AND voided_at IS NULL) WHERE id=$1", [mid[u]]);
  // recompute stored state with the real clock
  const { withTransaction } = await import("../../src/db/transaction"); const { recalcMember } = await import("../../src/services/community/entitlement.service");
  for (const id of Object.values(mid)) await withTransaction((cl: any) => recalcMember(cl, id));
  const st = Object.fromEntries((await q("SELECT u.clerk_user_id c, m.status FROM community_members m JOIN users u ON u.id=m.user_id")).map((r: any) => [r.c, r.status]));
  assert.equal(st.a, "active"); assert.equal(st.b, "expired"); assert.equal(st.d, "active");

  // Content: two posts and one video, published over the last month
  const post = async (title: string, daysAgo: number) => (await q("INSERT INTO community_posts (type,title,body,status,publish_at,author_id) VALUES ('post',$1,'', 'published', $2, $3) RETURNING id", [title, at(-daysAgo), sp]))[0].id;
  const p1 = await post("p-old", 60), p2 = await post("p-recent", 10), pv = await post("video-post", 8);
  await post("p-future", -3); // scheduled, must not appear
  const vid = (await q("INSERT INTO community_videos (post_id, provider_video_id, status, duration_seconds) VALUES ($1,'bv1','ready',300) RETURNING id", [pv]))[0].id;
  const view = (u: string, p: string, d: number) => pool.query("INSERT INTO community_post_views (post_id,user_id,first_seen_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [p, u, at(-d)]);
  await view(users.a, p1, 59); await view(users.b, p1, 55); await view(users.a, p2, 9); await view(users.c, p2, 4); await view(users.d, p2, 3);
  await view(admin, p2, 2); await view(sp, p2, 2); // staff: ignored
  const like = (u: string, p: string, d: number) => pool.query("INSERT INTO community_likes (post_id,user_id,created_at) VALUES ($1,$2,$3)", [p, u, at(-d)]);
  await like(users.a, p2, 9); await like(users.d, p2, 3); await like(admin, p2, 2);
  const comment = (u: string, p: string, d: number, status = "visible") => pool.query("INSERT INTO community_comments (post_id,user_id,body,status,created_at) VALUES ($1,$2,'x',$3,$4)", [p, u, status, at(-d)]);
  await comment(users.a, p2, 9); await comment(users.c, p2, 4); await comment(users.d, p2, 3, "hidden"); await comment(sp, p2, 3);

  // ── Watch time: real playback through the service ───────────────────────
  const A = await getCommunityAccess(users.a);
  const back = (sid: string, secs: number) => pool.query("UPDATE community_playback_sessions SET last_report_at = last_report_at - make_interval(secs => $2) WHERE id=$1", [sid, secs]);
  const report = (acc: any, sid: string, pos: number) => videos.saveProgress(acc, vid, { session_id: sid, position_seconds: pos, duration_seconds: 300, ended: false });
  const s1 = (await videos.startPlayback(A, vid, "1.1.1.1", "phone")).session_id;
  await back(s1, 15); await report(A, s1, 15);    // +15 played
  await back(s1, 15); await report(A, s1, 15);    // paused 15 s: +0
  await back(s1, 15); await report(A, s1, 200);   // seek ahead 185 in 15 s: capped at 15+2 = 17
  await back(s1, 15); await report(A, s1, 100);   // seek back: +0
  await back(s1, 15); await report(A, s1, 114);   // +14
  const w1 = (await q("SELECT watched_seconds FROM community_playback_sessions WHERE id=$1", [s1]))[0].watched_seconds;
  assert.equal(w1, 15 + 0 + 17 + 0 + 14, "watched seconds ignore pauses, cap skips");
  // Resume: second session starts at the saved position (114), first report adds only real playing
  await videos.endPlayback(A, s1);
  const s2r = await videos.startPlayback(A, vid, "1.1.1.1", "phone");
  assert.equal(s2r.start_seconds, 114);
  await back(s2r.session_id, 20); await report(A, s2r.session_id, 134);  // +20
  await back(s2r.session_id, 200); await report(A, s2r.session_id, 300); // +166, finishes
  // Staff watching is excluded
  const SP = await getCommunityAccess(sp);
  const ss = (await videos.startPlayback(SP, vid, null, null)).session_id;
  await back(ss, 60); await report(SP, ss, 60);
  const D = await getCommunityAccess(users.d);
  const sd = (await videos.startPlayback(D, vid, null, null)).session_id;
  await back(sd, 30); await report(D, sd, 30);

  // ── Compare every number with direct SQL ─────────────────────────────────
  const tz = APP_TIMEZONE;
  const day = (d: number) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at(d));
  const check = async (fromD: number, toD: number) => {
    const from = day(fromD), to = day(toD);
    const A1 = await getAnalytics(from, to);
    const [lo, hi] = (await q("SELECT ($1::date::timestamp AT TIME ZONE $3) lo, (($2::date+1)::timestamp AT TIME ZONE $3) hi", [from, to, tz]))[0] ? [((await q("SELECT ($1::date::timestamp AT TIME ZONE $2) v", [from, tz]))[0].v), ((await q("SELECT (($1::date+1)::timestamp AT TIME ZONE $2) v", [to, tz]))[0].v)] : [];
    const n = async (sql: string, p: unknown[] = []) => Number((await q(sql, p))[0].n);
    const staff = "(SELECT id FROM users WHERE role IN ('admin','specialist'))";
    const hiNow = new Date(Math.min(+hi, Date.now()));
    const S = A1.summary, E = A1.engagement;
    assert.equal(S.new_members, await n("SELECT count(*) n FROM community_members WHERE joined_at >= $1 AND joined_at < $2", [lo, hi]), "new members");
    assert.equal(S.payments, await n("SELECT count(*) n FROM community_payments WHERE voided_at IS NULL AND paid_at >= $1 AND paid_at < $2", [lo, hi]), "payments");
    const rev = await q("SELECT currency, sum(amount)::float8 total FROM community_payments WHERE voided_at IS NULL AND paid_at >= $1 AND paid_at < $2 GROUP BY 1 ORDER BY 2 DESC", [lo, hi]);
    assert.deepEqual(S.revenue, rev.map((r: any) => ({ currency: r.currency, amount: r.total })), "revenue");
    // renewal payments: payments that are not the member's first valid payment
    const firstIds = (await q("SELECT DISTINCT ON (member_id) id FROM community_payments WHERE voided_at IS NULL ORDER BY member_id, paid_at, id")).map((r: any) => r.id);
    assert.equal(S.renewal_payments, await n("SELECT count(*) n FROM community_payments WHERE voided_at IS NULL AND paid_at >= $1 AND paid_at < $2 AND NOT (id = ANY($3::uuid[]))", [lo, hi, firstIds]), "renewal payments");
    const covering = (t: Date) => n("SELECT count(DISTINCT member_id) n FROM community_periods WHERE voided_at IS NULL AND starts_at <= $1 AND ends_at > $1", [t]);
    assert.equal(S.paying_now, await covering(new Date()), "paying now");
    assert.equal(S.paying_at_start, await covering(new Date(Math.min(+lo, Date.now()))), "paying at start");
    assert.equal(S.lapsed, await n("SELECT count(*) n FROM community_members WHERE status='expired' AND entitled_until >= $1 AND entitled_until < $2", [lo, hiNow]), "lapsed");
    // renewal rate by brute force in JS
    const periods = await q("SELECT id, member_id, starts_at, ends_at FROM community_periods WHERE voided_at IS NULL");
    const due = periods.filter((p: any) => p.ends_at >= lo && p.ends_at < hiNow);
    const renewed = due.filter((p: any) => periods.some((o: any) => o.member_id === p.member_id && o.id !== p.id && o.starts_at > p.starts_at && o.ends_at > p.ends_at));
    assert.equal(S.renewals_due, due.length); assert.equal(S.renewals_done, renewed.length);
    // engagement, members only
    assert.equal(E.views, await n(`SELECT count(*) n FROM community_post_views WHERE first_seen_at >= $1 AND first_seen_at < $2 AND user_id NOT IN ${staff}`, [lo, hi]), "views");
    assert.equal(E.likes, await n(`SELECT count(*) n FROM community_likes WHERE created_at >= $1 AND created_at < $2 AND user_id NOT IN ${staff}`, [lo, hi]), "likes");
    assert.equal(E.comments, await n(`SELECT count(*) n FROM community_comments WHERE status='visible' AND created_at >= $1 AND created_at < $2 AND user_id NOT IN ${staff}`, [lo, hi]), "comments");
    assert.equal(E.plays, await n(`SELECT count(*) n FROM community_playback_sessions WHERE started_at >= $1 AND started_at < $2 AND user_id NOT IN ${staff}`, [lo, hi]), "plays");
    assert.equal(E.minutes_watched, Math.round(await n(`SELECT COALESCE(sum(watched_seconds),0)/60.0 n FROM community_playback_sessions WHERE started_at >= $1 AND started_at < $2 AND user_id NOT IN ${staff}`, [lo, hi])), "minutes");
    assert.equal(E.completions, await n(`SELECT count(*) n FROM community_video_progress WHERE completed AND completed_at >= $1 AND completed_at < $2 AND user_id NOT IN ${staff}`, [lo, hi]), "completions");
    // series adds up to the summary
    const sum = (k: string) => A1.series.reduce((t: number, s: any) => t + (s[k] ?? 0), 0);
    assert.equal(sum("new_members"), S.new_members, "series new members");
    assert.equal(sum("payments"), S.payments, "series payments");
    for (const r of S.revenue) assert.equal(A1.series.reduce((t: number, s: any) => t + (s.revenue[r.currency] ?? 0), 0), r.amount, "series revenue");
    // each bucket's paying count = covering at min(bucket end, now)
    for (const s of A1.series) {
      if (s.paying_members === null) continue;
      const end = (await q(A1.range.bucket === "day" ? "SELECT LEAST((($1::date+1)::timestamp AT TIME ZONE $2), (($3::date+1)::timestamp AT TIME ZONE $2), now()) v" : "SELECT LEAST((($1::date + interval '1 month')::timestamp AT TIME ZONE $2), (($3::date+1)::timestamp AT TIME ZONE $2), now()) v", [s.start, tz, to]))[0].v;
      assert.equal(s.paying_members, await covering(end), `paying at ${s.start}`);
    }
    // top posts: only published in range and before now
    const expectPosts = await q("SELECT id FROM community_posts WHERE status='published' AND publish_at >= $1 AND publish_at < $2", [lo, hiNow]);
    assert.deepEqual(A1.top_posts.map((p: any) => p.id).sort(), expectPosts.map((p: any) => p.id).sort(), "top posts set");
    for (const p of A1.top_posts) assert.equal(p.views, await n(`SELECT count(*) n FROM community_post_views WHERE post_id=$1 AND user_id NOT IN ${staff}`, [p.id]));
    return A1;
  };

  const r30 = await check(-29, 0);     // day buckets
  assert.equal(r30.range.bucket, "day"); assert.equal(r30.series.length, 30);
  const r120 = await check(-119, 0);   // month buckets
  assert.equal(r120.range.bucket, "month");
  await check(-7, 7);                  // reaches into the future
  await check(-200, -150);             // empty period

  // Known values for the last 30 days
  assert.deepEqual(r30.summary.revenue, [{ currency: "USD", amount: 60 }, { currency: "JOD", amount: 20 }], "USD: a (day -5), d (day -10); JOD: c; e voided");
  assert.equal(r30.summary.paying_now, 3, "a, c, d");
  assert.equal(r30.summary.lapsed, 1, "b");
  assert.equal(r30.engagement.views, 5, "a,c,d on p2 + a,d opening the video post (staff excluded, p1 views older)");
  assert.equal(r30.engagement.comments, 2, "hidden and staff comments excluded");
  assert.equal(r30.engagement.completions, 1);
  const v = r30.videos.find((x: any) => x.id === vid);
  assert.equal(v.watchers, 2, "a and d, not the specialist"); assert.equal(v.completed, 1); assert.equal(v.avg_percent, 55, "(100 + 10) / 2");
  assert.equal(v.minutes_in_range, Math.round((46 + 186 + 30) / 60));
  assert.ok(!r30.top_posts.some((p: any) => p.title === "p-future"));

  // Member's own progress on /community/me
  const myA = await members.getMyMembership(users.a), myD = await members.getMyMembership(users.d), myB = await members.getMyMembership(users.b), mySp = await members.getMyMembership(sp);
  assert.deepEqual(myA.progress, { videos_available: 1, videos_completed: 1 });
  assert.deepEqual(myD.progress, { videos_available: 1, videos_completed: 0 });
  assert.deepEqual(myB.progress, { videos_available: 0, videos_completed: 0 }, "expired before the video was published");
  assert.deepEqual(mySp.progress, { videos_available: 1, videos_completed: 0 });
  assert.equal((await members.getMyMembership(users.e)).progress, null, "voided: no access");
  // Validation
  assert.throws(() => resolveRange("2026-02-30", "2026-03-01"), /date/);
  assert.throws(() => resolveRange("2026-03-02", "2026-03-01"), /before/);
  assert.throws(() => resolveRange("2023-01-01", "2026-03-01"), /two years/);
  console.log("ALL ANALYTICS TESTS PASSED"); await pool.end();
})().catch(err => { console.error(err); process.exit(1); });
