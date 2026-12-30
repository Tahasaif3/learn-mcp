import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { useToolData } from "./shared";

// The plan screen (Step 20). It only SHOWS: the plan, the two meters for this month and when they start again. There is no checkout and no
// card field here, and no button that changes a plan. An upgrade is started in the chat, and the plan changes only when Stripe's webhook says so.
type Meter = { used: number; limit: number; percent: number };
type PlanData = {
  plan: string;
  status: string;
  price_usd: number;
  calls: Meter;
  heavy: Meter;
  period: string;
  resets_on: string;
  can_upgrade: boolean;
  upgrade_prompts: boolean;
};

function Bar({ label, meter }: { label: string; meter: Meter }) {
  const pct = Math.min(100, meter.percent);
  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ display: "flex", justifyContent: "space-between" }}>
        <strong>{label}</strong>
        <span>{meter.used.toLocaleString()} of {meter.limit.toLocaleString()} ({meter.percent}%)</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} style={{ height: 10, borderRadius: 5, background: "rgba(128,128,128,0.25)", overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: meter.percent >= 100 ? "#c0392b" : meter.percent >= 80 ? "#d68910" : "#2e86c1" }} />
      </div>
    </div>
  );
}

function PlanStatus() {
  const { data, error } = useToolData<PlanData>("plan-status");
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading your plan…</p>;
  const name = data.plan.charAt(0).toUpperCase() + data.plan.slice(1);
  return (
    <section aria-label="Your plan">
      <h1>{name} plan{data.price_usd > 0 ? ` · $${data.price_usd} a month` : ""}</h1>
      {data.status !== "active" && <p className="error" role="status">Status: {data.status === "past_due" ? "a payment did not go through (limits stay while Stripe retries)" : data.status}</p>}
      <p className="muted">Usage for {data.period}. It starts again on {data.resets_on}.</p>
      <Bar label="Calls" meter={data.calls} />
      <Bar label="Heavy calls (reports, imports, search by meaning)" meter={data.heavy} />
      {data.upgrade_prompts && (
        <p className="muted">
          {data.can_upgrade ? "To change the plan, ask in the chat: “upgrade to Pro”. The plan changes only after the payment is confirmed." : "Only a company owner or admin can change the plan."}
        </p>
      )}
    </section>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><PlanStatus /></StrictMode>);
