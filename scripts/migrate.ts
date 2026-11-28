/**
 * Migration runner.
 *
 *   npm run migrate            apply every pending migration
 *   npm run migrate:status     list applied and pending migrations
 *   npm run migrate:down       roll back the most recent migration
 *
 * Migrations live in ./migrations as NNN_name.up.sql with a matching
 * NNN_name.down.sql. Each file runs in its own transaction, and applied files
 * are recorded in public.schema_migrations together with a checksum so an
 * edited, already-applied file is reported instead of silently ignored.
 * A Postgres advisory lock stops two runners from migrating at the same time.
 */
import "dotenv/config";
import { createHash } from "crypto";
import { readdirSync, readFileSync, existsSync } from "fs";
import { join } from "path";
import { Client } from "pg";

const MIGRATIONS_DIR = join(__dirname, "..", "migrations");
const LOCK_KEY = 834_221_907; // arbitrary, constant per project

type Migration = { name: string; up: string; down: string | null; checksum: string };

function loadMigrations(): Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.up\.sql$/.test(f))
    .sort()
    .map((file) => {
      const name = file.replace(/\.up\.sql$/, "");
      const up = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
      const downPath = join(MIGRATIONS_DIR, `${name}.down.sql`);
      const down = existsSync(downPath) ? readFileSync(downPath, "utf8") : null;
      const checksum = createHash("sha256").update(up).digest("hex");
      return { name, up, down, checksum };
    });
}

async function main() {
  const command = process.argv[2] ?? "up";
  if (!["up", "down", "status"].includes(command)) {
    console.error(`Unknown command "${command}". Use up, down or status.`);
    process.exit(1);
  }

  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }

  // Supabase requires SSL. Set DATABASE_SSL=false only for a local database.
  const ssl = process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false };
  const client = new Client({ connectionString: databaseUrl, ssl });
  await client.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migrations (
        name       text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);

    const migrations = loadMigrations();
    const { rows } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM public.schema_migrations ORDER BY name",
    );
    const applied = new Map(rows.map((r) => [r.name, r.checksum]));

    if (command === "status") {
      for (const m of migrations) {
        const sum = applied.get(m.name);
        const state = !sum
          ? "pending"
          : sum === m.checksum
            ? "applied"
            : "applied (file changed since!)";
        console.warn(`${state.padEnd(30)} ${m.name}`);
      }
      return;
    }

    if (command === "up") {
      for (const m of migrations) {
        const sum = applied.get(m.name);
        if (sum && sum !== m.checksum) {
          throw new Error(
            `${m.name} was edited after it was applied. Add a new migration instead of changing it.`,
          );
        }
      }
      const pending = migrations.filter((m) => !applied.has(m.name));
      if (pending.length === 0) {
        console.warn("Nothing to migrate.");
        return;
      }
      for (const m of pending) {
        console.warn(`Applying ${m.name} ...`);
        await client.query("BEGIN");
        try {
          await client.query(m.up);
          await client.query(
            "INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)",
            [m.name, m.checksum],
          );
          await client.query("COMMIT");
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        }
      }
      console.warn(`Applied ${pending.length} migration(s).`);
      return;
    }

    // down: roll back the most recent applied migration
    const last = [...applied.keys()].sort().pop();
    if (!last) {
      console.warn("No applied migrations.");
      return;
    }
    const m = migrations.find((x) => x.name === last);
    if (!m?.down) throw new Error(`No down file for ${last}.`);
    console.warn(`Rolling back ${last} ...`);
    await client.query("BEGIN");
    try {
      await client.query(m.down);
      await client.query("DELETE FROM public.schema_migrations WHERE name = $1", [last]);
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
    console.warn("Done.");
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => {});
    await client.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
