import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, money, useToolData } from "./shared";

type Summary = { year: number; years?: number; orders: number; revenue: number; truncated: boolean; by_month: { month: string; revenue: number }[]; top_products: { name: string; revenue: number }[]; top_customers: { name: string; revenue: number }[] };
type View = { task_id: string; status: "working" | "input_required" | "completed" | "failed" | "cancelled"; message: string; state: string; summary: Summary | null };

const TERMINAL = ["completed", "failed", "cancelled"];
const POLL_MS = 3000;
const LABEL: Record<View["status"], string> = { working: "Working", input_required: "Needs your answer", completed: "Finished", failed: "Failed", cancelled: "Cancelled" };

function TaskStatus() {
  const { app, data, setData, error } = useToolData<View>("task-status");
  const [failure, setFailure] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Ask again every few seconds until the task reaches an end state. The task id comes from the tool that opened this
  // screen, and the server re-checks that the caller may see it on every call.
  useEffect(() => {
    if (!app || !data || TERMINAL.includes(data.status)) return;
    timer.current = setTimeout(async () => {
      try {
        setData(await callTool<View>(app, "show_task_status", { task_id: data.task_id }));
        setFailure(null);
      } catch (e) {
        setFailure(e instanceof Error ? e.message : "Could not refresh the task.");
      }
    }, POLL_MS);
    return () => clearTimeout(timer.current);
  }, [app, data, setData]);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading the task…</p>;

  const s = data.summary;
  const max = Math.max(1, ...(s?.by_month.map((m) => m.revenue) ?? [1]));
  return (
    <section aria-label="Task status">
      <h1>Sales report <span className="muted">· {LABEL[data.status]}</span></h1>
      <p role="status" aria-live="polite">{data.message}</p>
      {!TERMINAL.includes(data.status) && <progress aria-label="Working" />}
      {failure && <p className="error" role="alert">{failure}</p>}
      {data.status === "completed" && s && (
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
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
