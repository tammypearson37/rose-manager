-- Your roses: one card per variety, with a count, linked to the purchases it came from.

alter table public.plants
  add column quantity int not null default 1 check (quantity >= 0);

alter table public.order_items
  add column plant_id uuid,
  add column skip_garden boolean not null default false,   -- "don't add this to Your roses"
  add foreign key (plant_id, owner_id) references public.plants (id, owner_id) on delete set null (plant_id);

create index order_items_plant_idx on public.order_items (plant_id);

-- One-time: link purchases to roses already in Your roses (same Find roses entry),
-- then take each linked rose's count and purchase details from those orders.
update public.order_items i
   set plant_id = p.id
  from public.plants p
 where i.plant_id is null and i.is_rose and i.catalog_rose_id is not null
   and p.owner_id = i.owner_id and p.catalog_rose_id = i.catalog_rose_id
   and p.status in ('growing', 'ordered');

with bought as (
  select i.plant_id,
         sum(i.quantity) filter (where o.status <> 'canceled')     as qty,
         string_agg(distinct o.vendor, ', ')                        as vendors,
         min(o.ordered_on)                                          as first_on,
         sum(i.amount_paid) filter (where o.status <> 'canceled')  as paid,
         min(i.size)                                                as size,
         min(i.root::text) filter (where i.root <> '?')             as root
    from public.order_items i join public.orders o on o.id = i.order_id
   where i.plant_id is not null
   group by i.plant_id
)
update public.plants p
   set quantity       = greatest(b.qty, 1),
       vendor         = coalesce(p.vendor, b.vendors),
       purchased_on   = coalesce(p.purchased_on, b.first_on),
       price_paid     = coalesce(p.price_paid, b.paid),
       size_purchased = coalesce(p.size_purchased, b.size),
       root           = case when p.root = '?' and b.root is not null then b.root::public.root_type else p.root end
  from bought b
 where b.plant_id = p.id;
