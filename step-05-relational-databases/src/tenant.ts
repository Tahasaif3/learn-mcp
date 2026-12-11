// Who is calling, and which data is theirs. The user and company come only from the
// verified token; the role is read from the database on every request, so removing or
// demoting someone takes effect on their next call.

export type Caller = { userId: string; orgId: string; role: string };

export const isAdmin = (caller: Caller): boolean => caller.role === "admin" || caller.role === "owner";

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
