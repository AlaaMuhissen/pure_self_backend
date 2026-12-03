import assert from "node:assert/strict";
Object.assign(process.env, { RESEND_API_KEY: "re_test", EMAIL_FROM: "Lubna Space <c@lubna.test>", PUBLIC_APP_URL: "https://lubna.test" });

// Fake Resend: keeps every email sent
const emails: any[] = [];
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  if (String(input) === "https://api.resend.com/emails") { emails.push(JSON.parse(init.body)); return Response.json({ id: "e" + emails.length }); }
  return real(input, init);
}) as typeof fetch;

const H = 3600_000;
const ics = (m: any) => Buffer.from(m.attachments[0].content, "base64").toString("utf8");

(async () => {
  const { pool } = await import("../../src/db/supabase");
  const E = await import("../../src/services/community/events.service");
  const N = await import("../../src/services/community/notifications.service");
  const members = await import("../../src/services/community/members.service");
  const { getCommunityAccess } = await import("../../src/services/community/entitlement.service");
  const { runCommunityJobs } = await import("../../src/services/community/jobs.service");
  const { EventSchema } = await import("../../src/schemas/community.schema");
  const ctl = await import("../../src/controllers/communityEvents.controller");

  const mk = async (c: string, role = "user") => (await pool.query("INSERT INTO users (clerk_user_id,name,email,role) VALUES ($1,$1,$2,$3) RETURNING id", [c, c + "@x.com", role])).rows[0].id;
  const admin = await mk("adm", "admin"), sp = await mk("sp", "specialist"), sp2 = await mk("sp2", "specialist"), a = await mk("a"), e = await mk("e"), o = await mk("o");
  const actor = { userId: admin, ip: null };
  const { id: am } = await members.addMemberByEmail("a@x.com", actor);
  await members.recordPayment(am, { amount: 30, currency: "USD", method: "cash" }, actor);
  const { id: em } = await members.addMemberByEmail("e@x.com", actor);
  await members.recordPayment(em, { amount: 30, currency: "USD", method: "cash", starts_at: new Date(Date.now() - 40 * 864e5), ends_at: new Date(Date.now() - 864e5) }, actor);
  const SP = { userId: sp, ip: null, isAdmin: false }, SP2 = { userId: sp2, ip: null, isAdmin: false }, AD = { userId: admin, ip: null, isAdmin: true };

  // Validation: https only, ends after start, at most 12 hours
  const base = { title: "لقاء التنفّس", description: "جلسة جماعية", starts_at: new Date(Date.now() + 3 * 864e5), ends_at: new Date(Date.now() + 3 * 864e5 + H), meeting_url: "https://us02web.zoom.us/j/123?pwd=x", notify: true };
  assert.throws(() => EventSchema.parse({ ...base, meeting_url: "http://zoom.us/j/1" }));
  assert.throws(() => EventSchema.parse({ ...base, meeting_url: "javascript:alert(1)" }));
  assert.throws(() => EventSchema.parse({ ...base, ends_at: base.starts_at }));
  assert.throws(() => EventSchema.parse({ ...base, ends_at: new Date(base.starts_at.getTime() + 13 * H) }));
  const input = EventSchema.parse(base);

  // A specialist adds an event: one notice per member, exactly once even when run twice at once
  const { event: ev, shouldNotify } = await E.createEvent(input, SP);
  assert.equal(shouldNotify, true); assert.equal(ev.provider, "zoom"); assert.equal(ev.host_name, "sp");
  const [n1, n2] = await Promise.all([E.announcePendingEvents(), E.announcePendingEvents()]);
  assert.equal(n1 + n2, 3, "a, admin, sp2; not the specialist who added it, not expired e, not o");
  assert.equal(await E.announcePendingEvents(), 0, "never twice");
  const kinds = async (u: string) => (await N.listMyNotifications(u, { limit: 50 })).items.map((x: any) => x.kind);
  assert.deepEqual(await kinds(a), ["event_new"]);
  assert.deepEqual(await kinds(e), []); assert.deepEqual(await kinds(sp), []);

  // Email: join button with the meeting link, calendar invite, link to the calendar on the site
  await N.processDeliveries(100);
  const mail = emails.find((m) => m.to[0] === "a@x.com" && m.subject.startsWith("لقاء جديد"));
  assert.ok(mail, "a got the email");
  assert.ok(mail.html.includes("https://us02web.zoom.us/j/123?pwd=x") && mail.html.includes("الانضمام إلى الجلسة"));
  assert.ok(mail.html.includes(`https://lubna.test/community?view=events&amp;event=${ev.id}`));
  assert.ok(mail.html.includes("LUBNA SPACE"));
  assert.match(mail.attachments[0].content_type, /text\/calendar.*method=REQUEST/);
  const inv = ics(mail);
  assert.ok(inv.includes(`UID:${ev.id}@lubnaspace`) && inv.includes("METHOD:REQUEST") && inv.includes("SEQUENCE:0") && inv.includes("ATTENDEE"));
  assert.ok(inv.split("\r\n").every((l) => Buffer.byteLength(l) <= 75), "lines folded");

  // Who can see the calendar: active members and staff only, and only staff see can_edit
  const A = await getCommunityAccess(a), EX = await getCommunityAccess(e), O = await getCommunityAccess(o);
  const list = await E.listEvents(A, {});
  assert.equal(list.locked, false); assert.equal(list.items.length, 1); assert.equal(list.items[0].meeting_url, base.meeting_url); assert.equal(list.items[0].can_edit, false);
  for (const x of [EX, O]) { const l = await E.listEvents(x, {}); assert.equal(l.locked, true); assert.equal(l.items.length, 0); }
  await assert.rejects(E.getEvent(EX, ev.id), /Active membership/);
  assert.equal((await E.upcomingEvents(A)).items.length, 1);

  // Only the author or an admin can change it
  await assert.rejects(E.updateEvent(ev.id, input, SP2), /only change events you added/);

  // Editing the description only: no notice
  emails.length = 0;
  const r0 = await E.updateEvent(ev.id, { ...input, description: "وصف أوضح" }, SP);
  assert.equal(r0.shouldNotify, false); assert.equal(await E.announcePendingEvents(), 0);

  // Moving it: members told, invite replaced (same UID, higher SEQUENCE)
  const moved = { ...input, starts_at: new Date(input.starts_at.getTime() + 864e5), ends_at: new Date(input.ends_at.getTime() + 864e5) };
  const r1 = await E.updateEvent(ev.id, moved, AD);
  assert.equal(r1.shouldNotify, true);
  assert.equal(await E.announcePendingEvents(), 3, "a, sp (the author), sp2; not the admin who moved it");
  await N.processDeliveries(100);
  const upd = emails.find((m) => m.to[0] === "a@x.com");
  assert.ok(upd.subject.startsWith("تغيير في موعد اللقاء"));
  assert.ok(ics(upd).includes(`UID:${ev.id}@lubnaspace`) && ics(upd).includes("SEQUENCE:1"));

  // Members were told: it cannot be deleted silently, it must be cancelled
  await assert.rejects(E.deleteEvent(ev.id, AD), /Cancel it instead/);
  emails.length = 0;
  const c = await E.cancelEvent(ev.id, SP);
  assert.equal(c.shouldNotify, true); assert.equal(c.event.status, "cancelled");
  await E.announcePendingEvents(); await N.processDeliveries(100);
  const can = emails.find((m) => m.to[0] === "a@x.com");
  assert.ok(can.subject.startsWith("أُلغي اللقاء") && !can.html.includes("الانضمام إلى الجلسة"));
  assert.ok(ics(can).includes("METHOD:CANCEL") && ics(can).includes("STATUS:CANCELLED") && ics(can).includes("SEQUENCE:2"));
  assert.match(can.attachments[0].content_type, /method=CANCEL/);
  assert.equal((await E.cancelEvent(ev.id, SP)).shouldNotify, false, "cancelling twice says nothing");
  await assert.rejects(E.updateEvent(ev.id, input, SP), /cancelled/);
  assert.equal((await E.listEvents(A, {})).items[0].status, "cancelled", "members still see it, marked cancelled");
  await E.deleteEvent(ev.id, SP);

  // Added without telling: no notice; deleting is fine
  const quiet = await E.createEvent({ ...input, notify: false }, AD);
  assert.equal(await E.announcePendingEvents(), 0);
  await E.deleteEvent(quiet.event.id, AD);

  // Reminder ~24h before, once, through the scheduler; not when the announcement came inside that day
  const soon = { ...input, starts_at: new Date(Date.now() + 20 * H), ends_at: new Date(Date.now() + 21 * H) };
  const early = await E.createEvent(soon, AD);
  await pool.query("UPDATE community_events SET pending_notice = NULL, notified_at = now() - interval '3 days' WHERE id = $1", [early.event.id]);
  const late = await E.createEvent(soon, AD); // announced now, 20h before: no reminder
  await runCommunityJobs();
  await runCommunityJobs();
  const reminders = (await N.listMyNotifications(a, { limit: 50 })).items.filter((x: any) => x.kind === "event_reminder");
  assert.equal(reminders.length, 1, "one reminder, for the early event only");
  assert.ok(reminders[0].link.endsWith(early.event.id));
  assert.equal((await N.listMyNotifications(a, { limit: 50 })).items.filter((x: any) => x.kind === "event_new" && x.link.endsWith(late.event.id)).length, 1, "the scheduler sent the late event's notice");

  // Reminder pref off: no reminder
  await N.savePrefs(a, { reminders: false });
  const third = await E.createEvent({ ...soon }, AD);
  await pool.query("UPDATE community_events SET pending_notice = NULL, notified_at = now() - interval '3 days' WHERE id = $1", [third.event.id]);
  await runCommunityJobs();
  assert.equal((await N.listMyNotifications(a, { limit: 50 })).items.filter((x: any) => x.kind === "event_reminder").length, 1);

  // Moving an event resets its reminder
  await pool.query("UPDATE community_events SET reminded_at = now() WHERE id = $1", [early.event.id]);
  await E.updateEvent(early.event.id, { ...soon, starts_at: new Date(Date.now() + 22 * H), ends_at: new Date(Date.now() + 23 * H), notify: false }, AD);
  assert.equal((await pool.query("SELECT reminded_at FROM community_events WHERE id = $1", [early.event.id])).rows[0].reminded_at, null);

  // Past events cannot be created; ranges are checked
  await assert.rejects(E.createEvent({ ...input, starts_at: new Date(Date.now() - 2 * H), ends_at: new Date(Date.now() - H) }, AD), /already ended/);
  await assert.rejects(E.listEvents(A, { from: new Date(), to: new Date(Date.now() - 1) }), /must end after/);

  // Staff list
  const adm = await E.listAdminEvents(SP, { when: "upcoming", limit: 50, offset: 0 });
  assert.ok(adm.total >= 3); assert.ok(adm.items.every((x) => x.can_edit === false), "specialist sp added none of these");

  // Controller: create returns 201 and notifies in the background
  let status = 0, body: any = null;
  const res: any = { status(s: number) { status = s; return res; }, json(b: any) { body = b; return res; } };
  await ctl.createEventHandler({ auth: { userId: sp, role: "specialist" }, body: { ...base, starts_at: base.starts_at.toISOString(), ends_at: base.ends_at.toISOString() }, ip: "1.1.1.1" } as any, res);
  assert.equal(status, 201); assert.equal(body.data.notified, true); assert.equal(body.data.can_edit, true);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal((await pool.query("SELECT pending_notice FROM community_events WHERE id = $1", [body.data.id])).rows[0].pending_notice, null, "sent right away");

  await pool.end();
  console.log("events ok");
})().catch((err) => { console.error(err); process.exit(1); });
