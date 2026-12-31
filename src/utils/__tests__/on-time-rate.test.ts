import { describe, it, expect } from 'vitest';
import { computeOnTimeRate, type CareRecord, type PlantScheduleHistory } from '@/utils/watering/onTimeRate';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-09-24T12:00:00Z').getTime();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();
const daysAhead = (n: number) => daysAgo(-n);

const weekly = { id: 'p1', suggested_watering_days: 7 };
const water = (n: number, plant_id = 'p1'): CareRecord => ({ plant_id, watered_at: daysAgo(n), record_type: 'watering' });
/** Postponed `madeDaysAgo` days ago, until `iso` */
const postpone = (iso: string, madeDaysAgo: number): CareRecord => ({
  plant_id: 'p1',
  watered_at: iso,
  record_type: 'postponement',
  created_at: daysAgo(madeDaysAgo),
});

/** Rate over all history */
const rate = (records: CareRecord[], plants = [weekly]) => computeOnTimeRate(plants, records, NOW, 0);

describe('computeOnTimeRate', () => {
  it('is 1 when every watering was on time', () => {
    expect(rate([water(31), water(24), water(17), water(10), water(3)])).toBe(1);
  });

  it('lowers the rate by one watering when one is late, rather than resetting it', () => {
    // 12 days apart on a 7-day schedule
    expect(rate([water(30), water(23), water(14), water(2)])).toBeCloseTo(1 / 3);
    expect(rate([water(26), water(19), water(12), water(0)])).toBeCloseTo(2 / 3);
  });

  it('forgives lateness inside the grace period', () => {
    // 8 days apart on a 7-day schedule is within 1 day of grace
    expect(rate([water(24), water(16), water(8), water(0)])).toBe(1);
  });

  it('pools waterings across plants', () => {
    const plants = [weekly, { id: 'p2', suggested_watering_days: 7 }];
    const records = [water(14), water(7), water(0), water(14, 'p2'), water(2, 'p2')];
    expect(rate(records, plants)).toBeCloseTo(2 / 3);
  });

  it('only counts waterings inside the window, judged from the one before it', () => {
    const records = [water(40), water(25), water(18), water(11), water(4)];
    expect(computeOnTimeRate([weekly], records, NOW, NOW - 21 * DAY)).toBe(1);
    expect(computeOnTimeRate([weekly], records, NOW, NOW - 26 * DAY)).toBeCloseTo(3 / 4);
  });

  describe('a plant that is late right now', () => {
    it('counts as a miss before it is watered, and still as one miss after', () => {
      const missed = [water(30), water(23), water(16)];
      expect(rate(missed)).toBeCloseTo(2 / 3);
      expect(rate([...missed, water(0)])).toBeCloseTo(2 / 3);
    });

    it('is not a miss while it is within grace', () => {
      expect(rate([water(22), water(15), water(8)])).toBe(1);
    });

    it('counts even when it was last watered before the window', () => {
      expect(computeOnTimeRate([weekly], [water(60)], NOW, NOW - 21 * DAY)).toBe(0);
    });
  });

  describe('postponements', () => {
    it('move the deadline', () => {
      // Due day 17, pushed to day 13 and watered then
      expect(rate([water(24), postpone(daysAgo(13), 17), water(13), water(6)])).toBe(1);
      expect(rate([water(22), water(15), water(10), postpone(daysAhead(3), 3)])).toBe(1);
    });

    it("don't excuse an earlier cycle", () => {
      expect(rate([water(20), water(7), postpone(daysAhead(1), 0)])).toBe(0);
    });

    it("don't outlive an early watering and excuse the next cycle", () => {
      // Pushed to day 16 but watered day 22 anyway, then left until day 12
      expect(rate([water(30), postpone(daysAgo(16), 23), water(22), water(12), water(5)])).toBeCloseTo(2 / 3);
    });

    it("don't undo a miss when made after the deadline", () => {
      expect(rate([water(24), water(17), water(10), postpone(daysAhead(3), 0)])).toBeCloseTo(2 / 3);
      expect(rate([water(27), water(20), postpone(daysAgo(8), 10), water(8), water(1)])).toBeCloseTo(2 / 3);
      // Pushed to day 4 in time, missed that too, then pushed again
      expect(rate([water(21), water(14), postpone(daysAgo(4), 7), postpone(daysAhead(3), 0)])).toBe(0.5);
    });

    it('can be made back to back, or during grace', () => {
      expect(rate([water(21), water(14), postpone(daysAgo(4), 7), postpone(daysAhead(1), 4)])).toBe(1);
      expect(rate([water(22), water(15), water(8), postpone(daysAhead(3), 0.5)])).toBe(1);
    });
  });

  it('ignores plants with no watering history', () => {
    const plants = [weekly, { id: 'new', suggested_watering_days: 7 }];
    expect(rate([water(14), water(7), water(0)], plants)).toBe(1);
  });

  it('is null until a plant has been watered twice', () => {
    expect(rate([water(2)])).toBeNull();
    expect(rate([])).toBeNull();
  });

  describe('counts calendar days, not 24-hour periods', () => {
    // Local times, since days follow the viewer's calendar
    const at = (day: number, hour: number) => new Date(2026, 8, day, hour);
    const watered = (day: number, hour: number): CareRecord =>
      ({ plant_id: 'p1', watered_at: at(day, hour).toISOString(), record_type: 'watering' });
    const postponed = (madeDay: number, madeHour: number, toDay: number): CareRecord => ({
      plant_id: 'p1',
      watered_at: at(toDay, 9).toISOString(),
      record_type: 'postponement',
      created_at: at(madeDay, madeHour).toISOString(),
    });
    const rateAt = (day: number, hour: number, records: CareRecord[]) =>
      computeOnTimeRate([weekly], records, at(day, hour).getTime(), 0);

    it('accepts a watering later in the day than the last one, on the final grace day', () => {
      expect(rateAt(10, 12, [watered(1, 8), watered(9, 20)])).toBe(1);
    });

    it('accepts a postponement made late on the final grace day', () => {
      expect(rateAt(12, 12, [watered(1, 8), postponed(9, 16, 10), watered(11, 10)])).toBe(1);
    });

    it('stays on time until the final grace day ends, and no longer', () => {
      expect(rateAt(9, 23, [watered(1, 8)])).toBeNull();
      expect(rateAt(10, 0, [watered(1, 8)])).toBe(0);
    });
  });

  describe('past schedules and rests', () => {
    const withHistory = (days: number, records: CareRecord[], history: PlantScheduleHistory) =>
      computeOnTimeRate([{ id: 'p1', suggested_watering_days: days }], records, NOW, 0, { p1: history });
    const everyTwoWeeks = [water(58), water(44), water(30), water(16), water(3)];

    it('judges waterings from before a schedule was shortened by the old one', () => {
      const change = { schedule_changed_at: daysAgo(2), previous_watering_days: 14 };
      expect(withHistory(7, everyTwoWeeks, {})).toBe(0);
      expect(withHistory(7, everyTwoWeeks, change)).toBe(1);
    });

    it('judges waterings by the seasonal schedule of their time after several changes', () => {
      // Winter 14, then spring 7, then 6 by hand
      const records = [water(58), water(44), water(30), water(23), water(16), water(10), water(4)];
      const seasonal = [
        { watering_days: 7, applied_at: daysAgo(29) },
        { watering_days: 14, applied_at: daysAgo(90) },
      ];
      const change = { schedule_changed_at: daysAgo(12), previous_watering_days: 7 };
      expect(withHistory(6, records, change)).toBeCloseTo(4 / 6);
      expect(withHistory(6, records, { ...change, seasonal })).toBe(1);
    });

    it('still holds waterings after a change to the new schedule', () => {
      const change = { schedule_changed_at: daysAgo(40), previous_watering_days: 14 };
      expect(withHistory(7, everyTwoWeeks, change)).toBe(0.5);
    });

    it('does not count a resting plant as late, during the rest or once it is watered after', () => {
      const day = (n: number) => daysAgo(n).slice(0, 10);
      const before = [water(74), water(67), water(60)];
      expect(withHistory(7, before, { watering_paused_until: day(-10) })).toBe(1);
      expect(withHistory(7, [...before, water(4)], { watering_paused_until: day(5) })).toBe(1);
      // Left too long after the rest ended
      expect(withHistory(7, before, { watering_paused_until: day(5) })).toBeCloseTo(2 / 3);
    });

    it('does not let a rest excuse misses from before that season', () => {
      const records = [water(220), water(200), water(193), water(186), water(4)];
      expect(withHistory(7, records, { watering_paused_until: daysAgo(5).slice(0, 10) })).toBeCloseTo(3 / 4);
    });
  });
});
