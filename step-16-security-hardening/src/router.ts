// The tenant router: the one place that turns a company into a database connection.
// Tools call `data.run(...)` and never learn whether the company is on the shared database
// or on its own dedicated one. The Worker holds no connection string: it only sees the
// Hyperdrive bindings declared in wrangler.jsonc.
import type pg from "pg";
import { forTenant } from "./db";
import type { Tier } from "./tenant";

type HyperdriveLike = { connectionString: string };

export type RouterEnv = {
  HYPERDRIVE?: HyperdriveLike;
  HYPERDRIVE_ENTERPRISE?: HyperdriveLike;
  // Local fallbacks used by migration scripts and by tests that have no Hyperdrive.
  DATABASE_URL?: string;
  ENTERPRISE_DATABASE_URL?: string;
};

/** The only Hyperdrive bindings a tenants row may name. A bad row can never pick another binding. */
export const ALLOWED_BINDINGS = ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"] as const;
export type BindingName = (typeof ALLOWED_BINDINGS)[number];

const FALLBACK: Record<BindingName, "DATABASE_URL" | "ENTERPRISE_DATABASE_URL"> = {
  HYPERDRIVE: "DATABASE_URL",
  HYPERDRIVE_ENTERPRISE: "ENTERPRISE_DATABASE_URL",
};

export function connectionFor(env: RouterEnv, binding: string): string {
  if (!(ALLOWED_BINDINGS as readonly string[]).includes(binding)) {
    throw new Error("This company is routed to an unknown database.");
  }
  const name = binding as BindingName;
  const url = env[name]?.connectionString ?? env[FALLBACK[name]];
  if (!url) throw new Error(`No database is configured for ${name}.`);
  return url;
}

export type TenantRoute = { tier: Tier; binding: BindingName };

/** Reads the company's own row from the shared database, under row-level security. No row means shared. */
export async function routeFor(env: RouterEnv, orgId: string): Promise<TenantRoute> {
  const shared = connectionFor(env, "HYPERDRIVE");
  const row = await forTenant(shared, orgId, async (db) => {
    const { rows } = await db.query<{ tier: Tier; database_binding: string }>(
      "select tier, database_binding from tenants where org_id = $1",
      [orgId],
    );
    return rows[0];
  });
  if (!row || row.tier === "shared") return { tier: "shared", binding: "HYPERDRIVE" };
  if (!(ALLOWED_BINDINGS as readonly string[]).includes(row.database_binding)) {
    throw new Error("This company is routed to an unknown database.");
  }
  return { tier: "dedicated", binding: row.database_binding as BindingName };
}

/** What the tools get: run work for this company, on whichever database is theirs. */
export type TenantData = {
  run: <T>(work: (db: pg.Client) => Promise<T>) => Promise<T>;
};

export function dataFor(env: RouterEnv, orgId: string, route: TenantRoute): TenantData {
  return {
    run: (work) => forTenant(connectionFor(env, route.binding), orgId, work),
  };
}
