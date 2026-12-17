import { describe, it, expect } from 'vitest';
import { WateringPatternAnalyzer } from '../watering/patternAnalyzer';
import { LATE_STRESSED_PREFIX } from '../watering/notesPrefixes';
import type { WateringRecordForAnalysis } from '@/types/wateringPatternTypes';

const analyzer = new WateringPatternAnalyzer();
const analysisDate = new Date('2026-10-20T12:00:00Z');

const watering = (id: string, at: string, notes?: string): WateringRecordForAnalysis => ({
  id,
  watered_at: at,
  notes: notes ?? null,
  record_type: 'watering',
});
const postponement = (id: string, at: string): WateringRecordForAnalysis => ({
  id,
  watered_at: at,
  notes: "POSTPONEMENT: Watering postponed - plant didn't need water yet",
  record_type: 'postponement',
});

function postponementInsight(records: WateringRecordForAnalysis[]) {
  const analysis = analyzer.analyzePattern({ plantId: 'p1', records, suggestedDays: 7, analysisDate });
  return analyzer.generateInsights(analysis).find((i) => i.type === 'postponement_pattern');
}

/** Suggested schedules across every insight, i.e. what the user could apply */
function changesOffered(records: WateringRecordForAnalysis[]) {
  const analysis = analyzer.analyzePattern({ plantId: 'p1', records, suggestedDays: 7, analysisDate });
  return analyzer
    .generateInsights(analysis)
    .flatMap((i) => (i.suggestion ? [i.suggestion.suggestedSchedule] : []));
}

describe('frequent postponements suggestion', () => {
  it('offers the schedule plus the average delay as the single schedule suggestion', () => {
    // 7-day plant, held off in two cycles: fine 3 days past due in the first, 2 in the second
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      postponement('p1', '2026-09-10T13:00:00Z'),
      postponement('p2', '2026-09-11T13:00:00Z'),
      watering('w2', '2026-09-20T12:00:00Z'),
      postponement('p3', '2026-09-29T13:00:00Z'),
    ];

    // One change on offer, from the schedule tip; the postponement tip doesn't add its own
    expect(changesOffered(records)).toEqual([10]);
    const analysis = analyzer.analyzePattern({ plantId: 'p1', records, suggestedDays: 7, analysisDate });
    const schedule = analyzer.generateInsights(analysis).find((i) => i.type === 'schedule_adjustment');
    expect(schedule?.actionable).toBe(true);
    expect(schedule?.suggestion).toMatchObject({ currentSchedule: 7, suggestedSchedule: 10, adjustmentType: 'increase' });
    expect(postponementInsight(records)).toBeUndefined();
  });

  it('stays advice-only below the significance bar', () => {
    // Two checks, but each only a day past due
    const insight = postponementInsight([
      watering('w1', '2026-09-01T12:00:00Z'),
      postponement('p1', '2026-09-09T13:00:00Z'),
      watering('w2', '2026-09-20T12:00:00Z'),
      postponement('p2', '2026-09-28T13:00:00Z'),
    ]);

    expect(insight).toBeDefined();
    expect(insight?.actionable).toBe(false);
    expect(insight?.suggestion).toBeUndefined();
  });

  it('withholds the longer schedule if the plant was ever logged as stressed', () => {
    // Three postponements, each 2+ days past the 7-day due date
    const history = (lastNote?: string) => [
      watering('w1', '2026-08-31T12:00:00Z'),
      postponement('p1', '2026-09-10T09:00:00Z'),
      watering('w2', '2026-09-10T12:00:00Z'),
      postponement('p2', '2026-09-19T13:00:00Z'),
      watering('w3', '2026-09-20T12:00:00Z', lastNote),
      postponement('p3', '2026-09-29T13:00:00Z'),
    ];

    // Control: without the stressed note, a longer schedule is offered
    expect(changesOffered(history())).toEqual([9]);

    // With it, neither tip offers one; the postponement tip remains as advice
    expect(changesOffered(history(`${LATE_STRESSED_PREFIX} drooping`))).toEqual([]);
    expect(postponementInsight(history(`${LATE_STRESSED_PREFIX} drooping`))).toBeDefined();
  });
});

