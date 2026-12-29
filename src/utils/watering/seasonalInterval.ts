/**
 * How a plant's watering interval changes with the seasons.
 *
 * Each plant has one anchor: `growing_season_days`, how often it needs water in this home during
 * spring and summer. Every season's interval is that anchor times the species' ratio for the
 * season. A season is never calculated from the previous season's interval: doing that let
 * rounding and uneven rates pile up until a 21-day plant had drifted to 12.
 *
 * The anchor is stored unrounded and only the resulting interval is rounded and clamped, so
 * setting 17 days in winter gives 17 again next winter.
 */

import { getNextSeasonChange, getSeason, getSeasonStart, type Hemisphere, type Season } from '@/utils/season';
import { clampWateringInterval } from './bounds';
import { DEFAULT_WATERING_DAYS } from './schedule';

/** The catalog fields the seasonal model needs; any catalog plant or summary fits. */
export interface SpeciesSchedule {
  suggestedWateringDays: number;
  care?: {
    watering?: {
      dormantSeasonDays: number;
      restPeriods?: { season: Season }[];
    };
  };
}

/** Winter ratio for plants without catalog data: the median across the catalog. */
export const DEFAULT_WINTER_RATIO = 1.67;

/** How early a season's schedules can be reviewed, in days before it starts. */
export const SEASON_REVIEW_LEAD_DAYS = 7;

/** A schedule in force: its interval, the season that was set for, and the anchor behind it. */
export interface SeasonalSchedule {
  days: number;
  season: Season;
  growingSeasonDays: number;
}

/** The `user_plants` columns a schedule is stored in. Always written together. */
export interface ScheduleColumns {
  suggested_watering_days: number;
  growing_season_days: number;
  schedule_season: Season;
}

/** Whether the species gets no regular watering in a season; reminders are paused instead. */
export function isRestSeason(species: SpeciesSchedule | undefined, season: Season): boolean {
  return Boolean(species?.care?.watering?.restPeriods?.some((p) => p.season === season));
}

/**
 * A season's interval as a multiple of the growing-season one.
 *
 * Fall is the geometric midpoint, since light and growth taper off rather than stop. The catalog's
 * dormant interval doesn't describe species that rest in winter, so those use the default.
 */
export function seasonRatio(species: SpeciesSchedule | undefined, season: Season): number {
  if (season === 'spring' || season === 'summer') return 1;
  const watering = species?.care?.watering;
  const winter =
    species && watering && !isRestSeason(species, 'winter')
      ? watering.dormantSeasonDays / species.suggestedWateringDays
      : DEFAULT_WINTER_RATIO;
  return season === 'winter' ? winter : Math.sqrt(winter);
}

/** The interval for a season, given the plant's growing-season interval. */
export function intervalForSeason(
  species: SpeciesSchedule | undefined,
  growingSeasonDays: number,
  season: Season
): number {
  return clampWateringInterval(growingSeasonDays * seasonRatio(species, season));
}

/**
 * Columns for an interval someone chose (typed, customized or accepted as a care tip).
 *
 * Choosing a longer interval never shortens the growing season. A Monstera still on its summer 7
 * days in winter, extended to 11 because the soil stayed moist, would otherwise work out to 5.5
 * days in summer, just because 11 is less than the full winter interval.
 *
 * @param previous - the schedule being replaced, when it was for the same species
 */
export function chosenSchedule(
  species: SpeciesSchedule | undefined,
  days: number,
  season: Season,
  previous?: Pick<SeasonalSchedule, 'days' | 'growingSeasonDays'>
): ScheduleColumns {
  const anchor = days / seasonRatio(species, season);
  return {
    suggested_watering_days: days,
    growing_season_days:
      previous && days > previous.days ? Math.max(anchor, previous.growingSeasonDays) : anchor,
    schedule_season: season,
  };
}

