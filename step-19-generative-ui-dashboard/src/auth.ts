import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadata } from "./client-metadata-fetch";
import { STOCKROOM_SCOPES } from "./scopes";

// Better Auth is both the sign-in service and the OAuth server for /mcp. This file
// takes everything it needs as arguments, so the Worker, the tests and the schema
// generator can all build the same configuration.

export type AuthSettings = { database: BetterAuthOptions["database"]; baseURL: string; secret: string };

type MemberRow = { organizationId: string };

export function createAuth({ database, baseURL, secret }: AuthSettings) {
  // The companies a user belongs to. Declared first because the hooks below use it.
  let companiesOf: (userId: string) => Promise<string[]>;

  const auth = betterAuth({
    database,
    baseURL, // the public origin; Better Auth serves itself under /api/auth
    secret, // signs cookies and the OAuth query, and encrypts the token signing keys
    // Cloudflare sets this header itself, so a caller cannot fake their address.
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    emailAndPassword: { enabled: true, minPasswordLength: 10 },
    // Counted in D1, because a Worker's memory is not shared between its copies.
    rateLimit: { enabled: true, storage: "database" },
    // /token is the jwt plugin's own endpoint; OAuth clients use /oauth2/token. The
    // organization endpoints that create companies, invite people or list members are off:
    // the admin-only tools do that, checking the role themselves. Accepting an invitation stays
    // on, because Better Auth checks the signed-in user's email against the invitation.
    disabledPaths: [
      "/token",
      "/organization/create",
      "/organization/invite-member",
      "/organization/list-members",
      "/organization/get-full-organization",
    ],
    databaseHooks: {
      session: {
        create: {
          // Every user belongs to a company. A first sign-in creates a personal one.
          before: async (session, context) => {
            if (!context) return;
            const adapter = context.context.adapter;
            let membership = await adapter.findOne<MemberRow>({
              model: "member",
              where: [{ field: "userId", value: session.userId }],
            });
            if (!membership) {
              const company = await adapter.create({
                model: "organization",
                data: { name: "Personal company", slug: `personal-${session.userId.toLowerCase()}`, createdAt: new Date() },
              });
              membership = await adapter.create({
                model: "member",
                data: { organizationId: company.id, userId: session.userId, role: "admin", createdAt: new Date() },
              });
            }
            return { data: { ...session, activeOrganizationId: membership!.organizationId } };
          },
        },
      },
    },
    plugins: [
      jwt(), // signs access tokens, so /mcp can verify them without a database lookup
      organization({ creatorRole: "admin", allowUserToCreateOrganization: false }),
      // The OAuth 2.1 server for MCP. It also serves the discovery metadata.
      mcp({
        loginPage: "/login",
        consentPage: "/consent",
        resource: `${baseURL}/mcp`, // tokens are only valid for this server
        // What a connection can be granted. A client that names no scope gets all of them; one that asks for
        // fewer (say only stockroom:read) gets a token that cannot write, whatever the person's role.
        scopes: ["openid", "profile", "email", "offline_access", ...STOCKROOM_SCOPES],
        // Dynamic Client Registration is deprecated; kept only for older clients.
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        // Which company this connection is for. It is fixed when the user connects.
        postLogin: {
          page: "/select-company",
          shouldRedirect: async ({ user, isContinuation }) => {
            if (isContinuation) return false; // consentReferenceId still checks membership
            return (await companiesOf(user.id)).length > 1;
          },
          consentReferenceId: async ({ user, session }) => {
            const companyId = session.activeOrganizationId as string | undefined;
            if (!companyId || !(await companiesOf(user.id)).includes(companyId)) {
              throw new Error("No company is selected for this connection.");
            }
            return companyId;
          },
        },
        // The verified token carries the company, so no tool ever takes it as input.
        customAccessTokenClaims: ({ referenceId }) => ({ org_id: referenceId }),
      }),
      // Client ID Metadata Documents: the preferred way for Claude and ChatGPT to register.
      cimd({ fetchClientMetadataResource: fetchClientMetadata, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  companiesOf = async (userId) => {
    const { adapter } = await auth.$context;
    const rows = await adapter.findMany<MemberRow>({ model: "member", where: [{ field: "userId", value: userId }] });
    return rows.map((row) => row.organizationId);
  };
  return auth;
}
