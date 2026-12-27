// The embedder for command-line scripts. `real` calls Workers AI (bge-m3) through Wrangler's own
// login, so no API token is written anywhere; without it, the deterministic test embedder is used.
import { getPlatformProxy } from "wrangler";
import { testEmbedder, workersAiEmbedder, type Embedder } from "../src/embedder.ts";

export async function cliEmbedder(real: boolean): Promise<{ embedder: Embedder; dispose: () => Promise<void> }> {
  if (!real) return { embedder: testEmbedder, dispose: async () => {} };
  // Wrangler asks for a local Hyperdrive string for the bindings in wrangler.jsonc, even though
  // this script never uses them. Any placeholder will do.
  const placeholder = "postgres://placeholder:placeholder@localhost:5432/placeholder";
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??= placeholder;
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE ??= placeholder;
  const proxy = await getPlatformProxy<{ AI: { run: (model: string, input: unknown) => Promise<unknown> } }>({
    configPath: "wrangler.jsonc",
    persist: false,
  });
  return { embedder: workersAiEmbedder(proxy.env.AI), dispose: () => proxy.dispose() };
}
