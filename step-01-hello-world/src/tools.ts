import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Tool names, descriptions and schemas are written for the model: it picks a
// tool from these alone, so each one says what it does and when to use it.

const GreetInput = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The name of the person to greet, for example 'Amina'."),
});

const GetTimeInput = z.object({
  timezone: z
    .string()
    .max(64)
    .optional()
    .describe(
      "An IANA timezone name such as 'Asia/Karachi' or 'Europe/London'. Defaults to UTC.",
    ),
});

/** Registers both tools on a server. Called once per request, never at module level. */
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Say hello to a person by name. Use this only when the user asks you to greet someone. It does not tell the time.",
      inputSchema: GreetInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ name }) => ({
      content: [{ type: "text", text: `Hello, ${name}! Welcome to Stockroom.` }],
      structuredContent: { greeting: `Hello, ${name}! Welcome to Stockroom.` },
    }),
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, optionally in a given IANA timezone. Use this whenever the user asks what time or date it is somewhere. It does not greet anyone.",
      inputSchema: GetTimeInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";
      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: zone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
      } catch {
        // A clear, recoverable error lets the model fix the input and retry.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `"${zone}" is not a valid IANA timezone. Try a name like "Asia/Karachi" or "Europe/London".`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `It is ${formatted}.` }],
        structuredContent: { timezone: zone, time: formatted },
      };
    },
  );
}
