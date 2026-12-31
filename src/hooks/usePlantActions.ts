import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { utilityToast, plantToast, fertilizationToast, restToast } from '@/utils/notifications/toast';
import { getPlantSummary } from '@/data/plantSummaries';
import { getSeason, resolveHemisphereFromEnvironment } from '@/utils/season';
import { DEFAULT_WATERING_DAYS, parseDateOnly } from '@/utils/watering/schedule';
import { saveChosenSchedule } from '@/utils/watering/saveSchedule';
import { newPlantSchedule } from '@/utils/watering/seasonalInterval';
import { hookLogger, trackOperation } from '@/utils/hookLogging';
import { handleApiError } from '@/utils/errorHandling';
import { WATERING_RECORD_TYPE } from '@/utils/watering/notesPrefixes';
import {
  NOT_POSTPONED,
  postponePlantWatering,
  type PostponeResult,
} from '@/utils/watering/postponeWatering';
import type { PostponeReason } from '@/utils/watering/postponeReasons';
import { findLongerScheduleOffer } from '@/hooks/useWateringPatternAnalysis';
import { isDuplicateWatering } from '@/utils/watering/recentWatering';
import type { UserPlant } from '@/hooks/useUserPlants';
import { markJustWatered } from '@/hooks/useJustWatered';

const HOOK_NAME = 'usePlantActions';

/**
 * The longer schedule to offer after a postpone, if the soil was still moist and the analysis
 * now supports one. Failure only loses the offer; the postpone itself has already succeeded.
 */
export async function offerAfterPostpone(plantId: string, reason: PostponeReason) {
  if (reason !== 'not_needed') return null;
  try {
    return await findLongerScheduleOffer(plantId);
  } catch (error) {
    hookLogger.warn(HOOK_NAME, 'Could not check for a schedule offer after postponing', { plantId, error });
    return null;
  }
}

interface UsePlantActionsParams {
  plants: UserPlant[];
  setPlants: React.Dispatch<React.SetStateAction<UserPlant[]>>;
  fetchPlants: () => Promise<void>;
  user: { id: string } | null;
}

