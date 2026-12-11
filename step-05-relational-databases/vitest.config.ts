import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The tests run against a real Postgres, never a mock: a mock cannot catch a wrong SQL
// statement. They use the step-05-dev Neon branch (TEST_DATABASE_URL in .dev.vars) and
// remove every company they create, so the branch is left as they found it.
try {
  process.loadEnvFile(".dev.vars");
} catch {
  // Without a .dev.vars file, TEST_DATABASE_URL must already be set in the environment.
}

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Test-only values: they exist inside the test runtime and nowhere else.
      miniflare: {
        bindings: {
          BETTER_AUTH_URL: "https://example.com",
          BETTER_AUTH_SECRET: "test-only-secret-used-inside-vitest-0000",
          DATABASE_URL: process.env.TEST_DATABASE_URL ?? "",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/apply-migrations.ts"], testTimeout: 60_000 },
}));
