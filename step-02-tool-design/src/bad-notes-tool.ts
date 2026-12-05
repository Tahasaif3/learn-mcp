import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// A DELIBERATELY BAD design, kept only to compare with the real tools in tools.ts.
// It is not imported by index.ts, so it is never served. See COMPARISON.md.
//
// What is wrong with it, on purpose:
//  - the name "notes" says nothing about what it does;
//  - there is no description, so the model has nothing to choose with;
//  - one tool does reads, writes and deletes, so no annotation can be right;
//  - "action" is a free string and "data" is anything, so bad calls get through;
//  - the result is a bare "ok" with no id the model can use in a follow-up call.
export function registerBadNotesTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "notes",
    {
      inputSchema: z.object({
        action: z.string(),
        data: z.any().optional(),
      }),
    },
    async ({ action, data }) => {
      if (action === "add") await kv.put(`note:${Date.now()}`, JSON.stringify(data));
      if (action === "remove") await kv.delete(String(data));
      return { content: [{ type: "text", text: "ok" }] };
    },
  );
}
