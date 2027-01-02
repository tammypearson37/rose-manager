-- A card's count is the plants you have now. Roses still on the way are linked to the card but not
-- counted yet ("+N on the way"); they're added to the count when their order arrives.
alter table public.order_items add column counted boolean not null default true;

update public.order_items i set counted = false
  from public.orders o
 where o.id = i.order_id and o.status = 'ordered' and i.plant_id is not null;

update public.plants set quantity = 0 where status = 'ordered';
