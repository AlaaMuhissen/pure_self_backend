import assert from "node:assert/strict";
Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Lubna Space <c@ana.test>", VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", PUBLIC_APP_URL: "https://ana.test" });

// Fake Resend
const emails: any[] = [];
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  if (String(input) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "e" + emails.length }); }
  return real(input, init);
}) as typeof fetch;

/** Calls an admin handler the way Express does, and waits for its background work. */
async function callHandler(handler: any, admin: string, params: any, body: any) {
  let status = 200; let json: any;
  const res: any = { status(c: number) { status = c; return res; }, json(j: any) { json = j; return res; } };
  await handler({ auth: { userId: admin }, ip: null, params, body, query: {} }, res);
  for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 25)); // setImmediate work + deliveries
  return { status, json };
}

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const C = await import("../../src/controllers/admin/community.controller");
  const M = await import("../../src/services/community/members.service");
  const W = await import("../../src/services/community/memberEmails.service");

  const mk = async (c: string, role = "user", email: string | null = c + "@x.com") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, email, role])).rows[0].id;
  const admin = await mk("adm", "admin");
  await mk("new1"); await mk("old1"); await mk("gift1");
  const actor = { userId: admin, ip: null };
  const to = (addr: string) => emails.filter((e) => e.to[0] === addr);

  // 1+2. New member, payment from the admin page: welcome AND receipt arrive by themselves
  const { id: n1 } = await M.addMemberByEmail("new1@x.com", actor);
  const r1 = await callHandler(C.recordPaymentHandler, admin, { id: n1 }, { amount: 120, currency: "ILS", method: "bit", send_receipt: true });
  assert.equal(r1.status, 201);
  assert.deepEqual(to("new1@x.com").map((e) => e.subject).sort(), ["Welcome to Our Community! 🤍", "إيصال الدفع LS-000001"].sort());

  // Renewal: receipt only
  const r2 = await callHandler(C.recordPaymentHandler, admin, { id: n1 }, { amount: 120, currency: "ILS", method: "paybox" });
  assert.equal(r2.status, 201);
  assert.equal(to("new1@x.com").length, 3);
  assert.match(to("new1@x.com")[2].subject, /^إيصال الدفع/);

  // "send receipt" unticked: no receipt
  const { id: o1 } = await M.addMemberByEmail("old1@x.com", actor);
  await callHandler(C.recordPaymentHandler, admin, { id: o1 }, { amount: 50, currency: "ILS", method: "cash", send_receipt: false });
  assert.deepEqual(to("old1@x.com").map((e) => e.subject), ["Welcome to Our Community! 🤍"]);

  // A failing welcome no longer stops the receipt
  await pool.query("UPDATE community_members SET welcome_sent_at = NULL, status = 'pending', entitled_until = NULL WHERE id = $1", [o1]);
  await pool.query("UPDATE community_periods SET voided_at = now() WHERE member_id = $1", [o1]);
  const realQuery = pool.query.bind(pool);
  (pool as any).query = (sql: any, ...rest: any[]) =>
    typeof sql === "string" && sql.includes("welcome_sent_at = now()") ? Promise.reject(new Error("boom")) : realQuery(sql, ...rest);
  await callHandler(C.recordPaymentHandler, admin, { id: o1 }, { amount: 50, currency: "ILS", method: "cash" });
  (pool as any).query = realQuery;
  assert.ok(to("old1@x.com").some((e) => /^إيصال الدفع/.test(e.subject)), "receipt still sent");

  // 3. Access without a payment: active, welcome sent, no payment row, reason kept as a note
  const { id: g1 } = await M.addMemberByEmail("gift1@x.com", actor);
  const g = await callHandler(C.grantAccessHandler, admin, { id: g1 }, { reason: "هدية للشريكة" });
  assert.equal(g.status, 201); assert.equal(g.json.data.became_active, true);
  const gd = await M.getMemberDetail(g1);
  assert.equal(gd.member.status, "active"); assert.equal(gd.payments.length, 0); assert.equal(gd.periods.length, 1);
  assert.ok(gd.notes.some((n: any) => n.body.includes("هدية للشريكة")));
  assert.deepEqual(to("gift1@x.com").map((e) => e.subject), ["Welcome to Our Community! 🤍"]);
  // Custom dates, and it extends from the current end
  const g2 = await callHandler(C.grantAccessHandler, admin, { id: g1 }, {});
  assert.equal(g2.json.data.became_active, false);
  const periods = (await M.getMemberDetail(g1)).periods.filter((p: any) => !p.voided_at).sort((a: any, b: any) => +new Date(a.starts_at) - +new Date(b.starts_at));
  assert.equal(+new Date(periods[1].starts_at), +new Date(periods[0].ends_at));
  await assert.rejects(callHandler(C.grantAccessHandler, admin, { id: g1 }, { starts_at: "2027-02-01", ends_at: "2027-01-01" }));

  // 4. Method "other" needs a description; the receipt shows it
  await assert.rejects(callHandler(C.recordPaymentHandler, admin, { id: n1 }, { amount: 10, currency: "ILS", method: "other" }));
  const ot = await callHandler(C.recordPaymentHandler, admin, { id: n1 }, { amount: 10, currency: "ILS", method: "other", method_detail: "PayPal" });
  const doc = await W.receiptDocument(ot.json.data.payment_id);
  assert.ok(doc.details.some(([k, v]) => k === "طريقة الدفع" && v === "PayPal"));
  assert.ok((await M.getMemberDetail(n1)).payments.some((p: any) => p.method_detail === "PayPal"));
  // The detail is dropped for other methods
  const bt = await callHandler(C.recordPaymentHandler, admin, { id: n1 }, { amount: 10, currency: "ILS", method: "bit", method_detail: "x" });
  assert.equal((await pool.query("SELECT method_detail FROM community_payments WHERE id=$1", [bt.json.data.payment_id])).rows[0].method_detail, null);

  console.log(`ADMIN FLOW OK (${emails.length} emails)`); await pool.end();
})().catch(err => { console.error(err); process.exit(1); });
