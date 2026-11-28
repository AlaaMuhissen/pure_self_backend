import type { PoolClient } from "pg";
import { pool } from "./supabase";

/**
 * Runs `fn` inside BEGIN/COMMIT on a dedicated client.
 * Rolls back on any thrown error and always releases the client, so a
 * connection never goes back to the pool with an open transaction.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
