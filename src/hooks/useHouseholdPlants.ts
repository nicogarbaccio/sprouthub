import { useCallback, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';
import { useAuth } from '@/contexts/AuthContext';
import { useToast } from '@/hooks/use-toast';
import { utilityToast } from '@/utils/notifications/toast';
import { useUserHouseholdMemberships } from '@/hooks/useUserHouseholdMemberships';
import { usePostponementData } from '@/hooks/usePostponementData';
import { selectActivePostponement } from '@/utils/watering/postponement';
import {
  NOT_POSTPONED,
  postponePlantWatering,
  type PostponeResult,
} from '@/utils/watering/postponeWatering';
import type { PostponeReason } from '@/utils/watering/postponeReasons';
import { isDuplicateWatering } from '@/utils/watering/recentWatering';
import { WATERING_RECORD_TYPE } from '@/utils/watering/notesPrefixes';
import { fetchOverwateringRisks, indexOverwateringRisks } from '@/utils/plants/fetchOverwateringRisks';
import type { OverwateringRisk } from '@/utils/plants/overwatering';
import { hookLogger, trackOperation } from '@/utils/hookLogging';
import { PERSISTED_QUERY_GC_TIME } from '@/lib/queryPersistence';
import { handleApiError, getErrorMessage } from '@/utils/errorHandling';
import { deduplicateByKey, getUniqueValues } from '@/utils/arrayUtils';

/**
 * Household information
 */
interface HouseholdInfo {
  id: string;
  name: string;
}

/**
 * Plant owner information
 */
interface PlantOwnerInfo {
  id: string;
  email: string;
}

/**
 * Plant with all household and watering information
 */
export interface HouseholdPlant {
  id: string;
  nickname: string;
  plant_type: string;
  image?: string;
  room?: string;
  suggested_watering_days?: number;
  latest_watering?: string;
  is_outdoor_plant?: boolean;
  household_id?: string;
  user_id: string; // Plant owner
  created_at: string;
  updated_at: string;
  // Postponement fields
  postponement_date?: string;
  postponement_notes?: string;
  last_postponement_date?: string;
  postponement_count?: number;
  // YYYY-MM-DD; while in the future, watering reminders are paused for a rest period
  watering_paused_until?: string | null;
  // Household info (populated via join)
  household?: {
    name: string;
  };
  // Plant owner info
  plant_owner?: {
    email: string;
  };
  // Whether current user owns this plant
  is_owned_by_user: boolean;
  // Computed with the plant list so every caller of this hook sees the same risk.
  overwatering_risk?: OverwateringRisk;
}

const HOOK_NAME = 'useHouseholdPlants';
const HOUSEHOLD_PLANTS_QUERY_KEY = 'household-plants';

export const useHouseholdPlants = () => {
  const { user } = useAuth();
  const { toast } = useToast();

  // Use custom hooks
  const { fetchMemberships } = useUserHouseholdMemberships();
  const { fetchPostponementsGrouped } = usePostponementData();

  /**
   * Fetches all plants (personal + household)
   */
  const fetchAllPlants = useCallback(async (): Promise<Database['public']['Views']['plants_with_watering_info']['Row'][]> => {
    if (!user) {
      hookLogger.debug(HOOK_NAME, 'No user, returning empty plants');
      return [];
    }

    const tracker = trackOperation(HOOK_NAME, 'fetchAllPlants');

    try {
      // Get household memberships
      const memberships = await fetchMemberships();
      const householdIds = memberships.map(m => m.household_id);

      hookLogger.debug(HOOK_NAME, 'Fetching plants', {
        userId: user.id,
        householdCount: householdIds.length,
      });

      // Build queries for personal and household plants
      const personalPlantsQuery = supabase
        .from('plants_with_watering_info')
        .select('*')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      const queries = [personalPlantsQuery];

      // Add household plants query if applicable
      if (householdIds.length > 0) {
        const householdPlantsQuery = supabase
          .from('plants_with_watering_info')
          .select('*')
          .in('household_id', householdIds)
          .order('created_at', { ascending: false });
        queries.push(householdPlantsQuery);
      }

      // Execute queries in parallel
      const results = await Promise.all(queries);

      // Check for errors
      const errors = results.filter(r => r.error);
      if (errors.length > 0) {
        throw errors[0].error;
      }

      // Merge and deduplicate plants
      const allPlants = results.flatMap(r => r.data || []);
      const uniquePlants = deduplicateByKey(allPlants, p => p.id);

      tracker.complete({ count: uniquePlants.length });

      return uniquePlants;
    } catch (error) {
      tracker.fail(error);
      throw error;
    }
  }, [user, fetchMemberships]);

  /**
   * Enriches plants with household, owner, and postponement data
   */
  const enrichPlantsWithData = useCallback(
    async (plantsData: Database['public']['Views']['plants_with_watering_info']['Row'][]): Promise<HouseholdPlant[]> => {
      const tracker = trackOperation(HOOK_NAME, 'enrichPlantsWithData');

      try {
        // Fetch household data
        const plantsWithHouseholds = plantsData.filter(p => p.household_id);
        let householdData: HouseholdInfo[] = [];

        if (plantsWithHouseholds.length > 0) {
          const uniqueHouseholdIds = getUniqueValues(
            plantsWithHouseholds,
            p => p.household_id
          );

          const { data: households, error: householdError } = await supabase
            .from('households')
            .select('id, name')
            .in('id', uniqueHouseholdIds);

          if (householdError) {
            hookLogger.warn(HOOK_NAME, 'Could not load household data', {
              error: householdError,
            });
          } else {
            householdData = (households || []) as HouseholdInfo[];
          }
        }

        // Fetch plant owner information
        const plantOwnerIds = getUniqueValues(plantsData, p => p.user_id);
        let plantOwnerData: PlantOwnerInfo[] = [];

        if (plantOwnerIds.length > 0) {
          try {
            const { data: ownerEmails, error: ownerError } = await supabase.rpc(
              'get_user_emails',
              { user_ids: plantOwnerIds }
            );

            if (ownerError) {
              hookLogger.warn(HOOK_NAME, 'Could not load plant owner emails', {
                error: ownerError,
              });
            } else {
              plantOwnerData = (ownerEmails || []) as PlantOwnerInfo[];
            }
          } catch (error) {
            hookLogger.warn(HOOK_NAME, 'Error fetching plant owner emails', {
              error,
            });
          }
        }

        // Fetch postponement data
        const plantIds = plantsData.map(p => p.id);
        const postponementsGrouped = await fetchPostponementsGrouped(plantIds);

        // Combine all data
        const enrichedPlants: HouseholdPlant[] = plantsData.map(plant => {
          const postponements = postponementsGrouped.get(plant.id) || [];
          // Same rule as useUserPlants: only postponements made after the last real
          // watering still apply. Without this guard the household view resurrected
          // long-resolved postponements.
          const latestPostponement = selectActivePostponement(
            postponements,
            plant.last_watered_at
          );
          const household = plant.household_id
            ? householdData.find(h => h.id === plant.household_id)
            : null;
          const plantOwner = plantOwnerData.find(o => o.id === plant.user_id);

          return {
            ...plant,
            latest_watering: plant.last_watered_at,
            postponement_date: latestPostponement?.watered_at,
            postponement_notes: latestPostponement?.notes,
            household: household ? { name: household.name } : undefined,
            plant_owner: plantOwner ? { email: plantOwner.email } : undefined,
            is_owned_by_user: plant.user_id === user?.id,
          };
        });

        tracker.complete({ count: enrichedPlants.length });

        return enrichedPlants;
      } catch (error) {
        tracker.fail(error);
        throw error;
      }
    },
    [user, fetchPostponementsGrouped]
  );

  // React Query for household plants — cached across navigations
  const {
    data: plants = [],
    isLoading: queryLoading,
    refetch,
  } = useQuery({
    queryKey: [HOUSEHOLD_PLANTS_QUERY_KEY, user?.id],
    queryFn: async (): Promise<HouseholdPlant[]> => {
      if (!user) return [];

      const mainTracker = trackOperation(HOOK_NAME, 'fetchPlants');

      try {
        const plantsData = await fetchAllPlants();
        // Both only need the plant rows, so they run side by side instead of back to back
        const [enrichedPlants, risks] = await Promise.all([
          enrichPlantsWithData(plantsData),
          fetchOverwateringRisks(plantsData),
        ]);
        mainTracker.complete({ plantCount: enrichedPlants.length });
        return enrichedPlants.map(plant => ({
          ...plant,
          overwatering_risk: risks[plant.id],
        }));
      } catch (error) {
        mainTracker.fail(error);
        hookLogger.error(HOOK_NAME, 'Failed to fetch plants', error);
        const errorMsg = getErrorMessage(
          error,
          'Failed to load plants. Please try again.'
        );
        utilityToast.error('Loading Failed', errorMsg);
        return [];
      }
    },
    enabled: !!user,
    // Saved across app launches so the list shows instantly, then refreshes
    meta: { persist: true },
    gcTime: PERSISTED_QUERY_GC_TIME,
  });

  const loading = queryLoading;

  const overwateringByPlantId = useMemo(() => indexOverwateringRisks(plants), [plants]);

  const fetchPlants = useCallback(async () => {
    await refetch();
  }, [refetch]);

  /**
   * Validates plant ownership before mutation
   */
  const validateOwnership = useCallback(
    (plantId: string): void => {
      const plant = plants.find(p => p.id === plantId);
      if (!plant) {
        throw new Error('Plant not found');
      }

      if (!plant.is_owned_by_user) {
        throw new Error(
          'You do not have permission to modify this plant. Only the plant owner can modify it.'
        );
      }
    },
    [plants]
  );

  const addPlant = async (plantData: {
    nickname: string;
    plant_type: string;
    image?: string;
    room?: string;
    suggested_watering_days: number;
    is_outdoor_plant?: boolean;
    household_id?: string;
  }) => {
    if (!user) return;

    const tracker = trackOperation(HOOK_NAME, 'addPlant');

    try {
      const { data, error } = await supabase
        .from('user_plants')
        .insert({
          ...plantData,
          user_id: user.id,
          room: plantData.room || null,
          image: plantData.image || null,
          household_id: plantData.household_id || null,
        })
        .select()
        .single();

      if (error) throw error;

      // Add initial watering record
      await supabase.from('watering_records').insert({
        plant_id: data.id,
        watered_at: new Date().toISOString(),
        record_type: WATERING_RECORD_TYPE.watering,
        notes: 'Initial watering record from plant creation',
        performed_by: user.id,
      });

      await fetchPlants();
      tracker.complete({ plantId: data.id });
      return data;
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to add plant', toast);
      throw error;
    }
  };

  const updatePlant = async (
    plantId: string,
    updates: Partial<{
      nickname: string;
      plant_type: string;
      image?: string;
      room?: string;
      suggested_watering_days: number;
      is_outdoor_plant?: boolean;
      household_id?: string;
    }>
  ) => {
    const tracker = trackOperation(HOOK_NAME, 'updatePlant');

    try {
      validateOwnership(plantId);

      const { error } = await supabase
        .from('user_plants')
        .update({
          ...updates,
          updated_at: new Date().toISOString(),
        })
        .eq('id', plantId);

      if (error) throw error;

      await fetchPlants();
      tracker.complete({ plantId });
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to update plant', toast);
      throw error;
    }
  };

  const deletePlant = async (plantId: string) => {
    const tracker = trackOperation(HOOK_NAME, 'deletePlant');

    try {
      validateOwnership(plantId);

      const { error } = await supabase
        .from('user_plants')
        .delete()
        .eq('id', plantId);

      if (error) throw error;

      await fetchPlants();
      tracker.complete({ plantId });
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to delete plant', toast);
      throw error;
    }
  };

  const addWateringRecord = async (plantId: string, notes?: string) => {
    if (!user) return;

    const tracker = trackOperation(HOOK_NAME, 'addWateringRecord');

    try {
      if (await isDuplicateWatering(plantId, new Date())) {
        utilityToast.info('Already Watered', "This plant's watering is already logged.");
        tracker.complete({ plantId, duplicate: true });
        return;
      }

      const { error } = await supabase.from('watering_records').insert({
        plant_id: plantId,
        watered_at: new Date().toISOString(),
        record_type: WATERING_RECORD_TYPE.watering,
        notes: notes || null,
        performed_by: user.id,
      });

      if (error) throw error;

      await fetchPlants();
      tracker.complete({ plantId });
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to add watering record', toast);
      throw error;
    }
  };

  /**
   * Defers a household plant's watering.
   *
   * Takes a day count rather than an absolute date, matching `usePlantActions.postponeWatering`.
   * The two previously had different signatures for the same concept, and this one also skipped
   * the already-postponed dedupe check and the `postponement_count` increment that pattern
   * analysis depends on. Both now run through the shared helper.
   */
  const postponeWatering = async (
    plantId: string,
    days: number = 1,
    reason: PostponeReason = 'not_needed'
  ): Promise<PostponeResult> => {
    if (!user) return NOT_POSTPONED;

    const tracker = trackOperation(HOOK_NAME, 'postponeWatering');

    try {
      const plant = plants.find(p => p.id === plantId);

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

      await fetchPlants();
      tracker.complete({ plantId, reason });
      // No schedule offer: household members can't all change a plant's schedule
      return { postponed: true, scheduleOffer: null };
    } catch (error) {
      tracker.fail(error);
      handleApiError(error, 'Failed to postpone watering', toast);
      throw error;
    }
  };

  return {
    plants,
    loading,
    overwateringByPlantId,
    addPlant,
    updatePlant,
    deletePlant,
    addWateringRecord,
    postponeWatering,
    refetch: fetchPlants,
  };
};