export const usePlantActions = ({
  plants,
  setPlants,
  fetchPlants,
  user,
}: UsePlantActionsParams) => {
  const { toast } = useToast();

  const addPlant = async (plantData: {
    nickname: string;
    plant_type: string;
    image?: string;
    image_source?: string;
    room?: string;
    suggested_watering_days?: number;
    last_watered_date?: string;
    is_outdoor_plant?: boolean;
    household_id?: string;
    alternative_names?: string[];
  }) => {
    if (!user) return false;

    const tracker = trackOperation(HOOK_NAME, 'addPlant');

    try {
      // First, insert the plant
      const { data: plantResult, error: plantError } = await supabase
        .from('user_plants')
        .insert({
          nickname: plantData.nickname,
          plant_type: plantData.plant_type,
          image: plantData.image,
          image_source: plantData.image_source,
          room: plantData.room,
          ...newPlantSchedule(
            getPlantSummary(plantData.plant_type),
            plantData.suggested_watering_days ?? DEFAULT_WATERING_DAYS,
            getSeason(new Date(), resolveHemisphereFromEnvironment().hemisphere)
          ),
          is_outdoor_plant: plantData.is_outdoor_plant || false,
          household_id: plantData.household_id || null,
          alternative_names: plantData.alternative_names || [],
          user_id: user.id,
        })
        .select()
        .single();

      if (plantError) throw plantError;

      // If a last watered date was provided, create a watering record
      if (plantData.last_watered_date && plantResult) {
        const { error: wateringError } = await supabase
          .from('watering_records')
          .insert({
            plant_id: plantResult.id,
            watered_at: plantData.last_watered_date,
            notes: 'Initial watering record from plant creation',
            record_type: WATERING_RECORD_TYPE.watering,
            performed_by: user.id,
          });

        if (wateringError) {
          hookLogger.warn(HOOK_NAME, 'Error creating initial watering record', {
            error: wateringError,
          });
          // Don't fail the plant creation if watering record fails
        }
      }

      plantToast.added(plantData.nickname);

      await fetchPlants();
      tracker.complete({ plantId: plantResult.id });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to add plant', toast);
      return false;
    }
  };

  const checkOverwatering = async (_plantId: string) => {
    // Overwatering check disabled
    return;
  };

  /**
   * Records a watering for a plant.
   *
   * @param plantId - plant to water
   * @param notes - optional notes, which may carry a health-observation prefix
   * @param wateredAt - when the watering actually happened. Defaults to now. Pass this
   *   when the user is backdating via "I already watered this" so the recorded interval
   *   reflects reality — pattern analysis and analytics derive schedules from these
   *   timestamps, so silently substituting "now" corrupts the plant's history.
   */
  const waterPlant = async (plantId: string, notes?: string, wateredAt?: Date) => {
    if (!user) return false;

    const tracker = trackOperation(HOOK_NAME, 'waterPlant');

    try {
      // Get plant name for the journal entry before updating
      const plant = plants.find(p => p.id === plantId);
      const plantName = plant?.nickname || 'Plant';

      // Optimistically update the UI
      const wateringDate = (wateredAt ?? new Date()).toISOString();
      setPlants(prevPlants =>
        prevPlants.map(p =>
          p.id === plantId
            ? {
              ...p,
              latest_watering: wateringDate,
              // Clear postponement since we're watering
              postponement_date: undefined,
              postponement_notes: undefined,
            }
            : p
        )
      );
      // Confirm on the plant itself; a failed save surfaces through the error toast below
      markJustWatered(plantId);

      if (await isDuplicateWatering(plantId, new Date(wateringDate))) {
        utilityToast.info('Already Watered', `${plantName}'s watering is already logged.`);
        await fetchPlants();
        tracker.complete({ plantId, duplicate: true });
        return false;
      }

      // Reset postponement_count — the user has now watered, so the streak of
      // "plant didn't need water" decisions is resolved.
      // Note: past postponement watering_records are preserved for analytics history.
      const { error: resetCountError } = await supabase
        .from('user_plants')
        .update({ postponement_count: 0, last_postponement_date: null })
        .eq('id', plantId);

      if (resetCountError) {
        hookLogger.warn(HOOK_NAME, 'Could not reset postponement_count', {
          error: resetCountError,
        });
        // Non-fatal — watering_records is the source of truth for analysis
      }

      // A postponement still pending when the plant is watered is left in place. It is resolved
      // by the watering because it was *made* before it (selectActivePostponement and the on-time
      // rate go by created_at), and it is evidence pattern analysis needs: "check again in 3
      // days" followed by watering the next day still means the soil was moist when checked.
      // Deleting it, as this used to, also lost that evidence.

      // Create the actual watering record
      const { error } = await supabase
        .from('watering_records')
        .insert({
          plant_id: plantId,
          watered_at: wateringDate,
          notes: notes || null,
          record_type: WATERING_RECORD_TYPE.watering,
          performed_by: user.id,
        });

      if (error) throw error;

      // Create a journal entry so the watering appears in the plant journal
      await supabase
        .from('plant_journal_entries')
        .insert({
          plant_id: plantId,
          user_id: user.id,
          title: 'Watered',
          content: notes ? `Watered ${plantName}. Notes: ${notes}` : `Watered ${plantName}.`,
          mood: null,
          entry_date: wateringDate,
        });

      // Check overwatering risk for this plant and notify if needed
      await checkOverwatering(plantId);

      // Fetch fresh data in the background to ensure accuracy
      await fetchPlants();
      tracker.complete({ plantId });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to record watering', toast);
      // Revert optimistic update on error
      await fetchPlants();
      return false;
    }
  };

  /**
   * Defers a plant's watering.
   *
   * @param plantId - plant to postpone
   * @param days - how many days to defer, defaulting to 1. Rain delay suggests 1–3 days
   *   depending on forecast probability, and postponement is the only mechanism that moves a
   *   due date, so it has to be able to express more than "tomorrow".
   * @param reason - why the user is holding off. Only `not_needed` counts toward a longer
   *   schedule, and only then is a schedule offer looked up.
   */
  const postponeWatering = async (
    plantId: string,
    days: number = 1,
    reason: PostponeReason = 'not_needed'
  ): Promise<PostponeResult> => {
    if (!user) return NOT_POSTPONED;

    const tracker = trackOperation(HOOK_NAME, 'postponeWatering');

    try {
      // Get plant name for toast
      const plant = plants.find(p => p.id === plantId);
      const plantName = plant?.nickname || 'Plant';

      const outcome = await postponePlantWatering({
        plantId,
        userId: user.id,
        days,
        reason,
        currentPostponementCount: plant?.postponement_count,
      });

      if (outcome.status === 'already_postponed') {
        utilityToast.info(
          'Already Postponed',
          "This plant's watering is already postponed"
        );
        tracker.complete({ plantId, alreadyPostponed: true });
        return NOT_POSTPONED;
      }

      // Optimistically update the UI
      setPlants(prevPlants =>
        prevPlants.map(p =>
          p.id === plantId
            ? {
              ...p,
              postponement_date: outcome.postponementDate,
              postponement_notes: outcome.notes,
            }
            : p
        )
      );

      utilityToast.info(
        'Watering Postponed',
        outcome.days === 1
          ? `${plantName} watering pushed to tomorrow`
          : `${plantName} watering pushed out ${outcome.days} days`
      );

      // Fetch fresh data to ensure accuracy, and see whether a longer schedule is now supported
      const [, scheduleOffer] = await Promise.all([fetchPlants(), offerAfterPostpone(plantId, reason)]);
      tracker.complete({ plantId, reason });
      return { postponed: true, scheduleOffer };
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to postpone watering', toast);
      // Revert optimistic update on error
      await fetchPlants();
      return NOT_POSTPONED;
    }
  };

  const updatePlantSchedule = async (plantId: string, newSchedule: number) => {
    const tracker = trackOperation(HOOK_NAME, 'updatePlantSchedule');

    try {
      hookLogger.debug(HOOK_NAME, 'Updating plant watering schedule', {
        plantId,
        newSchedule,
      });

      await saveChosenSchedule(plantId, newSchedule);

      utilityToast.info(
        'Schedule Updated',
        `Watering schedule changed to every ${newSchedule} day${newSchedule === 1 ? '' : 's'}`
      );

      await fetchPlants();
      tracker.complete({ plantId, newSchedule });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to update watering schedule', toast);
      return false;
    }
  };

  /**
   * Records a fertilization for a plant.
   *
   * Writes an append-only row to `fertilization_records` rather than overwriting a single
   * timestamp on `user_plants`, so intervals can be derived, history is auditable, and
   * household members don't clobber each other.
   *
   * @param date - when the fertilization happened. Defaults to now.
   * @param fertilizerType - optionally what was applied
   */
  const logFertilization = async (
    plantId: string,
    date?: Date,
    fertilizerType?: string
  ): Promise<boolean> => {
    if (!user) return false;

    const tracker = trackOperation(HOOK_NAME, 'logFertilization');

    try {
      const plant = plants.find(p => p.id === plantId);
      const plantName = plant?.nickname || 'Plant';
      const fertilizedDate = (date ?? new Date()).toISOString();

      // Optimistic update
      setPlants(prev =>
        prev.map(p =>
          p.id === plantId ? { ...p, last_fertilized_at: fertilizedDate } : p
        )
      );

      const { error } = await supabase
        .from('fertilization_records')
        .insert({
          plant_id: plantId,
          fertilized_at: fertilizedDate,
          fertilizer_type: fertilizerType ?? null,
          performed_by: user.id,
        });

      if (error) throw error;

      // Create a journal entry so the fertilization appears in the plant journal
      await supabase
        .from('plant_journal_entries')
        .insert({
          plant_id: plantId,
          user_id: user.id,
          title: 'Fertilized',
          content: `Fertilization logged for ${plantName}.`,
          mood: null,
          entry_date: fertilizedDate,
        });

      fertilizationToast.recorded(plantName);
      await fetchPlants();
      tracker.complete({ plantId });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to log fertilization', toast);
      await fetchPlants();
      return false;
    }
  };

  /**
   * Pauses watering reminders until a date (YYYY-MM-DD) for a rest period, or resumes them
   * with `null`. While paused the plant is never due or overdue; see calculateWateringSchedule.
   */
  const setWateringPause = async (plantId: string, until: string | null) => {
    const tracker = trackOperation(HOOK_NAME, 'setWateringPause');
    const plantName = plants.find(p => p.id === plantId)?.nickname || 'Plant';

    // Optimistic, so the status and banners update immediately
    setPlants(prev => prev.map(p => (p.id === plantId ? { ...p, watering_paused_until: until } : p)));

    try {
      const { error } = await supabase
        .from('user_plants')
        .update({ watering_paused_until: until, updated_at: new Date().toISOString() })
        .eq('id', plantId);

      if (error) throw error;

      const untilDate = parseDateOnly(until);
      if (untilDate) {
        restToast.paused(
          plantName,
          untilDate.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
        );
      } else {
        restToast.resumed(plantName);
      }

      await fetchPlants();
      tracker.complete({ plantId, paused: Boolean(until) });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, until ? 'Failed to pause watering reminders' : 'Failed to resume watering reminders', toast);
      await fetchPlants();
      return false;
    }
  };

  const deletePlant = async (plantId: string) => {
    const tracker = trackOperation(HOOK_NAME, 'deletePlant');

    try {
      const { error } = await supabase
        .from('user_plants')
        .delete()
        .eq('id', plantId);

      if (error) throw error;

      // Get plant name before it's deleted
      const plant = plants.find(p => p.id === plantId);
      const plantName = plant?.nickname || 'Plant';

      plantToast.deleted(plantName);

      await fetchPlants();
      tracker.complete({ plantId });
      return true;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to delete plant', toast);
      return false;
    }
  };

  return {
    addPlant,
    waterPlant,
    postponeWatering,
    updatePlantSchedule,
    deletePlant,
    checkOverwatering,
    logFertilization,
    setWateringPause,
  };
};
