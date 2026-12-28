import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";
import { useState } from "react";
import "./styles.css";

type ToolResult = { isError?: boolean; structuredContent?: unknown; content?: { type: string; text?: string }[] };

/** Text of the first text block, or a fallback. Used for error messages. */
export const textOf = (r: ToolResult): string => r.content?.find((c) => c.type === "text")?.text ?? "Something went wrong.";

/**
 * Connects to the host and keeps the latest result of the tool that opened this widget.
 * Only standard MCP Apps APIs are used, so the same bundle runs in Claude and in ChatGPT.
 */
export function useToolData<T>(name: string): { app: App | null; data: T | null; setData: (d: T) => void; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { app, error: connectError } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolresult = (result) => {
        if (result.isError) setError(textOf(result as ToolResult));
        else {
          setError(null);
          setData(result.structuredContent as T);
        }
      };
    },
  });
  useHostStyles(app);
  return { app, data, setData, error: error ?? connectError?.message ?? null };
}

/** Calls a tool of this same server through the host and returns its structured result. */
export async function callTool<T>(app: App, name: string, args: Record<string, unknown>): Promise<T> {
  const result = (await app.callServerTool({ name, arguments: args })) as ToolResult;
  if (result.isError) throw new Error(textOf(result));
  return result.structuredContent as T;
}

export const money = (n: number): string => n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
