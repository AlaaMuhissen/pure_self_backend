/**
 * @file patient.schema.ts
 * @description
 *   Zod schemas for the patient self-service domain.
 */

import { z } from "zod";

/**
 * What a patient may change on her own profile. `notes` belong to the
 * specialist and are deliberately not editable (or readable) by the patient.
 */
export const PatchPatientProfileSchema = z.object({
  default_session_link: z.string().url().optional().nullable(),
});