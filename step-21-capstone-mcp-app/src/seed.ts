// Demo inventory for a company, so a signed-in account sees data: a distributor's or a retailer's stockroom, 25 products each, with
// suppliers, a history of stock movements, a purchase order waiting for a manager and one already sent. Used by scripts/seed.ts and by the
// tests; the Worker itself never imports it. The data is fixed (no random numbers), so a person can work out any answer from this file.
//
// With FORCE ROW LEVEL SECURITY, every transaction must set app.tenant_id, so each company's rows are written under its own id.

type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export type Catalog = "distributor" | "retailer";

// [sku, name, unit, unit cost, supplier (index into the suppliers), reorder point, reorder quantity, opening stock, sold since]
type Row = [string, string, string, number, number, number, number, number, number];
type Supplier = [string, string, number, string];

const DISTRIBUTOR_SUPPLIERS: Supplier[] = [
  ["Nile Cement Works", "orders@nilecement.example", 5, "net 30"],
  ["Karachi Steel Mills", "sales@karachisteel.example", 9, "net 45"],
  ["Gulf Fasteners", "trade@gulffasteners.example", 14, "net 30"],
  ["Indus Paint Co", "orders@induspaint.example", 7, "net 15"],
];

const DISTRIBUTOR: Row[] = [
  ["D-CEM-50", "Portland cement 50 kg", "bag", 6.4, 0, 200, 600, 900, 760],
  ["D-CEM-WH", "White cement 25 kg", "bag", 9.1, 0, 60, 200, 260, 150],
  ["D-CEM-RM", "Rapid-set mortar 20 kg", "bag", 7.25, 0, 80, 240, 400, 290],
  ["D-STL-08", "Rebar 8 mm, 12 m", "bar", 3.9, 1, 300, 900, 1400, 900],
  ["D-STL-10", "Rebar 10 mm, 12 m", "bar", 5.8, 1, 250, 800, 1100, 880],
  ["D-STL-12", "Rebar 12 mm, 12 m", "bar", 8.3, 1, 200, 600, 900, 500],
  ["D-STL-MESH", "Steel mesh sheet 2.4 x 1.2 m", "sheet", 21.5, 1, 40, 120, 150, 95],
  ["D-STL-WIRE", "Tie wire 1 kg roll", "roll", 2.1, 1, 100, 400, 500, 330],
  ["D-FAS-N75", "Nails 75 mm, 1 kg box", "box", 3.2, 2, 150, 500, 700, 590],
  ["D-FAS-N50", "Nails 50 mm, 1 kg box", "box", 3.05, 2, 150, 500, 650, 420],
  ["D-FAS-S40", "Wood screws 4 x 40, pack of 200", "pack", 4.6, 2, 120, 400, 520, 300],
  ["D-FAS-BOLT", "Hex bolt M10 x 60, pack of 50", "pack", 11.4, 2, 40, 120, 160, 100],
  ["D-FAS-ANCH", "Wall anchors, pack of 100", "pack", 5.9, 2, 60, 200, 240, 185],
  ["D-FAS-WASH", "Washers M10, pack of 100", "pack", 3.7, 2, 50, 150, 200, 120],
  ["D-PNT-WHI", "Emulsion paint, white, 20 L", "tin", 48, 3, 30, 90, 120, 80],
  ["D-PNT-MAG", "Emulsion paint, magnolia, 20 L", "tin", 48, 3, 25, 80, 100, 78],
  ["D-PNT-PRM", "Primer 20 L", "tin", 39.5, 3, 25, 80, 110, 70],
  ["D-PNT-VAR", "Wood varnish 5 L", "tin", 22.8, 3, 20, 60, 80, 50],
  ["D-PNT-THN", "Thinners 5 L", "can", 9.4, 3, 30, 90, 100, 65],
  ["D-TOOL-TRW", "Trowel 10 in", "each", 6.8, 2, 20, 60, 70, 40],
  ["D-TOOL-GLV", "Work gloves", "pair", 2.4, 2, 80, 300, 350, 300],
  ["D-SAF-HAT", "Hard hat", "each", 5.5, 2, 30, 100, 120, 60],
  ["D-SAF-BOOT", "Safety boots", "pair", 24, 2, 15, 40, 50, 28],
  ["D-PAL-STD", "Wooden pallet, standard", "each", 8, 0, 40, 120, 200, 150],
  ["D-PAL-DRM", "Plastic drum 200 L", "each", 30, 3, 5, 20, 30, 22],
];

