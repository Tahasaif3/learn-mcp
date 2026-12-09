import { beforeAll, describe, expect, it } from "vitest";
import { client, signIn } from "./helpers";

let rpc: ReturnType<typeof client>["rpc"];
let call: ReturnType<typeof client>["call"];

beforeAll(async () => {
  ({ rpc, call } = client(await signIn()));
});

describe("the notes tools", () => {
  it("lists five tools with the right annotations", async () => {
    const { result } = await rpc("tools/list", {});
    const tools = Object.fromEntries(result.tools.map((t: { name: string }) => [t.name, t]));
    expect(Object.keys(tools).sort()).toEqual(["create_note", "delete_note", "get_note", "list_company_members", "list_notes"]);
    expect(tools.list_notes.annotations.readOnlyHint).toBe(true);
    expect(tools.get_note.annotations.readOnlyHint).toBe(true);
    expect(tools.create_note.annotations.readOnlyHint).toBe(false);
    expect(tools.delete_note.annotations.destructiveHint).toBe(true);
    for (const tool of Object.values(tools) as { description: string; outputSchema: unknown }[]) {
      expect(tool.description.length).toBeGreaterThan(40);
      expect(tool.outputSchema).toBeDefined();
    }
  });

  it("creates, reads, lists and deletes a note", async () => {
    const created = (await call("create_note", { title: "Karachi Foods", body: "Wants a price list on Friday", category: "pricing" })).result;
    const { id } = created.structuredContent.note;
    expect(id).toMatch(/^note_[a-z0-9]{12}$/);
    expect(created.content[0].text).toContain(id);

    const read = (await call("get_note", { id })).result;
    expect(read.structuredContent.note.body).toBe("Wants a price list on Friday");

    const listed = (await call("list_notes", { limit: 50 })).result.structuredContent.notes;
    expect(listed.find((n: { id: string }) => n.id === id)).toMatchObject({ title: "Karachi Foods", category: "pricing" });
    // The list holds summaries only, never the note text.
    expect(JSON.stringify(listed)).not.toContain("price list");

    const deleted = (await call("delete_note", { id })).result;
    expect(deleted.structuredContent.deleted.id).toBe(id);
    expect((await call("get_note", { id })).result.isError).toBe(true);
  });

  it("defaults the category to other", async () => {
    const { result } = await call("create_note", { title: "Quick note", body: "No category given" });
    expect(result.structuredContent.note.category).toBe("other");
  });

  it("returns a recoverable error that names the next step for an unknown note", async () => {
    for (const name of ["get_note", "delete_note"]) {
      const { result } = await call(name, { id: "note_000000000000" });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("list_notes");
    }
  });

  it("rejects input the schema does not allow", async () => {
    const bad = [
      call("create_note", { title: "", body: "x" }),
      call("create_note", { title: "x", body: "x".repeat(2001) }),
      call("create_note", { title: "x", body: "x", category: "gossip" }),
      call("get_note", { id: "not-an-id" }),
      call("list_notes", { limit: 500 }),
    ];
    for (const reply of await Promise.all(bad)) {
      expect(reply.error !== undefined || reply.result?.isError === true).toBe(true);
    }
  });

  it("pages through notes with a cursor", async () => {
    for (let i = 0; i < 3; i++) await call("create_note", { title: `Paged ${i}`, body: "paging test" });
    const first = (await call("list_notes", { limit: 1 })).result.structuredContent;
    expect(first.notes).toHaveLength(1);
    expect(first.nextCursor).toBeTypeOf("string");
    const second = (await call("list_notes", { limit: 1, cursor: first.nextCursor })).result.structuredContent;
    expect(second.notes[0].id).not.toBe(first.notes[0].id);
  });
});

describe("a stateless notes server", () => {
  it("keeps 20 concurrent creates separate", async () => {
    const titles = Array.from({ length: 20 }, (_, i) => `Concurrent${i}`);
    const replies = await Promise.all(titles.map((title) => call("create_note", { title, body: `Body of ${title}` })));
    const ids = replies.map((r) => r.result.structuredContent.note.id);
    expect(new Set(ids).size).toBe(20);
    // Each reply carries its own note, and what was stored matches what was sent.
    for (const [i, title] of titles.entries()) {
      expect(replies[i].result.structuredContent.note.title).toBe(title);
      const stored = (await call("get_note", { id: ids[i] })).result.structuredContent.note;
      expect(stored.body).toBe(`Body of ${title}`);
    }
  });
});
