import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler, type StatelessMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { registerPrompts } from "./prompts";
import { registerResources } from "./resources";
import { registerTools } from "./tools";

// The handler holds no request data, so it is created once, when the Worker starts.
// For every request it calls this factory, which builds a fresh McpServer, registers
// the tools, resources and prompt, and answers that one request. The notes are not
// kept here: they live in the NOTES KV namespace, which every copy of the Worker can read.
//
// handler.notify sends list-changed notifications, but only to clients that hold an open
// subscriptions/listen stream on this same copy of the Worker. Most chat apps do not, so
// the notification is a best-effort extra and clients still refresh the list themselves.
const handler: StatelessMcpHandler = createMcpHandler(() => {
  const server = new McpServer({ name: "learn-mcp-step-03", version: "1.0.0" });
  registerTools(server, env.NOTES, handler.notify);
  registerResources(server, env.NOTES);
  registerPrompts(server);
  return server;
});

export default {
  fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    return handler(request, workerEnv, ctx);
  },
} satisfies ExportedHandler<Env>;
