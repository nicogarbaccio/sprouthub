-- Record why a watering was postponed.
--
-- Pattern analysis treated every postponement as "I checked the soil and it was still moist",
-- so pushing a plant back because you were away or forgot made its schedule longer too. The
-- app now asks why, and only 'not_needed' counts as evidence that the schedule is too frequent.
-- Postponements for any other reason also keep the watering that follows them out of the
-- interval analysis, since that gap reflects the user's week rather than the plant.
--
-- Existing postponements stay null ("from before we asked"). The analyzer reads null as
-- 'not_needed', which is what every postponement meant until now, except the rain delay's
-- ones, which are backfilled below because their notes say so.

ALTER TABLE public.watering_records
  ADD COLUMN IF NOT EXISTS postpone_reason text;

ALTER TABLE public.watering_records
  DROP CONSTRAINT IF EXISTS watering_records_postpone_reason_check;

ALTER TABLE public.watering_records
  ADD CONSTRAINT watering_records_postpone_reason_check
  CHECK (
    postpone_reason IS NULL
    OR (
      record_type = 'postponement'
      AND postpone_reason IN ('not_needed', 'away', 'forgot', 'plant_issue', 'rain')
    )
  );

UPDATE public.watering_records
SET postpone_reason = 'rain'
WHERE record_type = 'postponement'
  AND postpone_reason IS NULL
  AND notes LIKE '%Rain expected%';

COMMENT ON COLUMN public.watering_records.postpone_reason IS
  'Why a postponement was made: not_needed (soil still moist), away, forgot, plant_issue, or rain. Null on waterings and on postponements made before the app asked. Only not_needed (or null) counts as evidence for a longer schedule.';

-- Pattern analysis reads records through this function, so it has to return the reason, and
-- when each record was made: a postponement's watered_at is the day it lands on, which can now
-- be a week out, so it no longer says which watering cycle the postponement was made in.
-- The return type changes, which CREATE OR REPLACE can't do.
DROP FUNCTION IF EXISTS public.recent_watering_records(uuid[], integer);

create function public.recent_watering_records(
  p_plant_ids uuid[],
  p_per_plant integer default 15
)
returns table (
  plant_id uuid,
  id uuid,
  watered_at timestamptz,
  notes text,
  record_type text,
  postpone_reason text,
  created_at timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  select r.plant_id, r.id, r.watered_at, r.notes, r.record_type, r.postpone_reason, r.created_at
  from unnest(p_plant_ids) as p(pid)
  cross join lateral (
    select wr.plant_id, wr.id, wr.watered_at, wr.notes, wr.record_type, wr.postpone_reason, wr.created_at
    from public.watering_records wr
    where wr.plant_id = p.pid
    order by wr.watered_at desc
    limit p_per_plant
  ) r;
$$;

revoke all on function public.recent_watering_records(uuid[], integer) from public, anon;
grant execute on function public.recent_watering_records(uuid[], integer) to authenticated;
