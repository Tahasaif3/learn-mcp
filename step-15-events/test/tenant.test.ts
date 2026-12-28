import { describe, expect, it } from "vitest";
import { ALLOWED_BINDINGS, connectionFor } from "../src/router";
import { isAdmin, makeEnvelope, parseEnvelope, tenantKey, tenantObjectName } from "../src/tenant";

// Pure unit tests: no database, no network.

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey({ orgId: "acme" }, "settings")).toBe("org:acme:settings");
    expect(tenantKey({ orgId: "acme" }, "cache", "orders", "42")).toBe("org:acme:cache:orders:42");
  });
  it("gives two companies two different keys for the same thing", () => {
    expect(tenantKey({ orgId: "a" }, "settings")).not.toBe(tenantKey({ orgId: "b" }, "settings"));
  });
  it("refuses parts that could make one company's key collide with another's", () => {
    // "a:settings" + "x" would be the same string as company "a", parts "settings", "x".
    expect(() => tenantKey({ orgId: "a:settings" }, "x")).toThrow();
    expect(() => tenantKey({ orgId: "a" }, "b:c")).toThrow();
    expect(() => tenantKey({ orgId: "" }, "x")).toThrow();
    expect(() => tenantKey({ orgId: "a" }, "")).toThrow();
    expect(() => tenantKey({ orgId: "a" })).toThrow();
  });
});

describe("tenantObjectName", () => {
  it("names a per-user object from company and user, and a company-wide one from the company", () => {
    expect(tenantObjectName({ orgId: "acme", userId: "u1" })).toBe("org:acme:user:u1");
    expect(tenantObjectName({ orgId: "acme", userId: "u1" }, "company")).toBe("org:acme");
  });
  it("gives two users in one company different objects, and the same user in two companies different objects", () => {
    expect(tenantObjectName({ orgId: "a", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "a", userId: "u2" }));
    expect(tenantObjectName({ orgId: "a", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "b", userId: "u1" }));
  });
  it("refuses unsafe ids", () => {
    expect(() => tenantObjectName({ orgId: "a:user:x", userId: "u" })).toThrow();
  });
});

describe("TenantEnvelope", () => {
  it("carries company, user and a request id, and survives a JSON round trip", () => {
    const envelope = makeEnvelope({ orgId: "acme", userId: "u1" }, "req-1");
    expect(parseEnvelope(JSON.parse(JSON.stringify(envelope)))).toEqual({ orgId: "acme", userId: "u1", requestId: "req-1" });
  });
  it("rejects a message with no envelope or a malformed one", () => {
    expect(() => parseEnvelope(undefined)).toThrow();
    expect(() => parseEnvelope({ orgId: "a" })).toThrow();
    expect(() => parseEnvelope({ orgId: "a:b", userId: "u", requestId: "r" })).toThrow();
  });
});

describe("roles", () => {
  it("treats owner and admin as admins and everyone else as not", () => {
    expect(isAdmin({ role: "admin" })).toBe(true);
    expect(isAdmin({ role: "owner" })).toBe(true);
    expect(isAdmin({ role: "member" })).toBe(false);
    expect(isAdmin({ role: "" })).toBe(false);
  });
});

describe("the tenant router", () => {
  it("only ever uses a binding on its allow-list", () => {
    expect(ALLOWED_BINDINGS).toEqual(["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]);
    const env = { HYPERDRIVE: { connectionString: "postgres://shared" }, HYPERDRIVE_ENTERPRISE: { connectionString: "postgres://dedicated" } };
    expect(connectionFor(env, "HYPERDRIVE")).toBe("postgres://shared");
    expect(connectionFor(env, "HYPERDRIVE_ENTERPRISE")).toBe("postgres://dedicated");
    expect(() => connectionFor(env, "DB")).toThrow(/unknown database/);
    expect(() => connectionFor(env, "DATABASE_URL")).toThrow(/unknown database/);
  });
  it("fails closed when a binding is missing, instead of falling back to the shared database", () => {
    expect(() => connectionFor({ HYPERDRIVE: { connectionString: "postgres://shared" } }, "HYPERDRIVE_ENTERPRISE")).toThrow(/No database/);
  });
});
