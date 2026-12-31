// Only for "npx auth generate": builds the same configuration over an empty SQLite
// database, so the CLI can work out the tables D1 needs. Nothing here is deployed.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

export const auth = createAuth({
  database: new DatabaseSync(":memory:"),
  baseURL: "http://localhost:8787",
  secret: "schema-generation-only-not-a-real-secret",
});
