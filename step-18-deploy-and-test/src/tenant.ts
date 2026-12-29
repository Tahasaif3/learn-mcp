// One tenant context per request. The user and company come only from the verified token;
// the role is read from the database on every request, so removing or demoting someone
// takes effect on their next call. Nothing here ever reads a company from tool input.

export type Tier = "shared" | "dedicated";

export type TenantContext = { orgId: string; userId: string; role: string; tier: Tier };
/** Older name kept so code written for step 6 still reads naturally. */
export type Caller = TenantContext;

export const isAdmin = (ctx: Pick<TenantContext, "role">): boolean => ctx.role === "admin" || ctx.role === "owner";

// --- Tenant-scoped names -------------------------------------------------------------
// Every key, object name, cache entry and log field starts with the company, so two
// companies can never share an entry (later steps reuse these for DOs, queues, events).

const SAFE_PART = /^[A-Za-z0-9_.-]+$/;

function safe(part: string, what: string): string {
  // A ':' or an empty part could make "org:a:settings" collide with another company's name.
  if (!SAFE_PART.test(part)) throw new Error(`Invalid ${what} for a tenant-scoped name.`);
  return part;
}

/** `org:<orgId>:<part>:<part>...` for KV keys, cache keys and log fields. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part after the company.");
  return ["org", safe(ctx.orgId, "company"), ...parts.map((p) => safe(p, "key part"))].join(":");
}

/** `org:<orgId>:user:<userId>` for per-user Durable Objects, or `org:<orgId>` for company-wide ones. */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user"): string {
  const org = `org:${safe(ctx.orgId, "company")}`;
  return scope === "company" ? org : `${org}:user:${safe(ctx.userId, "user")}`;
}

/** Carried by every queue message, Workflow run, task and event, and re-checked when handled. */
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export function makeEnvelope(ctx: Pick<TenantContext, "orgId" | "userId">, requestId: string = crypto.randomUUID()): TenantEnvelope {
  return { orgId: safe(ctx.orgId, "company"), userId: safe(ctx.userId, "user"), requestId };
}

export function parseEnvelope(value: unknown): TenantEnvelope {
  const v = value as Partial<TenantEnvelope> | null;
  if (!v || typeof v.orgId !== "string" || typeof v.userId !== "string" || typeof v.requestId !== "string") {
    throw new Error("Message has no tenant envelope.");
  }
  return { orgId: safe(v.orgId, "company"), userId: safe(v.userId, "user"), requestId: v.requestId };
}

// --- Membership (D1) -----------------------------------------------------------------

/** The caller's current role in the company, or null if they are no longer a member. */
export async function findRole(db: D1Database, userId: string, orgId: string): Promise<string | null> {
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2")
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

export async function listMembers(db: D1Database, orgId: string) {
  const { results } = await db
    .prepare(
      "SELECT user.name AS name, user.email AS email, member.role AS role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ?1 ORDER BY member.createdAt LIMIT 100",
    )
    .bind(orgId)
    .all<{ name: string; email: string; role: string }>();
  return results;
}

export async function listMyCompanies(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      "SELECT organization.id AS id, organization.name AS name, member.role AS role FROM member JOIN organization ON organization.id = member.organizationId WHERE member.userId = ?1 ORDER BY organization.name LIMIT 50",
    )
    .bind(userId)
    .all<{ id: string; name: string; role: string }>();
  return results;
}

export const ROLES = ["member", "admin"] as const;

/** Invite by email. The server sends no email: the invitee accepts on /accept-invitation while signed in. */
export async function createInvitation(db: D1Database, ctx: TenantContext, email: string, role: (typeof ROLES)[number]) {
  const normalized = email.trim().toLowerCase();
  const existing = await db
    .prepare(
      "SELECT 1 AS x FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ?1 AND lower(user.email) = ?2",
    )
    .bind(ctx.orgId, normalized)
    .first();
  if (existing) return { ok: false as const, reason: "That person is already a member." };
  const id = crypto.randomUUID();
  const now = Date.now();
  await db
    .prepare(
      "INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?1, ?2, ?3, ?4, 'pending', ?5, ?6, ?7)",
    )
    .bind(id, ctx.orgId, normalized, role, new Date(now + 7 * 24 * 3600 * 1000).toISOString(), new Date(now).toISOString(), ctx.userId)
    .run();
  return { ok: true as const, id };
}

/** Removes a member of the caller's own company, never the last admin and never yourself. */
export async function removeMember(db: D1Database, ctx: TenantContext, email: string) {
  const normalized = email.trim().toLowerCase();
  const target = await db
    .prepare(
      "SELECT member.id AS id, member.userId AS userId, member.role AS role FROM member JOIN user ON user.id = member.userId WHERE member.organizationId = ?1 AND lower(user.email) = ?2",
    )
    .bind(ctx.orgId, normalized)
    .first<{ id: string; userId: string; role: string }>();
  if (!target) return { ok: false as const, reason: "Not found." };
  if (target.userId === ctx.userId) return { ok: false as const, reason: "You cannot remove yourself." };
  if (target.role === "owner") return { ok: false as const, reason: "The owner cannot be removed." };
  await db.prepare("DELETE FROM member WHERE id = ?1 AND organizationId = ?2").bind(target.id, ctx.orgId).run();
  return { ok: true as const };
}
