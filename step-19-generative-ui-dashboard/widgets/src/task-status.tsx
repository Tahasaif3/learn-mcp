import { StrictMode, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Report, type ReportSummary } from "./components";
import { callTool, useToolData } from "./shared";

type Summary = ReportSummary;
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
  return (
    <section aria-label="Task status">
      <h1>Sales report <span className="muted">· {LABEL[data.status]}</span></h1>
      <p role="status" aria-live="polite">{data.message}</p>
      {!TERMINAL.includes(data.status) && <progress aria-label="Working" />}
      {failure && <p className="error" role="alert">{failure}</p>}
      {data.status === "completed" && s && <Report s={s} />}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TaskStatus />
  </StrictMode>,
);
