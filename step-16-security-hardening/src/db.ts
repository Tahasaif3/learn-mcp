import pg from "pg";
import { describeError } from "./redact";

/** Neon's connection string asks for channel binding; node-postgres does not need it on top of TLS. */
export function cleanConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
}

/** Prefer Hyperdrive's pooled connection string when the binding exists. */
export function resolveDatabaseUrl(env: {
  DATABASE_URL?: string;
  HYPERDRIVE?: { connectionString: string };
}): string {
  const fromHyperdrive = env.HYPERDRIVE?.connectionString;
  if (fromHyperdrive) return fromHyperdrive;
  if (env.DATABASE_URL) return env.DATABASE_URL;
  throw new Error("No database URL: set HYPERDRIVE or DATABASE_URL");
}

export async function withDb<T>(connectionString: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({
    connectionString: cleanConnectionString(connectionString),
    connectionTimeoutMillis: 10_000,
  });
  client.on("error", (err) => console.error("Postgres connection error:", describeError(err)));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

/**
 * Open one transaction, set the company for this transaction only
 * (`set_config(..., true)` = local to the transaction), run the tool work, commit.
 * Every business tool must go through this so pooled connections never leak a company.
 */
export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  work: (db: pg.Client) => Promise<T>,
): Promise<T> {
  return withDb(connectionString, async (client) => {
    await client.query("begin");
    try {
      await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    }
  });
}
