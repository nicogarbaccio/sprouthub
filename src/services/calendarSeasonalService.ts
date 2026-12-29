/**
 * Seasonal schedule suggestions, by the calendar.
 *
 * Decides which plants should move to a season's interval and explains why. The numbers come
 * from `@/utils/watering/seasonalInterval`; the weather-based review uses this too, so both give
 * the same suggestion for a plant.
 */

import type { Hemisphere, Season } from '@/utils/season';
import {
  intervalForSeason,
  isRestSeason,
  readSchedule,
  seasonRatio,
  type SpeciesSchedule,
  type StoredSchedule,
} from '@/utils/watering/seasonalInterval';
import { calculateWateringSchedule } from '@/utils/watering/schedule';

export interface SeasonalAdjustmentSuggestion {
  currentDays: number;
  suggestedDays: number;
  /** Kept as is when the suggestion is accepted, so later seasons don't build on this one */
  growingSeasonDays: number;
  reasoning: string;
}

export interface SeasonalSuggestionInput {
  plant: StoredSchedule & { watering_paused_until?: string | null };
  /** Catalog plant; undefined for a custom one */
  species: (SpeciesSchedule & { name: string }) | undefined;
  season: Season;
  hemisphere: Hemisphere;
  /** The plant's most recently applied `plant_seasonal_schedules` row */
  lastSeasonal?: { season: string; watering_days: number } | null;
  now?: Date;
}

/**
 * The change a plant needs for a season, or null when it needs none: it's already on that
 * season's schedule, the interval is the same, or it rests and its reminders are paused instead.
 */
export function getSeasonalSuggestion({
  plant,
  species,
  season,
  hemisphere,
  lastSeasonal,
  now = new Date(),
}: SeasonalSuggestionInput): SeasonalAdjustmentSuggestion | null {
  if (isRestSeason(species, season) || calculateWateringSchedule(plant, { now }).isResting) return null;

  const schedule = readSchedule(plant, species, hemisphere, lastSeasonal, now);
  if (schedule.season === season) return null;

  const suggestedDays = intervalForSeason(species, schedule.growingSeasonDays, season);
  if (suggestedDays === schedule.days) return null;

  return {
    currentDays: schedule.days,
    suggestedDays,
    growingSeasonDays: schedule.growingSeasonDays,
    reasoning: explain(species, schedule.growingSeasonDays, season),
  };
}

function explain(
  species: SeasonalSuggestionInput['species'],
  growingSeasonDays: number,
  season: Season
): string {
  if (seasonRatio(species, season) === 1) {
    return 'Growth picks up with longer days, so the soil dries out sooner. Check that it has started to dry before the first few waterings.';
  }
  const growing = Math.round(growingSeasonDays);
  const basis = `every ${growing} days in spring and summer`;
  const slowing =
    season === 'fall'
      ? 'Growth slows as the days shorten, so the soil stays moist longer.'
      : 'With less light the plant barely grows and drinks little, so wet soil can rot its roots.';
  return species?.care?.watering
    ? `${slowing} Based on what ${species.name} needs, from ${basis}.`
    : `${slowing} A typical change for houseplants, from ${basis}.`;
}
