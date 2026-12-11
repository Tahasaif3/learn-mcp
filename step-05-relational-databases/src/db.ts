import pg from "pg";

// One short-lived connection per request. A Worker keeps nothing between requests, so
// there is no pool to share: connect, run the fixed queries, close. (Step 6 puts
// Hyperdrive in front of Neon, which then does the pooling.)

/** Neon's connection string asks for channel binding, which node-postgres does not
 *  need on top of TLS, so it is removed rather than risk a refused handshake. */
export function cleanConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
}

export async function withDb<T>(connectionString: string, work: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: cleanConnectionString(connectionString), connectionTimeoutMillis: 10_000 });
  // Without a listener, a dropped connection is an unhandled error that crashes the request.
  client.on("error", (err) => console.error("Postgres connection error:", err.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}
