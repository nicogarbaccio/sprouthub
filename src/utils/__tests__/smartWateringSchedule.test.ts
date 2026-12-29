import { describe, it, expect } from 'vitest';
import { calculateSmartWateringSchedule, type WateringFactors } from '../watering/smartSchedule';
import { getPlantSummary } from '@/data/plantSummaries';
import { intervalForSeason } from '../watering/seasonalInterval';
import { MIN_WATERING_DAYS } from '../watering/bounds';

/**
 * The wizard starts from the growing-season interval and applies the same seasonal ratio as the
 * seasonal review, plus flat day offsets for the plant's fixed setting (size, light, soil...).
 * The offsets are asserted relative to a computed baseline.
 */

const BASE_DAYS = 7;

const baseFactors: WateringFactors = {
  plantSize: 'medium',
  lightLevel: 'medium',
  temperature: 'normal',
  humidity: 'normal',
  season: 'spring',
  careStyle: 'balanced',
  soilType: 'regular',
};

/** Result for the all-neutral environmental case in a given season. */
function baseline(season: WateringFactors['season'] = 'spring') {
  return calculateSmartWateringSchedule(BASE_DAYS, { ...baseFactors, season });
}

describe('smartWateringSchedule', () => {
  describe('seasonal component', () => {
    it('recommends what the seasonal review would for a typical setting', () => {
      const snakePlant = getPlantSummary('Snake Plant')!;
      for (const season of ['spring', 'summer', 'fall', 'winter'] as const) {
        expect(baseline(season).recommendedDays).toBe(intervalForSeason(undefined, BASE_DAYS, season));
        expect(
          calculateSmartWateringSchedule(21, { ...baseFactors, season }, snakePlant).recommendedDays
        ).toBe(intervalForSeason(snakePlant, 21, season));
      }
    });

    it('leaves the growing season alone and explains a longer winter interval', () => {
      expect(baseline('spring')).toMatchObject({ recommendedDays: BASE_DAYS, adjustmentReasons: [] });
      expect(baseline('winter').recommendedDays).toBeGreaterThan(BASE_DAYS);
      expect(baseline('winter').adjustmentReasons.some(r => r.includes('winter'))).toBe(true);
    });

    it('does not lose confidence over an expected seasonal change', () => {
      const snakePlant = getPlantSummary('Snake Plant')!;
      const winter = calculateSmartWateringSchedule(21, { ...baseFactors, season: 'winter' }, snakePlant);
      expect(winter.totalAdjustment).toBe(21);
      expect(winter.confidence).toBe('high');
    });
  });

  describe('environmental factors', () => {
    it('reports the base days it was given', () => {
      expect(baseline().baseDays).toBe(BASE_DAYS);
    });

    it('shortens the interval for small plants', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        plantSize: 'small',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays - 1);
      expect(result.adjustmentReasons).toContain(
        'Small plants have less soil volume and dry out faster'
      );
    });

    it('lengthens the interval for large plants', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        plantSize: 'large',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays + 2);
      expect(result.adjustmentReasons).toContain(
        'Large plants have more soil volume and retain moisture longer'
      );
    });

    it('shortens the interval for high light', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        lightLevel: 'high',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays - 1);
      expect(result.adjustmentReasons).toContain(
        'High light increases photosynthesis and water evaporation'
      );
    });

    it('lengthens the interval for low light', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        lightLevel: 'low',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays + 1);
      expect(result.adjustmentReasons).toContain(
        'Low light reduces plant metabolism and water consumption'
      );
    });

    it('shortens the interval for warm temperature', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        temperature: 'warm',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays - 1);
      expect(result.adjustmentReasons).toContain('Warm temperatures increase evaporation rate');
    });

    it('lengthens the interval for cool temperature', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        temperature: 'cool',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays + 1);
      expect(result.adjustmentReasons).toContain('Cool temperatures slow down water evaporation');
    });

    it('shortens the interval substantially for dry air', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        humidity: 'dry',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays - 2);
      expect(result.adjustmentReasons).toContain(
        'Dry air increases water loss through transpiration'
      );
    });

    it('lengthens the interval for humid conditions', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        humidity: 'humid',
      });

      expect(result.recommendedDays).toBe(baseline().recommendedDays + 1);
      expect(result.adjustmentReasons).toContain('High humidity reduces water loss');
    });

    it('shortens the interval for draining soil', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        soilType: 'draining',
      });

      expect(result.recommendedDays).toBeLessThan(baseline().recommendedDays);
    });

    it('lengthens the interval for retaining soil', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        soilType: 'retaining',
      });

      expect(result.recommendedDays).toBeGreaterThan(baseline().recommendedDays);
    });

    it('shortens the interval for a frequent care style', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        careStyle: 'frequent',
      });

      expect(result.recommendedDays).toBeLessThan(baseline().recommendedDays);
    });

    it('lengthens the interval for a minimal care style', () => {
      const result = calculateSmartWateringSchedule(BASE_DAYS, {
        ...baseFactors,
        careStyle: 'minimal',
      });

      expect(result.recommendedDays).toBeGreaterThan(baseline().recommendedDays);
    });
  });

  describe('composition and bounds', () => {
    it('combines every contributing factor', () => {
      const factors: WateringFactors = {
        plantSize: 'small', // -1
        lightLevel: 'high', // -1
        temperature: 'warm', // -1
        humidity: 'dry', // -2
        season: 'summer', // no change in the growing season
        careStyle: 'balanced',
        soilType: 'regular',
      };

      const result = calculateSmartWateringSchedule(BASE_DAYS, factors);

      expect(result.totalAdjustment).toBe(-5);
      expect(result.adjustmentReasons).toHaveLength(4);
    });

    it('enforces the shared minimum interval', () => {
      const factors: WateringFactors = {
        plantSize: 'small',
        lightLevel: 'high',
        temperature: 'warm',
        humidity: 'dry',
        season: 'summer',
        careStyle: 'frequent',
        soilType: 'draining',
      };

      const result = calculateSmartWateringSchedule(3, factors);

      expect(result.recommendedDays).toBe(MIN_WATERING_DAYS);
    });

    it('allows a long interval to exceed the retired 45-day ceiling', () => {
      // The wizard used to clamp at 45, contradicting both pattern analysis and the catalog.
      const result = calculateSmartWateringSchedule(60, {
        ...baseFactors,
        season: 'winter',
        soilType: 'retaining',
      });

      expect(result.recommendedDays).toBeGreaterThan(45);
    });

    it('provides a confidence level', () => {
      const result = baseline();

      expect(['low', 'medium', 'high']).toContain(result.confidence);
    });
  });
});
