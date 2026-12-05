https://learn-mcp-step-02.taha-mcp.workers.dev/mcp

# Step 02 notes: Designing good tools

## What this is

The Step 01 server, with the demo tools replaced by a notes toolset for Stockroom's account notes. The notes are stored in Workers KV (the `NOTES` binding, namespace `learn-mcp-step-02-notes`), not in the Worker's memory.

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | One page of note summaries (no text), with a `nextCursor` | read-only |
| `get_note` | One note in full, by id | read-only |
| `create_note` | Saves a note and returns its id | writes, not destructive |
| `delete_note` | Permanently deletes one note by id | destructive |

There is no auth until Step 4, so anyone with the URL can read, create and delete notes. Only fake sample data goes in.

## Choices

- **One tool per action.** Four small tools, each with one job, so the model picks by purpose and each schema stays small.
- **Descriptions say what a tool does not do.** For example `get_note` says "It does not search", and siblings point at each other.
- **Tight schemas.** Title 1 to 100 characters, body up to 2000, `category` is an enum (default `other`), ids match `note_` plus 12 lowercase letters or digits, `limit` is 1 to 50.
- **Structured output.** Each tool has an output schema and returns `structuredContent` plus a short text summary.
- **Errors that say what to do next.** An unknown id returns "Use list_notes to see the ids that exist." instead of throwing.
- **Summaries in KV metadata.** `list_notes` needs one KV call, not one per note.
- **Note text is data only.** It is never put in a tool description, because a note's text is untrusted.
- **KV is eventually consistent.** A new note can take up to a minute to appear in `list_notes`, and the description says so.
- `src/bad-notes-tool.ts` is a deliberately bad version that is never served. `COMPARISON.md` explains the difference.

## Run, test and deploy

Run these from `step-02-tool-design/`:

```
npm install
npm run dev         # local server at http://localhost:8787/mcp (local KV)
npm run typecheck   # wrangler types && tsc
npm test            # Vitest in the Workers runtime
npm run deploy      # publishes learn-mcp-step-02 to workers.dev
```

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-02-notes`, and its id is in `wrangler.jsonc`.

## Tests

`test/notes.test.ts` checks the four tools and their annotations, the full create, read, list and delete cycle, the error messages, rejected bad input, paging with a cursor, and 20 concurrent `create_note` calls that each get their own id.

## Tool selection test

I worded each prompt the way a user would, without naming a tool. Results in Claude (the tool names come from the tool-call labels in the chat):

| Prompt | Tool picked | Right? |
| --- | --- | --- |
| "Remind me what notes we have saved" | `list_notes` | Yes. The list was empty, and Claude mentioned that a note saved in the last minute may not show up yet, which comes from the tool description. |
| "Save a note that Ali at Karachi Foods wants a price list on Friday." | `create_note` | Yes. Claude chose the `follow_up` category and wrote the date into the note itself. |
| "What did I write in the Karachi Foods note?" | `get_note` | Yes. It returned the saved text. |
| "Get rid of the Karachi Foods note" | `delete_note` | Yes. "Get rid of" shares no word with "delete", and the tool was still picked. |
| "Show me my follow-up notes" | `list_notes` (input `limit: 50`; `claude-list-notes.png` shows the expanded call) | Yes, but the notes had just been deleted, so the list was empty. This did not test the path where Claude lists the notes and then reads the likely ones with `get_note`. |

**Finding: Claude did not ask before deleting.** `delete_note` is sent with `destructiveHint: true` (I checked the live `tools/list`), and its permission was set to "Needs approval" in the connector settings. In two separate chats, including a brand-new one, Claude still deleted the note straight away, with no confirmation. So an annotation is a hint the host may ignore, not a guarantee (ChatGPT, below, did ask). A confirmation that cannot be skipped has to come from the server itself, which is what step 16 adds with elicitation. Until then, only fake data belongs in these notes.

**ChatGPT** (connected as a custom MCP server, `@Stockroom Step 02`):

| Prompt | Tool picked | Asked first? |
| --- | --- | --- |
| "save a note that Ali at Karachi Foods wants a price list on Friday" | `create_note` | Yes: "Allow ChatGPT to use Stockroom Step 02?" with Always allow, Deny and Allow once (`chatgpt-create.png` shows the result) |
| "What notes do we have saved?" | `list_notes` | No. It is read-only, so it ran straight away. |
| "Get rid of the Karachi Foods note" | `delete_note` | Yes: "Permanently delete one saved note using its note identifier." (`chatgpt.png` shows the prompt, `chatgpt-deleted.png` the result) |

**Claude and ChatGPT treat the same annotations differently.** ChatGPT asked before the write and the delete and not before the read, which is what the annotations are for. Claude asked before neither. Either way the host decides, and the user can click "Always allow", so a hint is not a safeguard. Step 16 adds a confirmation inside the server.

ChatGPT also turned the request into its own fields (customer, company, follow-up, due date), but the tool only received a title, the text and a category. The date "Friday, 11 December 2026" was added by the model, not by the server.

## Practice

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 D, 7 D, 8 A, 9 C, 10 A (8 of 10)

I answered these myself, one at a time, and Claude marked each one after I answered. I missed 6 (splitting one tool into several lets each have its own schema and annotations, so a read and a delete are not treated alike; Domain 8.1) and 10 (a specific brief with what must not change, a test and a plan to review makes a change checkable; Domain 3.1).

## Reflection

- **What I learned:** The model never reads my code. It picks a tool from the name, the description and the schema, so those are the interface. All five test prompts picked the right notes tool, even "Get rid of the Karachi Foods note", which shares no word with `delete_note`. I also learned that annotations are only hints: ChatGPT asked before saving and deleting, but Claude deleted a note with no question, even with the permission set to "Needs approval".
- **What was hard and how I got past it:** The deploy was blocked once by a permission setting, so I approved it and retried. The missing delete confirmation in Claude was confusing. I checked the live `tools/list` to confirm the server was sending `destructiveHint: true`, then tried a brand-new chat, and the result was the same, so the cause is the host and not my server. I also missed practice questions 6 and 10, about splitting tools and about briefing an agent, and I re-read why.
- **What I will learn next on my own:** How to make a destructive tool ask for confirmation from inside the server, since a host might not (the elicitation work in Step 16), and how to word a request to Claude Code so the change is small and testable.
