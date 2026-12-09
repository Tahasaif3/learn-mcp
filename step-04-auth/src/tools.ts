import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Category, Note, NoteId, NoteSummary, deleteNote, getNote, listNotes, putNote } from "./notes";
import { isAdmin, listMembers, type Caller, type NoteStore } from "./tenant";

// Tool names, descriptions and schemas are written for the model: it picks a tool
// from these alone. Each description says what the tool does, what it returns and
// what it does NOT do, so the model does not reach for the wrong sibling. Note
// text is returned only as data fields, never copied into a description, because
// a note's text is untrusted and could contain instructions aimed at the model.

const notFound = (id: string) => ({
  isError: true as const,
  content: [{ type: "text" as const, text: `Note ${id} was not found. Use list_notes to see the ids that exist.` }],
});

/** Registers the tools for one verified caller. Called once per request, never at module level. */
export function registerTools(server: McpServer, store: NoteStore, caller: Caller, db: D1Database): void {
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description:
        "List your saved account notes: id, title, category and creation time for each, without the note text. Returns one page at a time, in no particular order; pass nextCursor back as cursor for the next page. A note saved in the last minute may not show up yet. To read a note's text use get_note. To search the text, list the notes and read the likely ones with get_note.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).default(20).describe("Most notes to return in this page, 1 to 50. Defaults to 20."),
        cursor: z.string().max(512).optional().describe("The nextCursor from the previous page. Leave out for the first page."),
      }),
      outputSchema: z.object({ notes: z.array(NoteSummary), nextCursor: z.string().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit, cursor }) => {
      const result = await listNotes(store, limit, cursor);
      const lines = result.notes.map((n) => `- ${n.id}: ${n.title} [${n.category}]`);
      const more = result.nextCursor ? "\nMore notes are available: pass nextCursor as cursor." : "";
      return {
        content: [{ type: "text", text: `${result.notes.length} note(s):\n${lines.join("\n")}${more}` }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read a note",
      description:
        "Read one saved account note in full, including its text, by id. Use it after list_notes or create_note gave you the id. The same note is also available as the resource note://<id>. It does not search and it does not change anything.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ note: Note }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(store, id);
      if (!note) return notFound(id);
      return {
        content: [{ type: "text", text: `${note.title} [${note.category}], saved ${note.createdAt}:\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Create a note",
      description:
        "Save a new account note, for example what a customer asked for on a call. Returns the new note with its id. It always creates a new note and never edits an existing one; to remove a note use delete_note.",
      inputSchema: z.object({
        title: z.string().trim().min(1).max(100).describe("A short title, up to 100 characters, such as 'Karachi Foods price list'."),
        body: z.string().trim().min(1).max(2000).describe("The note text, up to 2000 characters."),
        category: Category.default("other").describe(
          "call: a conversation with the customer. follow_up: something to do later. pricing: prices or quotes. other: anything else. Defaults to other.",
        ),
      }),
      outputSchema: z.object({ note: Note }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      const note = await putNote(store, input);
      return {
        content: [{ type: "text", text: `Created note ${note.id}: ${note.title}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete a note",
      description:
        "Permanently delete one saved note by id. This cannot be undone. Use it only for a note the user asked to remove. It does not delete several notes at once.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ deleted: z.object({ id: NoteId, title: z.string() }) }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await getNote(store, id);
      if (!note) return notFound(id);
      await deleteNote(store, id);
      return {
        content: [{ type: "text", text: `Deleted note ${id}: ${note.title}` }],
        structuredContent: { deleted: { id, title: note.title } },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company: name, email and role. Only a company admin may use it. It takes no input, because the company is the one chosen when you connected, and it does not add, remove or change anyone.",
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was read from the database for this request, not taken from the token.
      if (!isAdmin(caller)) {
        return {
          isError: true as const,
          content: [{ type: "text" as const, text: "403 Forbidden: only a company admin can list members. Ask an admin of your company." }],
        };
      }
      const members = await listMembers(db, caller.orgId);
      return {
        content: [{ type: "text", text: members.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n") }],
        structuredContent: { members },
      };
    },
  );
}
