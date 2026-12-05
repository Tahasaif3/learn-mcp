import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// Sends one JSON-RPC request to /mcp the way an MCP client does over Streamable HTTP.
async function rpc(method: string, params: Record<string, unknown>, id: number) {
  const res = await exports.default.fetch(
    new Request("https://example.com/mcp", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  const text = await res.text();
  // The reply is plain JSON or a single SSE event, depending on the transport.
  const json = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5)
        .trim();
  return { status: res.status, body: JSON.parse(json ?? "{}") };
}

describe("a stateless MCP server", () => {
  it("lists both tools", async () => {
    const { body } = await rpc("tools/list", {}, 1);
    const names = body.result.tools.map((t: { name: string }) => t.name).sort();
    expect(names).toEqual(["get_time", "greet"]);
  });

  it("keeps each of 20 concurrent greet calls separate", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person${i}`);
    const replies = await Promise.all(
      names.map((name, i) => rpc("tools/call", { name: "greet", arguments: { name } }, i + 100)),
    );
    replies.forEach(({ body }, i) => {
      const text: string = body.result.content[0].text;
      expect(text).toContain(`Hello, ${names[i]}!`);
      // No reply may mention any other caller's name (Person1 is a prefix of Person10, so match whole words).
      names
        .filter((_, j) => j !== i)
        .forEach((other) => expect(text).not.toMatch(new RegExp(`\\b${other}\\b`)));
    });
  });

  it("returns a recoverable error for an unknown timezone", async () => {
    const { body } = await rpc("tools/call", { name: "get_time", arguments: { timezone: "Mars/Base" } }, 2);
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("not a valid IANA timezone");
  });
});
