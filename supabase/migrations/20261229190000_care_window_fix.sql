-- Yearly-window routines: the next due date is the next window start *after* the day it was done.
-- (The first version always jumped a full year, which skipped a year for windows that cross
-- New Year, e.g. Dec 1 - Jan 15 done in January.)
create or replace function public.advance_care_task() returns trigger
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
    nxt := make_date(extract(year from new.done_on)::int,
                     split_part(t.window_start, '-', 1)::int, split_part(t.window_start, '-', 2)::int);
    if nxt <= new.done_on then
      nxt := (nxt + interval '1 year')::date;
    end if;
  else
    nxt := null;  -- one-off task
  end if;
  update public.care_tasks
     set next_due = nxt,
         active = (nxt is not null)   -- a one-off task closes once it's done
   where id = t.id;
  return new;
end $$;
