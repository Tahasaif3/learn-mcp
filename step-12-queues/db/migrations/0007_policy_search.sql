-- 0007: search by meaning. pgvector, policy passages, and product descriptions.
-- Applied to the shared database AND to every dedicated database (npm run migrate does both).
-- Embeddings are 1,024 numbers because the model (bge-m3 on Workers AI) makes 1,024.

create extension if not exists vector;

-- A policy document is a short list of numbered rules. A passage is one rule.
create table if not exists policy_documents (
  org_id       text not null,
  document_id  text not null check (document_id ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  title        text not null check (length(title) between 1 and 120),
  updated_by   text,
  updated_at   timestamptz not null default now(),
  primary key (org_id, document_id)
);

create table if not exists policy_passages (
  org_id       text not null,
  document_id  text not null,
  -- The rule's own number as written in the document, so a person can find it: "discounts, rule 2".
  line         integer not null check (line > 0),
  content      text not null check (length(content) between 1 and 2000),
  embedding    vector(1024) not null,
  primary key (org_id, document_id, line),
  foreign key (org_id, document_id) references policy_documents (org_id, document_id) on delete cascade
);

-- Products found by meaning: one plain sentence each, then an embedding made by `npm run embed`.
alter table products add column if not exists description text;
alter table products add column if not exists description_embedding vector(1024);

-- The sample catalogue's descriptions. Written here, so every company that is seeded from the
-- demo company gets them. (Run as the owner role; the connector role would see no rows to update.)
update products set description = d.description
from (values
  (1,  'A pack of ten blue ballpoint pens for writing at a desk or signing paperwork.'),
  (2,  'A five kilogram bag of long-grain basmati rice for cooking in kitchens and canteens.'),
  (3,  'A one litre bottle of vegetable cooking oil for frying and baking.'),
  (4,  'A 750 millilitre bottle of liquid soap for washing dishes by hand.'),
  (5,  'A two kilogram bag of powder detergent for washing clothes in a machine.'),
  (6,  'A twelve-pack of still bottled drinking water to keep staff and visitors hydrated.'),
  (7,  'An A4 ruled notebook for taking notes in meetings and classes.'),
  (8,  'A one litre carton of orange juice, a fruit drink served chilled at breakfast.'),
  (9,  'A desk stapler that fastens sheets of paper together with metal staples.'),
  (10, 'A 500 gram box of black tea leaves for brewing hot tea.')
) as d(product_id, description)
where products.product_id = d.product_id and products.description is null;

-- Approximate nearest-neighbour indexes by cosine distance (<=>). At a few dozen rows Postgres
-- rightly ignores them; they start to matter at tens of thousands of passages. See NOTES.md.
create index if not exists policy_passages_embedding_hnsw on policy_passages using hnsw (embedding vector_cosine_ops);
create index if not exists products_description_embedding_hnsw on products using hnsw (description_embedding vector_cosine_ops);

grant select, insert, update, delete on policy_documents, policy_passages to stockroom_connector;
revoke truncate on policy_documents, policy_passages from public;
revoke truncate on policy_documents, policy_passages from stockroom_connector;
-- products already grants update to the connector role (step 6); the new columns are covered by that.

-- Same guard as every business table: forced row-level security keyed on the transaction's company.
do $$
declare t text;
begin
  foreach t in array array['policy_documents', 'policy_passages']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I for all
         using (org_id = current_setting(''app.tenant_id'', true))
         with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;
