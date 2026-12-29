/**
 * Writing a plant's watering schedule.
 *
 * The interval, its season and its growing-season anchor have to agree, so everything that
 * changes `suggested_watering_days` builds its columns here or in ./seasonalInterval. An update
 * that sets the interval alone makes the database clear the other two (see the
 * track_watering_schedule_change trigger), which is how older app versions are handled.
 */

import { supabase } from '@/integrations/supabase/client';
import { getPlantSummary } from '@/data/plantSummaries';
import { resolveHemisphereFromEnvironment } from '@/utils/season';
import {
  chosenSchedule,
  readSchedule,
  seasonForEdit,
  type ScheduleColumns,
  type StoredSchedule,
} from './seasonalInterval';

/**
 * Columns for an interval the user chose for a plant they already have.
 *
 * @param newPlantType - set when the species is changing too, which makes the old anchor moot
 */
export function editedSchedule(
  plant: StoredSchedule & { plant_type: string },
  days: number,
  newPlantType: string = plant.plant_type
): ScheduleColumns {
  const { hemisphere } = resolveHemisphereFromEnvironment();
  const species = getPlantSummary(newPlantType);
  return chosenSchedule(
    species,
    days,
    seasonForEdit(plant.schedule_season, new Date(), hemisphere),
    newPlantType === plant.plant_type ? readSchedule(plant, species, hemisphere) : undefined
  );
}

/** Saves an interval the user chose. Returns the interval it replaced. */
export async function saveChosenSchedule(
  plantId: string,
  days: number
): Promise<number | null> {
  const { data: plant, error } = await supabase
    .from('user_plants')
    .select('plant_type, suggested_watering_days, growing_season_days, schedule_season, schedule_changed_at, created_at')
    .eq('id', plantId)
    .single();
  if (error) throw error;

  const { error: updateError } = await supabase
    .from('user_plants')
    .update({ ...editedSchedule(plant, days), updated_at: new Date().toISOString() })
    .eq('id', plantId);
  if (updateError) throw updateError;

  return plant.suggested_watering_days;
}
