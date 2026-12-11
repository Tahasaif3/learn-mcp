-- 0003: second normal form (2NF).
-- Rule: in a table with a composite key, every other column depends on the WHOLE key.
-- The 1NF key is (org_id, order_id, product_name). Columns that break the rule:
--   order_date, customer_name, customer_email, customer_city depend on order_id alone;
--   category depends on product_name alone.
-- Only quantity and unit_price depend on the order AND the product together.
-- So we split into three tables, each with a key its columns fully depend on.
create table staging.orders_2nf as
select distinct on (org_id, order_id)
       org_id, order_id, order_date, customer_name, customer_email, customer_city
from staging.sales_1nf
order by org_id, order_id;
alter table staging.orders_2nf add primary key (org_id, order_id);

create table staging.products_2nf as
select distinct on (org_id, product_name)
       org_id, product_name, category, unit_price as list_price
from staging.sales_1nf
order by org_id, product_name, order_date desc, order_id desc; -- the newest sale sets the list price
alter table staging.products_2nf add primary key (org_id, product_name);

create table staging.order_lines_2nf as
select org_id, order_id, product_name, quantity, unit_price
from staging.sales_1nf;
alter table staging.order_lines_2nf add primary key (org_id, order_id, product_name);
