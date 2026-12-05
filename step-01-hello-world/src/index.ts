import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerTools } from "./tools";

// The handler holds no request data, so it is created once, when the Worker starts.
// For every request it calls this factory, which builds a fresh McpServer, registers
// the tools and answers that one request. The 2026-07-28 spec has no sessions, so
// any copy of the Worker can answer any request. Anything that must last between
// calls belongs in a store (KV, D1, Neon, a Durable Object), never in module scope.
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-01", version: "1.0.0" });
  registerTools(server);
  return server;
});

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
