/**
 * Seasonal intervals are calculated from one growing-season anchor per plant, using the species'
 * own winter interval. These pin down that nothing drifts, that the catalog's numbers are what
 * people get, and how schedules from before the anchor existed are read.
 */
import { describe, it, expect } from 'vitest';
import { plants } from '@/data/plantData';
import { getPlantSummary } from '@/data/plantSummaries';
import type { Season } from '@/utils/season';
import { clampWateringInterval } from '../watering/bounds';
import {
  chosenSchedule,
  getSeasonReviewTarget,
  intervalForSeason,
  isRestSeason,
  newPlantSchedule,
  readSchedule,
  seasonForEdit,
  seasonalSchedule,
} from '../watering/seasonalInterval';

const SEASONS: Season[] = ['spring', 'summer', 'fall', 'winter'];
const species = (name: string) => {
  const plant = getPlantSummary(name);
  if (!plant) throw new Error(`${name} is not in the catalog`);
  return plant;
};
const year = (name: string) => {
  const plant = species(name);
  return SEASONS.map((s) => intervalForSeason(plant, plant.suggestedWateringDays, s));
};

describe('intervalForSeason', () => {
  it('follows the species through the year', () => {
    expect(year('Snake Plant')).toEqual([21, 21, 30, 42]);
    expect(year('ZZ Plant')).toEqual([14, 14, 20, 30]);
    expect(year('Monstera Deliciosa')).toEqual([7, 7, 10, 14]);
    expect(year('Orchid')).toEqual([7, 7, 7, 7]);
  });

  it('gives every catalog plant its researched winter interval', () => {
    for (const plant of plants) {
      const watering = plant.care?.watering;
      if (!watering || isRestSeason(plant, 'winter')) continue;
      expect(intervalForSeason(plant, plant.suggestedWateringDays, 'winter'), plant.name).toBe(
        clampWateringInterval(watering.dormantSeasonDays)
      );
    }
  });

  it('uses a typical change for custom plants and species that rest in winter', () => {
    expect(SEASONS.map((s) => intervalForSeason(undefined, 7, s))).toEqual([7, 7, 9, 12]);
    // Caladium's 90-day dormant figure describes a stored tuber, not a plant slowing in fall
    expect(intervalForSeason(species('Caladium'), 3, 'fall')).toBe(4);
  });
});

describe('accepting every season', () => {
  it('never drifts, for any catalog plant', () => {
    for (const plant of plants) {
      let columns = newPlantSchedule(plant, plant.suggestedWateringDays, 'summer');
      const seen: number[][] = [];
      for (let y = 0; y < 10; y++) {
        seen.push(
          SEASONS.map((season) => {
            const { growingSeasonDays } = readSchedule(columns, plant, 'northern');
            columns = seasonalSchedule(plant, growingSeasonDays, season);
            return columns.suggested_watering_days;
          })
        );
      }
      for (const later of seen) expect(later, plant.name).toEqual(seen[0]);
    }
  });
});

describe('chosenSchedule', () => {
  it('gives the chosen number back in the same season', () => {
    for (const name of ['Snake Plant', 'Monstera Deliciosa', 'Boston Fern', 'Orchid']) {
      for (const season of SEASONS) {
        for (const days of [2, 5, 17, 41, 90]) {
          const { growing_season_days } = chosenSchedule(species(name), days, season);
          expect(intervalForSeason(species(name), growing_season_days, season)).toBe(days);
        }
      }
    }
  });

  it('carries what was learned into other seasons', () => {
    const monstera = species('Monstera Deliciosa');
    const { growing_season_days } = chosenSchedule(monstera, 17, 'winter', { days: 14, growingSeasonDays: 7 });
    expect(growing_season_days).toBe(8.5);
    expect(intervalForSeason(monstera, growing_season_days, 'summer')).toBe(9);
  });

  it('does not shorten summer when an interval still on summer is lengthened in winter', () => {
    const monstera = species('Monstera Deliciosa');
    const summerInWinter = { days: 7, growingSeasonDays: 7 };
    expect(chosenSchedule(monstera, 11, 'winter', summerInWinter).growing_season_days).toBe(7);
    // Shortening is still taken at face value
    expect(chosenSchedule(monstera, 6, 'winter', summerInWinter).growing_season_days).toBe(3);
  });
});

