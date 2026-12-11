-- 0002: first normal form (1NF).
-- Rule: one value per cell, no repeating groups.
-- Broken by: staging.flat_sales.product_name, where three rows hold a list such as
-- 'Tea 500g, Orange juice 1L'. We split each list into one row per product.
-- A bundle's price cannot be split, so the split rows take the product's most recent
-- price from the single-product rows. The bundle's quantity applies to each product.
-- The key is now (org_id, order_id, product_name).
create table staging.sales_1nf as
select f.org_id, f.order_id, f.order_date,
       f.customer_name, f.customer_email, f.customer_city,
       p.product_name,
       coalesce(case when f.product_name !~ ',' then f.category   end, ref.category)   as category,
       coalesce(case when f.product_name !~ ',' then f.unit_price end, ref.unit_price) as unit_price,
       f.quantity
from staging.flat_sales f
cross join lateral regexp_split_to_table(f.product_name, ',\s*') as p (product_name)
left join lateral (
  select s.category, s.unit_price
  from staging.flat_sales s
  where s.org_id = f.org_id and s.product_name = p.product_name
  order by s.order_date desc
  limit 1
) ref on true;

alter table staging.sales_1nf alter column category set not null;
alter table staging.sales_1nf alter column unit_price set not null;
alter table staging.sales_1nf add primary key (org_id, order_id, product_name);
