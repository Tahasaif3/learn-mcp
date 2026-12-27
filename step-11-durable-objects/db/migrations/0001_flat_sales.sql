-- 0001: the spreadsheet as it arrived.
-- One row per order line. Everything about the customer and the product is repeated
-- on every row, and a few rows put several products into one cell. That is the mess
-- the next three migrations clean up. Every row belongs to a company (org_id); the
-- demo company is called 'demo'.
create schema if not exists staging;

create table staging.flat_sales (
  line_id        integer generated always as identity primary key,
  org_id         text           not null,
  order_id       integer        not null,
  order_date     date           not null,
  customer_name  text           not null,
  customer_email text           not null,
  customer_city  text           not null,
  product_name   text           not null,
  category       text           not null,
  unit_price     numeric(10, 2) not null,
  quantity       integer        not null
);
create index flat_sales_org_idx on staging.flat_sales (org_id);

-- A year of sales: 200 orders of one to three lines, 12 customers, 10 products.
-- Built from fixed formulas, not random(), so every database gets identical data.
insert into staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
with customers (i, name, email, city) as (values
  (0,  'Karachi Foods',       'orders@karachifoods.example',   'Karachi'),
  (1,  'Lahore Traders',      'buy@lahoretraders.example',     'Lahore'),
  (2,  'Multan Mart',         'stock@multanmart.example',      'Multan'),
  (3,  'Quetta Grocers',      'orders@quettagrocers.example',  'Quetta'),
  (4,  'Peshawar Supplies',   'desk@peshawarsupplies.example', 'Peshawar'),
  (5,  'Faisalabad Wholesale','sales@faisalabadws.example',    'Faisalabad'),
  (6,  'Sialkot Stationers',  'hello@sialkotstationers.example','Sialkot'),
  (7,  'Hyderabad Home Store','shop@hyderabadhome.example',    'Hyderabad'),
  (8,  'Rawalpindi Retail',   'orders@rawalpindiretail.example','Rawalpindi'),
  (9,  'Gujranwala Grocers',  'buy@gujranwalagrocers.example', 'Gujranwala'),
  (10, 'Islamabad Mini Mart', 'team@islamabadmini.example',    'Islamabad'),
  (11, 'Sukkur Supplies',     'orders@sukkursupplies.example', 'Sukkur')
),
products (i, name, category, price) as (values
  (0, 'Basmati rice 5kg',      'Groceries',  9.50),
  (1, 'Cooking oil 1L',        'Groceries',  3.20),
  (2, 'Tea 500g',              'Beverages',  6.80),
  (3, 'Orange juice 1L',       'Beverages',  2.10),
  (4, 'Mineral water 12-pack', 'Beverages',  4.00),
  (5, 'Dish soap 750ml',       'Household',  2.60),
  (6, 'Laundry powder 2kg',    'Household',  7.40),
  (7, 'Notebook A4',           'Stationery', 1.30),
  (8, 'Ballpoint pens 10-pack','Stationery', 2.20),
  (9, 'Stapler',               'Stationery', 5.90)
),
orders as (
  select n as order_id, date '2026-01-02' + ((n * 37) % 360) as order_date, (n * 7) % 12 as c
  from generate_series(1, 200) n
),
lines as (
  select o.*, l as line_no from orders o, generate_series(1, 1 + (o.order_id % 3)) l
)
select 'demo', l.order_id, l.order_date, c.name, c.email, c.city, p.name, p.category, p.price,
       1 + ((l.order_id * 3 + l.line_no * 5) % 9)
from lines l
join customers c on c.i = l.c
join products p on p.i = (l.order_id * 7 + l.line_no * 3) % 10;

-- The kinds of damage a spreadsheet collects over a year:
-- 1) Update anomaly: Multan Mart moved, but only its later orders were updated.
update staging.flat_sales set customer_city = 'Islamabad'
 where customer_name = 'Multan Mart' and order_id > 100;

-- 2) A price rise on one product in July. The old rows keep the old price, which is
--    correct for those sales and is why order lines keep their own price later on.
update staging.flat_sales set unit_price = unit_price + 0.50
 where product_name = 'Basmati rice 5kg' and order_date >= date '2026-07-01';

-- 3) First-normal-form breakers: several products typed into one cell. The price is
--    the whole bundle's price.
insert into staging.flat_sales
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
select 'demo', 200 + v.n, v.d::date, c.customer_name, c.customer_email, c.customer_city, v.prod, v.cat, v.price, v.qty
from (values
  (1, '2026-03-05', 'Karachi Foods',  'Basmati rice 5kg, Cooking oil 1L',     'Groceries', 12.70, 2),
  (2, '2026-05-14', 'Lahore Traders', 'Tea 500g, Orange juice 1L',            'Beverages',  8.90, 3),
  (3, '2026-09-02', 'Quetta Grocers', 'Dish soap 750ml, Laundry powder 2kg',  'Household', 10.00, 1)
) as v (n, d, cname, prod, cat, price, qty)
join (select distinct customer_name, customer_email, customer_city from staging.flat_sales) c
  on c.customer_name = v.cname;
