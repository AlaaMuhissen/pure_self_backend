/**
 * @file settings.service.ts
 * @description The single community_settings row: price, WhatsApp details,
 *   texts and limits the admin edits from the Settings screen.
 */
import type { Pool, PoolClient } from "pg";
import { pool } from "../../db/supabase";
import { logAudit } from "./audit.service";

export type LandingContent = {
  title?: string;
  subtitle?: string;
  benefits?: string[];
};

export type CommunitySettings = {
  price: number;
  currency: string;
  period_days: number;
  whatsapp_number: string | null;
  whatsapp_message: string;
  renew_whatsapp_message: string;
  /** Welcome email, edited by the admin. {link}, {name} and {until} are filled in. */
  welcome_email_subject: string;
  /** WhatsApp message for a rejected request ("contact the team"). */
  rejected_whatsapp_message: string;
  welcome_email_text: string;
  expiry_warning_days: number;
  max_concurrent_streams: number;
  landing_content: LandingContent;
  terms_text: string;
  updated_at: Date;
};

const COLUMNS = `price::float8 AS price, currency, period_days, whatsapp_number, whatsapp_message,
  renew_whatsapp_message, welcome_email_subject, welcome_email_text, rejected_whatsapp_message, expiry_warning_days, max_concurrent_streams, landing_content,
  terms_text, updated_at`;

export async function getSettings(db: Pool | PoolClient = pool): Promise<CommunitySettings> {
  const { rows } = await db.query<CommunitySettings>(
    `SELECT ${COLUMNS} FROM public.community_settings WHERE id = 1`,
  );
  if (!rows[0]) throw new Error("Community settings are missing. Run the migrations.");
  return rows[0];
}

export type SettingsPatch = Partial<Omit<CommunitySettings, "updated_at">>;

const EDITABLE: (keyof SettingsPatch)[] = [
  "price",
  "currency",
  "period_days",
  "whatsapp_number",
  "whatsapp_message",
  "renew_whatsapp_message",
  "welcome_email_subject",
  "rejected_whatsapp_message",
  "welcome_email_text",
  "expiry_warning_days",
  "max_concurrent_streams",
  "landing_content",
  "terms_text",
];

export async function updateSettings(
  patch: SettingsPatch,
  actorId: string,
  ip: string | null,
): Promise<CommunitySettings> {
  const keys = EDITABLE.filter((k) => patch[k] !== undefined);
  if (keys.length === 0) return getSettings();

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const before = await getSettings(client);
    const sets = keys.map((k, i) => `${k} = $${i + 1}`);
    const values = keys.map((k) =>
      k === "landing_content" ? JSON.stringify(patch[k]) : (patch[k] as unknown),
    );
    await client.query(
      `UPDATE public.community_settings
          SET ${sets.join(", ")}, updated_by = $${keys.length + 1}
        WHERE id = 1`,
      [...values, actorId],
    );
    const after = await getSettings(client);
    await logAudit(
      {
        actorId,
        action: "settings.update",
        targetType: "settings",
        targetId: "1",
        before,
        after,
        ip,
      },
      client,
    );
    await client.query("COMMIT");
    return after;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Digits only, as wa.me expects. Falls back to ADMIN_WHATSAPP_NUMBER. */
export function whatsappDigits(settings: CommunitySettings): string | null {
  const raw = settings.whatsapp_number || process.env.ADMIN_WHATSAPP_NUMBER || "";
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 8 ? digits : null;
}

/**
 * Builds a wa.me link with the template's {name}, {email} and {username}
 * filled in. Accounts made with a username have no email, so {email} falls
 * back to @username: the admin can still find her.
 */
export function buildWhatsappLink(
  settings: CommunitySettings,
  template: string,
  user: { name?: string | null; email?: string | null; username?: string | null },
): string | null {
  const digits = whatsappDigits(settings);
  if (!digits) return null;
  const username = user.username?.trim() ? `@${user.username.trim()}` : "";
  const text = template
    .replace(/\{name\}/g, user.name?.trim() || "")
    .replace(/\{email\}/g, user.email?.trim() || username)
    .replace(/\{username\}/g, username);
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}
