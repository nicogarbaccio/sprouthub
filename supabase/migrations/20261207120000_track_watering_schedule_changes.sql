-- Remember when a plant's watering schedule last changed, and what it was before.
--
-- Pattern analysis used to judge a new schedule with waterings and postponements logged
-- under the old one, so accepting a care tip could immediately produce another (7 -> 10 ->
-- 14 ...). The analyzer now only counts evidence gathered since the last change, and won't
-- reverse a recent change's direction without a stressed-plant observation.
--
-- A trigger rather than app code, because the schedule is written from several places
-- (care tips, edit dialog, seasonal review, schedule versioning) and every one must count.

alter table public.user_plants
  add column if not exists schedule_changed_at timestamptz,
  add column if not exists previous_watering_days integer;

comment on column public.user_plants.schedule_changed_at is
  'When suggested_watering_days last changed. Set by trigger; null if unchanged since this column was added.';
comment on column public.user_plants.previous_watering_days is
  'suggested_watering_days before its last change. Set by trigger.';

create or replace function public.track_watering_schedule_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.suggested_watering_days is distinct from old.suggested_watering_days then
    new.schedule_changed_at := now();
    new.previous_watering_days := old.suggested_watering_days;
  end if;
  return new;
end;
$$;

drop trigger if exists track_watering_schedule_change on public.user_plants;
create trigger track_watering_schedule_change
  before update of suggested_watering_days on public.user_plants
  for each row
  execute function public.track_watering_schedule_change();
