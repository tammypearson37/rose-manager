-- Rose Manager: personal garden data (inventory, beds, photos, care).
--
-- Every row belongs to one account (owner_id). Row level security lets a signed-in person
-- read and change only their own rows. The public "Find roses" catalog is not stored here;
-- plants link to it by its stable id (for example 'code:korfloci111' or 'name:julie-andrews').

-- ------------------------------------------------------------------ types

create type public.plant_status as enum ('wishlist', 'ordered', 'growing', 'moved', 'removed', 'died');
create type public.root_type    as enum ('OR', 'DH', 'MF', 'G', '?');
create type public.care_kind    as enum ('feed', 'prune', 'spray', 'water', 'deadhead', 'winterize', 'other');
create type public.care_unit    as enum ('day', 'week', 'month', 'year');

-- ------------------------------------------------------------------ helpers

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ------------------------------------------------------------------ gardens

create table public.gardens (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name        text not null check (length(trim(name)) > 0),
  location    text,
  usda_zone   text,
  notes       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, owner_id)
);

-- ------------------------------------------------------------------ beds

create table public.beds (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  garden_id   uuid,
  name        text not null check (length(trim(name)) > 0),
  sun         text check (sun in ('full', 'part', 'shade')),
  notes       text,
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (id, owner_id),
  -- a bed can only belong to one of your own gardens
  foreign key (garden_id, owner_id) references public.gardens (id, owner_id) on delete set null (garden_id)
);

-- ------------------------------------------------------------------ plants (my roses)

create table public.plants (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  catalog_rose_id  text,                 -- Find roses id, if the rose is in the catalog
  name             text not null check (length(trim(name)) > 0),
  breeder          text,
  breeder_code     text,
  root             public.root_type not null default '?',
  status           public.plant_status not null default 'growing',
  bed_id           uuid,
  position         text,                 -- free text: 'row 2, spot 3', 'by the gate'
  vendor           text,                 -- where you bought it
  purchased_on     date,
  price_paid       numeric(8, 2) check (price_paid is null or price_paid >= 0),
  size_purchased   text,                 -- 'Band', '1-gal', 'Bare root'...
  planted_on       date,
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (bed_id, owner_id) references public.beds (id, owner_id) on delete set null (bed_id)
);

create index plants_owner_status_idx on public.plants (owner_id, status);
create index plants_bed_idx on public.plants (bed_id);
create index plants_catalog_idx on public.plants (owner_id, catalog_rose_id);

-- ------------------------------------------------------------------ photos

create table public.photos (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  plant_id      uuid not null,
  storage_path  text not null unique,   -- '<owner_id>/<plant_id>/<file>' in the 'photos' bucket
  taken_on      date,
  caption       text,
  created_at    timestamptz not null default now(),
  foreign key (plant_id, owner_id) references public.plants (id, owner_id) on delete cascade,
  check (split_part(storage_path, '/', 1) = owner_id::text)
);

create index photos_plant_idx on public.photos (plant_id);

-- ------------------------------------------------------------------ care routines

create table public.care_tasks (
  id            uuid primary key default gen_random_uuid(),
  owner_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind          public.care_kind not null,
  title         text not null check (length(trim(title)) > 0),
  scope         text not null default 'all' check (scope in ('all', 'bed', 'plant')),
  bed_id        uuid,
  plant_id      uuid,
  every_n       integer check (every_n is null or every_n > 0),
  every_unit    public.care_unit,
  window_start  text check (window_start is null or window_start ~ '^\d\d-\d\d$'),  -- 'MM-DD', yearly window
  window_end    text check (window_end   is null or window_end   ~ '^\d\d-\d\d$'),
  next_due      date,
  active        boolean not null default true,
  notes         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, owner_id),
  foreign key (bed_id, owner_id)   references public.beds (id, owner_id)   on delete cascade,
  foreign key (plant_id, owner_id) references public.plants (id, owner_id) on delete cascade,
  check ((scope = 'all'   and bed_id is null and plant_id is null)
      or (scope = 'bed'   and bed_id is not null and plant_id is null)
      or (scope = 'plant' and plant_id is not null and bed_id is null)),
  check ((every_n is null) = (every_unit is null))
);

create index care_tasks_due_idx on public.care_tasks (owner_id, active, next_due);

create table public.care_log (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  task_id     uuid,
  kind        public.care_kind not null,
  plant_id    uuid,
  bed_id      uuid,
  done_on     date not null default current_date,
  notes       text,
  created_at  timestamptz not null default now(),
  foreign key (task_id, owner_id)  references public.care_tasks (id, owner_id) on delete set null (task_id),
  foreign key (plant_id, owner_id) references public.plants (id, owner_id)     on delete cascade,
  foreign key (bed_id, owner_id)   references public.beds (id, owner_id)       on delete cascade
);

create index care_log_owner_idx on public.care_log (owner_id, done_on desc);
create index care_log_plant_idx on public.care_log (plant_id);

-- Logging a routine task moves its next due date forward.
create function public.advance_care_task() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  t public.care_tasks;
  nxt date;
begin
  if new.task_id is null then
    return new;
  end if;
  select * into t from public.care_tasks where id = new.task_id;
  if not found then
    return new;
  end if;
  if t.every_n is not null then
    nxt := new.done_on + (t.every_n || ' ' || t.every_unit)::interval;
  elsif t.window_start is not null then
    -- yearly window: next year's window start
    nxt := make_date(extract(year from new.done_on)::int + 1,
                     split_part(t.window_start, '-', 1)::int, split_part(t.window_start, '-', 2)::int);
  else
    nxt := null;  -- one-off task
  end if;
  update public.care_tasks
     set next_due = nxt,
         active = (nxt is not null)   -- a one-off task closes once it's done
   where id = t.id;
  return new;
end $$;

create trigger care_log_advance after insert on public.care_log
  for each row execute function public.advance_care_task();

-- ------------------------------------------------------------------ updated_at

create trigger gardens_touch    before update on public.gardens    for each row execute function public.touch_updated_at();
create trigger beds_touch       before update on public.beds       for each row execute function public.touch_updated_at();
create trigger plants_touch     before update on public.plants     for each row execute function public.touch_updated_at();
create trigger care_tasks_touch before update on public.care_tasks for each row execute function public.touch_updated_at();

-- ------------------------------------------------------------------ privacy: owner-only access

do $$
declare t text;
begin
  foreach t in array array['gardens', 'beds', 'plants', 'photos', 'care_tasks', 'care_log'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format($p$create policy "owner only" on public.%I for all to authenticated
                     using (owner_id = (select auth.uid()))
                     with check (owner_id = (select auth.uid()))$p$, t);
  end loop;
end $$;

-- ------------------------------------------------------------------ photo storage (private)

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 10485760,  -- 10 MB per file
        array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'])
on conflict (id) do nothing;

-- files live under '<your user id>/...'; only you can read or change your folder
create policy "photos: owner read" on storage.objects for select to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: owner upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: owner update" on storage.objects for update to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "photos: owner delete" on storage.objects for delete to authenticated
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = (select auth.uid())::text);
