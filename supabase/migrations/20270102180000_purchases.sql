-- Rose Manager: purchases (where roses were ordered from, when, and what was paid).
--
-- An order is one checkout at one vendor; its items are the roses (and anything else) in it.
-- Purchases are kept apart from plants on purpose: what you bought is a record of the past,
-- while "Your roses" tracks what is growing now, which changes as roses die or move.

create type public.order_status as enum ('ordered', 'received', 'canceled');

create table public.orders (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  vendor        text not null check (length(trim(vendor)) > 0),
  order_number  text,                  -- the vendor's number, if there is one
  ordered_on    date,
  status        public.order_status not null default 'ordered',
  expected_ship text,                  -- free text from the vendor: 'from April 2027'
  received_on   date,
  shipping      numeric(8, 2) check (shipping is null or shipping >= 0),
  tax           numeric(8, 2) check (tax is null or tax >= 0),
  discount      text,                  -- code or sale name, e.g. 'GARDENAZ26'
  total         numeric(8, 2) check (total is null or total >= 0),  -- what you actually paid, after refunds
  notes         text,
  source        text,                  -- where the record came from, e.g. 'import 2027-01-02'
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, owner_id)
);

create index orders_owner_date_idx on public.orders (owner_id, ordered_on desc);

create table public.order_items (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  order_id         uuid not null,
  name             text not null check (length(trim(name)) > 0),
  catalog_rose_id  text,                 -- Find roses id, when the item is a rose in the catalog
  is_rose          boolean not null default true,
  quantity         integer not null default 1 check (quantity >= 0),   -- 0 for a canceled line
  unit_price       numeric(8, 2) check (unit_price is null or unit_price >= 0),  -- list price each
  amount_paid      numeric(8, 2) check (amount_paid is null or amount_paid >= 0), -- for the whole line, after discounts
  size             text,                 -- 'Bare root', 'One quart', 'M'...
  root             public.root_type not null default '?',
  notes            text,
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  foreign key (order_id, owner_id) references public.orders (id, owner_id) on delete cascade
);

create index order_items_order_idx on public.order_items (order_id);
create index order_items_catalog_idx on public.order_items (owner_id, catalog_rose_id);

create trigger orders_touch before update on public.orders
  for each row execute function public.touch_updated_at();

-- privacy: owner-only access, same as the other personal tables
do $$
declare t text;
begin
  foreach t in array array['orders', 'order_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format($p$create policy "owner only" on public.%I for all to authenticated
                     using (owner_id = (select auth.uid()))
                     with check (owner_id = (select auth.uid()))$p$, t);
  end loop;
end $$;
