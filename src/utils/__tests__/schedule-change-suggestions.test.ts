/**
 * Care tips after a schedule change.
 *
 * Accepting a tip used to produce another one: the waterings and postponements that justified
 * the first change were re-measured against the new schedule and justified a further one
 * (7 → 10 → 14 → ... up to the cap). These tests pin down that a change resets the evidence,
 * that recent changes aren't reversed on thin evidence, and that genuinely new evidence still
 * produces a suggestion.
 */
import { describe, it, expect } from 'vitest';
import { WateringPatternAnalyzer, REVERSAL_HOLD_DAYS, REVIEW_HOLD_DAYS } from '../watering/patternAnalyzer';
import { LATE_HEALTHY_PREFIX, LATE_STRESSED_PREFIX } from '../watering/notesPrefixes';
import type { WateringPatternData, WateringRecordForAnalysis } from '@/types/wateringPatternTypes';

const analyzer = new WateringPatternAnalyzer();
const DAY = 24 * 60 * 60 * 1000;

const watering = (at: string, notes: string | null = null): WateringRecordForAnalysis => ({
  id: `w-${at}`,
  watered_at: new Date(at).toISOString(),
  notes,
  record_type: 'watering',
});
const postponement = (at: string): WateringRecordForAnalysis => ({
  id: `p-${at}`,
  watered_at: new Date(at).toISOString(),
  notes: "POSTPONEMENT: Watering postponed - plant didn't need water yet",
  record_type: 'postponement',
});

/** Every schedule the user could apply from the tips for this plant */
function offered(data: Partial<WateringPatternData> & Pick<WateringPatternData, 'records' | 'suggestedDays' | 'analysisDate'>) {
  const analysis = analyzer.analyzePattern({ plantId: 'plant', ...data });
  const insights = analyzer.generateInsights(analysis);
  return {
    analysis,
    insights,
    schedules: insights.flatMap((i) => (i.suggestion ? [i.suggestion.suggestedSchedule] : [])),
  };
}

/**
 * A real history: a ficus watered weekly through the autumn, then held off four times in late
 * November before a late watering where it looked healthy.
 */
const ficusHistory = [
  watering('2026-12-05T14:32:15Z', `${LATE_HEALTHY_PREFIX} looked fine`),
  postponement('2026-12-01T14:00:00Z'),
  postponement('2026-11-26T14:00:00Z'),
  postponement('2026-11-25T14:00:00Z'),
  postponement('2026-11-24T14:00:00Z'),
  watering('2026-11-17T13:41:09Z'),
  watering('2026-11-10T14:45:43Z'),
  watering('2026-11-03T12:48:22Z'),
  watering('2026-10-27T20:30:26Z'),
  watering('2026-10-21T15:12:02Z'),
  watering('2026-10-15T20:31:04Z'),
  watering('2026-10-09T01:08:34Z'),
  watering('2026-10-06T15:51:50Z'),
  watering('2026-09-30T16:50:52Z'),
];
const acceptedAt = new Date('2026-12-07T01:45:05Z');

describe('accepting a care tip', () => {
  it('offers one longer schedule for the original history', () => {
    const { schedules, insights } = offered({
      records: ficusHistory,
      suggestedDays: 7,
      analysisDate: new Date('2026-12-06T20:00:00Z'),
    });

    // Fine a week past due (Nov 24 → Dec 1), but one step grows the schedule by at most half
    expect(schedules).toEqual([11]);
    // Only one tip carries a change; postponements don't offer a second number
    expect(insights.filter((i) => i.suggestion)).toHaveLength(1);
  });

  it('does not offer another change straight after it is accepted', () => {
    const { schedules, analysis } = offered({
      records: ficusHistory,
      suggestedDays: 11,
      previousScheduleDays: 7,
      scheduleChangedAt: acceptedAt,
      analysisDate: new Date(acceptedAt.getTime() + 60_000),
    });

    expect(schedules).toEqual([]);
    expect(analysis.suggestedAdjustment).toBeUndefined();
    // The tips sheet can say why it's waiting
    expect(analysis.scheduleChangedAt).toBe(acceptedAt.toISOString());
    expect(analysis.analysisWindowNote).toMatch(/since the schedule changed to every 11 days/);
  });

  it('still offers nothing a week later when the new schedule is followed', () => {
    const { schedules } = offered({
      records: [watering('2026-12-16T14:00:00Z'), ...ficusHistory],
      suggestedDays: 11,
      previousScheduleDays: 7,
      scheduleChangedAt: acceptedAt,
      analysisDate: new Date('2026-12-15T15:00:00Z'),
    });

    expect(schedules).toEqual([]);
  });

  it('settles: repeatedly accepting whatever is offered stops after the first change', () => {
    // Simulates the user accepting every tip as it appears, re-analyzing each time
    let schedule = 7;
    let changedAt: Date | undefined;
    let previous: number | undefined;
    const applied: number[] = [];
    for (let step = 0; step < 5; step++) {
      const at = new Date(acceptedAt.getTime() + step * 60_000);
      const { schedules } = offered({
        records: ficusHistory,
        suggestedDays: schedule,
        scheduleChangedAt: changedAt,
        previousScheduleDays: previous,
        analysisDate: at,
      });
      if (schedules.length === 0) break;
      previous = schedule;
      schedule = schedules[0];
      changedAt = at;
      applied.push(schedule);
    }

    expect(applied).toEqual([11]);
  });

  it('never goes past how long the plant was last found fine, even without a recorded change time', () => {
    // Changes made before schedule_changed_at was tracked can't clip the evidence, so the same
    // postponements are re-measured against each new schedule. They still can't run away: the
    // soil was last found moist on Dec 1, two weeks after the Nov 17 watering, so 14 days is as
    // far as they can justify however often a tip is accepted.
    let schedule = 7;
    const applied: number[] = [];
    for (let step = 0; step < 5; step++) {
      const { schedules } = offered({
        records: ficusHistory,
        suggestedDays: schedule,
        analysisDate: new Date(acceptedAt.getTime() + step * 60_000),
      });
      if (schedules.length === 0) break;
      schedule = schedules[0];
      applied.push(schedule);
    }

    expect(applied).toEqual([11, 14]);
  });
});