const RETAILER_SUPPLIERS: Supplier[] = [
  ["Cairo Homeware Imports", "wholesale@cairohomeware.example", 10, "net 30"],
  ["Delta Kitchenware", "orders@deltakitchen.example", 6, "net 30"],
  ["Aswan Textiles", "trade@aswantextiles.example", 12, "net 45"],
];

const RETAILER: Row[] = [
  ["R-KIT-PAN28", "Frying pan 28 cm", "each", 9.5, 1, 15, 40, 60, 38],
  ["R-KIT-PAN24", "Frying pan 24 cm", "each", 7.9, 1, 15, 40, 50, 40],
  ["R-KIT-POT", "Stock pot 24 cm", "each", 14.2, 1, 10, 30, 40, 22],
  ["R-KIT-KNF", "Chef knife", "each", 8.6, 1, 12, 36, 50, 30],
  ["R-KIT-BRD", "Chopping board", "each", 4.3, 1, 20, 60, 80, 52],
  ["R-KIT-PLT", "Dinner plate set of 12", "set", 18.9, 1, 10, 30, 45, 30],
  ["R-KIT-MUG", "Mugs, pack of 6", "pack", 5.6, 1, 25, 80, 100, 85],
  ["R-KIT-CUT", "Cutlery set, 24 pieces", "set", 16.4, 1, 10, 30, 40, 32],
  ["R-KIT-JAR", "Storage jars, pack of 3", "pack", 7.2, 1, 15, 50, 60, 35],
  ["R-KIT-KET", "Kettle 1.7 L", "each", 13, 1, 8, 24, 30, 17],
  ["R-TXT-TWL", "Bath towel", "each", 5.2, 2, 30, 100, 140, 95],
  ["R-TXT-TWS", "Hand towel", "each", 2.8, 2, 40, 120, 160, 130],
  ["R-TXT-SHT", "Cotton sheet, double", "each", 14.8, 2, 12, 36, 50, 30],
  ["R-TXT-DUV", "Duvet cover", "each", 18.5, 2, 10, 30, 40, 26],
  ["R-TXT-PIL", "Pillow", "each", 6.4, 2, 20, 60, 80, 50],
  ["R-TXT-CUR", "Curtains 140 x 230 cm, pair", "pair", 21, 2, 8, 24, 32, 26],
  ["R-TXT-RUG", "Floor rug 120 x 170 cm", "each", 28, 2, 5, 15, 20, 12],
  ["R-HOM-LMP", "Table lamp", "each", 11.5, 0, 10, 30, 40, 25],
  ["R-HOM-BLB", "LED bulbs, pack of 4", "pack", 3.6, 0, 40, 120, 160, 110],
  ["R-HOM-CND", "Candle, large", "each", 2.9, 0, 30, 90, 120, 100],
  ["R-HOM-FRM", "Photo frame 20 x 30 cm", "each", 3.2, 0, 25, 80, 100, 70],
  ["R-HOM-VAS", "Ceramic vase", "each", 8.8, 0, 10, 30, 40, 28],
  ["R-HOM-CLK", "Wall clock", "each", 9.2, 0, 10, 30, 35, 22],
  ["R-HOM-MIR", "Mirror 40 cm", "each", 12.6, 0, 8, 24, 30, 18],
  ["R-HOM-BSK", "Storage basket", "each", 6.7, 0, 15, 45, 60, 40],
];

// The sales since the opening stock are cut into six movements on these days ago (the last one takes what is left over).
const SALE_DAYS = [56, 45, 34, 23, 12, 3];
const OPENING_DAYS = 70;

type Order = { supplier: number; status: string; daysAgo: number; approvedBy: string | null; lines: [string, number][] };
const ORDERS: Record<Catalog, Order[]> = {
  distributor: [
    // Waiting for a manager: 800 x 5.80 is well above the default threshold of 500.
    { supplier: 1, status: "pending_approval", daysAgo: 1, approvedBy: null, lines: [["D-STL-10", 800]] },
    // Approved and sent to the supplier, goods not yet received.
    { supplier: 2, status: "sent", daysAgo: 6, approvedBy: "seed-manager", lines: [["D-FAS-N75", 500], ["D-FAS-ANCH", 200]] },
  ],
  retailer: [
    { supplier: 1, status: "pending_approval", daysAgo: 1, approvedBy: null, lines: [["R-KIT-CUT", 60], ["R-KIT-MUG", 80]] },
    { supplier: 2, status: "sent", daysAgo: 5, approvedBy: "seed-manager", lines: [["R-TXT-TWS", 120]] },
  ],
};

