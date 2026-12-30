import assert from "node:assert/strict";
Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Lubna Space <c@ana.test>", VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "", PUBLIC_APP_URL: "https://ana.test" });

// Fake Resend
const emails: any[] = [];
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  if (String(input) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "e" + emails.length }); }
  return real(input, init);
}) as typeof fetch;

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const N = await import("../../src/services/community/notifications.service");
  const M = await import("../../src/services/community/members.service");
  const W = await import("../../src/services/community/memberEmails.service");
  const { runCommunityJobs } = await import("../../src/services/community/jobs.service");

  const mk = async (c: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), a = await mk("a"), b = await mk("b"), c = await mk("c");
  const actor = { userId: admin, ip: null };
  const kinds = async (u: string) => (await N.listMyNotifications(u, { limit: 50 })).items.map((x: any) => x.kind);
  const to = (addr: string) => emails.filter((e) => e.to[0] === addr);

  // New member: welcome + receipt, even with email turned off
  await N.savePrefs(a, { email: false });
  const { id: am } = await M.addMemberByEmail("a@x.com", actor);
  const p1 = await M.recordPayment(am, { amount: 30, currency: "usd", method: "bank_transfer", reference: "TR-77" }, actor);
  assert.equal(p1.became_active, true);
  await W.notifyMembershipStarted(am);
  const no1 = await W.sendReceipt(p1.payment_id, am);
  assert.match(no1, /^LS-\d{6}$/);
  assert.deepEqual(await kinds(a), ["payment_receipt", "membership_welcome"]);
  await N.processDeliveries(50);
  const [welcome, receipt] = to("a@x.com");
  // The welcome is the admin's text from Settings, the link filled in, right to left
  assert.equal(welcome.subject, "Welcome to Our Community! 🤍");
  assert.ok(welcome.html.includes("شكرًا لثقتك وانضمامك") && welcome.html.includes("With love,"));
  assert.match(welcome.text, /^https:\/\/ana\.test\/community$/m); assert.ok(!welcome.text.includes("{link}"));
  assert.ok(!welcome.html.includes("مرحبًا"), "the letter has its own greeting");
  assert.match(welcome.html, /<div dir="auto" style="text-align:right;margin:0 0 2px">Welcome to Our Community! 🤍<\/div>/);
  assert.ok(welcome.html.includes("#860f23") && welcome.html.includes("#f6ebe1"), "burgundy and beige");
  assert.ok(welcome.html.includes("الدخول إلى المجتمع"));
  assert.match(welcome.html, /href="https:\/\/ana\.test\/community"/);
  assert.equal(receipt.subject, `إيصال الدفع ${no1}`);
  for (const s of [no1, "30 USD", "تحويل بنكي", "TR-77", "مدة الاشتراك"]) assert.ok(receipt.html.includes(s) && receipt.text.includes(s), s);

  // The welcome goes out once, also when two callers race
  await Promise.all([W.sendWelcomes([am]), W.sendWelcomes(), W.notifyMembershipStarted(am)]);
  assert.equal((await kinds(a)).filter((k) => k === "membership_welcome").length, 1);

  // Renewal: receipt only, and receipt numbers grow
  const p2 = await M.recordPayment(am, { amount: 30, currency: "USD", method: "cash" }, actor);
  assert.equal(p2.became_active, false);
  const no2 = await W.sendReceipt(p2.payment_id);
  assert.ok(no2 > no1);

  // Free access and voided payments have no receipt; wrong member is 404
  const { id: bm } = await M.addMemberByEmail("b@x.com", actor);
  const free = await M.recordPayment(bm, { amount: 0, currency: "USD", method: "other" }, actor);
  await assert.rejects(W.sendReceipt(free.payment_id), (e: any) => e.status === 400);
  await M.voidPeriod(am, p2.period_id, { reason: "duplicate", voidPayment: true }, actor);
  await assert.rejects(W.sendReceipt(p2.payment_id), (e: any) => e.status === 400);
  await assert.rejects(W.resendReceipt(bm, p1.payment_id, actor), (e: any) => e.status === 404);
  const again = await W.resendReceipt(am, p1.payment_id, actor);
  assert.equal(again.receipt_no, no1);

  // A member who lapsed and pays again gets "active again", not a second welcome
  await pool.query("UPDATE community_periods SET starts_at = now() - interval '60 days', ends_at = now() - interval '1 day' WHERE member_id = $1", [am]);
  await pool.query("UPDATE community_members SET entitled_until = now() - interval '1 day' WHERE id = $1", [am]);
  await runCommunityJobs();
  assert.equal((await pool.query("SELECT status FROM community_members WHERE id=$1", [am])).rows[0].status, "expired");
  const p3 = await M.recordPayment(am, { amount: 30, currency: "USD", method: "cash" }, actor);
  assert.equal(p3.became_active, true);
  await W.notifyMembershipStarted(am);
  const ka = await kinds(a);
  assert.equal(ka.filter((k) => k === "membership_welcome").length, 1);
  assert.equal(ka[0], "membership_activated");

  // Future-dated payment: welcomed by the scheduler when the period starts
  const { id: cm } = await M.addMemberByEmail("c@x.com", actor);
  await M.recordPayment(cm, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() + 864e5), ends_at: new Date(Date.now() + 31 * 864e5) }, actor);
  await runCommunityJobs();
  assert.ok(!(await kinds(c)).includes("membership_welcome"));
  await pool.query("UPDATE community_periods SET starts_at = now() - interval '1 minute' WHERE member_id = $1", [cm]);
  await runCommunityJobs();
  assert.ok((await kinds(c)).includes("membership_welcome"));
  assert.equal(to("c@x.com").length, 1);

  // Add by username (accounts without an email), with or without @
  const u = (await pool.query("INSERT INTO users (clerk_user_id,name,username) VALUES ('nu','noor','Noor_22') RETURNING id")).rows[0].id;
  const byName = await M.addMemberByEmail("@noor_22", actor);
  assert.equal(byName.created, true);
  assert.equal((await pool.query("SELECT user_id FROM community_members WHERE id=$1", [byName.id])).rows[0].user_id, u);
  await assert.rejects(M.addMemberByEmail("nobody", actor), /User not found/);
  const { AddMemberSchema } = await import("../../src/schemas/community.schema");
  assert.equal(AddMemberSchema.parse({ email: "a@x.com" }).identifier, "a@x.com");
  assert.equal(AddMemberSchema.parse({ identifier: "Noor_22" }).identifier, "Noor_22");
  assert.throws(() => AddMemberSchema.parse({}));

  // Picking an account: search by name, username or email; no-email accounts are flagged
  const nobody = (await pool.query("INSERT INTO users (clerk_user_id,name,username) VALUES ('ne','Hala','hala_x') RETURNING id")).rows[0].id;
  let found = await M.searchUsersForMembership("hala", 20);
  assert.equal(found.length, 1); assert.equal(found[0].has_email, false); assert.equal(found[0].member_id, null);
  found = await M.searchUsersForMembership("a@x", 20);
  assert.ok(found.some((x: any) => x.email === "a@x.com" && x.member_status === "active" && x.has_email));
  assert.ok(!(await M.searchUsersForMembership("", 50)).some((x: any) => x.id === admin), "staff are not listed");
  assert.equal((await M.searchUsersForMembership("%", 50)).length, 0, "LIKE wildcards are escaped");
  const picked = await M.addMemberByUserId(nobody, actor);
  assert.equal(picked.created, true);
  assert.equal((await M.addMemberByUserId(nobody, actor)).created, false);
  const { AddMemberSchema: S } = await import("../../src/schemas/community.schema");
  assert.equal(S.parse({ user_id: nobody }).user_id, nobody);

  // Documents for the admin's PDF
  const rdoc = await W.receiptDocument(p1.payment_id, am);
  assert.equal(rdoc.receipt_no, no1); assert.ok(rdoc.details.some(([k, v]) => k === "المبلغ" && v === "30 USD"));
  await assert.rejects(W.receiptDocument(p1.payment_id, bm), (e: any) => e.status === 404);
  const wdoc = await W.welcomeDocument(am);
  assert.equal(wdoc.title, "Welcome to Our Community! 🤍"); assert.equal(wdoc.plain, true); assert.match(wdoc.body, /https:\/\/ana\.test\/community/);
  await assert.rejects(W.welcomeDocument(picked.id), (e: any) => e.status === 400, "pending member has no welcome yet");
  // Join link for a username-only account: a plain wa.me link with @username in place of the email
  await pool.query("UPDATE community_settings SET whatsapp_number = '+972 50-123-4567', whatsapp_message = 'أرغب بالانضمام. حسابي: {email}'");
  const solo = (await pool.query("INSERT INTO users (clerk_user_id,name,username) VALUES ('so','Solo','solo_1') RETURNING id")).rows[0].id;
  let me = await M.getMyMembership(solo);
  assert.ok(me.join_whatsapp_link?.startsWith("https://wa.me/972501234567?text="));
  assert.ok(decodeURIComponent(me.join_whatsapp_link!).endsWith("حسابي: @solo_1"));
  await M.requestToJoin(solo, null);
  me = await M.getMyMembership(solo);
  assert.equal(me.status, "pending"); assert.ok(me.join_whatsapp_link, "pending keeps the link");
  assert.equal((await M.getMyMembership(a)).join_whatsapp_link, null, "members get the renew link instead");

  // Bit and PayBox
  const { id: sm } = await M.addMemberByEmail("solo_1", actor);
  const bit = await M.recordPayment(sm, { amount: 120, currency: "ILS", method: "bit" }, actor);
  assert.ok((await W.receiptDocument(bit.payment_id)).details.some(([k, v]) => k === "طريقة الدفع" && v === "Bit"));
  const pb = await M.recordPayment(sm, { amount: 120, currency: "ILS", method: "paybox" }, actor);
  assert.ok((await W.receiptDocument(pb.payment_id)).details.some(([, v]) => v === "PayBox"));
  const { RecordPaymentSchema } = await import("../../src/schemas/community.schema");
  assert.equal(RecordPaymentSchema.parse({ amount: 1, currency: "ILS" }).method, "bit");

  // Member detail shows the receipt number
  const detail = await M.getMemberDetail(am);
  assert.ok(detail.payments.some((p: any) => p.receipt_no && p.receipt_sent_at));

  // New Clerk account saved on her first request (username only, no email)
  const { upsertClerkUser } = await import("../../src/services/users.service");
  const fresh = await upsertClerkUser({ id: "user_new1", username: "new_one", firstName: null, fullName: null, imageUrl: "https://img/x.png", primaryEmailAddressId: null, emailAddresses: [] });
  assert.equal(fresh.username, "new_one"); assert.equal(fresh.email, null); assert.equal(fresh.name, "new_one");
  assert.equal((await upsertClerkUser({ id: "user_new1", username: "new_one", firstName: "Lana", fullName: "Lana K", imageUrl: "", primaryEmailAddressId: "e1", emailAddresses: [{ id: "e1", emailAddress: "lana@x.com" }] })).email, "lana@x.com");

  // Welcome text edited in Settings; resend by the admin; not for accounts without email
  const S2 = await import("../../src/services/community/settings.service");
  await S2.updateSettings({ welcome_email_subject: "أهلًا {name}", welcome_email_text: "عزيزتي {name}،\nحتى {until}\n{link}" }, admin, null);
  const before = to("a@x.com").length;
  await W.resendWelcome(am, actor);
  await N.processDeliveries(50);
  const again2 = to("a@x.com").slice(before).find((e) => e.text.includes("عزيزتي"));
  assert.ok(again2 && /^https:\/\/ana\.test\/community$/m.test(again2.text) && /حتى \d+ /.test(again2.text));
  await assert.rejects(W.resendWelcome(sm, actor), (e: any) => e.status === 400, "solo has no email");
  await assert.rejects(W.resendReceipt(sm, bit.payment_id, actor), (e: any) => e.status === 400);
  const det = await M.getMemberDetail(sm);
  assert.equal(det.member.is_new, false, "solo has two paid periods: a renewal");
  assert.equal((await M.getMemberDetail(cm)).member.is_new, true);
  const listed = await M.listMembers({ filter: "all", q: "c@x", limit: 10, offset: 0 });
  assert.equal(listed.items[0].is_new, true);

  // Renewal emails: 3 days before, then the last day with the "already paid" note; the end is in the app only
  await pool.query("UPDATE community_settings SET expiry_warning_days = 3, renew_whatsapp_message = 'أرغب بالتجديد {email}'");
  const setEnd = async (id: string, sql: string) => {
    await pool.query(`UPDATE community_periods SET starts_at = now() - interval '20 days', ends_at = ${sql} WHERE member_id = $1 AND voided_at IS NULL`, [id]);
    const { withTransaction } = await import("../../src/db/transaction"); const { recalcMember } = await import("../../src/services/community/entitlement.service");
    await withTransaction((cl: any) => recalcMember(cl, id));
  };
  await setEnd(cm, "now() + interval '2 days 12 hours'");
  let n0 = to("c@x.com").length;
  await runCommunityJobs(); await runCommunityJobs();
  let cMails = to("c@x.com").slice(n0);
  assert.equal(cMails.length, 1); assert.match(cMails[0].subject, /ينتهي خلال 3 أيام/);
  assert.match(cMails[0].html, /href="https:\/\/wa\.me\/972501234567\?text=/); assert.ok(cMails[0].html.includes("جدّدي عبر واتساب"));
  assert.ok(!cMails[0].html.includes("دفعتِ بالفعل"));
  await setEnd(cm, "now() + interval '20 hours'");
  n0 = to("c@x.com").length;
  await runCommunityJobs(); await runCommunityJobs();
  cMails = to("c@x.com").slice(n0);
  assert.equal(cMails.length, 1); assert.equal(cMails[0].subject, "اليوم آخر يوم في اشتراككِ");
  assert.ok(cMails[0].html.includes("إن كنتِ قد دفعتِ بالفعل، يُرجى تجاهل هذا البريد."));
  await setEnd(cm, "now() - interval '1 hour'");
  n0 = to("c@x.com").length;
  await runCommunityJobs();
  assert.ok((await kinds(c)).includes("expired")); assert.equal(to("c@x.com").length, n0, "no email when it ends");

  // Messages to site users who are not members yet
  const N2 = await import("../../src/services/community/notifications.service");
  const nonMembers = await N2.sendCustom({ audience: "non_members", title: "انضمي إلى المجتمع", body: "x", link: "/community" }, actor);
  const everyone = await N2.sendCustom({ audience: "everyone", title: "خبر", body: "", link: null }, actor);
  assert.ok(nonMembers.recipients >= 2 && everyone.recipients > nonMembers.recipients);
  assert.ok((await kinds(nobody)).includes("custom"), "an account with no membership row gets it");

  // Start-up check: nothing missing after the runner applied every migration
  const { warnAboutPendingMigrations } = await import("../../src/db/migrationCheck");
  assert.deepEqual(await warnAboutPendingMigrations(), []);
  await pool.query("DELETE FROM schema_migrations WHERE name = '010_payment_methods_bit_paybox'");
  assert.deepEqual(await warnAboutPendingMigrations(), ["010_payment_methods_bit_paybox"]);

  console.log(`WELCOME AND RECEIPT OK (${emails.length} emails)`); await pool.end();
})().catch(err => { console.error(err); process.exit(1); });
