/**
 * @file storage.service.ts
 * @description Private file storage for community posts (images and PDFs).
 *   Files live in the private COMMUNITY_BUCKET and are only ever served
 *   through short-lived signed URLs, issued after the access check.
 */
import crypto from "crypto";
import multer from "multer";
import { supabaseAdmin } from "../../db/supabase";
import { COMMUNITY_BUCKET, SIGNED_FILE_URL_SECONDS } from "../../config/community";
import { badRequest } from "../../libs/httpError";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const TYPES: Record<
  string,
  { ext: string; kind: "image" | "file"; magic: (b: Buffer) => boolean }
> = {
  "image/jpeg": {
    ext: "jpg",
    kind: "image",
    magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  },
  "image/png": {
    ext: "png",
    kind: "image",
    magic: (b) =>
      b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  "image/webp": {
    ext: "webp",
    kind: "image",
    magic: (b) =>
      b.subarray(0, 4).toString("ascii") === "RIFF" &&
      b.subarray(8, 12).toString("ascii") === "WEBP",
  },
  "image/gif": {
    ext: "gif",
    kind: "image",
    magic: (b) => b.subarray(0, 4).toString("ascii") === "GIF8",
  },
  "application/pdf": {
    ext: "pdf",
    kind: "file",
    magic: (b) => b.subarray(0, 5).toString("ascii") === "%PDF-",
  },
};

/** Multer: one file in memory, size-capped, declared type checked here and bytes checked later. */
export const communityUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (!TYPES[file.mimetype]) return cb(badRequest("Unsupported file type"));
    cb(null, true);
  },
}).single("file");

export type UploadedFile = {
  storage_path: string;
  kind: "image" | "file";
  file_name: string;
  mime_type: string;
  size_bytes: number;
  url: string;
};

/** Uploads one file after checking that its bytes match its declared type. */
export async function uploadCommunityFile(file: Express.Multer.File): Promise<UploadedFile> {
  const type = TYPES[file.mimetype];
  if (!type || !type.magic(file.buffer))
    throw badRequest("The file content does not match its type");

  // Original names can be non-Latin (Arabic); keep them for display only.
  const fileName = Buffer.from(file.originalname, "latin1").toString("utf8").slice(0, 200);
  const path = `posts/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${type.ext}`;

  const { error } = await supabaseAdmin.storage
    .from(COMMUNITY_BUCKET)
    .upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
  if (error) throw error;

  const [url] = await signPaths([path]);
  return {
    storage_path: path,
    kind: type.kind,
    file_name: fileName,
    mime_type: file.mimetype,
    size_bytes: file.size,
    url: url ?? "",
  };
}

/** Signed URLs in the same order as `paths` (empty string when signing failed). */
export async function signPaths(paths: string[]): Promise<string[]> {
  if (paths.length === 0) return [];
  const { data, error } = await supabaseAdmin.storage
    .from(COMMUNITY_BUCKET)
    .createSignedUrls(paths, SIGNED_FILE_URL_SECONDS);
  if (error) throw error;
  const byPath = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  return paths.map((p) => byPath.get(p) ?? "");
}

export async function removePaths(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  const { error } = await supabaseAdmin.storage.from(COMMUNITY_BUCKET).remove(paths);
  if (error) console.error("[community storage] remove failed", error.message);
}

/** Only paths this module created may be attached to posts. */
export function isCommunityPath(path: string): boolean {
  return /^posts\/\d{4}-\d{2}\/[0-9a-f-]{36}\.(jpg|png|webp|gif|pdf)$/.test(path);
}
