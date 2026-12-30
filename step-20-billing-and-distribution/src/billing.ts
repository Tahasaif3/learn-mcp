// The rules of the plans (Step 20), kept apart from the Durable Object and the tools so they can be tested without either.
// Nothing here reads a database, a clock or the network: every function takes what it needs, so a test can say what day it is.

export const PLAN_NAMES = ["free", "pro", "team"] as const;
export type PlanName = (typeof PLAN_NAMES)[number];

export type PlanLimits = { label: string; price_usd: number; calls: number; heavy: number };

// Two meters per company per calendar month (UTC). "Calls" protects the Worker, Neon and Durable Object cost of ordinary use;
// "heavy" counts the calls that cost real money each time they run (reports, imports, Workers AI). The sizes are estimates:
// they have not yet been checked against a real Cloudflare or Neon bill (see NOTES.md).
export const PLANS: Record<PlanName, PlanLimits> = {
  free: { label: "Free", price_usd: 0, calls: 500, heavy: 20 },
  pro: { label: "Pro", price_usd: 29, calls: 10_000, heavy: 300 },
  team: { label: "Team", price_usd: 99, calls: 100_000, heavy: 3_000 },
};

export const isPlanName = (v: unknown): v is PlanName => typeof v === "string" && (PLAN_NAMES as readonly string[]).includes(v);

export type Meter = "calls" | "heavy";
export type Usage = { period: string; calls: number; heavy: number };
export type Cost = { calls: number; heavy: number };

/** "2026-12" for the month a moment falls in, in UTC. */
export const periodOf = (now: Date): string => now.toISOString().slice(0, 7);

/** The first day of the month after `period`, as YYYY-MM-DD: when the counters start again. */
export function resetsOn(period: string): string {
  const [y, m] = period.split("-").map(Number);
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  return `${next.y}-${String(next.m).padStart(2, "0")}-01`;
}

/** The counters for `now`: the stored ones if they are for this month, otherwise a fresh month. No alarm is needed. */
export const usageFor = (stored: Usage | null | undefined, now: Date): Usage =>
  stored && stored.period === periodOf(now) ? stored : { period: periodOf(now), calls: 0, heavy: 0 };

// What each published tool costs. A tool that is NOT in this table is refused (it fails closed, like an unknown tool in TOOL_SCOPE),
// and a test fails when a published tool is missing, so a new tool cannot be added by mistake as free of charge.
//   exempt  never counted and never refused: a company at its limit must still be able to see why and fix it
//   call    one call
//   heavy   one call and some heavy units, which grow with the size of the work
type ToolCost = { kind: "exempt" } | { kind: "call" } | { kind: "heavy"; units: (args: Record<string, unknown>) => number };

const one = () => 1;
// A report counts one unit for each month it covers: a year is 12, and years (1 to 3) is how many years it ends with.
const reportUnits = (args: Record<string, unknown>) => 12 * (typeof args.years === "number" && args.years >= 1 ? Math.floor(args.years) : 1);
// An import counts one unit for each 100 rows, rounded up. The first line of the CSV is the header.
export const IMPORT_ROWS_PER_UNIT = 100;
export function importUnits(args: Record<string, unknown>): number {
  const csv = typeof args.csv === "string" ? args.csv : "";
  const rows = Math.max(0, csv.split("\n").filter((l) => l.trim() !== "").length - 1);
  return Math.max(1, Math.ceil(rows / IMPORT_ROWS_PER_UNIT));
}

export const TOOL_COST: Record<string, ToolCost> = {
  // Always allowed
  get_my_plan: { kind: "exempt" },
  upgrade_plan: { kind: "exempt" },
  // Heavy: each run costs money
  start_sales_report: { kind: "heavy", units: reportUnits },
  generate_sales_report: { kind: "heavy", units: reportUnits },
  bulk_import_orders: { kind: "heavy", units: importUnits },
  search_sales_policy: { kind: "heavy", units: one },
  find_products: { kind: "heavy", units: one },
  // Everything else is one ordinary call
  ...Object.fromEntries(
    [
      "add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "clear_draft", "compare_designs",
      "confirm_sales_report", "create_order", "describe_schema", "get_company_playbook", "get_company_settings", "get_import_status",
      "get_kpi_summary", "get_report_status", "get_sales_forecast", "get_sales_summary", "invite_member", "list_company_members",
      "list_my_companies", "list_orders", "list_recent_events", "remove_member", "show_order_form", "show_task_status",
      "submit_draft", "update_company_playbook", "update_company_settings", "view_draft",
    ].map((name) => [name, { kind: "call" } as ToolCost]),
  ),
};

