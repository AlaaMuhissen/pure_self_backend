import assert from "node:assert/strict";
(async () => {
  const { uploadCommunityFile } = await import("../../src/services/community/storage.service");
  const f = (mimetype: string, buffer: Buffer) => ({ mimetype, buffer, originalname: "x", size: buffer.length } as any);
  await assert.rejects(uploadCommunityFile(f("image/jpeg", Buffer.from("%PDF-1.4 fake"))), /does not match/);
  await assert.rejects(uploadCommunityFile(f("application/pdf", Buffer.from("<html>"))), /does not match/);
  await assert.rejects(uploadCommunityFile(f("text/html", Buffer.from("<html>"))), /does not match/);
  // A real JPEG header passes the check and reaches storage (which fails here: no Supabase)
  await assert.rejects(uploadCommunityFile(f("image/jpeg", Buffer.from([0xff,0xd8,0xff,0xe0,0,0]))), (e: any) => !/does not match/.test(String(e?.message)));
  console.log("UPLOAD CHECKS PASSED"); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
