// A directory reviewer (and some clients) read the tool's title from annotations.title. Every tool here already has a `title`, so this copies
// it into the annotations in one place, and a tool added later gets it without remembering to (Step 20, DISTRIBUTION.md).
import type { McpServer } from "@modelcontextprotocol/server";

type Config = { title?: string; annotations?: Record<string, unknown> };
type Register = (name: string, config: Config, handler: unknown) => unknown;

export function titleAnnotations(server: McpServer): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) =>
    register(name, config.title && config.annotations?.title === undefined ? { ...config, annotations: { ...config.annotations, title: config.title } } : config, handler);
}
