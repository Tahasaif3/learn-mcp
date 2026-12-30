// Builds each widget in widgets/ into ONE self-contained HTML file in widgets-dist/ (script, styles
// and React all inlined), because a widget runs in a sandboxed frame that cannot load files.
// The Worker imports these files as text and serves them as ui:// resources (src/widgets.ts).
import react from "@vitejs/plugin-react";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { build } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export const WIDGETS = ["orders-table", "sales-chart", "order-form", "task-status", "kpi-dashboard", "plan-status"];

rmSync("widgets-dist", { recursive: true, force: true });
for (const name of WIDGETS) {
  await build({
    configFile: false,
    root: "widgets",
    logLevel: "warn",
    plugins: [react(), viteSingleFile()],
    build: {
      outDir: resolve("widgets-dist"),
      emptyOutDir: false,
      rollupOptions: { input: resolve(`widgets/${name}.html`) },
    },
  });
}
console.log(`Built ${WIDGETS.length} widgets into widgets-dist/`);