/** Columns for moving a plant to a season's interval, leaving its anchor alone. */
export function seasonalSchedule(
  species: SpeciesSchedule | undefined,
  growingSeasonDays: number,
  season: Season
): ScheduleColumns {
  return {
    suggested_watering_days: intervalForSeason(species, growingSeasonDays, season),
    growing_season_days: growingSeasonDays,
    schedule_season: season,
  };
}

/** Columns for a plant being added. */
export function newPlantSchedule(
  species: SpeciesSchedule | undefined,
  days: number,
  currentSeason: Season
): ScheduleColumns {
  if (species && days === intervalForSeason(species, species.suggestedWateringDays, currentSeason)) {
    return seasonalSchedule(species, species.suggestedWateringDays, currentSeason);
  }
  // The untouched default says nothing about this season, so read it as a growing-season number
  if (!species && days === DEFAULT_WATERING_DAYS) return chosenSchedule(undefined, days, 'summer');
  return chosenSchedule(species, days, currentSeason);
}

export interface SeasonReviewTarget {
  season: Season;
  startDate: Date;
  /** Whole calendar days until it starts; 0 or less once it has. */
  daysUntilStart: number;
}

/** The season schedules should be on: the next one shortly before it starts, else the current. */
export function getSeasonReviewTarget(now: Date, hemisphere: Hemisphere): SeasonReviewTarget {
  const daysUntil = (date: Date) =>
    Math.round((date.getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);

  const next = getNextSeasonChange(now, hemisphere);
  if (daysUntil(next.date) <= SEASON_REVIEW_LEAD_DAYS) {
    return { season: next.season, startDate: next.date, daysUntilStart: daysUntil(next.date) };
  }
  const startDate = getSeasonStart(now, hemisphere);
  return { season: getSeason(now, hemisphere), startDate, daysUntilStart: daysUntil(startDate) };
}

/**
 * The season a newly chosen interval applies to: normally the current one, but the coming one
 * when the plant was already moved to it early.
 */
export function seasonForEdit(
  scheduleSeason: string | null | undefined,
  now: Date,
  hemisphere: Hemisphere
): Season {
  const target = getSeasonReviewTarget(now, hemisphere);
  return scheduleSeason === target.season ? target.season : getSeason(now, hemisphere);
}

export interface StoredSchedule {
  suggested_watering_days?: number | null;
  growing_season_days?: number | null;
  schedule_season?: string | null;
  schedule_changed_at?: string | null;
  created_at?: string | null;
}

/**
 * Reads a plant's schedule, working out the anchor when it isn't stored: plants from before it
 * was, or whose schedule was last changed by an older version of the app.
 *
 * @param lastSeasonal - the plant's most recently applied `plant_seasonal_schedules` row
 */
export function readSchedule(
  plant: StoredSchedule,
  species: SpeciesSchedule | undefined,
  hemisphere: Hemisphere,
  lastSeasonal?: { season: string; watering_days: number } | null,
  now: Date = new Date()
): SeasonalSchedule {
  const days = plant.suggested_watering_days || DEFAULT_WATERING_DAYS;

  if (plant.growing_season_days && plant.schedule_season) {
    return {
      days,
      season: plant.schedule_season as Season,
      growingSeasonDays: Number(plant.growing_season_days),
    };
  }

  // Still on the catalog's growing-season number, or the default: never adjusted for a season
  if (days === (species?.suggestedWateringDays ?? DEFAULT_WATERING_DAYS)) {
    return { days, season: 'summer', growingSeasonDays: days };
  }

  // Set by an earlier seasonal suggestion, which may have drifted: go back to the species' number
  if (lastSeasonal && lastSeasonal.watering_days === days) {
    const season = lastSeasonal.season as Season;
    return {
      days,
      season,
      growingSeasonDays: species?.suggestedWateringDays ?? days / seasonRatio(species, season),
    };
  }

  // Otherwise it was chosen for this plant, in whatever season that happened
  const setAt = new Date(plant.schedule_changed_at ?? plant.created_at ?? now);
  const season = getSeason(Number.isNaN(setAt.getTime()) ? now : setAt, hemisphere);
  return { days, season, growingSeasonDays: days / seasonRatio(species, season) };
}
