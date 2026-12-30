import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DataTable, KpiCard, changeText, type Change } from "./components";
import { money, useToolData } from "./shared";

type Metric = { value: number; previous: number; change_pct: Change };
type Period = { label: string; from: string; to: string };
type Kpis = {
  period: Period;
  previous: Period;
  orders: Metric;
  revenue: Metric;
  avg_order_value: Metric;
  breakdown: { by: "product" | "customer"; rows: { key: string; revenue: number; previous: number; change_pct: Change }[] } | null;
};

function KpiDashboard() {
  const { data, error } = useToolData<Kpis>("kpi-dashboard");
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading the figures…</p>;

  return (
    <section aria-label="Key figures">
      <h1>{data.period.label}</h1>
      <p className="muted">{data.period.from} to {data.period.to}, compared with {data.previous.label.charAt(0).toLowerCase() + data.previous.label.slice(1)} ({data.previous.from} to {data.previous.to}).</p>
      <div className="kpi-grid">
        <KpiCard label="Revenue" value={money(data.revenue.value)} change={data.revenue.change_pct} previous={money(data.revenue.previous)} />
        <KpiCard label="Orders" value={data.orders.value.toLocaleString()} change={data.orders.change_pct} previous={data.orders.previous.toLocaleString()} />
        <KpiCard label="Average order" value={money(data.avg_order_value.value)} change={data.avg_order_value.change_pct} previous={money(data.avg_order_value.previous)} />
      </div>
      {data.breakdown && (
        <>
          <h1 style={{ marginTop: 16 }}>By {data.breakdown.by}</h1>
          <DataTable
            rows={data.breakdown.rows}
            rowKey={(r) => r.key}
            empty="No sales in this period."
            columns={[
              { header: data.breakdown.by === "product" ? "Product" : "Customer", cell: (r) => r.key },
              { header: "Revenue", numeric: true, cell: (r) => money(r.revenue) },
              { header: "Before", numeric: true, cell: (r) => money(r.previous) },
              { header: "Change", numeric: true, cell: (r) => changeText(r.change_pct) },
            ]}
          />
        </>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><KpiDashboard /></StrictMode>);
