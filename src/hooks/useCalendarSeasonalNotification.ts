import { useState, useEffect, useCallback, useMemo } from 'react';
import { z } from 'zod';
import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/integrations/supabase/client';
import { getPlantSummary } from '@/data/plantSummaries';
import { getSeasonalSuggestion } from '@/services/calendarSeasonalService';
import {
  chosenSchedule,
  getSeasonReviewTarget,
  seasonalSchedule,
  type SeasonReviewTarget,
  type StoredSchedule,
} from '@/utils/watering/seasonalInterval';
import { hookLogger, trackOperation } from '@/utils/hookLogging';
import { safeJsonParse } from '@/utils/safeJsonParse';
import {
  resolveHemisphereFromEnvironment,
  type HemisphereInput,
  type Season,
} from '@/utils/season';

const dismissalSchema = z.object({
  dismissed_at: z.string().optional(),
  snoozed_until: z.string().nullable().optional(),
});

const HOOK_NAME = 'useCalendarSeasonalNotification';

/**
 * Suggestions dismissed before this were calculated without the species' own winter interval, so
 * they don't hide the corrected ones.
 */
const SPECIES_SCHEDULES_SINCE = new Date('2026-12-29T02:00:00Z');

/** Whether a stored dismissal still counts. An undated one is from an old version. */
export function isCurrentDismissal(dismissedAt: string | null | undefined): boolean {
  return Boolean(dismissedAt) && new Date(dismissedAt!) >= SPECIES_SCHEDULES_SINCE;
}

interface ReviewPlant extends StoredSchedule {
  id: string;
  nickname: string;
  plant_type: string;
  is_outdoor_plant: boolean | null;
  watering_paused_until: string | null;
  lastSeasonal: { season: string; watering_days: number } | null;
}

export interface PlantSeasonalSuggestion {
  plantId: string;
  plantNickname: string;
  plantType: string;
  isOutdoor: boolean;
  currentWateringDays: number;
  suggestedWateringDays: number;
  growingSeasonDays: number;
  reasoning: string;
}

interface UseCalendarSeasonalNotificationReturn {
  /** The season being reviewed: the current one, or the next in the week before it starts */
  review: SeasonReviewTarget | null;
  shouldShowNotification: boolean;
  plantSuggestions: PlantSeasonalSuggestion[];
  isLoading: boolean;
  error: string | null;
  dismissNotification: () => Promise<void>;
  snoozeNotification: (days: number) => Promise<void>;
  applyAllSuggestions: () => Promise<void>;
  applySuggestion: (plantId: string, days: number) => Promise<void>;
}

/** Each plant's most recently applied seasonal schedule */
async function fetchLastSeasonalSchedules(plantIds: string[]) {
  const latest = new Map<string, { season: string; watering_days: number }>();
  if (plantIds.length === 0) return latest;

  const { data, error } = await supabase
    .from('plant_seasonal_schedules')
    .select('plant_id, season, watering_days')
    .in('plant_id', plantIds)
    .not('applied_at', 'is', null)
    .order('applied_at', { ascending: false });
  if (error) throw error;

  for (const row of data ?? []) {
    if (row.plant_id && !latest.has(row.plant_id)) latest.set(row.plant_id, row);
  }
  return latest;
}

/**
 * The calendar-based seasonal review: which plants should move to the season's schedule. Shown
 * from a week before a season starts until it's dismissed or every plant is on that schedule.
 * Works without weather data.
 */
