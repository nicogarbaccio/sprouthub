/**
 * On-time rate: the share of recent waterings that happened on time, across all plants.
 *
 * A watering is "on time" when it happens by the plant's deadline, where the deadline is
 * whichever is later of
 *   - the last watering + the plant's schedule, or
 *   - a postponed due date the user set during that cycle ("Push to tomorrow"),
 * plus a grace period of 10% of the schedule (minimum 1 day). Postponing is a deliberate
 * choice, so it moves the deadline instead of counting against the user. It has to be made
 * before the deadline passes, though: postponing a plant that was already missed, for any
 * reason, sets its next due date but doesn't undo the miss.
 *
 * Deadlines are calendar days, as everywhere else (see ./schedule.ts): a watering or
 * postponement counts through the end of the deadline day, whatever time the last one was.
 *
 * A schedule change doesn't rewrite the past: waterings from before it are judged by the most
 * lenient schedule known to apply then, so moving to a shorter spring interval doesn't turn
 * on-time winter waterings into misses. Time spent resting (reminders paused) is never late.
 */

import { calendarDayIndex, parseDateOnly } from "./schedule";

const dayOf = (time: number) => calendarDayIndex(new Date(time));

/** Longest a rest pause runs: it's set during a season and lasts until that season ends */
const REST_SEASON_DAYS = 92;

export interface OnTimePlant {
  id: string;
  suggested_watering_days?: number;
}

/** What is known about a plant's past schedules and rest pauses */
export interface PlantScheduleHistory {
  /** When the current schedule took effect, and the interval before it */
  schedule_changed_at?: string | null;
  previous_watering_days?: number | null;
  /** YYYY-MM-DD the current or most recent rest pause ends */
  watering_paused_until?: string | null;
  /** Applied `plant_seasonal_schedules` rows, any order */
  seasonal?: { watering_days: number; applied_at: string | null }[];
}

export interface CareRecord {
  plant_id: string;
  watered_at: string;
  /** 'postponement' rows carry the postponed-until date in `watered_at` */
  record_type?: string | null;
  /** When the record was made; decides which watering cycle a postponement belongs to */
  created_at?: string | null;
}

/**
 * Proportional grace period: 10% of the schedule, minimum 1 day.
 * A 7-day schedule gets 1 day of grace; a 30-day schedule gets 3 days.
 */
export function gracePeriodDays(scheduleDays: number): number {
  return Math.max(1, Math.round(scheduleDays * 0.1));
}

/** The interval to judge a watering cycle by. `end` is Infinity for the one in progress. */
function scheduleForCycle(current: number, history: PlantScheduleHistory, start: number, end: number): number {
  const changedAt = history.schedule_changed_at ? new Date(history.schedule_changed_at).getTime() : Infinity;
  if (start >= changedAt) return current;

  let seasonal: { days: number; appliedAt: number } | undefined;
  for (const row of history.seasonal ?? []) {
    if (!row.applied_at) continue;
    const appliedAt = new Date(row.applied_at).getTime();
    if (appliedAt <= end && (!seasonal || appliedAt > seasonal.appliedAt)) {
      seasonal = { days: row.watering_days, appliedAt };
    }
  }
  return Math.max(current, history.previous_watering_days ?? 0, seasonal?.days ?? 0);
}

/** Last on-time day for a cycle that overlapped a rest: the day it ended, plus grace */
function restDeadlineDay(history: PlantScheduleHistory, end: number, grace: number): number {
  const restEnd = parseDateOnly(history.watering_paused_until);
  if (!restEnd) return -Infinity;
  const restEndDay = calendarDayIndex(restEnd);
  return end === Infinity || dayOf(end) >= restEndDay - REST_SEASON_DAYS ? restEndDay + grace : -Infinity;
}

/** A postponement: the instant it was made, and the day index it moved the due date to */
interface Postponement {
  madeAt: number;
  targetDay: number;
}

/**
 * Last day (as a day index) that is still on time for the watering that follows `lastWatered`:
 * the scheduled date, or the latest postponed date among postponements made after `lastWatered`
 * and before `before` (so one made in the *next* cycle can't excuse this one, and one made in
 * this cycle that outlived an early watering can't excuse the next), plus grace. Each one only
 * counts if the deadline in force when it was made hadn't passed yet, so `postponements` must be
 * in the order they were made.
 */
function deadlineDayAfter(
  lastWatered: number,
  scheduleDays: number,
  postponements: Postponement[],
  before: number
): number {
  const grace = gracePeriodDays(scheduleDays);
  let deadline = dayOf(lastWatered) + scheduleDays + grace;
  for (const { madeAt, targetDay } of postponements) {
    if (madeAt > lastWatered && madeAt <= before && dayOf(madeAt) <= deadline) {
      deadline = Math.max(deadline, targetDay + grace);
    }
  }
  return deadline;
}

/**
 * @param records - waterings and postponements for `plants`, any order
 * @param since - only waterings after this count, though the one before it is needed to judge them
 * @param history - past schedules and rests by plant id; without it a plant's current schedule
 *   is applied throughout
 * @returns 0-1, or null when no plant has been watered twice and none is late
 */
export function computeOnTimeRate(
  plants: OnTimePlant[],
  records: CareRecord[],
  now: number,
  since: number,
  history: Record<string, PlantScheduleHistory> = {}
): number | null {
  let judged = 0;
  let onTime = 0;

  for (const plant of plants) {
    const schedule = plant.suggested_watering_days ?? 7;
    const mine = records.filter((r) => r.plant_id === plant.id);
    const waterings = mine
      .filter((r) => r.record_type !== "postponement")
      .map((r) => new Date(r.watered_at).getTime())
      .filter((t) => t <= now)
      .sort((a, b) => a - b);
    const postponements = mine
      .filter((r) => r.record_type === "postponement")
      .map((r) => {
        const target = new Date(r.watered_at).getTime();
        return { targetDay: dayOf(target), madeAt: r.created_at ? new Date(r.created_at).getTime() : target };
      })
      .sort((a, b) => a.madeAt - b.madeAt);

    // No history means no schedule to judge against; brand-new plants don't count against you
    if (waterings.length === 0) continue;

    const past = history[plant.id] ?? {};
    /** Whether watering (or still waiting) at `at` is late for the cycle that began at `start` */
    const isLate = (start: number, end: number, at: number) => {
      const days = scheduleForCycle(schedule, past, start, end);
      const deadline = Math.max(
        deadlineDayAfter(start, days, postponements, end),
        restDeadlineDay(past, end, gracePeriodDays(days))
      );
      return dayOf(at) > deadline;
    };

    for (let i = 1; i < waterings.length; i++) {
      if (waterings[i] < since) continue;
      judged++;
      if (!isLate(waterings[i - 1], waterings[i], waterings[i])) onTime++;
    }

    // A plant that's late right now is already a miss. Waiting until it's watered to count it
    // would hide neglect, and make the rate drop as a reward for catching up.
    if (isLate(waterings[waterings.length - 1], Infinity, now)) judged++;
  }

  return judged > 0 ? onTime / judged : null;
}
