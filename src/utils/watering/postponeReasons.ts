/**
 * Why a watering was postponed, stored in `watering_records.postpone_reason`.
 *
 * Only `not_needed` says anything about the plant: the user checked and the soil was still
 * moist, so the schedule may be too frequent. The others are about the user's week (away,
 * forgot), the plant's condition (unwell, just repotted) or the weather, and must not stretch
 * the schedule. Pattern analysis also drops the watering interval that follows one of them,
 * since that gap was set by circumstance rather than by how fast the plant dried out.
 */

import { stripNotesPrefixes } from './notesPrefixes';

export const POSTPONE_REASONS = ['not_needed', 'away', 'forgot', 'plant_issue', 'rain'] as const;

export type PostponeReason = (typeof POSTPONE_REASONS)[number];

/** Reasons the user picks in the postpone dialog. Rain is chosen by the rain delay notice. */
export type UserPostponeReason = Exclude<PostponeReason, 'rain'>;

/** Human-readable text written to the record's notes, shown in watering history. */
export const POSTPONE_REASON_NOTES: Record<PostponeReason, string> = {
  not_needed: 'Soil was still moist',
  away: 'Away from home',
  forgot: 'Forgot or too busy',
  plant_issue: 'Plant unwell or recently repotted',
  rain: 'Rain expected',
};

export function isPostponeReason(value: unknown): value is PostponeReason {
  return typeof value === 'string' && (POSTPONE_REASONS as readonly string[]).includes(value);
}

/** The shape needed to read a postponement's reason. */
export interface ReasonedRecord {
  postpone_reason?: string | null;
  notes?: string | null;
}

/**
 * The reason a postponement record stands for.
 *
 * Postponements made before the app asked have no `postpone_reason`. The rain delay always
 * wrote "Rain expected" in the notes, so those are rain. Everything else was recorded as
 * "plant didn't need water yet", and was treated that way by pattern analysis, so it stays
 * `not_needed` rather than quietly changing what old history means.
 */
export function getPostponeReason(record: ReasonedRecord): PostponeReason {
  if (isPostponeReason(record.postpone_reason)) return record.postpone_reason;
  if (stripNotesPrefixes(record.notes).startsWith(POSTPONE_REASON_NOTES.rain)) return 'rain';
  return 'not_needed';
}

/** Whether a postponement for this reason is evidence the schedule is too frequent. */
export function isScheduleEvidence(reason: PostponeReason): boolean {
  return reason === 'not_needed';
}
