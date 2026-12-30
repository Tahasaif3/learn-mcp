import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import kpiDashboardHtml from "../widgets-dist/kpi-dashboard.html";
import planStatusHtml from "../widgets-dist/plan-status.html";
import orderFormHtml from "../widgets-dist/order-form.html";
import ordersTableHtml from "../widgets-dist/orders-table.html";
import salesChartHtml from "../widgets-dist/sales-chart.html";
import taskStatusHtml from "../widgets-dist/task-status.html";
import type { TenantData } from "./router";
import type { Caller } from "./tenant";

/** Where each screen lives. Tools point at these with `_meta.ui.resourceUri`. */
export const UI = {
  ordersTable: "ui://stockroom/orders-table.html",
  salesChart: "ui://stockroom/sales-chart.html",
  orderForm: "ui://stockroom/order-form.html",
  taskStatus: "ui://stockroom/task-status.html",
  kpiDashboard: "ui://stockroom/kpi-dashboard.html",
  planStatus: "ui://stockroom/plan-status.html",
} as const;

const SCREENS: { name: string; uri: string; html: string; description: string }[] = [
  { name: "Orders table", uri: UI.ordersTable, html: ordersTableHtml, description: "A table of orders with a Next page button." },
  { name: "Sales chart", uri: UI.salesChart, html: salesChartHtml, description: "A bar chart of revenue by month, product or customer." },
  { name: "Order form", uri: UI.orderForm, html: orderFormHtml, description: "A form that creates one order." },
  { name: "Task status", uri: UI.taskStatus, html: taskStatusHtml, description: "Progress of a sales report task, then the finished report." },
  { name: "KPI dashboard", uri: UI.kpiDashboard, html: kpiDashboardHtml, description: "KPI cards (revenue, orders, average order) with the change since the period before, and an optional top-ten table." },
  { name: "Plan status", uri: UI.planStatus, html: planStatusHtml, description: "The company's plan and how much of this month's calls and heavy calls it has used. Shows only: no checkout here." },
];

/**
 * Registers the three screens as `ui://` resources and the tool that opens the order form.
 * The HTML holds no company data: it is the same for everyone and is filled in from the result of
 * a tool, and every tool re-checks the caller's company. A widget can reach nothing else, because the
 * resources declare no outside domains, so the host's sandbox blocks every network request it makes itself.
 */
export function registerWidgets(server: McpServer, caller: Caller, data: TenantData): void {
  for (const screen of SCREENS) {
    registerAppResource(server, screen.name, screen.uri, { description: screen.description }, async () => ({
      contents: [{ uri: screen.uri, mimeType: RESOURCE_MIME_TYPE, text: screen.html }],
    }));
  }

  registerAppTool(
    server,
    "show_order_form",
    {
      title: "Show the new-order form",
      description:
        "Show a form for entering one new order: pick a customer, a date and the products with quantities, then press Create order. Use it when the user wants to enter, add or place an order and has not already given every detail. If they have given the customer, date and items, call create_order directly instead. Opening the form changes nothing; only the Create order button does.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        customers: z.array(z.object({ customer_id: z.number().int(), name: z.string() })),
        products: z.array(z.object({ product_id: z.number().int(), name: z.string(), list_price: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.orderForm } },
    },
    async () => {
      const { customers, products } = await data.run(async (client) => ({
        customers: (await client.query("select customer_id, name from customers where org_id = $1 order by name limit 200", [caller.orgId])).rows,
        products: (
          await client.query("select product_id, name, list_price::float8 as list_price from products where org_id = $1 order by name limit 200", [caller.orgId])
        ).rows,
      }));
      return {
        content: [
          {
            type: "text",
            text: `New-order form ready: ${customers.length} customers and ${products.length} products to choose from. The user fills it in and presses Create order.`,
          },
        ],
        structuredContent: { customers, products },
      };
    },
  );
}
