import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { BarChart, type Bar } from "./components";
import { callTool, money, useToolData } from "./shared";

type By = "month" | "product" | "customer";
type Row = { key: string; revenue: number; orders?: number; units?: number };
// `forecast` and `method` come only from get_sales_forecast: months that have not happened yet, and one sentence saying how
// they were worked out. get_sales_summary sends neither.
type Summary = { by: By; rows: Row[]; forecast?: Row[]; method?: string };

function SalesChart() {
  const { app, data, setData, error } = useToolData<Summary>("sales-chart");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading the chart…</p>;

  async function choose(by: By) {
    if (!app || by === data!.by) return;
    setBusy(true);
    setFailure(null);
    try {
      setData(await callTool<Summary>(app, "get_sales_summary", { by }));
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Could not load that view.");
    } finally {
      setBusy(false);
    }
  }

  const rows = data.rows;
  const bars: Bar[] = [
    ...rows.map((r) => ({ key: r.key, value: Number(r.revenue) })),
    ...(data.forecast ?? []).map((r) => ({ key: r.key, value: Number(r.revenue), forecast: true })),
  ];
  const total = rows.reduce((s, r) => s + Number(r.revenue), 0);

  return (
    <section aria-label="Sales chart">
      <h1>{data.forecast ? "Revenue by month, with a forecast" : `Revenue by ${data.by}`}</h1>
      <div className="row" role="group" aria-label="Group by">
        {(["month", "product", "customer"] as const).map((b) => (
          <button key={b} aria-pressed={data.by === b} onClick={() => choose(b)} disabled={busy}>{b}</button>
        ))}
      </div>
      {failure && <p className="error" role="alert">{failure}</p>}
      {rows.length === 0 ? <p className="muted">No sales in this window.</p> : <BarChart bars={bars} label={`revenue by ${data.by}`} />}
      <p className="muted">Total {money(total)} across {rows.length} {data.by === "month" ? "months" : `${data.by}s`}.</p>
      {data.forecast && data.forecast.length > 0 && (
        <p className="muted">Dashed bars are a forecast, not results. {data.method}</p>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