describe('new evidence after a change', () => {
  const changedAt = new Date('2026-12-07T00:00:00Z');

  it('offers a longer schedule again if the user keeps holding off on the new one', () => {
    // Last watered just before the change; then held off three times, each 3+ days past the
    // new 10-day due date (Dec 15), and logged a healthy late watering
    const records = [
      watering('2026-12-21T12:00:00Z', `${LATE_HEALTHY_PREFIX} fine`),
      postponement('2026-12-20T14:00:00Z'),
      postponement('2026-12-19T14:00:00Z'),
      postponement('2026-12-18T14:00:00Z'),
      ...ficusHistory,
    ];

    const { schedules, insights } = offered({
      records,
      suggestedDays: 10,
      previousScheduleDays: 7,
      scheduleChangedAt: changedAt,
      analysisDate: new Date('2026-12-21T13:00:00Z'),
    });

    expect(schedules).toHaveLength(1);
    expect(schedules[0]).toBeGreaterThan(10);
    expect(insights.find((i) => i.type === 'schedule_adjustment')?.suggestion?.reasoning.join(' ')).toMatch(/still moist 3 times/);
  });

  it('measures a postponement right after the change against the watering before it', () => {
    // Only one postponement since the change, so not enough on its own, but it should count
    const analysis = analyzer.analyzePattern({
      plantId: 'plant',
      records: [postponement('2026-12-18T14:00:00Z'), ...ficusHistory],
      suggestedDays: 10,
      previousScheduleDays: 7,
      scheduleChangedAt: changedAt,
      analysisDate: new Date('2026-12-18T15:00:00Z'),
    });

    // Dec 5 + 10 days = Dec 15, so held off ~3 days past due; the four November
    // postponements were under the old schedule and don't count
    expect(analysis.postponementContext?.count).toBe(1);
    expect(analysis.postponementContext?.averageDelayDays).toBeGreaterThan(2.5);
  });
});

describe('holds', () => {
  /** Six waterings five days apart, the last on `end`, with the given notes on the last two */
  function everyFiveDays(end: Date, notes: string | null = null) {
    return Array.from({ length: 6 }, (_, i) =>
      watering(new Date(end.getTime() - i * 5 * DAY).toISOString(), i < 2 ? notes : null)
    );
  }
  /** Six waterings three days apart */
  function everyThreeDays(end: Date, notes: string | null = null) {
    return Array.from({ length: 6 }, (_, i) =>
      watering(new Date(end.getTime() - i * 3 * DAY).toISOString(), i === 0 ? notes : null)
    );
  }

  it(`does not reverse a shortened schedule within ${REVERSAL_HOLD_DAYS} days`, () => {
    const end = new Date('2026-12-01T12:00:00Z');
    const changedAt = new Date(end.getTime() - 26 * DAY); // before the first of the six waterings
    const base = {
      records: everyFiveDays(end, `${LATE_HEALTHY_PREFIX} fine`),
      suggestedDays: 3,
      previousScheduleDays: 6,
      scheduleChangedAt: changedAt,
    };

    // Watering every 5 days on a 3-day schedule, plant healthy: would suggest 5
    expect(offered({ ...base, previousScheduleDays: undefined, analysisDate: end }).schedules).toEqual([5]);
    // ...but the user shortened it 26 days ago, so it's held
    expect(offered({ ...base, analysisDate: end }).schedules).toEqual([]);
    // Once the hold has passed, it's offered
    expect(
      offered({ ...base, analysisDate: new Date(changedAt.getTime() + (REVERSAL_HOLD_DAYS + 1) * DAY) }).schedules
    ).toEqual([5]);
  });

  it('allows shortening a recently lengthened schedule when the plant was logged as stressed', () => {
    const end = new Date('2026-12-01T12:00:00Z');
    const base = {
      suggestedDays: 6,
      previousScheduleDays: 3,
      scheduleChangedAt: new Date(end.getTime() - 16 * DAY),
      analysisDate: end,
    };

    // Watering every 3 days despite the new 6-day schedule, no stress logged: held
    expect(offered({ ...base, records: everyThreeDays(end) }).schedules).toEqual([]);
    // Logged as stressed since the change: shortening is offered
    expect(
      offered({ ...base, records: everyThreeDays(end, `${LATE_STRESSED_PREFIX} drooping`) }).schedules
    ).toEqual([3]);
  });

  it(`holds schedule suggestions for ${REVIEW_HOLD_DAYS} days after a seasonal review`, () => {
    const end = new Date('2026-12-01T12:00:00Z');
    const base = { records: everyFiveDays(end, `${LATE_HEALTHY_PREFIX} fine`), suggestedDays: 3, analysisDate: end };

    expect(offered(base).schedules).toEqual([5]);
    expect(offered({ ...base, lastScheduleReviewAt: new Date(end.getTime() - 5 * DAY) }).schedules).toEqual([]);
    expect(
      offered({ ...base, lastScheduleReviewAt: new Date(end.getTime() - (REVIEW_HOLD_DAYS + 1) * DAY) }).schedules
    ).toEqual([5]);
  });
});
