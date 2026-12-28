import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The tests run against a real Postgres, never a mock: a mock cannot catch a wrong SQL
// statement. They use the step-10 Neon branch (TEST_DATABASE_URL in .dev.vars; there is no separate
// dev branch because the free plan allows 10) and remove every company they create, so
// the branch is left as they found it. Each test company has a random id of its own.
try {
  process.loadEnvFile(".dev.vars");
} catch {
  // Without a .dev.vars file, TEST_DATABASE_URL must already be set in the environment.
}

// Vitest/Miniflare needs this exact name for the HYPERDRIVE binding locally.
if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE =
    process.env.TEST_CONNECTOR_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? "";
}
// The dedicated (enterprise) database has its own Hyperdrive binding.
if (!process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE) {
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE =
    process.env.TEST_CONNECTOR_ENTERPRISE_URL ?? process.env.TEST_ENTERPRISE_DATABASE_URL ?? "";
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The AI binding is remote-only. Tests must need no network and no Cloudflare login,
      // so they use the deterministic test embedder (EMBEDDER=test below) instead.
      remoteBindings: false,
      // Test-only values: they exist inside the test runtime and nowhere else.
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          EMBEDDER: "test",
          BETTER_AUTH_SECRET: "test-only-secret-used-inside-vitest-0000",
          // Step 16: seals confirmations. At least 32 bytes; a different value from the sign-in secret.
          REQUEST_STATE_SECRET: "test-only-request-state-secret-for-vitest-0000000000",
          DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
          ENTERPRISE_DATABASE_URL: process.env.TEST_ENTERPRISE_DATABASE_URL ?? "",
          // The least-privilege role the deployed Worker uses. Row-level security applies to it, so the
          // isolation tests use these, while seeding and cleanup use the owner URLs above.
          CONNECTOR_DATABASE_URL: process.env.TEST_CONNECTOR_DATABASE_URL ?? "",
          CONNECTOR_ENTERPRISE_URL: process.env.TEST_CONNECTOR_ENTERPRISE_URL ?? "",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
}));
