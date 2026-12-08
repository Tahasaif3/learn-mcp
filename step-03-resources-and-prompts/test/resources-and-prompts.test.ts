import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

let nextId = 1000;

// Sends one JSON-RPC request to /mcp the way an MCP client does over Streamable HTTP.
async function rpc(method: string, params: Record<string, unknown> = {}) {
  const res = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
    }),
  );
  const text = await res.text();
  const json = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
  return JSON.parse(json ?? "{}");
}

const callTool = (name: string, args: Record<string, unknown>) => rpc("tools/call", { name, arguments: args });

async function createNote(title: string, body: string, category = "other") {
  return (await callTool("create_note", { title, body, category })).result.structuredContent.note as { id: string };
}

describe("notes as resources", () => {
  it("advertises the note://{id} template", async () => {
    const { result } = await rpc("resources/templates/list");
    expect(result.resourceTemplates.map((t: { uriTemplate: string }) => t.uriTemplate)).toContain("note://{id}");
  });

  it("lists each saved note as a resource, without its text", async () => {
    const note = await createNote("Karachi Foods", "Secret body text for the list test", "pricing");
    const { result } = await rpc("resources/list");
    const entry = result.resources.find((r: { uri: string }) => r.uri === `note://${note.id}`);
    expect(entry).toMatchObject({ name: "Karachi Foods", title: "Karachi Foods" });
    expect(JSON.stringify(result.resources)).not.toContain("Secret body text");
  });

  it("reads a note's text with resources/read", async () => {
    const note = await createNote("Lahore Traders", "Wants a quote on Monday", "follow_up");
    const { result } = await rpc("resources/read", { uri: `note://${note.id}` });
    const text: string = result.contents[0].text;
    expect(text).toContain("Lahore Traders");
    expect(text).toContain("Category: follow_up");
    expect(text).toContain("Wants a quote on Monday");
  });

  it("returns an error for a note that does not exist or an id that is not valid", async () => {
    for (const uri of ["note://note_000000000000", "note://not-an-id"]) {
      const reply = await rpc("resources/read", { uri });
      expect(reply.error).toBeDefined();
      expect(reply.result).toBeUndefined();
    }
  });

  it("stops listing a note once it is deleted", async () => {
    const note = await createNote("Short lived", "Will be deleted");
    await callTool("delete_note", { id: note.id });
    const { result } = await rpc("resources/list");
    expect(result.resources.map((r: { uri: string }) => r.uri)).not.toContain(`note://${note.id}`);
  });
});

describe("the summarize_notes prompt", () => {
  it("is listed with an optional category argument", async () => {
    const { result } = await rpc("prompts/list");
    const prompt = result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt).toBeDefined();
    const category = prompt.arguments.find((a: { name: string }) => a.name === "category");
    expect(category.required).toBeFalsy();
  });

  it("asks the model to use the notes tools for all notes by default", async () => {
    const { result } = await rpc("prompts/get", { name: "summarize_notes", arguments: {} });
    const text: string = result.messages[0].content.text;
    expect(result.messages[0].role).toBe("user");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).not.toContain("category");
  });

  it("narrows the request to one category when given", async () => {
    const { result } = await rpc("prompts/get", { name: "summarize_notes", arguments: { category: "pricing" } });
    expect(result.messages[0].content.text).toContain('"pricing"');
  });

  it("rejects a category that does not exist", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: { category: "gossip" } });
    expect(reply.error).toBeDefined();
  });
});
