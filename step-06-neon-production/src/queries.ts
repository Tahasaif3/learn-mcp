// Every query the tools can run is written here, reviewed by a person, and takes its
// values as parameters. The model chooses a NAME from a list; it never writes SQL.
// $1 is always the company, taken from the verified token, and every table is filtered
// by it. $2 is an optional year and $3 a row limit.

const YEAR = "($2::int is null or extract(year from o.ordered_on) = $2::int)";
const ITEMS = "join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id";

export type Question = { description: string; sql: string };

export const QUESTIONS = {
  monthly_revenue: {
    description: "Revenue for each month, oldest first.",
    sql: `select to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') as month,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          where o.org_id = $1 and ${YEAR}
          group by 1 order by 1 limit $3`,
  },
  top_products: {
    description: "Products ranked by revenue, highest first.",
    sql: `select p.name as product, sum(oi.quantity)::int as units,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          join products p on p.org_id = oi.org_id and p.product_id = oi.product_id
          where o.org_id = $1 and ${YEAR}
          group by p.name order by revenue desc, p.name limit $3`,
  },
  best_customers: {
    description: "Customers ranked by how much they spent, highest first.",
    sql: `select c.name as customer, c.city, count(distinct o.order_id)::int as orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
          where o.org_id = $1 and ${YEAR}
          group by c.name, c.city order by revenue desc, c.name limit $3`,
  },
  revenue_by_category: {
    description: "Revenue for each product category, highest first.",
    sql: `select cat.name as category, sum(oi.quantity)::int as units,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          join products p on p.org_id = oi.org_id and p.product_id = oi.product_id
          join categories cat on cat.org_id = p.org_id and cat.category_id = p.category_id
          where o.org_id = $1 and ${YEAR}
          group by cat.name order by revenue desc, cat.name limit $3`,
  },
  revenue_by_city: {
    description: "Revenue for each customer city, highest first.",
    sql: `select c.city, count(distinct c.customer_id)::int as customers,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
          where o.org_id = $1 and ${YEAR}
          group by c.city order by revenue desc, c.city limit $3`,
  },
  average_order_value: {
    description: "How many orders there were, their total revenue and the average value of one order.",
    sql: `select count(*)::int as orders,
                 round(sum(total), 2)::float8 as revenue,
                 round(avg(total), 2)::float8 as average_order_value
          from (select o.order_id, sum(oi.quantity * oi.unit_price) as total
                from orders o ${ITEMS}
                where o.org_id = $1 and ${YEAR}
                group by o.order_id) t
          limit $3`,
  },
  orders_per_month: {
    description: "The number of orders placed in each month, oldest first.",
    sql: `select to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') as month, count(*)::int as orders
          from orders o
          where o.org_id = $1 and ${YEAR}
          group by 1 order by 1 limit $3`,
  },
  repeat_customers: {
    description: "Customers who ordered more than once, with how many times, most orders first.",
    sql: `select c.name as customer, count(*)::int as orders, max(o.ordered_on)::text as last_order
          from orders o
          join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
          where o.org_id = $1 and ${YEAR}
          group by c.name having count(*) > 1 order by orders desc, c.name limit $3`,
  },
  slowest_products: {
    description: "The products that sold the fewest units, including products that did not sell at all.",
    sql: `select p.name as product, coalesce(sum(oi.quantity), 0)::int as units
          from products p
          left join (select oi.org_id, oi.product_id, oi.quantity
                     from order_items oi join orders o on o.org_id = oi.org_id and o.order_id = oi.order_id
                     where ${YEAR}) oi on oi.org_id = p.org_id and oi.product_id = p.product_id
          where p.org_id = $1
          group by p.name order by units, p.name limit $3`,
  },
  recent_orders: {
    description: "The most recent orders, newest first, each with its customer and total.",
    sql: `select o.order_id, o.ordered_on::text as ordered_on, c.name as customer,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as total
          from orders o ${ITEMS}
          join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
          where o.org_id = $1 and ${YEAR}
          group by o.order_id, o.ordered_on, c.name order by o.ordered_on desc, o.order_id desc limit $3`,
  },
} satisfies Record<string, Question>;

export type QuestionName = keyof typeof QUESTIONS;
export const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];

// The same question asked of the flat spreadsheet and of the normalized tables.
export type Comparison = { description: string; flat: string; normalized: string; explain: (flat: Row[], normalized: Row[]) => string };
export type Row = Record<string, unknown>;