describe('postponement reasons', () => {
  /** A postponement made at `madeAt`, landing `days` later, for `reason` */
  const pushed = (
    id: string,
    madeAt: string,
    days: number,
    reason: string | null
  ): WateringRecordForAnalysis => ({
    id,
    watered_at: new Date(new Date(madeAt).getTime() + days * 24 * 60 * 60 * 1000).toISOString(),
    created_at: madeAt,
    notes: 'POSTPONEMENT: whatever',
    record_type: 'postponement',
    postpone_reason: reason,
  });

  const analyze = (records: WateringRecordForAnalysis[]) =>
    analyzer.analyzePattern({ plantId: 'p1', records, suggestedDays: 7, analysisDate });

  it('only counts "soil still moist" as evidence for a longer schedule', () => {
    // The history from the first test, but the user was away each time
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-09T13:00:00Z', 1, 'away'),
      pushed('p2', '2026-09-10T13:00:00Z', 1, 'forgot'),
      watering('w2', '2026-09-20T12:00:00Z'),
      pushed('p3', '2026-09-28T13:00:00Z', 1, 'plant_issue'),
    ];

    expect(changesOffered(records)).toEqual([]);
    expect(analyze(records).postponementContext).toMatchObject({ count: 0, setAsideCount: 3 });
  });

  it('reads old rain-delay postponements as rain, and other old ones as soil still moist', () => {
    const rain = { ...postponement('r1', '2026-09-10T13:00:00Z'), notes: 'POSTPONEMENT: Rain expected' };
    const analysis = analyze([watering('w1', '2026-09-01T12:00:00Z'), rain, postponement('l1', '2026-09-11T13:00:00Z')]);

    expect(analysis.postponementContext).toMatchObject({ count: 1, setAsideCount: 1 });
  });

  it('suggests a longer schedule after two checks with the soil still moist', () => {
    // Due Sep 8. Checked Sep 8 ("in 3 days") and again Sep 11 ("in 3 days"): fine 3 days past due
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-08T12:00:00Z', 3, 'not_needed'),
      pushed('p2', '2026-09-11T12:00:00Z', 3, 'not_needed'),
    ];

    expect(analyze(records).postponementContext).toMatchObject({ count: 2, averageDelayDays: 3, isSignificant: true });
    expect(changesOffered(records)).toEqual([10]);
  });

  it('does not take one "check again in a week" as evidence on its own', () => {
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-08T12:00:00Z', 7, 'not_needed'),
    ];

    expect(analyze(records).postponementContext).toMatchObject({ count: 1, averageDelayDays: 0, isSignificant: false });
    expect(changesOffered(records)).toEqual([]);
  });

  it('measures from when the soil was checked, not the day the push lands on', () => {
    // Pushed a week out twice, but the checks were only one day apart: fine 1 day past due
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-08T12:00:00Z', 7, 'not_needed'),
      pushed('p2', '2026-09-09T12:00:00Z', 7, 'not_needed'),
    ];

    expect(analyze(records).postponementContext).toMatchObject({ averageDelayDays: 1, isSignificant: false });
  });

  it('places a postponement in the cycle it was made in, even if the plant was watered before it landed', () => {
    // Pushed a week on Sep 10, then watered on Sep 12 anyway
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-09T12:00:00Z', 1, 'not_needed'),
      pushed('p2', '2026-09-10T12:00:00Z', 7, 'not_needed'),
      watering('w2', '2026-09-12T12:00:00Z'),
    ];

    // Measured against Sep 1 + 7 days, not against the Sep 12 watering
    expect(analyze(records).postponementContext).toMatchObject({ count: 2, averageDelayDays: 2, isSignificant: true });
  });

  it('grows the schedule by at most half in one step', () => {
    const records = [
      watering('w1', '2026-09-01T12:00:00Z'),
      pushed('p1', '2026-09-08T12:00:00Z', 7, 'not_needed'),
      pushed('p2', '2026-09-15T12:00:00Z', 7, 'not_needed'),
    ];

    // Fine a week past due, but 7 + 7 is capped at 7 + 4
    expect(changesOffered(records)).toEqual([11]);
  });

  it('leaves the gap after an away or forgotten cycle out of the interval analysis', () => {
    const weekly = ['2026-09-01', '2026-09-08', '2026-09-15', '2026-09-22'].map((d, i) =>
      watering(`w${i}`, `${d}T12:00:00Z`)
    );
    // A 15-day gap from Sep 22 to Oct 7
    const withGap = (reason: string) => [
      ...weekly,
      pushed('p1', '2026-09-29T12:00:00Z', 1, reason),
      watering('w9', '2026-10-07T12:00:00Z'),
    ];

    expect(analyzer.getAnalysisStats(withGap('not_needed'), analysisDate).maxInterval).toBe(15);
    expect(analyzer.getAnalysisStats(withGap('forgot'), analysisDate).maxInterval).toBe(7);
    expect(analyzer.getAnalysisStats(withGap('away'), analysisDate).maxInterval).toBe(7);
  });
});
