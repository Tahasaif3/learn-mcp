-- 0004: third normal form (3NF), the design the server uses.
-- Rule: no column depends on another non-key column. Each fact lives once, in the
-- table it describes. Transitive dependencies in the 2NF tables:
--   orders_2nf:   order_id -> customer_email -> customer_name, customer_city
--                 (the customer's details are repeated on every order, so a move can
--                  be recorded on some orders and not others)
--   products_2nf: product_name -> category (the category is a fact of its own)
-- The final tables carry org_id in every key, and every foreign key includes org_id,
-- so a row can never point at another company's row.

create table categories (
  org_id      text    not null,
  category_id integer not null,
  name        text    not null check (length(trim(name)) > 0),
  primary key (org_id, category_id),
  unique (org_id, name)
);

create table customers (
  org_id      text    not null,
  customer_id integer not null,
  name        text    not null check (length(trim(name)) > 0),
  email       text    not null check (email like '%_@_%'),
  city        text    not null check (length(trim(city)) > 0),
  primary key (org_id, customer_id),
  unique (org_id, email)
);

create table products (
  org_id      text           not null,
  product_id  integer        not null,
  category_id integer        not null,
  name        text           not null check (length(trim(name)) > 0),
  list_price  numeric(10, 2) not null check (list_price >= 0),
  primary key (org_id, product_id),
  unique (org_id, name),
  foreign key (org_id, category_id) references categories (org_id, category_id)
);

create table orders (
  org_id      text    not null,
  order_id    integer not null,
  customer_id integer not null,
  ordered_on  date    not null,
  primary key (org_id, order_id),
  foreign key (org_id, customer_id) references customers (org_id, customer_id)
);
create index orders_by_date on orders (org_id, ordered_on);

-- unit_price is a copy ON PURPOSE. It breaks 3NF deliberately: it is the price at the
-- time of sale. If it were read from products.list_price, raising a price in July would
-- silently change the value of every sale made before July.
create table order_items (
  org_id     text           not null,
  order_id   integer        not null,
  product_id integer        not null,
  quantity   integer        not null check (quantity > 0),
  unit_price numeric(10, 2) not null check (unit_price >= 0),
  primary key (org_id, order_id, product_id),
  foreign key (org_id, order_id)   references orders (org_id, order_id),
  foreign key (org_id, product_id) references products (org_id, product_id)
);
create index order_items_by_product on order_items (org_id, product_id);

-- Load from the 2NF tables. Ids are numbered per company.
insert into categories (org_id, category_id, name)
select org_id, (row_number() over (partition by org_id order by category))::int, category
from (select distinct org_id, category from staging.products_2nf) c;

-- One row per customer. Their city is the one on their highest-numbered order, which
-- settles the Multan Mart contradiction in favour of the newest address.
insert into customers (org_id, customer_id, name, email, city)
select org_id, (row_number() over (partition by org_id order by customer_email))::int,
       customer_name, customer_email, customer_city
from (
  select distinct on (org_id, customer_email) org_id, customer_email, customer_name, customer_city
  from staging.orders_2nf
  order by org_id, customer_email, order_id desc
) c;

insert into products (org_id, product_id, category_id, name, list_price)
select p.org_id, (row_number() over (partition by p.org_id order by p.product_name))::int,
       cat.category_id, p.product_name, p.list_price
from staging.products_2nf p
join categories cat on cat.org_id = p.org_id and cat.name = p.category;

insert into orders (org_id, order_id, customer_id, ordered_on)
select o.org_id, o.order_id, c.customer_id, o.order_date
from staging.orders_2nf o
join customers c on c.org_id = o.org_id and c.email = o.customer_email;

insert into order_items (org_id, order_id, product_id, quantity, unit_price)
select l.org_id, l.order_id, p.product_id, l.quantity, l.unit_price
from staging.order_lines_2nf l
join products p on p.org_id = l.org_id and p.name = l.product_name;
