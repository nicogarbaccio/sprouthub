/**
 * The database sequence for postponing a watering.
 *
 * Shared because `usePlantActions` and `useHouseholdPlants` both postpone, and they had drifted:
 * one took a day count and the other an absolute `Date`, and the household version skipped both
 * the already-postponed dedupe check and the `postponement_count` increment that pattern
 * analysis relies on to detect over-scheduled plants.
 *
 * Callers keep their own optimistic UI update and toast, since their plant state shapes differ.
 * Everything that touches the database lives here.
 */

import { supabase } from '@/integrations/supabase/client';
import { POSTPONEMENT_PREFIX, WATERING_RECORD_TYPE } from './notesPrefixes';
import { POSTPONE_REASON_NOTES, type PostponeReason } from './postponeReasons';
import { selectActivePostponement } from './postponement';
import type { ScheduleOffer } from '@/hooks/useWateringPatternAnalysis';

/** Hour of the target day a postponement lands on, for consistency across the app. */
const POSTPONEMENT_HOUR = 9;

/** What a postpone action in the UI resolves to */
export interface PostponeResult {
    postponed: boolean;
    /**
     * A longer schedule the analysis now supports, offered after a "soil still moist" postpone.
     * Null for other reasons, when there's nothing to offer, or if it couldn't be worked out.
     */
    scheduleOffer: ScheduleOffer | null;
}

export const NOT_POSTPONED: PostponeResult = { postponed: false, scheduleOffer: null };

export type PostponeOutcome =
    | {
        status: 'postponed';
        /** ISO timestamp the watering was deferred to. */
        postponementDate: string;
        /** Notes written to the record, including the legacy prefix. */
        notes: string;
        /** Days deferred, after normalisation. */
        days: number;
        reason: PostponeReason;
    }
    | { status: 'already_postponed' };

export interface PostponePlantWateringParams {
    plantId: string;
    userId: string;
    /** Days to defer. Defaults to 1. Rain delay suggests 1–3 based on forecast probability. */
    days?: number;
    /**
     * Why the user is holding off. Defaults to `not_needed`, the only reason pattern analysis
     * counts as evidence for a longer schedule, which is what every postponement meant before
     * the app asked.
     */
    reason?: PostponeReason;
    /**
     * The plant's current `postponement_count`, if the caller already has it. Passing it avoids a
     * read; omitting it means the count is fetched.
     */
    currentPostponementCount?: number | null;
}

/**
 * Builds the notes string for a postponement record.
 *
 * The `POSTPONEMENT:` prefix is still written alongside `record_type` because it is
 * human-readable in the watering history UI. `record_type` and `postpone_reason` are what
 * queries and analysis read.
 */
export function buildPostponementNotes(reason: PostponeReason = 'not_needed'): string {
    return `${POSTPONEMENT_PREFIX} ${POSTPONE_REASON_NOTES[reason]}`;
}

/** The instant a postponement of `days` from now should land on. */
export function resolvePostponementDate(days: number, now: Date = new Date()): Date {
    const deferDays = Math.max(1, Math.round(days));
    const target = new Date(now);
    target.setDate(target.getDate() + deferDays);
    target.setHours(POSTPONEMENT_HOUR, 0, 0, 0);
    return target;
}

/**
 * The earliest instant a postponement must land on to still be pending: the start of tomorrow.
 *
 * Due status is decided by calendar day, so a postponement landing today (at 9 AM) has already
 * lapsed even if that instant hasn't passed yet. Comparing against `now` instead would block
 * re-postponing a plant shown as due all morning.
 */
export function getPendingPostponementCutoff(now: Date = new Date()): Date {
    const cutoff = new Date(now);
    cutoff.setDate(cutoff.getDate() + 1);
    cutoff.setHours(0, 0, 0, 0);
    return cutoff;
}

/**
 * Whether the plant already has a pending postponement: one landing tomorrow or later, made
 * since the plant was last watered.
 *
 * Postponing twice would stack deferrals the user never asked for, so this is checked first.
 * One made before the last watering is resolved even if its day hasn't come, the same rule
 * `selectActivePostponement` applies when deciding the due date.
 */
async function hasPendingPostponement(plantId: string): Promise<boolean> {
    const [pendingResult, lastWateringResult] = await Promise.all([
        supabase
            .from('watering_records')
            .select('watered_at, created_at')
            .eq('plant_id', plantId)
            .eq('record_type', WATERING_RECORD_TYPE.postponement)
            .gte('watered_at', getPendingPostponementCutoff().toISOString())
            .order('watered_at', { ascending: false }),
        supabase
            .from('watering_records')
            .select('watered_at')
            .eq('plant_id', plantId)
            .eq('record_type', WATERING_RECORD_TYPE.watering)
            .order('watered_at', { ascending: false })
            .limit(1)
            .maybeSingle(),
    ]);

    if (pendingResult.error) throw pendingResult.error;
    if (lastWateringResult.error) throw lastWateringResult.error;

    const pending = pendingResult.data ?? [];
    if (pending.length === 0) return false;

    const lastWateredAt = lastWateringResult.data?.watered_at;
    // Never watered: there is no cycle to resolve the postponement, so any pending one counts
    if (!lastWateredAt) return true;
    return selectActivePostponement(pending, lastWateredAt) !== null;
}

/**
 * Defers a plant's watering by `days`.
 *
 * Returns `already_postponed` without writing anything when a pending postponement exists.
 * Throws on database failure so callers can surface their own error handling.
 */
export async function postponePlantWatering({
    plantId,
    userId,
    days = 1,
    reason = 'not_needed',
    currentPostponementCount,
}: PostponePlantWateringParams): Promise<PostponeOutcome> {
    if (await hasPendingPostponement(plantId)) {
        return { status: 'already_postponed' };
    }

    const target = resolvePostponementDate(days);
    const postponementDate = target.toISOString();
    const notes = buildPostponementNotes(reason);
    const deferDays = Math.max(1, Math.round(days));

    const { error: insertError } = await supabase.from('watering_records').insert({
        plant_id: plantId,
        watered_at: postponementDate,
        notes,
        record_type: WATERING_RECORD_TYPE.postponement,
        postpone_reason: reason,
        performed_by: userId,
    });

    if (insertError) throw insertError;

    await incrementPostponementCount(plantId, postponementDate, currentPostponementCount);

    return { status: 'postponed', postponementDate, notes, days: deferDays, reason };
}

/**
 * Records that the user chose not to water, whatever the reason.
 *
 * The count only feeds analytics; pattern analysis reads `watering_records` and their
 * `postpone_reason` directly. Failure here is non-fatal for the same reason.
 */
async function incrementPostponementCount(
    plantId: string,
    postponementDate: string,
    knownCount?: number | null
): Promise<void> {
    let count = knownCount;

    if (count === undefined || count === null) {
        const { data } = await supabase
            .from('user_plants')
            .select('postponement_count')
            .eq('id', plantId)
            .maybeSingle();
        count = data?.postponement_count ?? 0;
    }

    await supabase
        .from('user_plants')
        .update({
            postponement_count: count + 1,
            last_postponement_date: postponementDate,
        })
        .eq('id', plantId);
}