export function useCalendarSeasonalNotification(
  /**
   * Hemisphere input. Pass a latitude when location is granted, otherwise the user's stored
   * timezone. The previous `latitude = 0` default silently placed every user without location
   * access on the equator, which resolves as northern.
   */
  hemisphereInput: HemisphereInput = {}
): UseCalendarSeasonalNotificationReturn {
  const { hemisphere } = resolveHemisphereFromEnvironment(hemisphereInput);
  const { user } = useAuth();

  const [review, setReview] = useState<SeasonReviewTarget | null>(null);
  const [shouldShowNotification, setShouldShowNotification] = useState(false);
  const [plants, setPlants] = useState<ReviewPlant[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * Check if user has dismissed this season's notification
   * Uses the database table for cross-device sync, with localStorage as fallback
   */
  const checkDismissalStatus = useCallback(
    async (season: Season, year: number): Promise<boolean> => {
      if (!user) return false;

      const tracker = trackOperation(HOOK_NAME, 'checkDismissalStatus');

      try {
        // Try database first for cross-device sync
        // Note: calendar_seasonal_notifications table may not exist in all environments
        const { data: rawData, error } = await supabase
          .from('calendar_seasonal_notifications' as any)
          .select('dismissed_at, snoozed_until')
          .eq('user_id', user.id)
          .eq('season', season)
          .eq('year', year)
          .maybeSingle();

        const data = rawData as { dismissed_at?: string | null; snoozed_until?: string | null } | null;

        if (!error && data) {
          // Check if snoozed
          if (data.snoozed_until) {
            const snoozeDate = new Date(data.snoozed_until);
            const isStillSnoozed = snoozeDate > new Date();

            if (!isStillSnoozed) {
              // Snooze period ended, remove the record
              await supabase
                .from('calendar_seasonal_notifications' as any)
                .delete()
                .eq('user_id', user.id)
                .eq('season', season)
                .eq('year', year);
            }

            tracker.complete({ dismissed: true, snoozed: isStillSnoozed, source: 'db' });
            return isStillSnoozed;
          }

          if (isCurrentDismissal(data.dismissed_at)) {
            tracker.complete({ dismissed: true, snoozed: false, source: 'db' });
            return true;
          }
        }

        // Fall back to localStorage for backwards compatibility
        const storageKey = `calendar_seasonal_dismissal_${user.id}_${season}_${year}`;
        const stored = localStorage.getItem(storageKey);

        if (stored) {
          const localData = safeJsonParse(stored, dismissalSchema, null);
          if (!localData) return false;

          if (localData.snoozed_until) {
            const snoozeDate = new Date(localData.snoozed_until);
            const isStillSnoozed = snoozeDate > new Date();

            if (!isStillSnoozed) {
              localStorage.removeItem(storageKey);
            }

            tracker.complete({ dismissed: true, snoozed: isStillSnoozed, source: 'localStorage' });
            return isStillSnoozed;
          }

          const dismissed = isCurrentDismissal(localData.dismissed_at);
          tracker.complete({ dismissed, snoozed: false, source: 'localStorage' });
          return dismissed;
        }

        tracker.complete({ dismissed: false });
        return false;
      } catch (err) {
        tracker.fail(err);
        hookLogger.error(HOOK_NAME, 'Error checking dismissal status', err);
        return false;
      }
    },
    [user]
  );

  /** Load the user's plants with the last seasonal change each one had */
  const loadPlants = useCallback(async () => {
    if (!user) return;

    const tracker = trackOperation(HOOK_NAME, 'loadPlants');

    try {
      const { data, error } = await supabase
        .from('user_plants')
        .select(
          'id, nickname, plant_type, is_outdoor_plant, suggested_watering_days, growing_season_days, schedule_season, schedule_changed_at, created_at, watering_paused_until'
        )
        .eq('user_id', user.id);
      if (error) throw error;

      const lastSeasonal = await fetchLastSeasonalSchedules((data ?? []).map((p) => p.id));
      setPlants((data ?? []).map((p) => ({ ...p, lastSeasonal: lastSeasonal.get(p.id) ?? null })));
      tracker.complete({ plantCount: data?.length ?? 0 });
    } catch (err) {
      tracker.fail(err);
      hookLogger.error(HOOK_NAME, 'Error loading plants', err);
      setError('Failed to load plants');
    }
  }, [user]);

  /**
   * Work out which season to review, and whether the user has dismissed it
   */
  const checkSeasonChange = useCallback(async () => {
    if (!user) return;

    const tracker = trackOperation(HOOK_NAME, 'checkSeasonChange');

    try {
      setIsLoading(true);
      setError(null);

      const target = getSeasonReviewTarget(new Date(), hemisphere);
      const isDismissed = await checkDismissalStatus(target.season, target.startDate.getFullYear());
      if (!isDismissed) await loadPlants();

      setReview(target);
      setShouldShowNotification(!isDismissed);
      tracker.complete({ season: target.season, shouldShow: !isDismissed });
    } catch (err) {
      tracker.fail(err);
      hookLogger.error(HOOK_NAME, 'Error checking season change', err);
      setError('Failed to check seasonal changes');
    } finally {
      setIsLoading(false);
    }
  }, [user, hemisphere, checkDismissalStatus, loadPlants]);

  /**
   * Generate suggestions for all plants
   */
  const plantSuggestions = useMemo((): PlantSeasonalSuggestion[] => {
    if (!review) return [];

    return plants.flatMap((plant) => {
      const suggestion = getSeasonalSuggestion({
        plant,
        species: getPlantSummary(plant.plant_type),
        season: review.season,
        hemisphere,
        lastSeasonal: plant.lastSeasonal,
      });
      if (!suggestion) return [];

      return [{
        plantId: plant.id,
        plantNickname: plant.nickname,
        plantType: plant.plant_type,
        isOutdoor: plant.is_outdoor_plant || false,
        currentWateringDays: suggestion.currentDays,
        suggestedWateringDays: suggestion.suggestedDays,
        growingSeasonDays: suggestion.growingSeasonDays,
        reasoning: suggestion.reasoning,
      }];
    });
  }, [review, plants, hemisphere]);

  /**
   * Dismiss the notification for this season
   * Writes to database for cross-device sync, with localStorage as backup
   */
  const dismissNotification = useCallback(async () => {
    if (!user || !review) return;

    const tracker = trackOperation(HOOK_NAME, 'dismissNotification');

    try {
      const season = review.season;
      const year = review.startDate.getFullYear();

      // Write to database for cross-device sync
      const { error } = await supabase
        .from('calendar_seasonal_notifications' as any)
        .upsert(
          {
            user_id: user.id,
            season,
            year,
            dismissed_at: new Date().toISOString(),
            snoozed_until: null,
          },
          { onConflict: 'user_id,season,year' }
        );

      if (error) {
        hookLogger.warn(HOOK_NAME, 'DB write failed, falling back to localStorage', error);
      }

      // Also write to localStorage as backup
      const storageKey = `calendar_seasonal_dismissal_${user.id}_${season}_${year}`;
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          dismissed_at: new Date().toISOString(),
          snoozed_until: null,
        })
      );

      setShouldShowNotification(false);
      tracker.complete({ season });
    } catch (err) {
      tracker.fail(err);
      hookLogger.error(HOOK_NAME, 'Error dismissing notification', err);
      throw err;
    }
  }, [user, review]);

  /**
   * Snooze the notification for a specified number of days
   * Writes to database for cross-device sync, with localStorage as backup
   */
  const snoozeNotification = useCallback(
    async (days: number) => {
      if (!user || !review) return;

      const tracker = trackOperation(HOOK_NAME, 'snoozeNotification');

      try {
        const snoozeUntil = new Date();
        snoozeUntil.setDate(snoozeUntil.getDate() + days);

        const season = review.season;
        const year = review.startDate.getFullYear();

        // Write to database for cross-device sync
        const { error } = await supabase
          .from('calendar_seasonal_notifications' as any)
          .upsert(
            {
              user_id: user.id,
              season,
              year,
              snoozed_until: snoozeUntil.toISOString(),
            },
            { onConflict: 'user_id,season,year' }
          );

        if (error) {
          hookLogger.warn(HOOK_NAME, 'DB write failed, falling back to localStorage', error);
        }

        // Also write to localStorage as backup
        const storageKey = `calendar_seasonal_dismissal_${user.id}_${season}_${year}`;
        localStorage.setItem(
          storageKey,
          JSON.stringify({
            snoozed_until: snoozeUntil.toISOString(),
          })
        );

        setShouldShowNotification(false);
        tracker.complete({ days, snoozeUntil });
      } catch (err) {
        tracker.fail(err);
        hookLogger.error(HOOK_NAME, 'Error snoozing notification', err);
        throw err;
      }
    },
    [user, review]
  );

  /** Saves one plant's schedule for the season under review */
  const saveForSeason = useCallback(
    async (suggestion: PlantSeasonalSuggestion, days: number) => {
      if (!review) return;
      const species = getPlantSummary(suggestion.plantType);
      const customized = days !== suggestion.suggestedWateringDays;

      const { error } = await supabase
        .from('user_plants')
        .update({
          ...(customized
            ? chosenSchedule(species, days, review.season, {
                days: suggestion.currentWateringDays,
                growingSeasonDays: suggestion.growingSeasonDays,
              })
            : seasonalSchedule(species, suggestion.growingSeasonDays, review.season)),
          last_schedule_review: new Date().toISOString(),
        })
        .eq('id', suggestion.plantId);
      if (error) throw error;

      // Shown as the plant's schedule history, and tells pattern analysis when the season changed
      await supabase.from('plant_seasonal_schedules').upsert(
        {
          plant_id: suggestion.plantId,
          season: review.season,
          year: review.startDate.getFullYear(),
          watering_days: days,
          user_modified: customized,
          applied_at: new Date().toISOString(),
          weather_conditions: null,
        },
        { onConflict: 'plant_id,season,year' }
      );
    },
    [review]
  );

  /**
   * Apply a single suggestion
   */
  const applySuggestion = useCallback(
    async (plantId: string, days: number) => {
      const tracker = trackOperation(HOOK_NAME, 'applySuggestion');

      try {
        const suggestion = plantSuggestions.find((s) => s.plantId === plantId);
        if (!suggestion) throw new Error('No seasonal suggestion for this plant');
        await saveForSeason(suggestion, days);

        // The plant is done for this season
        setPlants(prev => prev.filter(p => p.id !== plantId));

        tracker.complete({ plantId, days });
      } catch (err) {
        tracker.fail(err);
        hookLogger.error(HOOK_NAME, 'Error applying suggestion', err);
        throw err;
      }
    },
    [plantSuggestions, saveForSeason]
  );

  /**
   * Apply all suggestions at once
   */
  const applyAllSuggestions = useCallback(async () => {
    const tracker = trackOperation(HOOK_NAME, 'applyAllSuggestions');

    try {
      setIsLoading(true);

      for (const suggestion of plantSuggestions) {
        await saveForSeason(suggestion, suggestion.suggestedWateringDays);
      }

      // Clear all plants so suggestions list becomes empty
      setPlants([]);

      // Dismiss the notification after applying all
      await dismissNotification();

      tracker.complete({ count: plantSuggestions.length });
    } catch (err) {
      tracker.fail(err);
      hookLogger.error(HOOK_NAME, 'Error applying all suggestions', err);
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [plantSuggestions, saveForSeason, dismissNotification]);

  /**
   * Check for season changes on mount and daily
   */
  useEffect(() => {
    if (!user) return;

    // Initial check
    checkSeasonChange();

    // Check once per day
    const interval = setInterval(
      () => {
        checkSeasonChange();
      },
      24 * 60 * 60 * 1000
    ); // 24 hours

    return () => clearInterval(interval);
  }, [user, checkSeasonChange]);

  return {
    review,
    shouldShowNotification,
    plantSuggestions,
    isLoading,
    error,
    dismissNotification,
    snoozeNotification,
    applyAllSuggestions,
    applySuggestion,
  };
}
