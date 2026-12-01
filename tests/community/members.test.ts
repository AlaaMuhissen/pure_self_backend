import assert from "node:assert/strict";
(async () => {
  const { pool } = await import("../../src/db/supabase");
  const svc = await import("../../src/services/community/members.service");
  const settings = await import("../../src/services/community/settings.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");

  await pool.query("DELETE FROM community_members; DELETE FROM community_audit_log; UPDATE community_settings SET updated_by = NULL, whatsapp_number = NULL, period_days = 30; DELETE FROM users");
  const { rows: [admin] } = await pool.query("INSERT INTO users (clerk_user_id, role, name, email) VALUES ('c_admin','admin','Admin','admin@x.com') RETURNING id");
  const { rows: [u] } = await pool.query("INSERT INTO users (clerk_user_id, name, email) VALUES ('c_a','سارة','Sara@X.com') RETURNING id");
  const { rows: [u2] } = await pool.query("INSERT INTO users (clerk_user_id, name, email) VALUES ('c_b','Lina','lina@x.com') RETURNING id");
  const actor = { userId: admin.id, ip: "1.2.3.4" };

  // No WhatsApp number yet: request saved, link null
  let me = await svc.getMyMembership(u.id);
  assert.equal(me.status, "none"); assert.equal(me.has_access, false);
  let j = await svc.requestToJoin(u.id, null);
  assert.equal(j.whatsapp_link, null); assert.equal(j.status, "pending");

  await settings.updateSettings({ whatsapp_number: "+962 79 123 4567", price: 30, currency: "USD" }, admin.id, null);
  j = await svc.requestToJoin(u.id, null);
  assert.ok(j.whatsapp_link!.startsWith("https://wa.me/962791234567?text="));
  assert.ok(decodeURIComponent(j.whatsapp_link!).includes("Sara@X.com"));

  // List: pending first
  let list = await svc.listMembers({ filter: "pending", q: "", limit: 50, offset: 0 });
  assert.equal(list.total, 1);
  const memberId = list.items[0].id;
  list = await svc.listMembers({ filter: "all", q: "sara", limit: 50, offset: 0 });
  assert.equal(list.total, 1);

  // Add by email (case-insensitive) and idempotent
  const add = await svc.addMemberByEmail("LINA@x.com", actor); assert.equal(add.created, true);
  const add2 = await svc.addMemberByEmail("lina@x.com", actor); assert.equal(add2.created, false);
  await assert.rejects(svc.addMemberByEmail("nobody@x.com", actor), /User not found/);

  // Record payment: becomes active for period_days
  const p1 = await svc.recordPayment(memberId, { amount: 30, currency: "usd", method: "whatsapp" }, actor);
  assert.equal(p1.became_active, true); assert.equal(p1.member.status, "active");
  const days = (p1.member.entitled_until!.getTime() - Date.now()) / 86400000;
  assert.ok(days > 29.9 && days <= 30.01, `days ${days}`);
  me = await svc.getMyMembership(u.id);
  assert.equal(me.status, "active"); assert.equal(me.days_left, 30); assert.equal(me.can_interact, true);
  assert.ok(me.renew_whatsapp_link);

  // Early renewal continues from the current end
  const p2 = await svc.recordPayment(memberId, { amount: 30, currency: "USD", method: "cash" }, actor);
  const days2 = (p2.member.entitled_until!.getTime() - Date.now()) / 86400000;
  assert.ok(days2 > 59.9 && days2 <= 60.01); assert.equal(p2.became_active, false);

  // Join again while active = renewal link
  j = await svc.requestToJoin(u.id, null); assert.equal(j.is_renewal, true); assert.equal(j.status, "active");

  // Void the second period with its payment
  await svc.voidPeriod(memberId, p2.period_id, { reason: "typo", voidPayment: true }, actor);
  let d = await svc.getMemberDetail(memberId);
  assert.equal(d.periods.filter((p: any) => !p.voided_at).length, 1);
  assert.equal(d.payments.filter((p: any) => !p.voided_at).length, 1);
  await assert.rejects(svc.voidPeriod(memberId, p2.period_id, { reason: "x", voidPayment: false }, actor), /Not found/);

  // Bad explicit dates
  await assert.rejects(svc.recordPayment(memberId, { amount: 1, currency: "USD", method: "other", starts_at: new Date(), ends_at: new Date(Date.now() - 1000) }, actor), /end after/);

  // Suspend / reactivate / revoke
  await svc.suspendMember(memberId, { mode: "block_all", reason: "sharing" }, actor);
  let a = await getCommunityAccess(u.id); assert.equal(a.cutoff, null);
  const re = await svc.reactivateMember(memberId, actor); assert.equal(re.status, "active");
  await assert.rejects(svc.reactivateMember(memberId, actor), /not suspended/);
  await svc.revokeMember(memberId, "refund", actor);
  await assert.rejects(svc.recordPayment(memberId, { amount: 30, currency: "USD", method: "whatsapp" }, actor), /revoked/);
  await assert.rejects(svc.suspendMember(memberId, { mode: "keep_past", reason: "x" }, actor), /revoked/);
  me = await svc.getMyMembership(u.id); assert.equal(me.status, "revoked"); assert.equal(me.has_access, false);
  await svc.reactivateMember(memberId, actor);

  // Notes and detail
  await svc.addNote(memberId, "دفعت عبر واتساب", actor);
  d = await svc.getMemberDetail(memberId);
  assert.equal(d.notes.length, 1); assert.ok(d.activity.length >= 7);
  assert.ok(d.activity.some((x: any) => x.action === "payment.record"));

  // Overview
  const o = await svc.getOverview();
  assert.equal(o.counts.active, 1); assert.equal(o.counts.pending, 1);
  assert.deepEqual(o.revenue_this_month.map((r: any) => [r.currency, r.total]), [["USD", 30]]);
  assert.equal(o.pending_requests.length, 1);

  // Expiring filter: shrink the period to end in 3 days
  await pool.query("UPDATE community_periods SET ends_at = now() + interval '3 days' WHERE member_id=$1 AND voided_at IS NULL", [memberId]);
  const { withTransaction } = await import("../../src/db/transaction");
  const { recalcMember } = await import("../../src/services/community/entitlement.service");
  await withTransaction((c: any) => recalcMember(c, memberId));
  list = await svc.listMembers({ filter: "expiring", q: "", limit: 50, offset: 0 });
  assert.equal(list.total, 1); assert.equal(list.items[0].expiring_soon, true);
  me = await svc.getMyMembership(u.id); assert.equal(me.expiring_soon, true); assert.equal(me.days_left, 3);

  // Audit log
  const log = await svc.listAuditLog({ limit: 100, offset: 0 });
  assert.ok(log.some((x: any) => x.action === "settings.update"));
  assert.ok(log.some((x: any) => x.member_name === "سارة"));

  // Settings patch audited and only given fields changed
  const s = await settings.updateSettings({ period_days: 31 }, admin.id, null);
  assert.equal(s.period_days, 31); assert.equal(s.whatsapp_number, "+962 79 123 4567");
  await settings.updateSettings({ landing_content: { title: "مجتمع أنا", benefits: ["a", "b"] } }, admin.id, null);
  assert.deepEqual((await settings.getSettings()).landing_content.benefits, ["a", "b"]);

  console.log("ALL MEMBER TESTS PASSED");
  await pool.end();
})().catch(async (e) => { console.error(e); process.exit(1); });
