-- Calculate each season's watering interval from one per-plant anchor.
--
-- Seasonal suggestions used to adjust whatever interval the last season left behind, and the
-- adjustments don't cancel out over a year, so schedules drifted shorter. Each plant now keeps
-- growing_season_days, and every season's interval is that times the species' ratio for the
-- season. See src/utils/watering/seasonalInterval.ts.
--
-- suggested_watering_days is still the interval in force. Existing plants keep null in the new
-- columns; the app works the values out and saves them with the next schedule change.

alter table public.user_plants
  add column if not exists growing_season_days numeric
    check (growing_season_days > 0),
  add column if not exists schedule_season text
    check (schedule_season in ('spring', 'summer', 'fall', 'winter'));

comment on column public.user_plants.growing_season_days is
  'Unrounded spring/summer watering interval for this plant; other seasons are calculated from it. Null until the app has worked it out.';
comment on column public.user_plants.schedule_season is
  'Season suggested_watering_days was set for. Null whenever growing_season_days is.';

-- App versions from before these columns change suggested_watering_days alone. The old anchor no
-- longer matches then, so clear it and let the app work it out again.
create or replace function public.track_watering_schedule_change()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.suggested_watering_days is distinct from old.suggested_watering_days then
    new.schedule_changed_at := now();
    new.previous_watering_days := old.suggested_watering_days;

    if new.growing_season_days is not distinct from old.growing_season_days
       and new.schedule_season is not distinct from old.schedule_season then
      new.growing_season_days := null;
      new.schedule_season := null;
    end if;
  end if;
  return new;
end;
$$;

-- Expose the columns through the view the app reads, appended so CREATE OR REPLACE keeps the view
-- in place; otherwise identical to 20260927200000 add_watering_paused_until.
create or replace view public.plants_with_watering_info
with (security_invoker=true)
as
select
  up.id,
  up.user_id,
  up.nickname,
  up.plant_type,
  up.image,
  up.room,
  up.suggested_watering_days,
  up.is_outdoor_plant,
  up.household_id,
  up.created_at,
  up.updated_at,
  up.alternative_names,
  wr.watered_at as last_watered_at,
  wr.notes as last_watering_notes,
  fr.fertilized_at as last_fertilized_at,
  fr.notes as last_fertilization_notes,
  up.watering_paused_until,
  up.growing_season_days,
  up.schedule_season
from public.user_plants up
left join lateral (
  select wr_1.watered_at, wr_1.notes
  from public.watering_records wr_1
  where wr_1.plant_id = up.id
    and wr_1.watered_at <= now()
    and wr_1.record_type <> 'postponement'
  order by wr_1.watered_at desc
  limit 1
) wr on true
left join lateral (
  select fr_1.fertilized_at, fr_1.notes
  from public.fertilization_records fr_1
  where fr_1.plant_id = up.id
    and fr_1.fertilized_at <= now()
  order by fr_1.fertilized_at desc
  limit 1
) fr on true
where up.user_id = auth.uid()
   or up.household_id in (
     select household_members.household_id
     from household_members
     where household_members.user_id = auth.uid()
   );
