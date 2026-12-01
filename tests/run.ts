/**
 * run.ts — tests
 *
 * Runs every test suite in tests/community against a throwaway Postgres
 * database. Each suite gets a clean database: the public schema is dropped,
 * the users baseline is created, and all migrations are applied, which also
 * checks that the migrations apply from scratch.
 *
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ana_test npm test
 *   npm test -- members videos        # only some suites
 *
 * Safety: the suites delete data. The runner only accepts a database on
 * localhost (or inside CI), and never reads DATABASE_URL from .env.
 */

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

const ROOT = path.resolve(__dirname, "..");
const SUITES_DIR = path.join(__dirname, "community");
const BASELINE = readFileSync(path.join(__dirname, "setup", "baseline.sql"), "utf8");

const url = process.env.TEST_DATABASE_URL;
if (!url) {
  console.error("Set TEST_DATABASE_URL to a local, disposable Postgres database.");
  process.exit(2);
}
const host = new URL(url).hostname || new URL(url).searchParams.get("host") || "";
const local = ["localhost", "127.0.0.1", "::1", ""].includes(host) || host.startsWith("/");
if (!local && process.env.CI !== "true") {
  console.error(`Refusing to run: ${host} is not a local database. The tests delete data.`);
  process.exit(2);
}

// What the suites see: the test database and harmless placeholders
const env = {
  ...process.env,
  DATABASE_URL: url,
  DATABASE_SSL: "false",
  SUPABASE_URL: process.env.SUPABASE_URL_TEST ?? "http://localhost:54321",
  SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
  CLERK_SECRET_KEY: "sk_test_placeholder",
  RESEND_API_KEY: "",
  DOTENV_CONFIG_PATH: path.join(__dirname, "setup", "no.env"), // never load the developer's .env
};

async function resetDatabase() {
  const c = new Client({ connectionString: url, ssl: false });
  await c.connect();
  await c.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await c.query(BASELINE);
  await c.end();
  const r = spawnSync("npx", ["tsx", "scripts/migrate.ts", "up"], { cwd: ROOT, env, encoding: "utf8", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`Migrations failed:\n${r.stdout}\n${r.stderr}`);
}

async function main() {
  const only = process.argv.slice(2);
  const suites = readdirSync(SUITES_DIR)
    .filter(f => f.endsWith(".test.ts"))
    .map(f => f.replace(".test.ts", ""))
    .filter(n => only.length === 0 || only.includes(n))
    .sort();

  const failed: string[] = [];
  for (const name of suites) {
    await resetDatabase();
    const started = Date.now();
    const r = spawnSync("npx", ["tsx", path.join(SUITES_DIR, `${name}.test.ts`)], {
      cwd: ROOT, env, encoding: "utf8", timeout: 300_000, shell: process.platform === "win32",
    });
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    const last = (r.stdout || "").trim().split("\n").pop() ?? "";
    if (r.status === 0) {
      console.log(`✓ ${name.padEnd(12)} ${secs}s  ${last}`);
    } else {
      failed.push(name);
      console.log(`✗ ${name.padEnd(12)} ${secs}s`);
      console.log((r.stdout || "").split("\n").slice(-20).join("\n"));
      console.log((r.stderr || "").split("\n").slice(-30).join("\n"));
    }
  }
  console.log(`\n${suites.length - failed.length}/${suites.length} suites passed`);
  if (failed.length) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
