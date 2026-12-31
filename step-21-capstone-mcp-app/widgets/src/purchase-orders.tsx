import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DataTable, type Column } from "./components";
import { money, useToolData } from "./shared";

// The purchase-order screen. It shows the draft being built (show_po_draft) or the open orders and where each one is (get_purchase_order_status),
// with the total, the approval rule and the next step. It never approves anything: a manager approves in the chat, after a confirmation.
type Line = { product_id: number; sku: string; name: string; unit: string; quantity: number; unit_cost: number; line_total: number };
type Draft = { supplier: string; lead_time_days: number; note: string | null; lines: Line[]; total: number; currency: string; approval_threshold: number; needs_approval: boolean };
type Order = { order_id: number; supplier: string; status: string; total: number; lines: number; next: string; reminders: number; note: string | null; decided_note: string | null; items?: { sku: string; name: string; quantity: number; unit_cost: number }[] };
type Data = { draft?: Draft | null; orders?: Order[] };

const LABEL: Record<string, string> = { pending_approval: "Waiting for approval", approved: "Approved", sent: "Sent", received: "Received", rejected: "Rejected", cancelled: "Cancelled" };

function DraftCard({ d }: { d: Draft }) {
  const cols: Column<Line>[] = [
    { header: "SKU", cell: (r) => r.sku },
    { header: "Product", cell: (r) => r.name },
    { header: "Qty", cell: (r) => `${r.quantity} ${r.unit}`, numeric: true },
    { header: "Unit cost", cell: (r) => money(r.unit_cost), numeric: true },
    { header: "Total", cell: (r) => money(r.line_total), numeric: true },
  ];
  return (
    <section aria-label="Purchase order draft">
      <h1>Draft order · {d.supplier}</h1>
      <p className="muted">Lead time {d.lead_time_days} days{d.note ? ` · ${d.note}` : ""}. Nothing is ordered until you submit it.</p>
      <DataTable columns={cols} rows={d.lines} rowKey={(r) => r.product_id} empty="The draft has no lines yet." />
      <p><strong>Total {money(d.total)} {d.currency}</strong></p>
      <p className={d.needs_approval ? "error" : "ok"} role="status">
        {d.needs_approval ? `Above ${money(d.approval_threshold)}: a manager must approve it before it is sent.` : `Within ${money(d.approval_threshold)}: it is sent without a manager’s approval.`}
      </p>
    </section>
  );
}

function Orders({ orders }: { orders: Order[] }) {
  const cols: Column<Order>[] = [
    { header: "Order", cell: (r) => `#${r.order_id}` },
    { header: "Supplier", cell: (r) => r.supplier },
    { header: "Status", cell: (r) => <strong className={r.status === "pending_approval" ? "error" : undefined}>{LABEL[r.status] ?? r.status}</strong> },
    { header: "Total", cell: (r) => money(r.total), numeric: true },
    { header: "Next", cell: (r) => r.next },
  ];
  return (
    <section aria-label="Purchase orders">
      <h1>Purchase orders ({orders.length})</h1>
      <DataTable columns={cols} rows={orders} rowKey={(r) => r.order_id} empty="No open purchase orders." />
      {orders.length === 1 && orders[0]!.items && (
        <DataTable
          columns={[
            { header: "SKU", cell: (i: NonNullable<Order["items"]>[number]) => i.sku },
            { header: "Product", cell: (i) => i.name },
            { header: "Qty", cell: (i) => i.quantity, numeric: true },
            { header: "Unit cost", cell: (i) => money(i.unit_cost), numeric: true },
          ]}
          rows={orders[0]!.items}
          rowKey={(i) => i.sku}
        />
      )}
      <p className="muted">A manager approves in the chat: “approve order 12”. The screen never approves anything.</p>
    </section>
  );
}

function PurchaseOrders() {
  const { data, error } = useToolData<Data>("purchase-orders");
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  if (data.orders) return <Orders orders={data.orders} />;
  if (data.draft) return <DraftCard d={data.draft} />;
  return <p className="muted">You have no draft. Ask to start an order for a supplier.</p>;
}

createRoot(document.getElementById("root")!).render(<StrictMode><PurchaseOrders /></StrictMode>);
