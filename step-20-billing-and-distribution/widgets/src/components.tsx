// The widget library (Step 19). Small components with plain props, shared by every screen so the screens look and behave
// the same, and so the model has few kinds of screen to choose between (src/widgets.ts describes each screen for it).
//
//   KpiCard   one headline number and its change since the previous period
//   DataTable any table: orders, top products, top customers
//   BarChart  bars by month, product or customer, with an optional dashed "forecast" part
//   Report    the finished sales report (totals, months, top product and customer)
//   (the order form keeps its own file: it is the only screen that writes)
//
// Rules for every component: text is rendered as text by React (never as HTML), numbers come from a tool result and are never
// invented here, and colours come only from the host's CSS variables (styles.css), so dark and light themes just work.
import type { ReactNode } from "react";
import { money } from "./shared";

// ---------------------------------------------------------------- KpiCard
export type Change = number | null; // percent against the previous period, or null when there is nothing to compare with

/** "+12.5%", "-3.0%", or "no earlier data". A change is an up or a down by its sign, never by colour alone. */
export function changeText(change: Change): string {
  if (change === null) return "no earlier data";
  const sign = change > 0 ? "+" : change < 0 ? "" : "";
  return `${sign}${change.toFixed(1)}%`;
}

export function KpiCard(props: { label: string; value: string; change: Change; previous?: string }) {
  const { label, value, change, previous } = props;
  const direction = change === null || change === 0 ? "flat" : change > 0 ? "up" : "down";
  const arrow = direction === "up" ? "▲" : direction === "down" ? "▼" : "–";
  return (
    <div className="kpi" role="group" aria-label={label}>
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{value}</div>
      <div className={`kpi-change kpi-${direction}`}>
        <span aria-hidden="true">{arrow}</span> {changeText(change)}
      </div>
      {previous !== undefined && <div className="muted">before: {previous}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- DataTable
export type Column<T> = { header: string; cell: (row: T) => ReactNode; numeric?: boolean };

export function DataTable<T>(props: { columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string | number; footer?: ReactNode; empty?: string }) {
  const { columns, rows, rowKey, footer, empty } = props;
  if (rows.length === 0) return <p className="muted">{empty ?? "Nothing to show."}</p>;
  return (
    <table>
      <thead>
        <tr>{columns.map((c) => <th key={c.header} className={c.numeric ? "num" : undefined}>{c.header}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={rowKey(r)}>{columns.map((c) => <td key={c.header} className={c.numeric ? "num" : undefined}>{c.cell(r)}</td>)}</tr>
        ))}
      </tbody>
      {footer && <tfoot>{footer}</tfoot>}
    </table>
  );
}

// ---------------------------------------------------------------- BarChart
export type Bar = { key: string; value: number; forecast?: boolean };

const W = 560;
const H = 220;
const PAD = { top: 12, right: 8, bottom: 52, left: 48 };

export function BarChart(props: { bars: Bar[]; label: string }) {
  const { bars, label } = props;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const total = bars.filter((b) => !b.forecast).reduce((s, b) => s + b.value, 0);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const slot = bars.length ? plotW / bars.length : plotW;
  const barW = Math.min(40, slot * 0.7);
  const hasForecast = bars.some((b) => b.forecast);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Bar chart: ${label}. Total ${money(total)}${hasForecast ? ", plus a forecast shown as dashed bars" : ""}.`}>
      {[0, 0.5, 1].map((f) => {
        const y = PAD.top + plotH * (1 - f);
        return (
          <g key={f}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke="currentColor" strokeOpacity="0.15" />
            <text x={PAD.left - 6} y={y + 4} textAnchor="end" fontSize="10" fill="currentColor" opacity="0.7">{Math.round(max * f).toLocaleString()}</text>
          </g>
        );
      })}
      {bars.map((b, i) => {
        const h = (b.value / max) * plotH;
        const x = PAD.left + i * slot + (slot - barW) / 2;
        const y = PAD.top + plotH - h;
        const text = b.key.length > 11 ? `${b.key.slice(0, 10)}…` : b.key;
        return (
          <g key={`${b.key}-${i}`}>
            {/* A forecast bar is hollow with a dashed outline, so it is not read as a result (and the legend below says so). */}
            <rect x={x} y={y} width={barW} height={h} rx="3" fill={b.forecast ? "none" : "var(--accent)"} stroke="var(--accent)" strokeDasharray={b.forecast ? "4 3" : undefined} strokeWidth={b.forecast ? 1.5 : 0}>
              <title>{`${b.key}${b.forecast ? " (forecast)" : ""}: ${money(b.value)}`}</title>
            </rect>
            <text x={x + barW / 2} y={y - 3} textAnchor="middle" fontSize="9" fill="currentColor">{Math.round(b.value).toLocaleString()}</text>
            <text x={x + barW / 2} y={H - PAD.bottom + 12} textAnchor="end" fontSize="10" fill="currentColor" transform={`rotate(-35 ${x + barW / 2} ${H - PAD.bottom + 12})`}>{text}</text>
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- Report
export type ReportSummary = {
  year: number;
  years?: number;
  orders: number;
  revenue: number;
  truncated: boolean;
  by_month: { month: string; revenue: number }[];
  top_products: { name: string; revenue: number }[];
  top_customers: { name: string; revenue: number }[];
};

export function Report({ s }: { s: ReportSummary }) {
  const max = Math.max(1, ...s.by_month.map((m) => m.revenue));
  return (
    <>
      <p><strong>{s.orders.toLocaleString()}</strong> orders, revenue <strong>{money(s.revenue)}</strong> ({s.years && s.years > 1 ? `${s.year - s.years + 1} to ${s.year}` : s.year}){s.truncated ? " — cut short" : ""}</p>
      <div role="img" aria-label="Revenue by month">
        {s.by_month.map((m) => (
          <div key={m.month} className="row" style={{ alignItems: "center", gap: 8 }}>
            <span style={{ width: 64 }}>{m.month}</span>
            <span style={{ background: "var(--accent)", height: 10, borderRadius: 3, width: `${(m.revenue / max) * 60}%`, minWidth: 2 }} />
            <span className="muted">{money(m.revenue)}</span>
          </div>
        ))}
      </div>
      <p className="muted">Top customer: {s.top_customers[0]?.name ?? "none"} · Top product: {s.top_products[0]?.name ?? "none"}</p>
    </>
  );
}
