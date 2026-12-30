import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { DataTable } from "./components";
import { callTool, money, useToolData } from "./shared";

type Order = { order_id: number; ordered_on: string; customer: string; customer_id: number; total: number };
type Page = { orders: Order[]; next_cursor: string | null; summary: string };

function OrdersTable() {
  const { app, data, error } = useToolData<Page>("orders-table");
  const [more, setMore] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading orders…</p>;

  // The first page comes with the tool result; later pages are fetched through the host.
  const next = cursor === undefined ? data.next_cursor : cursor;
  const orders = [...data.orders, ...more];

  async function loadMore() {
    if (!app || !next) return;
    setBusy(true);
    setFailure(null);
    try {
      const page = await callTool<Page>(app, "list_orders", { cursor: next, limit: 20 });
      setMore((m) => [...m, ...page.orders]);
      setCursor(page.next_cursor);
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Could not load the next page.");
    } finally {
      setBusy(false);
    }
  }

  const revenue = orders.reduce((s, o) => s + Number(o.total), 0);
  return (
    <section aria-label="Orders">
      <h1>Orders</h1>
      {/* Text is rendered as text by React, never as HTML, so a customer name cannot run script. */}
      <DataTable
        rows={orders}
        rowKey={(o) => o.order_id}
        empty="No orders match."
        columns={[
          { header: "Order", cell: (o) => `#${o.order_id}` },
          { header: "Date", cell: (o) => o.ordered_on },
          { header: "Customer", cell: (o) => o.customer },
          { header: "Total", numeric: true, cell: (o) => money(Number(o.total)) },
        ]}
        footer={orders.length > 0 ? <tr><td colSpan={3}><strong>Shown</strong> ({orders.length} orders)</td><td className="num"><strong>{money(revenue)}</strong></td></tr> : undefined}
      />
      {failure && <p className="error" role="alert">{failure}</p>}
      {next && <div className="row"><button onClick={loadMore} disabled={busy}>{busy ? "Loading…" : "Next page"}</button></div>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrdersTable /></StrictMode>);
