/**
 * How current weather changes a watering interval.
 *
 * Used by the smart schedule wizard. The season's part of an interval lives in
 * ./seasonalInterval, which weather deliberately doesn't touch: one day's reading shouldn't set
 * a schedule that lasts three months.
 *
 * Rates are fractions of the interval so they scale with the plant. Every factor's day delta is
 * computed from the same base and summed, so each can be explained on its own, and the 2–90
 * clamp is applied once, at the end.
 */

import type { WeatherData } from '@/services/weatherTypes';
import { clampWateringInterval } from './bounds';
import { formatTemperature } from '@/utils/weather/temperature';

// ---------------------------------------------------------------------------
// Weather model
// ---------------------------------------------------------------------------

/** Weather factor rates, as fractions of the interval. Negative means water sooner. */
const WEATHER_RATES = {
    heat: -0.15,        // above HEAT_THRESHOLD_C
    cold: 0.25,         // below COLD_THRESHOLD_C
    veryDry: -0.15,     // below DRY_HUMIDITY_PCT
    veryHumid: 0.15,    // above HUMID_HUMIDITY_PCT
    shortDaylight: 0.15, // below SHORT_DAYLIGHT_HOURS
    longDaylight: -0.15, // above LONG_DAYLIGHT_HOURS
} as const;

const HEAT_THRESHOLD_C = 30;
const COLD_THRESHOLD_C = 5;
const DRY_HUMIDITY_PCT = 20;
const HUMID_HUMIDITY_PCT = 90;
const SHORT_DAYLIGHT_HOURS = 9;
const LONG_DAYLIGHT_HOURS = 15;

/**
 * Cap on the combined weather rate.
 *
 * Weather factors are summed, so without a cap a hot, bone-dry, long-daylight day would stack
 * to −45%. The cap lets two factors contribute meaningfully while preventing three from
 * running away.
 */
const MAX_COMBINED_WEATHER_RATE = 0.35;

/**
 * Weight applied to weather-derived adjustments for indoor plants.
 *
 * Outdoor readings are only a proxy for indoor conditions — heating and air conditioning
 * damp the relationship but do not remove it, since indoor temperature and humidity do track
 * outdoor weather seasonally. Halving the effect reflects that without discarding the signal.
 */
const INDOOR_WEATHER_WEIGHT = 0.5;

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export type AdjustmentFactorKind = 'temperature' | 'humidity' | 'daylight';

export interface AdjustmentFactor {
    kind: AdjustmentFactorKind;
    /** Rate as a fraction of the base interval, after all multipliers. */
    rate: number;
    /** Day delta this factor contributes, computed from the base interval. */
    days: number;
    /** User-facing explanation. */
    reason: string;
}

export interface ScheduleAdjustment {
    /** Interval the adjustment was computed from. */
    baseDays: number;
    /** Final suggested interval, clamped to 2–90. */
    suggestedDays: number;
    /** Net change in days, after clamping. */
    adjustmentDays: number;
    direction: 'increase' | 'decrease' | 'maintain';
    /** Each contributing factor, so the UI can explain the total. */
    factors: AdjustmentFactor[];
    /** Convenience: the reason strings from `factors`. */
    reasoning: string[];
    /** True when the clamp altered the raw computed value. */
    wasClamped: boolean;
}

export interface PlantAdjustmentContext {
    /** Current interval in days. */
    currentScheduleDays: number;
    isOutdoor: boolean;
}

// ---------------------------------------------------------------------------
// Weather adjustment
// ---------------------------------------------------------------------------

/**
 * All weather factors currently outside their normal range.
 *
 * Unlike the previous implementation, this does NOT return on the first match. At 32 °C with
 * 15% humidity the old code reported only the heat and silently dropped the dryness, and the
 * order in which conditions were checked (temperature before humidity) was arbitrary.
 */
export function getWeatherFactors(
    context: PlantAdjustmentContext,
    weather: WeatherData | null
): AdjustmentFactor[] {
    if (!weather) return [];

    const weight = context.isOutdoor ? 1 : INDOOR_WEATHER_WEIGHT;
    const raw: { kind: AdjustmentFactorKind; rate: number; reason: string }[] = [];

    const temp = weather.current_temp_celsius;
    const humidity = weather.current_humidity_percent;
    const daylight = weather.daylight_hours;

    // Temperature
    if (temp > HEAT_THRESHOLD_C) {
        raw.push({
            kind: 'temperature',
            rate: WEATHER_RATES.heat,
            // Deliberately describes the weather, not the plant's room. The previous copy said
            // "Hot indoor conditions" about an outdoor API reading.
            reason: `Hot weather (${formatTemperature(temp)}) increases plant water needs`,
        });
    } else if (temp < COLD_THRESHOLD_C) {
        raw.push({
            kind: 'temperature',
            rate: WEATHER_RATES.cold,
            reason: `Cold weather (${formatTemperature(temp)}) slows plant growth significantly`,
        });
    }

    // Humidity
    if (humidity < DRY_HUMIDITY_PCT) {
        raw.push({
            kind: 'humidity',
            rate: WEATHER_RATES.veryDry,
            reason: `Very dry air (${humidity}%) increases plant water loss`,
        });
    } else if (humidity > HUMID_HUMIDITY_PCT) {
        raw.push({
            kind: 'humidity',
            rate: WEATHER_RATES.veryHumid,
            reason: `High humidity (${humidity}%) means plants need less water`,
        });
    }

    // Daylight
    if (typeof daylight === 'number') {
        if (daylight < SHORT_DAYLIGHT_HOURS) {
            raw.push({
                kind: 'daylight',
                rate: WEATHER_RATES.shortDaylight,
                reason: `Short days (${daylight}h) mean less light and reduced water needs`,
            });
        } else if (daylight > LONG_DAYLIGHT_HOURS) {
            raw.push({
                kind: 'daylight',
                rate: WEATHER_RATES.longDaylight,
                reason: `Long days (${daylight}h) provide more light and increase water use`,
            });
        }
    }

    if (raw.length === 0) return [];

    // Bound the combined rate, scaling factors proportionally so their relative weight is
    // preserved and each remains individually attributable.
    const weighted = raw.map(f => ({ ...f, rate: f.rate * weight }));
    const total = weighted.reduce((sum, f) => sum + f.rate, 0);
    const scale =
        Math.abs(total) > MAX_COMBINED_WEATHER_RATE
            ? MAX_COMBINED_WEATHER_RATE / Math.abs(total)
            : 1;

    return weighted.map(f => {
        const rate = f.rate * scale;
        return {
            kind: f.kind,
            rate,
            days: Math.round(context.currentScheduleDays * rate),
            reason: f.reason,
        };
    });
}

// ---------------------------------------------------------------------------
// Combined adjustment
// ---------------------------------------------------------------------------

/** Computes the interval for a plant in the given weather. */
export function calculateScheduleAdjustment(
    context: PlantAdjustmentContext,
    weather: WeatherData | null
): ScheduleAdjustment {
    const baseDays = context.currentScheduleDays;
    const factors = getWeatherFactors(context, weather);

    const rawSuggested = baseDays + factors.reduce((sum, f) => sum + f.days, 0);
    const suggestedDays = clampWateringInterval(rawSuggested);
    const adjustmentDays = suggestedDays - baseDays;

    return {
        baseDays,
        suggestedDays,
        adjustmentDays,
        direction:
            adjustmentDays < 0 ? 'decrease' : adjustmentDays > 0 ? 'increase' : 'maintain',
        factors,
        reasoning: factors.map(f => f.reason),
        wasClamped: suggestedDays !== Math.round(rawSuggested),
    };
}
