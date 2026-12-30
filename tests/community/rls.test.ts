// Row Level Security is on for every public table: a role like Supabase's
// "anon" (no policies, no bypass) reads nothing, while the backend's role does.
import assert from "node:assert/strict";

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const off = await pool.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity`,
  );
  assert.deepEqual(off.rows.map((r) => r.relname), [], "every public table has RLS on");

  await pool.query("INSERT INTO users (clerk_user_id, name, email) VALUES ('rls', 'rls', 'rls@x.com')");
  const client = await pool.connect();
  try {
    await client.query("DO $$ BEGIN CREATE ROLE rls_anon NOLOGIN NOBYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
    await client.query("GRANT USAGE ON SCHEMA public TO rls_anon; GRANT SELECT ON ALL TABLES IN SCHEMA public TO rls_anon");
    await client.query("BEGIN; SET LOCAL ROLE rls_anon");
    const seen = await client.query("SELECT count(*)::int AS n FROM users");
    const events = await client.query("SELECT count(*)::int AS n FROM community_events");
    await client.query("ROLLBACK");
    assert.equal(seen.rows[0].n, 0, "an API role without policies sees no users");
    assert.equal(events.rows[0].n, 0);
  } finally {
    client.release();
  }
  const own = await pool.query("SELECT count(*)::int AS n FROM users");
  assert.ok(own.rows[0].n >= 1, "the backend still reads users");

  await pool.end();
  console.log("RLS OK");
})().catch((e) => { console.error(e); process.exit(1); });