/** What a call will use, or null when the tool is not in the table (the call is refused). */
export function costOf(tool: string, args: Record<string, unknown> = {}): Cost | null {
  const c = Object.hasOwn(TOOL_COST, tool) ? TOOL_COST[tool] : undefined;
  if (!c) return null;
  if (c.kind === "exempt") return { calls: 0, heavy: 0 };
  if (c.kind === "call") return { calls: 1, heavy: 0 };
  return { calls: 1, heavy: Math.max(1, Math.floor(c.units(args))) };
}

export type Decision =
  | { allowed: true; usage: Usage }
  | { allowed: false; meter: Meter; used: number; limit: number; asked: number; resets_on: string };

/** Whether a call that costs `cost` fits in the plan this month. It changes nothing: the caller stores `usage` when it is allowed. */
export function decide(plan: PlanName, usage: Usage, cost: Cost): Decision {
  const limits = PLANS[plan];
  if (usage.calls + cost.calls > limits.calls) {
    return { allowed: false, meter: "calls", used: usage.calls, limit: limits.calls, asked: cost.calls, resets_on: resetsOn(usage.period) };
  }
  if (usage.heavy + cost.heavy > limits.heavy) {
    return { allowed: false, meter: "heavy", used: usage.heavy, limit: limits.heavy, asked: cost.heavy, resets_on: resetsOn(usage.period) };
  }
  return { allowed: true, usage: { period: usage.period, calls: usage.calls + cost.calls, heavy: usage.heavy + cost.heavy } };
}

/** A heavy call that would use at least a tenth of the month's heavy limit (and at least 2 units) asks first. */
export const CONFIRM_SHARE = 0.1;
export function needsCostConfirmation(plan: PlanName, cost: Cost): boolean {
  if (cost.heavy < 2) return false;
  return cost.heavy >= Math.ceil(PLANS[plan].heavy * CONFIRM_SHARE);
}

/** The sentence the form shows: how much this call uses, and how much is already used. Plain words, no markup. */
export function costSentence(plan: PlanName, usage: Usage, cost: Cost): string {
  const limit = PLANS[plan].heavy;
  return `This uses ${cost.heavy} of your ${limit} heavy calls this month on the ${PLANS[plan].label} plan. You have used ${usage.heavy} so far, so ${Math.max(0, limit - usage.heavy - cost.heavy)} would be left.`;
}

/** The message a refused call returns. For an owner or admin it says how to upgrade (unless upgrade prompts are off for this deployment). */
export function limitMessage(plan: PlanName, d: Extract<Decision, { allowed: false }>, opts: { canUpgrade: boolean; upgradePrompts: boolean }): string {
  const what = d.meter === "calls" ? "calls" : "heavy calls (reports, imports and search by meaning)";
  const base = `Your company has used ${d.used} of its ${d.limit} ${what} for this month on the ${PLANS[plan].label} plan${d.asked > 1 ? `, and this one needs ${d.asked}` : ""}. The count starts again on ${d.resets_on}.`;
  if (!opts.upgradePrompts) return `${base} Nothing was changed.`;
  if (plan === "team") return `${base} This is the largest plan, so wait until then or contact Stockroom. Nothing was changed.`;
  return opts.canUpgrade
    ? `${base} A company owner or admin can move to a bigger plan: ask me to upgrade the plan, and I will open the payment page. Nothing was changed.`
    : `${base} Ask a company owner or admin to move to a bigger plan. Nothing was changed.`;
}
