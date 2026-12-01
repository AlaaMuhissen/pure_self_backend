import assert from "node:assert/strict";
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const svc = await import("../../src/services/community/members.service");
  const { rows: [admin] } = await pool.query("INSERT INTO users (clerk_user_id, role, email) VALUES ('reg_admin','admin','reg_admin@x.com') RETURNING id");
  for (let i = 0; i < 40; i++) {
    const { rows: [u] } = await pool.query("INSERT INTO users (clerk_user_id, email) VALUES ($1,$2) RETURNING id", [`reg${i}`, `reg${i}@x.com`]);
    const { id } = await svc.addMemberByEmail(`reg${i}@x.com`, { userId: admin.id, ip: null });
    const r = await svc.recordPayment(id, { amount: 30, currency: "USD", method: "cash" }, { userId: admin.id, ip: null });
    assert.equal(r.member.status, "active", `run ${i}`); assert.equal(r.became_active, true);
  }
  await pool.query("DELETE FROM users WHERE clerk_user_id LIKE 'reg%'");
  console.log("REGRESSION: first payment always activates (40/40)"); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
