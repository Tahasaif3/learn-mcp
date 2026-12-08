https://learn-mcp-step-03.taha-mcp.workers.dev/mcp

# Step 03 notes: Resources and prompts

## What this is

The Step 02 notes server, now offering its data all three ways. The notes are still stored in Workers KV (binding `NOTES`, namespace `learn-mcp-step-03-notes`, separate from Step 02's).

- **Tools** (unchanged): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resources**: each note is at `note://{id}`, through one resource template. `resources/list` lists up to 50 notes without their text, and `resources/read` returns a note's text. An unknown or malformed id returns an error.
- **Prompt**: `summarize_notes`, with an optional `category` argument (`call`, `follow_up`, `pricing` or `other`).

There is no auth until Step 4, so use only fake data.

## Who controls what

| Primitive | Who chooses it | Here |
| --- | --- | --- |
| Tool | The model | `list_notes`, `get_note`, `create_note`, `delete_note` |
| Resource | The host app or the user, who attaches it to a chat | `note://{id}` |
| Prompt | The user, from a menu | `summarize_notes` |

## Tool, resource or prompt?

- `list_notes` and `get_note` stay tools. The model needs to find and read notes by itself while answering, and a resource would wait for a person to attach it.
- `create_note` and `delete_note` must be tools. A resource is read-only, and a prompt only starts a task.
- The notes as `note://{id}` are resources, because a rep may want to attach one to a chat on purpose, without the model deciding.
- `summarize_notes` is a prompt because a manager picks it from a menu and it is the same request every week. A skill would also work (see below).
- Nothing needs to move. `get_note` and the `note://{id}` resource return the same data on purpose, so each party gets control where they expect it.
- I used `category` for the prompt's argument instead of `tag`, because these notes have a category and no tags.

## Why prompts are rarely used, and how a skill differs

Prompts are still in the MCP spec and are not deprecated, but few servers use them, and the MCP maintainers say they have mostly fallen out of use. A prompt is picked by the user from a menu, so a client has to show that menu, and support varies. Step 10 ships reusable procedures as skills served over MCP instead. A skill is chosen by the model, loaded only when the task needs it, and written as ordinary instructions any client can follow, so it travels across clients better.

## List-changed notification

`create_note` and `delete_note` call `handler.notify.resourcesChanged()` after they succeed. It only reaches a client that has an open `subscriptions/listen` stream on the same copy of the Worker. Most chat apps do not hold one, so for them nothing is sent and the client re-lists the resources itself. That is fine for this step. Nothing about it is stored in the Worker's memory that a later request needs.

I checked it with `npm run dev` and two curl commands. The 2026-07-28 spec needs the protocol version in the request's `_meta` and an `Mcp-Method` header that matches the body.

```bash
META='"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}'
H='-H content-type:application/json -H accept:application/json,text/event-stream -H MCP-Protocol-Version:2026-07-28'

# 1. Hold a stream open
curl -N $H -H "Mcp-Method: subscriptions/listen" http://localhost:8787/mcp \
  -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"subscriptions/listen\",\"params\":{$META,\"notifications\":{\"resourcesListChanged\":true}}}"

# 2. In another terminal, create a note while it is open
curl $H -H "Mcp-Method: tools/call" -H "Mcp-Name: create_note" http://localhost:8787/mcp \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{$META,\"name\":\"create_note\",\"arguments\":{\"title\":\"Demo\",\"body\":\"fake\"}}}"
```

The first terminal prints `notifications/subscriptions/acknowledged` and then `notifications/resources/list_changed`. I could not turn this into an automated test: the Workers test runtime runs every call in one request context and fails with "Cannot perform I/O on behalf of a different request".

## Run, test and deploy

Run these from `step-03-resources-and-prompts/`:

```
npm install
npm run dev         # local server at http://localhost:8787/mcp (local KV)
npm run typecheck   # wrangler types && tsc
npm test            # Vitest in the Workers runtime
npm run deploy      # publishes learn-mcp-step-03 to workers.dev
```

## Tests

- `test/notes.test.ts`: the four tools, as in Step 02.
- `test/resources-and-prompts.test.ts`: the `note://{id}` template, `resources/list` (no note text in the list), `resources/read`, unknown and malformed ids, a deleted note leaving the list, `prompts/list`, `prompts/get` with and without `category`, and a bad category being rejected.

## Client check

Checked on 6 and 8 December 2026 with fake data.

| Client | Tools | Resource | Prompt |
| --- | --- | --- | --- |
| claude.ai (web) | `create_note` worked | Not in the `+` menu | Not in the `/` menu, and `/summ` matches nothing |
| ChatGPT (custom MCP server, free plan) | Listed and read the note | Not offered: the `+` menu and `@` show only the plugin | Not offered: nothing in the `+` menu or for `/summ` |
| Claude Code | Connected | Listed and read `note://…` | Not checked |
| MCP Inspector (web 2.18.0 and command line) | Not checked | Listed and read the note (`inspector-resource.png`) | Ran `summarize_notes` with `pricing` (`inspector-prompt.png`) |

The server offers all three, and each host decides what to show a person.

The Inspector showed every note as "Account note", because clients show a resource's `title` before its `name` and each listed note took the template's title. The list now sets `title` to the note's own title, and a test covers it.

## Practice

Practice: 1 D, 2 B, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B. Score 9 of 10 (missed 2: a task picked from a menu with an argument is a prompt, not a resource template).

## Reflection

- **What I learned:** A server can offer tools, resources and prompts, but each client decides what to show. claude.ai and ChatGPT used my tools and showed no menu for the resource or the prompt.
- **What was hard and how I got past it:** I could not find the resource or the prompt in either chat app, so I checked the server with the MCP Inspector to see whether the problem was mine or the client's.
- **What I will learn next on my own:** How a client that does support resources presents them, for example Claude Desktop.