describe('newPlantSchedule', () => {
  it('anchors an untouched catalog suggestion to the catalog, without rounding error', () => {
    expect(newPlantSchedule(species('Monstera Deliciosa'), 10, 'fall')).toEqual({
      suggested_watering_days: 10,
      growing_season_days: 7,
      schedule_season: 'fall',
    });
  });

  it('reads the untouched default as a growing-season number', () => {
    expect(newPlantSchedule(undefined, 7, 'winter')).toMatchObject({ growing_season_days: 7, schedule_season: 'summer' });
    expect(newPlantSchedule(undefined, 20, 'winter')).toMatchObject({ schedule_season: 'winter' });
  });
});

describe('readSchedule for plants without a stored anchor', () => {
  const snake = species('Snake Plant');
  const now = new Date(2026, 11, 28);

  it('takes a plant on the catalog number as never adjusted', () => {
    expect(readSchedule({ suggested_watering_days: 21 }, snake, 'northern', null, now)).toEqual({
      days: 21,
      season: 'summer',
      growingSeasonDays: 21,
    });
  });

  it('goes back to the species after an old seasonal suggestion, undoing drift', () => {
    const drifted = readSchedule({ suggested_watering_days: 12 }, snake, 'northern', { season: 'summer', watering_days: 12 }, now);
    expect(drifted).toEqual({ days: 12, season: 'summer', growingSeasonDays: 21 });
  });

  it('keeps an interval the user chose, in the season it was chosen', () => {
    const chosen = readSchedule(
      { suggested_watering_days: 28, schedule_changed_at: '2026-12-25T12:00:00Z' },
      snake,
      'northern',
      { season: 'fall', watering_days: 24 },
      now
    );
    expect(chosen).toEqual({ days: 28, season: 'winter', growingSeasonDays: 14 });
  });

  it('falls back to when the plant was added, by hemisphere', () => {
    const plant = { suggested_watering_days: 10, created_at: '2026-01-15T12:00:00Z' };
    expect(readSchedule(plant, undefined, 'northern', null, now).season).toBe('winter');
    expect(readSchedule(plant, undefined, 'southern', null, now).season).toBe('summer');
  });

  it('prefers the stored anchor', () => {
    const stored = { suggested_watering_days: 21, growing_season_days: 10.5, schedule_season: 'winter' };
    expect(readSchedule(stored, snake, 'northern', null, now)).toEqual({ days: 21, season: 'winter', growingSeasonDays: 10.5 });
  });
});

describe('getSeasonReviewTarget', () => {
  it('stays on the current season until a week before the next', () => {
    expect(getSeasonReviewTarget(new Date(2026, 11, 13, 18), 'northern')).toMatchObject({ season: 'fall' });
    expect(getSeasonReviewTarget(new Date(2026, 11, 14, 18), 'northern')).toMatchObject({ season: 'winter', daysUntilStart: 7 });
    expect(getSeasonReviewTarget(new Date(2026, 11, 21, 18), 'northern')).toMatchObject({ season: 'winter', daysUntilStart: 0 });
  });

  it('counts January as the winter that began in December', () => {
    const target = getSeasonReviewTarget(new Date(2027, 0, 10), 'northern');
    expect(target.season).toBe('winter');
    expect(target.startDate.getFullYear()).toBe(2026);
    expect(target.daysUntilStart).toBe(-20);
  });

  it('is flipped in the southern hemisphere', () => {
    expect(getSeasonReviewTarget(new Date(2027, 0, 10), 'southern').season).toBe('summer');
  });

  it('dates an edit to the coming season only once the plant has moved to it', () => {
    const early = new Date(2026, 11, 16);
    expect(seasonForEdit('winter', early, 'northern')).toBe('winter');
    expect(seasonForEdit('fall', early, 'northern')).toBe('fall');
    expect(seasonForEdit('summer', new Date(2027, 0, 10), 'northern')).toBe('winter');
  });
});
