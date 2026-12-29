import { describe, it, expect } from 'vitest';
import { getPlantSummary } from '@/data/plantSummaries';
import { getSeasonalSuggestion, type SeasonalSuggestionInput } from '../calendarSeasonalService';

const now = new Date(2026, 11, 28);
const suggest = (type: string, input: Partial<SeasonalSuggestionInput> = {}) =>
  getSeasonalSuggestion({
    plant: { suggested_watering_days: getPlantSummary(type)?.suggestedWateringDays ?? 7 },
    species: getPlantSummary(type),
    season: 'winter',
    hemisphere: 'northern',
    now,
    ...input,
  });

describe('getSeasonalSuggestion', () => {
  it("suggests the species' winter interval and keeps its anchor", () => {
    const suggestion = suggest('Snake Plant');
    expect(suggestion).toMatchObject({ currentDays: 21, suggestedDays: 42, growingSeasonDays: 21 });
    expect(suggestion?.reasoning).toContain('Snake Plant');
  });

  it('uses a typical change for a custom plant', () => {
    expect(suggest('My mystery vine')).toMatchObject({ currentDays: 7, suggestedDays: 12 });
  });

  it('has nothing to suggest once the plant is on the season', () => {
    const plant = { suggested_watering_days: 35, growing_season_days: 17.5, schedule_season: 'winter' };
    expect(suggest('Snake Plant', { plant })).toBeNull();
  });

  it('has nothing to suggest when the species drinks the same all year', () => {
    expect(suggest('Orchid')).toBeNull();
  });

  it('leaves resting and paused plants to the rest-period pause', () => {
    expect(suggest('Lithops')).toBeNull();
    const paused = { suggested_watering_days: 21, watering_paused_until: '2027-03-20' };
    expect(suggest('Snake Plant', { plant: paused })).toBeNull();
  });

  it('returns to the growing-season interval in spring', () => {
    const plant = { suggested_watering_days: 42, growing_season_days: 21, schedule_season: 'winter' };
    expect(suggest('Snake Plant', { plant, season: 'spring' })).toMatchObject({ suggestedDays: 21 });
  });
});