export const COMPARISONS = {
  customer_city: {
    description: "Does each customer have one city? Lists customers with more than one city in the spreadsheet.",
    flat: `select customer_name as customer, count(distinct customer_city)::int as cities,
                  array_agg(distinct customer_city order by customer_city) as city_list
           from staging.flat_sales where org_id = $1
           group by customer_name having count(distinct customer_city) > 1 order by 1`,
    normalized: `select c.name as customer, c.city
                 from customers c
                 where c.org_id = $1 and c.name in (
                   select customer_name from staging.flat_sales where org_id = $1
                   group by customer_name having count(distinct customer_city) > 1)
                 order by 1`,
    explain: (flat, normalized) =>
      flat.length === 0
        ? "No customer has two cities in the spreadsheet."
        : `UPDATE ANOMALY: ${flat.length} customer(s) have more than one city in the spreadsheet, because a move was recorded on some rows and not others. The customers table stores the city once, so there is one answer: ${normalized.map((r) => `${r.customer} is in ${r.city}`).join("; ")}.`,
  },
  total_revenue: {
    description: "What is total revenue? The spreadsheet prices a multi-product cell as one line.",
    flat: `select count(*)::int as lines, round(sum(quantity * unit_price), 2)::float8 as revenue
           from staging.flat_sales where org_id = $1`,
    normalized: `select count(*)::int as lines, round(sum(quantity * unit_price), 2)::float8 as revenue
                 from order_items where org_id = $1`,
    explain: (flat, normalized) => {
      const a = Number(flat[0]?.revenue ?? 0);
      const b = Number(normalized[0]?.revenue ?? 0);
      return a === b
        ? "Both designs give the same total."
        : `FIRST-NORMAL-FORM BREAK: the totals differ by ${Math.abs(a - b).toFixed(2)}. Some spreadsheet cells hold several products and carry one bundle price, so the spreadsheet cannot price each product. In the normalized tables each product has its own line: ${normalized[0]?.lines} lines against ${flat[0]?.lines}.`;
    },
  },
  product_names: {
    description: "How many different products are there? The spreadsheet counts a typed list as one product.",
    flat: `select count(distinct product_name)::int as distinct_values,
                  count(distinct product_name) filter (where product_name like '%,%')::int as lists_in_one_cell
           from staging.flat_sales where org_id = $1`,
    normalized: `select count(*)::int as products from products where org_id = $1`,
    explain: (flat, normalized) =>
      `The spreadsheet has ${flat[0]?.distinct_values} distinct values in its product column, but ${flat[0]?.lists_in_one_cell} of them are lists of several products, so counting or ranking products from it is wrong. The products table has ${normalized[0]?.products} products, one row each.`,
  },
} satisfies Record<string, Comparison>;

export type ComparisonName = keyof typeof COMPARISONS;
export const COMPARISON_NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

// The tables the model may ask about. Schema questions read PostgreSQL's own catalog.
export const SCHEMA_TABLES = ["categories", "customers", "products", "orders", "order_items"] as const;

export const COLUMNS_SQL = `
  select table_name, column_name, data_type, is_nullable = 'YES' as nullable
  from information_schema.columns
  where table_schema = 'public' and table_name = any($1::text[])
  order by table_name, ordinal_position`;

export const CONSTRAINTS_SQL = `
  select conrelid::regclass::text as table_name, contype::text as kind, pg_get_constraintdef(oid) as definition
  from pg_constraint
  where connamespace = 'public'::regnamespace and conrelid::regclass::text = any($1::text[])
    and contype in ('p', 'f', 'u', 'c')
  order by 1, 2, 3`;

export const ROW_COUNTS_SQL = `
  select 'categories' as table_name, count(*)::int as rows from categories where org_id = $1
  union all select 'customers',   count(*)::int from customers   where org_id = $1
  union all select 'products',    count(*)::int from products    where org_id = $1
  union all select 'orders',      count(*)::int from orders      where org_id = $1
  union all select 'order_items', count(*)::int from order_items where org_id = $1`;

/** Paginated orders. $1 org, $2 from date, $3 to date, $4 customer_id, $5 product_id,
 *  $6 cursor ordered_on, $7 cursor order_id, $8 limit. */
export const LIST_ORDERS_SQL = `
  select o.order_id, o.ordered_on::text as ordered_on, c.name as customer, c.customer_id,
         round(coalesce(sum(oi.quantity * oi.unit_price), 0), 2)::float8 as total
  from orders o
  join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
  left join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id
  where o.org_id = $1
    and ($2::date is null or o.ordered_on >= $2::date)
    and ($3::date is null or o.ordered_on <= $3::date)
    and ($4::int is null or o.customer_id = $4::int)
    and ($5::int is null or exists (
          select 1 from order_items x
          where x.org_id = o.org_id and x.order_id = o.order_id and x.product_id = $5::int))
    and (
      $6::date is null
      or (o.ordered_on, o.order_id) < ($6::date, $7::int)
    )
  group by o.order_id, o.ordered_on, c.name, c.customer_id
  order by o.ordered_on desc, o.order_id desc
  limit $8`;

export const SUMMARY_BY = ["month", "product", "customer"] as const;
export type SummaryBy = (typeof SUMMARY_BY)[number];

export const SUMMARY_SQL: Record<SummaryBy, string> = {
  month: `select to_char(date_trunc('month', o.ordered_on), 'YYYY-MM') as key,
                 count(distinct o.order_id)::int as orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
          from orders o ${ITEMS}
          where o.org_id = $1
            and ($2::date is null or o.ordered_on >= $2::date)
            and ($3::date is null or o.ordered_on <= $3::date)
          group by 1 order by 1 limit 48`,
  product: `select p.name as key, sum(oi.quantity)::int as units,
                   round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
            from orders o ${ITEMS}
            join products p on p.org_id = oi.org_id and p.product_id = oi.product_id
            where o.org_id = $1
              and ($2::date is null or o.ordered_on >= $2::date)
              and ($3::date is null or o.ordered_on <= $3::date)
            group by p.name order by revenue desc, p.name limit 50`,
  customer: `select c.name as key, count(distinct o.order_id)::int as orders,
                    round(sum(oi.quantity * oi.unit_price), 2)::float8 as revenue
             from orders o ${ITEMS}
             join customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
             where o.org_id = $1
               and ($2::date is null or o.ordered_on >= $2::date)
               and ($3::date is null or o.ordered_on <= $3::date)
             group by c.name order by revenue desc, c.name limit 50`,
};
