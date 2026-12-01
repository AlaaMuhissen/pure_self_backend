import assert from "node:assert/strict";
import { pool } from "../../src/db/supabase";
import { withTransaction } from "../../src/db/transaction";
import { getCommunityAccess, readablePostSql, recalcMember } from "../../src/services/community/entitlement.service";
import { runCommunityJobs } from "../../src/services/community/jobs.service";

async function readable(userId: string) {
  const a = await getCommunityAccess(userId);
  const { rows } = await pool.query(`SELECT p.title FROM community_posts p WHERE ${readablePostSql("$1","$2")} ORDER BY p.title`, [a.cutoff, a.member?.id ?? null]);
  return { a, titles: rows.map((r) => r.title) };
}

(async () => {
  await pool.query("TRUNCATE users CASCADE");
  const { rows: [admin] } = await pool.query("INSERT INTO users (clerk_user_id, role) VALUES ('c_admin','admin') RETURNING id");
  const { rows: [u] } = await pool.query("INSERT INTO users (clerk_user_id) VALUES ('c_a') RETURNING id");
  const { rows: [outsider] } = await pool.query("INSERT INTO users (clerk_user_id) VALUES ('c_b') RETURNING id");
  const { rows: [m] } = await pool.query("INSERT INTO community_members (user_id, requested_at) VALUES ($1, now()) RETURNING id", [u.id]);
  await pool.query(`INSERT INTO community_posts (title, status, publish_at) VALUES
    ('P1 old','published', now() - interval '20 days'),
    ('P2 recent','published', now() - interval '5 days'),
    ('P3 scheduled','scheduled', now() - interval '1 minute'),
    ('P4 future','scheduled', now() + interval '1 day'),
    ('P5 draft','draft', null)`);

  let r = await readable(u.id);
  assert.equal(r.a.member?.status, "pending"); assert.deepEqual(r.titles, []);

  // A lapsed period: 40 to 10 days ago
  await withTransaction(async (c) => {
    await c.query("INSERT INTO community_periods (member_id, starts_at, ends_at) VALUES ($1, now() - interval '40 days', now() - interval '10 days')", [m.id]);
    const row = await recalcMember(c, m.id); assert.equal(row.status, "expired");
  });
  const job = await runCommunityJobs();
  assert.equal(job.publishedPostIds.length, 1);
  r = await readable(u.id);
  assert.deepEqual(r.titles, ["P1 old"]); assert.equal(r.a.canInteract, false);

  // Admin grant on P2
  const { rows: [p2] } = await pool.query("SELECT id FROM community_posts WHERE title='P2 recent'");
  await pool.query("INSERT INTO community_grants (member_id, post_id) VALUES ($1,$2)", [m.id, p2.id]);
  r = await readable(u.id); assert.deepEqual(r.titles, ["P1 old", "P2 recent"]);
  await pool.query("DELETE FROM community_grants");

  // Renewal: everything published so far unlocks
  await withTransaction(async (c) => {
    await c.query("INSERT INTO community_periods (member_id, starts_at, ends_at) VALUES ($1, now(), now() + interval '30 days')", [m.id]);
    const row = await recalcMember(c, m.id); assert.equal(row.status, "active"); assert.ok(row.joined_at);
  });
  r = await readable(u.id); assert.deepEqual(r.titles, ["P1 old", "P2 recent", "P3 scheduled"]); assert.equal(r.a.canInteract, true);

  // Suspend keep_past at 7 days ago equivalent: cutoff = suspended_at
  await pool.query("UPDATE community_members SET status='suspended', suspend_mode='keep_past', suspended_at=now() - interval '7 days' WHERE id=$1", [m.id]);
  r = await readable(u.id); assert.deepEqual(r.titles, ["P1 old"]); assert.equal(r.a.canInteract, false);
  await pool.query("UPDATE community_members SET suspend_mode='block_all' WHERE id=$1", [m.id]);
  r = await readable(u.id); assert.deepEqual(r.titles, []);
  // recalc must not lift a suspension
  await withTransaction(async (c) => { const row = await recalcMember(c, m.id); assert.equal(row.status, "suspended"); });

  // Back to active; voiding the current period expires her on the next job run
  await pool.query("UPDATE community_members SET status='active', suspend_mode=null, suspended_at=null WHERE id=$1", [m.id]);
  await pool.query("UPDATE community_periods SET voided_at=now() WHERE ends_at > now()");
  const job2 = await runCommunityJobs(); assert.deepEqual(job2.expiredMemberIds, [m.id]);

  // Future-only period keeps a fresh member pending, then activates
  await pool.query("UPDATE community_periods SET voided_at=now()");
  await withTransaction(async (c) => {
    await c.query("INSERT INTO community_periods (member_id, starts_at, ends_at) VALUES ($1, now() + interval '1 hour', now() + interval '31 days')", [m.id]);
    const row = await recalcMember(c, m.id); assert.equal(row.status, "pending");
    await c.query("UPDATE community_periods SET starts_at = now() - interval '1 second' WHERE voided_at IS NULL");
  });
  const job3 = await runCommunityJobs(); assert.deepEqual(job3.activatedMemberIds, [m.id]);

  // Admin sees all published; outsider sees nothing
  r = await readable(admin.id); assert.deepEqual(r.titles, ["P1 old", "P2 recent", "P3 scheduled"]);
  r = await readable(outsider.id); assert.equal(r.a.member, null); assert.deepEqual(r.titles, []);

  // Constraints
  await assert.rejects(pool.query("INSERT INTO community_posts (title, status) VALUES ('x','published')"));
  await assert.rejects(pool.query("INSERT INTO community_periods (member_id, starts_at, ends_at) VALUES ($1, now(), now())", [m.id]));
  await assert.rejects(pool.query("UPDATE community_members SET status='suspended', suspend_mode=null WHERE id=$1", [m.id]));
  await assert.rejects(pool.query("INSERT INTO community_settings (id) VALUES (2)"));

  // Parallel job runs: one runs, the other skips or runs after; never errors
  const both = await Promise.all([runCommunityJobs(), runCommunityJobs()]);
  assert.ok(both.length === 2);
  console.log("ALL ENTITLEMENT TESTS PASSED");
  await pool.end();
})().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
