import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DataTable, type Column } from "./components";
import { useToolData } from "./shared";

// The stock table. It SHOWS stock from list_products (every product, with its reorder point) or list_low_stock (what to reorder, with what is
// already on order and a suggested quantity). It writes nothing: ordering happens in the chat, where a draft is shown before it is submitted.
type Product = { product_id: number; sku: string; name: string; unit: string; on_hand: number; reorder_point: number; low: boolean; supplier: string };
type LowItem = { product_id: number; sku: string; name: string; on_hand: number; reorder_point: number; on_order: number; suggested_quantity: number; supplier: string; lead_time_days: number };
type Data = { products?: Product[]; items?: LowItem[]; summary: string; next_cursor?: string | null };

function StockTable() {
  const { data, error } = useToolData<Data>("stock-table");
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading stock…</p>;

  if (data.items) {
    const cols: Column<LowItem>[] = [
      { header: "SKU", cell: (r) => r.sku },
      { header: "Product", cell: (r) => r.name },
      { header: "Supplier", cell: (r) => `${r.supplier} (${r.lead_time_days} d)` },
      { header: "On hand", cell: (r) => r.on_hand, numeric: true },
      { header: "Reorder at", cell: (r) => r.reorder_point, numeric: true },
      { header: "On order", cell: (r) => r.on_order, numeric: true },
      { header: "Suggested", cell: (r) => (r.suggested_quantity > 0 ? <strong>{r.suggested_quantity}</strong> : "already covered"), numeric: true },
    ];
    return (
      <section aria-label="Products to reorder">
        <h1>To reorder ({data.items.length})</h1>
        <DataTable columns={cols} rows={data.items} rowKey={(r) => r.product_id} empty="Nothing is at or below its reorder point." />
        <p className="muted">To order, ask in the chat, for example “draft an order for the suggested quantities from one supplier”.</p>
      </section>
    );
  }

  const rows = data.products ?? [];
  const cols: Column<Product>[] = [
    { header: "SKU", cell: (r) => r.sku },
    { header: "Product", cell: (r) => r.name },
    { header: "Supplier", cell: (r) => r.supplier },
    { header: "On hand", cell: (r) => `${r.on_hand} ${r.unit}`, numeric: true },
    { header: "Reorder at", cell: (r) => r.reorder_point, numeric: true },
    { header: "Status", cell: (r) => (r.low ? <strong className="error">▼ Low</strong> : <span className="ok">OK</span>) },
  ];
  return (
    <section aria-label="Stock">
      <h1>Stock ({rows.length}{data.next_cursor ? "+" : ""})</h1>
      <DataTable columns={cols} rows={rows} rowKey={(r) => r.product_id} empty="No products match." />
      {data.next_cursor && <p className="muted">There are more products: ask for the next page.</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><StockTable /></StrictMode>);
