import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import planStatusHtml from "../widgets-dist/plan-status.html";
import purchaseOrdersHtml from "../widgets-dist/purchase-orders.html";
import stockSummaryHtml from "../widgets-dist/stock-summary.html";
import stockTableHtml from "../widgets-dist/stock-table.html";

/** Where each screen lives. Tools point at these with `_meta.ui.resourceUri`. */
export const UI = {
  stockTable: "ui://stockroom/stock-table.html",
  purchaseOrders: "ui://stockroom/purchase-orders.html",
  stockSummary: "ui://stockroom/stock-summary.html",
  planStatus: "ui://stockroom/plan-status.html",
} as const;

// Four screens, each for one kind of question. The tools that fill them name them in _meta.ui.resourceUri, and their descriptions say which question
// they answer, so the model picks the screen from what the person asked. Every screen only SHOWS: ordering and approving happen in the chat.
const SCREENS: { name: string; uri: string; html: string; description: string }[] = [
  { name: "Stock table", uri: UI.stockTable, html: stockTableHtml, description: "A table of products with stock on hand against the reorder point, or the list of products to reorder with what is on order and a suggested quantity. For 'what do we have' and 'what should we reorder'." },
  { name: "Purchase orders", uri: UI.purchaseOrders, html: purchaseOrdersHtml, description: "The purchase-order draft being built (lines, total, and whether a manager must approve it), or the open orders and where each one is. For 'what is in my order' and 'where is my order'." },
  { name: "Stockroom summary", uri: UI.stockSummary, html: stockSummaryHtml, description: "Headline numbers for the stockroom: stock value, units, products to reorder, open orders and recent sales. For 'how are we doing' and 'give me the overview'." },
  { name: "Plan status", uri: UI.planStatus, html: planStatusHtml, description: "The company's plan and how much of this month's calls and heavy calls it has used. Shows only: no checkout here." },
];

/**
 * Registers the screens as `ui://` resources.
 * The HTML holds no company data: it is the same for everyone and is filled in from the result of
 * a tool, and every tool re-checks the caller's company. A widget can reach nothing else, because the
 * resources declare no outside domains, so the host's sandbox blocks every network request it makes itself.
 */
export function registerWidgets(server: McpServer): void {
  for (const screen of SCREENS) {
    registerAppResource(server, screen.name, screen.uri, { description: screen.description }, async () => ({
      contents: [{ uri: screen.uri, mimeType: RESOURCE_MIME_TYPE, text: screen.html }],
    }));
  }
}
