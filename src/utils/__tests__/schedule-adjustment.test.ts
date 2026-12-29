/**
 * Tests for how current weather changes an interval: factors compose, scale with the plant and
 * stay bounded. The seasonal part is covered in seasonal-interval.test.ts.
 */

import { describe, it, expect } from 'vitest';
import {
    calculateScheduleAdjustment,
    getWeatherFactors,
    type PlantAdjustmentContext,
} from '../watering/scheduleAdjustment';
import {
    MIN_WATERING_DAYS,
    MAX_WATERING_DAYS,
    clampWateringInterval,
} from '../watering/bounds';
import type { WeatherData } from '@/services/weatherTypes';

function context(overrides: Partial<PlantAdjustmentContext> = {}): PlantAdjustmentContext {
    return {
        currentScheduleDays: 7,
        isOutdoor: false,
        ...overrides,
    };
}

function weather(overrides: Partial<WeatherData> = {}): WeatherData {
    return {
        current_temp_celsius: 20,
        current_humidity_percent: 50,
        season: 'summer',
        daylight_hours: 12,
        upcoming_rain_probability: 10,
        is_snowing: false,
        weather_condition: 'Clear',
        ...overrides,
    };
}

describe('getWeatherFactors', () => {
    it('returns nothing when conditions are normal', () => {
        expect(getWeatherFactors(context(), weather())).toHaveLength(0);
    });

    it('returns nothing when there is no weather data', () => {
        expect(getWeatherFactors(context(), null)).toHaveLength(0);
    });

    it('composes simultaneous out-of-range conditions', () => {
        // Regression: the old implementation early-returned, so a hot AND very dry day reported
        // only the heat and silently dropped the dryness.
        const factors = getWeatherFactors(
            context({ isOutdoor: true }),
            weather({ current_temp_celsius: 32, current_humidity_percent: 15 })
        );

        const kinds = factors.map(f => f.kind);
        expect(kinds).toContain('temperature');
        expect(kinds).toContain('humidity');
    });

    it('composes three factors at once', () => {
        const factors = getWeatherFactors(
            context({ isOutdoor: true }),
            weather({
                current_temp_celsius: 32,
                current_humidity_percent: 15,
                daylight_hours: 16,
            })
        );

        expect(factors).toHaveLength(3);
        // All three push toward more frequent watering.
        expect(factors.every(f => f.rate < 0)).toBe(true);
    });

    it('bounds the combined weather rate', () => {
        const factors = getWeatherFactors(
            context({ isOutdoor: true }),
            weather({
                current_temp_celsius: 32,
                current_humidity_percent: 15,
                daylight_hours: 16,
            })
        );

        const total = Math.abs(factors.reduce((sum, f) => sum + f.rate, 0));

        // Unbounded this would be 45%.
        expect(total).toBeLessThanOrEqual(0.35 + 1e-9);
    });

    it('applies weather at reduced weight for indoor plants', () => {
        const hot = weather({ current_temp_celsius: 32 });

        const outdoor = getWeatherFactors(context({ isOutdoor: true }), hot);
        const indoor = getWeatherFactors(context({ isOutdoor: false }), hot);

        expect(Math.abs(indoor[0].rate)).toBeLessThan(Math.abs(outdoor[0].rate));
    });

    it('does not claim knowledge of indoor conditions in its copy', () => {
        const factors = getWeatherFactors(
            context(),
            weather({ current_temp_celsius: 32, current_humidity_percent: 15 })
        );

        for (const factor of factors) {
            expect(factor.reason.toLowerCase()).not.toContain('indoor');
        }
    });

    it('lengthens the interval in cold and humid conditions', () => {
        const factors = getWeatherFactors(
            context({ isOutdoor: true }),
            weather({ current_temp_celsius: 2, current_humidity_percent: 95 })
        );

        expect(factors.every(f => f.rate > 0)).toBe(true);
    });
});

describe('clampWateringInterval', () => {
    it('holds at the lower bound', () => {
        expect(clampWateringInterval(0)).toBe(MIN_WATERING_DAYS);
        expect(clampWateringInterval(-5)).toBe(MIN_WATERING_DAYS);
        expect(clampWateringInterval(1)).toBe(MIN_WATERING_DAYS);
    });

    it('holds at the upper bound', () => {
        expect(clampWateringInterval(120)).toBe(MAX_WATERING_DAYS);
        expect(clampWateringInterval(91)).toBe(MAX_WATERING_DAYS);
    });

    it('leaves in-range values alone', () => {
        expect(clampWateringInterval(7)).toBe(7);
        expect(clampWateringInterval(MAX_WATERING_DAYS)).toBe(MAX_WATERING_DAYS);
    });
});

describe('calculateScheduleAdjustment', () => {
    it('reports the base interval, each factor, and the final interval', () => {
        const result = calculateScheduleAdjustment(
            context({ currentScheduleDays: 14, isOutdoor: true }),
            weather({ current_temp_celsius: 32, current_humidity_percent: 15 })
        );

        expect(result.baseDays).toBe(14);
        expect(result.factors).toHaveLength(2);
        expect(result.reasoning).toHaveLength(2);
        expect(result.suggestedDays).toBe(14 + result.adjustmentDays);
        expect(result.direction).toBe('decrease');
    });

    it('clamps only once, at the end', () => {
        const result = calculateScheduleAdjustment(
            context({ currentScheduleDays: MAX_WATERING_DAYS, isOutdoor: true }),
            weather({ current_temp_celsius: 2 })
        );

        expect(result.suggestedDays).toBe(MAX_WATERING_DAYS);
        expect(result.wasClamped).toBe(true);
    });

    it('reports maintain without weather', () => {
        const result = calculateScheduleAdjustment(context(), null);

        expect(result.adjustmentDays).toBe(0);
        expect(result.direction).toBe('maintain');
        expect(result.factors).toHaveLength(0);
    });

    it('never suggests an interval outside the bounds', () => {
        for (const days of [2, 3, 7, 21, 45, 90]) {
            for (const isOutdoor of [true, false]) {
                for (const temp of [2, 35]) {
                    const { suggestedDays } = calculateScheduleAdjustment(
                        context({ currentScheduleDays: days, isOutdoor }),
                        weather({ current_temp_celsius: temp })
                    );
                    expect(suggestedDays).toBeGreaterThanOrEqual(MIN_WATERING_DAYS);
                    expect(suggestedDays).toBeLessThanOrEqual(MAX_WATERING_DAYS);
                }
            }
        }
    });
});
