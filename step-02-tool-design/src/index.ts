import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerTools } from "./tools";

// The handler holds no request data, so it is created once, when the Worker starts.
// For every request it calls this factory, which builds a fresh McpServer, registers
// the tools and answers that one request. The notes are not kept here: they live in
// the NOTES KV namespace, which every copy of the Worker can read.
const handler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-02", version: "1.0.0" });
  registerTools(server, env.NOTES);
  return server;
});

export default {
  fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, workerEnv, ctx);
  },
} satisfies ExportedHandler<Env>;
