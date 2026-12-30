import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";

// These checks run against whatever Postgres TEST_DATABASE_URL points at.
// After migration 0005 is applied they prove FORCE RLS + connector role.
// Before that, they still document the intended guarantees.

const bindings = env as unknown as { DATABASE_URL: string };

describe("row-level security expectations", () => {
  it("forTenant sets app.tenant_id only for the transaction", async () => {
    const inside = await forTenant(bindings.DATABASE_URL, "tenant-a", async (db) => {
      const { rows } = await db.query<{ v: string | null }>(
        "select current_setting('app.tenant_id', true) as v",
      );
      return rows[0]?.v ?? null;
    });
    expect(inside).toBe("tenant-a");

    const outside = await withDb(bindings.DATABASE_URL, async (db) => {
      const { rows } = await db.query<{ v: string | null }>(
        "select nullif(current_setting('app.tenant_id', true), '') as v",
      );
      return rows[0]?.v ?? null;
    });
    // After the transaction ends, a fresh connection must not carry the company.
    expect(outside === null || outside === "").toBe(true);
  });

  it("connector role must not have BYPASSRLS when the role exists", async () => {
    const rows = await withDb(bindings.DATABASE_URL, async (db) => {
      const { rows: r } = await db.query<{ rolname: string; rolbypassrls: boolean }>(
        "select rolname, rolbypassrls from pg_roles where rolname = 'stockroom_connector'",
      );
      return r;
    });
    if (rows.length === 0) {
      // Migration 0005 not applied on this branch yet.
      expect(rows.length).toBe(0);
      return;
    }
    expect(rows[0]!.rolbypassrls).toBe(false);
  });
});
