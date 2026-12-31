import { describe, it, expect } from 'vitest';
import { computeCareStreak, type StreakPlantHistory, type StreakRecord } from '@/utils/watering/careStreak';

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-09-24T12:00:00Z').getTime();
const daysAgo = (n: number) => new Date(NOW - n * DAY).toISOString();
const daysAhead = (n: number) => new Date(NOW + n * DAY).toISOString();

const weekly = { id: 'p1', suggested_watering_days: 7 };
const water = (n: number, plant_id = 'p1'): StreakRecord => ({ plant_id, watered_at: daysAgo(n), record_type: 'watering' });
/** Postponed `madeDaysAgo` days ago, until `iso` */
const postpone = (iso: string, madeDaysAgo: number): StreakRecord => ({
  plant_id: 'p1',
  watered_at: iso,
  record_type: 'postponement',
  created_at: daysAgo(madeDaysAgo),
});

const streak = (records: StreakRecord[], plants = [weekly]) =>
  computeCareStreak(plants, records, NOW, NOW - 21 * DAY);

describe('computeCareStreak', () => {
  it('counts days when nothing is due toward the streak', () => {
    // Watered on time every 7 days; last watering 3 days ago, next not due for 4 more
    const result = streak([water(31), water(24), water(17), water(10), water(3)]);
    expect(result.streakDays).toBe(31);
    expect(result.onTimeRate).toBe(1);
  });

  it('restarts from the day a late watering finally happened', () => {
    // 7-day plant watered 12 days after the previous watering (5 days late), 2 days ago
    const result = streak([water(30), water(23), water(14), water(2)]);
    expect(result.streakDays).toBe(2);
  });

  it('forgives lateness inside the grace period', () => {
    // 8 days apart on a 7-day schedule is within 1 day of grace
    const result = streak([water(24), water(16), water(8), water(0)]);
    expect(result.streakDays).toBe(24);
    expect(result.onTimeRate).toBe(1);
  });

  it('treats a plant overdue past its grace as breaking the streak now', () => {
    const result = streak([water(30), water(23), water(9)]);
    expect(result.streakDays).toBe(0);
  });

  it('does not break the streak while a plant is 1 day overdue (within grace)', () => {
    const result = streak([water(22), water(15), water(8)]);
    expect(result.streakDays).toBe(22);
  });

  it('does not count a postponed watering as late', () => {
    // Due 7 days after day 24 (day 17); pushed to day 13, watered day 13 — 11 days later
    const result = streak([water(24), postpone(daysAgo(13), 17), water(13), water(6)]);
    expect(result.streakDays).toBe(24);
    expect(result.onTimeRate).toBe(1);
  });

  it('does not count a plant with an active postponement as overdue', () => {
    // Last watered 8 days ago (1 day late would be fine anyway); pushed 3 days out
    const result = streak([water(22), water(15), water(10), postpone(daysAhead(3), 3)]);
    expect(result.streakDays).toBe(22);
  });

  it("does not let a later cycle's postponement excuse an earlier late watering", () => {
    // Watered 13 days after the previous one, then postponed the *next* watering
    const result = streak([water(20), water(7), postpone(daysAhead(1), 0)]);
    expect(result.streakDays).toBe(7);
  });

  it("does not let a postponement outlive an early watering and excuse the next cycle", () => {
    // Day 30 watered. Day 23 pushed a week (to day 16), but watered day 22 anyway. Then left
    // until day 12: 10 days, late. The day-16 postponement was made before the day-22 watering.
    const pushedWeek = postpone(daysAgo(16), 23);
    const result = streak([water(30), pushedWeek, water(22), water(12), water(5)]);
    expect(result.streakDays).toBe(12);
  });

  it('does not restore a streak when an overdue plant is postponed after its deadline', () => {
    // Due 3 days ago, so past its 1 day of grace, then postponed today
    const missed = [water(24), water(17), water(10)];
    expect(streak(missed).streakDays).toBe(0);
    expect(streak([...missed, postpone(daysAhead(3), 0)]).streakDays).toBe(0);
  });

  it('does not restore a streak by postponing again after an earlier postponement ran out', () => {
    // Due day 7, pushed to day 4 in time, missed that too, then postponed again today
    const result = streak([water(21), water(14), postpone(daysAgo(4), 7), postpone(daysAhead(3), 0)]);
    expect(result.streakDays).toBe(0);
  });

  it('still counts a plant postponed after its deadline as late once it is watered', () => {
    // Due day 13, postponed too late on day 10 until day 8, and watered day 8
    const result = streak([water(27), water(20), postpone(daysAgo(8), 10), water(8), water(1)]);
    expect(result.streakDays).toBe(8);
    expect(result.onTimeRate).toBeCloseTo(2 / 3);
  });

  it('keeps the streak through back-to-back postponements that were each made in time', () => {
    const result = streak([water(21), water(14), postpone(daysAgo(4), 7), postpone(daysAhead(1), 4)]);
    expect(result.streakDays).toBe(21);
  });

  it('accepts a postponement made on a late day that is still within grace', () => {
    const result = streak([water(22), water(15), water(8), postpone(daysAhead(3), 0.5)]);
    expect(result.streakDays).toBe(22);
  });

  it('ignores plants with no watering history', () => {
    const result = streak(
      [water(14), water(7), water(0)],
      [weekly, { id: 'new', suggested_watering_days: 7 }]
    );
    expect(result.streakDays).toBe(14);
    expect(result.hasStreak).toBe(true);
  });

  it('reports no on-time rate without a full interval', () => {
    const result = streak([water(2)]);
    expect(result.onTimeRate).toBeNull();
    expect(result.streakDays).toBe(2);
  });

  describe('counts calendar days, not 24-hour periods', () => {
    // Local times, since the streak follows the viewer's calendar
    const at = (day: number, hour: number) => new Date(2026, 8, day, hour);
    const watered = (day: number, hour: number): StreakRecord =>
      ({ plant_id: 'p1', watered_at: at(day, hour).toISOString(), record_type: 'watering' });
    const postponed = (madeDay: number, madeHour: number, toDay: number): StreakRecord => ({
      plant_id: 'p1',
      watered_at: at(toDay, 9).toISOString(),
      record_type: 'postponement',
      created_at: at(madeDay, madeHour).toISOString(),
    });
    const streakAt = (day: number, hour: number, records: StreakRecord[]) =>
      computeCareStreak([weekly], records, at(day, hour).getTime(), 0).streakDays;

    it('accepts a watering later in the day than the last one, on the final grace day', () => {
      expect(streakAt(10, 12, [watered(1, 8), watered(9, 20)])).toBe(9);
    });

    it('accepts a postponement made late on the final grace day', () => {
      expect(streakAt(12, 12, [watered(1, 8), postponed(9, 16, 10), watered(11, 10)])).toBe(11);
    });

    it('stays on time until the final grace day ends, and no longer', () => {
      expect(streakAt(9, 23, [watered(1, 8)])).toBe(8);
      expect(streakAt(10, 0, [watered(1, 8)])).toBe(0);
    });

    it('grows at midnight rather than at the hour the streak began', () => {
      const lateCatchUp = [watered(1, 8), watered(12, 18)];
      expect(streakAt(12, 23, lateCatchUp)).toBe(0);
      expect(streakAt(13, 7, lateCatchUp)).toBe(1);
    });
  });

  describe('past schedules and rests', () => {
    const withHistory = (days: number, records: StreakRecord[], history: StreakPlantHistory) =>
      computeCareStreak([{ id: 'p1', suggested_watering_days: days }], records, NOW, 0, { p1: history }).streakDays;
    const everyTwoWeeks = [water(58), water(44), water(30), water(16), water(3)];

    it('keeps the streak when a schedule is shortened', () => {
      const change = { schedule_changed_at: daysAgo(2), previous_watering_days: 14 };
      expect(withHistory(7, everyTwoWeeks, {})).toBe(3);
      expect(withHistory(7, everyTwoWeeks, change)).toBe(58);
    });

    it('judges waterings by the seasonal schedule of their time after several changes', () => {
      // Winter 14, then spring 7, then 6 by hand
      const records = [water(58), water(44), water(30), water(23), water(16), water(10), water(4)];
      const seasonal = [
        { watering_days: 7, applied_at: daysAgo(29) },
        { watering_days: 14, applied_at: daysAgo(90) },
      ];
      const change = { schedule_changed_at: daysAgo(12), previous_watering_days: 7 };
      expect(withHistory(6, records, change)).toBe(30);
      expect(withHistory(6, records, { ...change, seasonal })).toBe(58);
    });

    it('still holds waterings after a change to the new schedule', () => {
      const change = { schedule_changed_at: daysAgo(40), previous_watering_days: 14 };
      expect(withHistory(7, everyTwoWeeks, change)).toBe(3);
    });

    it('does not count a resting plant as late, during the rest or once it is watered after', () => {
      const day = (n: number) => daysAgo(n).slice(0, 10);
      const before = [water(74), water(67), water(60)];
      expect(withHistory(7, before, { watering_paused_until: day(-10) })).toBe(74);
      expect(withHistory(7, [...before, water(4)], { watering_paused_until: day(5) })).toBe(74);
      // Left too long after the rest ended
      expect(withHistory(7, before, { watering_paused_until: day(5) })).toBe(0);
    });

    it('does not let a rest excuse misses from before that season', () => {
      const records = [water(220), water(200), water(193), water(186), water(4)];
      expect(withHistory(7, records, { watering_paused_until: daysAgo(5).slice(0, 10) })).toBe(200);
    });
  });
});
