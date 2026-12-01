import { z } from "zod";

/**
 * Fields a user may change on their own profile. Email is managed by Clerk
 * (with verification) and synced on GET /me, so it is not editable here.
 */
export const UpdateMyProfileSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  username: z.string().trim().min(4).max(64).optional(),
  palette_id: z.string().max(40).nullable().optional(),
  profile_image: z.string().url().nullable().optional(),
});
