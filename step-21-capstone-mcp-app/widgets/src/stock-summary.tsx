import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { KpiCard } from "./components";
import { money, useToolData } from "./shared";

// The stockroom summary (get_inventory_kpis): headline numbers a manager reads in a glance. Numbers come from the tool, never computed here.
type Kpis = { stock_value: number; units_on_hand: number; products: number; low_products: number; open_orders: number; open_orders_value: number; sold_last_30_days: number };

function StockSummary() {
  const { data, error } = useToolData<Kpis>("stock-summary");
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading the summary…</p>;
  return (
    <section aria-label="Stockroom summary">
      <h1>Stockroom summary</h1>
      <div className="kpi-grid">
        <KpiCard label="Stock value" value={money(data.stock_value)} change={null} />
        <KpiCard label="Units on hand" value={data.units_on_hand.toLocaleString()} change={null} previous={`${data.products} products`} />
        <KpiCard label="Products to reorder" value={String(data.low_products)} change={null} previous={`of ${data.products}`} />
        <KpiCard label="Open purchase orders" value={String(data.open_orders)} change={null} previous={`${money(data.open_orders_value)} in total`} />
        <KpiCard label="Sold, last 30 days" value={data.sold_last_30_days.toLocaleString()} change={null} previous="units" />
      </div>
      {data.low_products > 0 && <p className="error" role="status">{data.low_products} product(s) are at or below their reorder point. Ask “what should we reorder?”.</p>}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><StockSummary /></StrictMode>);
