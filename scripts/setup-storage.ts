/**
 * Creates the private Supabase Storage bucket used by the community
 * (post images and attachments). Safe to run more than once.
 *
 *   npm run setup:storage
 *
 * Files in this bucket are never public: the API hands out signed URLs that
 * expire after a few minutes, and only after checking the member's access.
 */
import "dotenv/config";
import { createClient } from "@supabase/supabase-js";

const BUCKET = process.env.COMMUNITY_BUCKET || "community-private";

const ALLOWED_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
];

async function main() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  const { data: existing, error: getError } = await supabase.storage.getBucket(BUCKET);
  const options = { public: false, fileSizeLimit: "25MB", allowedMimeTypes: ALLOWED_MIME_TYPES };

  if (existing && !getError) {
    if (existing.public) {
      console.error(`Bucket "${BUCKET}" exists but is PUBLIC. Make it private in Supabase first.`);
      process.exit(1);
    }
    const { error } = await supabase.storage.updateBucket(BUCKET, options);
    if (error) throw error;
    console.warn(`Bucket "${BUCKET}" already exists and is private. Limits updated.`);
    return;
  }

  const { error } = await supabase.storage.createBucket(BUCKET, options);
  if (error) throw error;
  console.warn(`Created private bucket "${BUCKET}".`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