const DATA: Record<Catalog, { suppliers: Supplier[]; products: Row[] }> = {
  distributor: { suppliers: DISTRIBUTOR_SUPPLIERS, products: DISTRIBUTOR },
  retailer: { suppliers: RETAILER_SUPPLIERS, products: RETAILER },
};

const REMOVE = [
  "audit_log",
  "inventory.stock_movements",
  "inventory.purchase_order_lines",
  "inventory.purchase_orders",
  "inventory.products",
  "inventory.suppliers",
  "inventory.company_settings",
  "stripe_events",
  "billing_checkouts",
  "company_plans",
];

/** Writes a demo stockroom into `orgId`. Returns false, changing nothing, if the company already has suppliers. */
export async function seedCompany(db: Queryable, orgId: string, catalog: Catalog = "distributor"): Promise<boolean> {
  const { suppliers, products } = DATA[catalog];
  await db.query("begin");
  try {
    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const already = await db.query("select 1 from inventory.suppliers where org_id = $1 limit 1", [orgId]);
    if (already.rows.length > 0) {
      await db.query("rollback");
      return false;
    }
    await db.query("insert into inventory.company_settings (org_id) values ($1)", [orgId]);

    const supplierIds: number[] = [];
    for (const [name, email, lead, terms] of suppliers) {
      const r = await db.query(
        "insert into inventory.suppliers (org_id, name, contact_email, lead_time_days, payment_terms) values ($1, $2, $3, $4, $5) returning supplier_id",
        [orgId, name, email, lead, terms],
      );
      supplierIds.push(Number(r.rows[0]!.supplier_id));
    }

    const productIds = new Map<string, { id: number; cost: number }>();
    for (const [sku, name, unit, cost, supplier, point, qty, opening, sold] of products) {
      const r = await db.query(
        `insert into inventory.products (org_id, sku, name, unit, unit_cost, supplier_id, reorder_point, reorder_qty)
         values ($1, $2, $3, $4, $5, $6, $7, $8) returning product_id`,
        [orgId, sku, name, unit, cost, supplierIds[supplier], point, qty],
      );
      const id = Number(r.rows[0]!.product_id);
      productIds.set(sku, { id, cost });
      await db.query(
        `insert into inventory.stock_movements (org_id, product_id, quantity, reason, note, created_by, created_at)
         values ($1, $2, $3, 'receipt', 'Opening stock', 'seed', now() - ($4 || ' days')::interval)`,
        [orgId, id, opening, String(OPENING_DAYS)],
      );
      // Six sales that add up to `sold`: equal parts, and the last one takes the remainder.
      const part = Math.floor(sold / SALE_DAYS.length);
      let left = sold;
      for (const [i, days] of SALE_DAYS.entries()) {
        const q = i === SALE_DAYS.length - 1 ? left : part;
        left -= q;
        if (q === 0) continue;
        await db.query(
          `insert into inventory.stock_movements (org_id, product_id, quantity, reason, created_by, created_at)
           values ($1, $2, $3, 'sale', 'seed', now() - ($4 || ' days')::interval)`,
          [orgId, id, -q, String(days)],
        );
      }
    }

    for (const order of ORDERS[catalog]) {
      const r = await db.query(
        `insert into inventory.purchase_orders (org_id, supplier_id, status, created_by, approved_by, created_at, updated_at)
         values ($1, $2, $3, 'seed', $4, now() - ($5 || ' days')::interval, now() - ($5 || ' days')::interval) returning po_id`,
        [orgId, supplierIds[order.supplier], order.status, order.approvedBy, String(order.daysAgo)],
      );
      const poId = Number(r.rows[0]!.po_id);
      for (const [i, [sku, quantity]] of order.lines.entries()) {
        const p = productIds.get(sku)!;
        await db.query(
          "insert into inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) values ($1, $2, $3, $4, $5, $6)",
          [orgId, poId, i + 1, p.id, quantity, p.cost],
        );
      }
    }
    await db.query("commit");
    return true;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** Removes everything a company has in the inventory and billing tables. Used to clean up after tests. */
export async function removeCompanies(db: Queryable, orgIds: string[]): Promise<void> {
  for (const orgId of orgIds) {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      for (const table of REMOVE) await db.query(`delete from ${table} where org_id = $1`, [orgId]);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }
}
