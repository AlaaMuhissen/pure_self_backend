/**
 * @file migrationCheck.ts
 * @description On start-up, logs an error when the database is missing
 *   migrations that this code needs (new code deployed, `npm run migrate`
 *   not run yet). Such a gap shows up as 500 errors with "column ... does not
 *   exist", so the log names the fix. It never blocks the server.
 */
import { existsSync, readdirSync } from "fs";
import { join } from "path";
import { pool } from "./supabase";

export async function warnAboutPendingMigrations(): Promise<string[]> {
  const dir = join(__dirname, "..", "..", "migrations");
  if (!existsSync(dir)) return [];
  const expected = readdirSync(dir)
    .filter((f) => f.endsWith(".up.sql"))
    .map((f) => f.replace(/\.up\.sql$/, ""));
  try {
    const { rows } = await pool.query<{ name: string }>(
      "SELECT name FROM public.schema_migrations",
    );
    const applied = new Set(rows.map((r) => r.name));
    const missing = expected.filter((n) => !applied.has(n)).sort();
    if (missing.length) {
      console.error(
        `[db] ${missing.length} migration(s) not applied: ${missing.join(", ")}. ` +
          "Run `npm run migrate` in the backend folder, or some pages will fail.",
      );
    }
    return missing;
  } catch (e) {
    console.error("[db] could not check migrations:", e instanceof Error ? e.message : e);
    return [];
  }
}
