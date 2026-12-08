import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Category } from "./notes";

// A prompt is a message template that a person picks, often from a slash menu. It is
// still part of the MCP spec but rarely used today: a skill served over MCP (step 10)
// does the same job and is loaded by the model when it is needed. This one stays small.

export function registerPrompts(server: McpServer): void {
  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize my notes",
      description: "Ask for a short summary of the saved account notes, optionally only one category.",
      argsSchema: z.object({
        category: Category.optional().describe("Only summarize this category: call, follow_up, pricing or other. Leave out for all notes."),
      }),
    },
    ({ category }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: [
              "Summarize my saved account notes.",
              category
                ? `Use the list_notes tool and keep only the notes in the "${category}" category.`
                : "Use the list_notes tool to see all the notes.",
              "Read the notes you need with get_note, then reply with one line per customer and a list of follow-ups with their dates.",
              "If there are no matching notes, say so instead of guessing.",
            ].join(" "),
          },
        },
      ],
    }),
  );
}
