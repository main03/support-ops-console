import { drizzle } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";
import * as schema from "@/db/schema";

// Reuse the pool across dev hot reloads.
const g = globalThis as unknown as { pool?: Pool };
export const pool = (g.pool ??= new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 10,
  connectionTimeoutMillis: 10_000,
}));
export const db = drizzle(pool, { schema });

export async function withTx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query("BEGIN");
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (e) {
    await c.query("ROLLBACK").catch((r: Error) => (broken = r));
    throw e;
  } finally {
    c.release(broken); // a client that can't roll back is discarded
  }
}

export async function audit(
  c: Pick<PoolClient, "query">,
  entity: "ticket" | "action" | "order",
  entityId: number,
  event: string,
  actor: string,
  data: object = {},
) {
  await c.query(
    `INSERT INTO audit_events (entity, entity_id, event, actor, data) VALUES ($1,$2,$3,$4,$5)`,
    [entity, entityId, event, actor, JSON.stringify(data)],
  );
}
