import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, money, useToolData } from "./shared";

type By = "month" | "product" | "customer";
type Summary = { by: By; rows: { key: string; revenue: number; orders?: number; units?: number }[] };

const W = 560;
const H = 220;
const PAD = { top: 12, right: 8, bottom: 52, left: 48 };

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
  const max = Math.max(1, ...rows.map((r) => Number(r.revenue)));
  const total = rows.reduce((s, r) => s + Number(r.revenue), 0);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = rows.length ? plotW / rows.length : plotW;
  const barW = Math.min(40, slot * 0.7);

  return (
    <section aria-label="Sales chart">
      <h1>Revenue by {data.by}</h1>
      <div className="row" role="group" aria-label="Group by">
        {(["month", "product", "customer"] as const).map((b) => (
          <button key={b} aria-pressed={data.by === b} onClick={() => choose(b)} disabled={busy}>{b}</button>
        ))}
      </div>
      {failure && <p className="error" role="alert">{failure}</p>}
      {rows.length === 0 ? (
        <p className="muted">No sales in this window.</p>
      ) : (
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Bar chart of revenue by ${data.by}. Total ${money(total)}.`}>
          {[0, 0.5, 1].map((f) => {
            const y = PAD.top + plotH * (1 - f);
            return (
              <g key={f}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="currentColor" strokeOpacity="0.15" />
                <text x={PAD.left - 6} y={y + 4} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.7">{Math.round(max * f).toLocaleString()}</text>
              </g>
            );
          })}
          {rows.map((r, i) => {
            const h = (Number(r.revenue) / max) * plotH;
            const x = PAD.left + i * slot + (slot - barW) / 2;
            const y = PAD.top + plotH - h;
            const label = r.key.length > 11 ? `${r.key.slice(0, 10)}…` : r.key;
            return (
              <g key={r.key}>
                <rect x={x} y={y} width={barW} height={h} rx="3" fill="var(--accent)">
                  <title>{`${r.key}: ${money(Number(r.revenue))}`}</title>
                </rect>
                <text x={x + barW / 2} y={y - 3} textAnchor="middle" fontSize="9" fill="currentColor">{Math.round(Number(r.revenue)).toLocaleString()}</text>
                <text x={x + barW / 2} y={H - PAD.bottom + 12} textAnchor="end" fontSize="10" fill="currentColor" transform={`rotate(-35 ${x + barW / 2} ${H - PAD.bottom + 12})`}>{label}</text>
              </g>
            );
          })}
        </svg>
      )}
      <p className="muted">Total {money(total)} across {rows.length} {data.by === "month" ? "months" : `${data.by}s`}.</p>
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><SalesChart /></StrictMode>);
