// Validation rules that changed meaning with Zod 4: defaults must not leak into PATCH bodies
import assert from "node:assert/strict";

(async () => {
  const { PatchContentSchema, CreateContentSchema } = await import("../../src/schemas/content.schema");
  const { SettingsSchema, PrefsSchema } = await import("../../src/schemas/community.schema");

  // A title-only edit changes only the title (no publish, no free/currency reset)
  assert.deepEqual(PatchContentSchema.parse({ title: "New title" }), { title: "New title" });
  assert.deepEqual(PatchContentSchema.parse({ is_published: false }), { is_published: false });

  // Creating still fills the defaults
  const created = CreateContentSchema.parse({ type: "article", title: "x" });
  assert.equal(created.is_published, true);
  assert.equal(created.is_free, false);
  assert.ok(created.currency);

  // Other partial schemas: nothing appears that was not sent
  assert.deepEqual(PrefsSchema.parse({ email: false }), { email: false });
  assert.deepEqual(SettingsSchema.parse({ period_days: 30 }), { period_days: 30 });

  console.log("SCHEMA DEFAULTS OK");
})().catch((e) => { console.error(e); process.exit(1); });
