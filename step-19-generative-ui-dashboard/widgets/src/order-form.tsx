import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { callTool, money, useToolData } from "./shared";

type FormData = {
  customers: { customer_id: number; name: string }[];
  products: { product_id: number; name: string; list_price: number }[];
};
type Created = { order_id: number; ordered_on: string; customer_id: number; lines: number; total: number };
type Line = { product_id: number; quantity: number };

function OrderForm() {
  const { app, data, error } = useToolData<FormData>("order-form");
  const [customerId, setCustomerId] = useState<number | null>(null);
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!data) return <p className="muted">Loading the form…</p>;

  const firstProduct = data.products[0]?.product_id;
  const customer = customerId ?? data.customers[0]?.customer_id;
  const items = lines ?? (firstProduct ? [{ product_id: firstProduct, quantity: 1 }] : []);
  const price = new Map(data.products.map((p) => [p.product_id, Number(p.list_price)]));
  const total = items.reduce((s, l) => s + (price.get(l.product_id) ?? 0) * l.quantity, 0);

  const setLine = (i: number, patch: Partial<Line>) => setLines(items.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!app || !customer) return;
    setBusy(true);
    setFailure(null);
    try {
      // The widget asks the host to call the same create_order tool the model can call. The server
      // takes the company from the signed-in token, so nothing here can name another company.
      setCreated(await callTool<Created>(app, "create_order", { customer_id: customer, ordered_on: date, items }));
    } catch (err) {
      setFailure(err instanceof Error ? err.message : "Could not create the order.");
    } finally {
      setBusy(false);
    }
  }

  if (created) {
    return (
      <section aria-label="Order created">
        <h1>Order created</h1>
        <p className="ok" role="status">Order #{created.order_id} on {created.ordered_on}: {created.lines} line(s), total {money(created.total)}.</p>
        <button onClick={() => { setCreated(null); setLines(null); }}>New order</button>
      </section>
    );
  }

  return (
    <form onSubmit={submit} aria-label="New order">
      <h1>New order</h1>
      <label>Customer
        <select value={customer ?? ""} onChange={(e) => setCustomerId(Number(e.target.value))}>
          {data.customers.map((c) => <option key={c.customer_id} value={c.customer_id}>{c.name}</option>)}
        </select>
      </label>
      <label>Order date
        <input type="date" value={date} onChange={(e) => setDate(e.target.value)} required />
      </label>
      {items.map((l, i) => (
        <div className="row" key={i}>
          <select aria-label={`Product, line ${i + 1}`} value={l.product_id} onChange={(e) => setLine(i, { product_id: Number(e.target.value) })} style={{ flex: 1 }}>
            {data.products.map((p) => <option key={p.product_id} value={p.product_id}>{p.name} ({money(Number(p.list_price))})</option>)}
          </select>
          <input aria-label={`Quantity, line ${i + 1}`} type="number" min={1} max={1000} value={l.quantity} onChange={(e) => setLine(i, { quantity: Math.max(1, Number(e.target.value) || 1) })} style={{ width: 80 }} />
          {items.length > 1 && <button type="button" aria-label={`Remove line ${i + 1}`} onClick={() => setLines(items.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      <div className="row">
        <button type="button" onClick={() => firstProduct && setLines([...items, { product_id: firstProduct, quantity: 1 }])} disabled={items.length >= 50}>Add a line</button>
        <span className="muted">Total at list price: {money(total)}</span>
      </div>
      {failure && <p className="error" role="alert">{failure}</p>}
      <button className="primary" type="submit" disabled={busy || !customer || items.length === 0}>{busy ? "Creating…" : "Create order"}</button>
    </form>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><OrderForm /></StrictMode>);
