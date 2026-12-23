/**
 * React hook for watering pattern analysis with Supabase integration
 */

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { wateringPatternAnalyzer } from '@/utils/watering/patternAnalyzer';
import {
  WateringPatternAnalysis,
  WateringPatternData,
  WateringRecordForAnalysis,
  PatternInsight,
  PatternAnalysisStats,
} from '@/types/wateringPatternTypes';
import { hookLogger } from '@/utils/hookLogging';

const HOOK_NAME = 'useWateringPatternAnalysis';

/** How much history every analysis sees, wherever it runs */
export const PATTERN_RECORDS_PER_PLANT = 20;

/**
 * Everything the analyzer needs for each plant, in three requests however many plants.
 *
 * Every place that shows care tips (plant card, post-watering tips, dashboard banner, plant
 * details, watering history) loads through here, so they all judge a plant by the same
 * history, the same schedule-change and seasonal cut-offs, and the same holds. They used to
 * load differently (10, 15 or 20 records; some without the seasonal cut-off or the review
 * cooldown), which is how a tip could reappear in one place right after it was dealt with in
 * another. Plants that couldn't be loaded are missing from the map.
 */
export async function loadPatternData(
  plantIds: string[],
  analysisDate: Date = new Date()
): Promise<Map<string, WateringPatternData>> {
  const result = new Map<string, WateringPatternData>();
  if (plantIds.length === 0) return result;

  const [recordsResult, plantsResult, seasonalResult] = await Promise.all([
    supabase.rpc('recent_watering_records', { p_plant_ids: plantIds, p_per_plant: PATTERN_RECORDS_PER_PLANT }),
    supabase
      .from('user_plants')
      .select('id, suggested_watering_days, last_schedule_review, schedule_changed_at, previous_watering_days')
      .in('id', plantIds),
    supabase
      .from('plant_seasonal_schedules')
      .select('plant_id, applied_at')
      .in('plant_id', plantIds)
      .not('applied_at', 'is', null)
      .order('applied_at', { ascending: false }),
  ]);
  if (recordsResult.error) throw recordsResult.error;
  if (plantsResult.error) throw plantsResult.error;
  if (seasonalResult.error) {
    // The seasonal cut-off refines the analysis but isn't essential to it
    hookLogger.warn(HOOK_NAME, 'Could not fetch seasonal transition dates', { error: seasonalResult.error });
  }

  // Newest first from the function, so each plant's list keeps that order
  const recordsByPlant = new Map<string, WateringRecordForAnalysis[]>();
  for (const { plant_id, ...record } of recordsResult.data ?? []) {
    const list = recordsByPlant.get(plant_id) ?? [];
    list.push(record);
    recordsByPlant.set(plant_id, list);
  }

  // Rows are newest first, so the first one seen per plant is its latest transition
  const latestTransitionByPlant = new Map<string, string>();
  for (const row of seasonalResult.data ?? []) {
    if (row.applied_at && !latestTransitionByPlant.has(row.plant_id)) {
      latestTransitionByPlant.set(row.plant_id, row.applied_at);
    }
  }

  const toDate = (value: string | null | undefined) => (value ? new Date(value) : undefined);
  for (const plant of plantsResult.data ?? []) {
    result.set(plant.id, {
      plantId: plant.id,
      records: recordsByPlant.get(plant.id) ?? [],
      suggestedDays: plant.suggested_watering_days || 7,
      analysisDate,
      lastSeasonalTransitionDate: toDate(latestTransitionByPlant.get(plant.id)),
      scheduleChangedAt: toDate(plant.schedule_changed_at),
      previousScheduleDays: plant.previous_watering_days,
      lastScheduleReviewAt: toDate(plant.last_schedule_review),
    });
  }
  return result;
}

/** Loads and analyzes one plant; null if the plant couldn't be loaded */
async function loadAndAnalyze(plantId: string): Promise<WateringPatternData & { analysis: WateringPatternAnalysis } | null> {
  const data = (await loadPatternData([plantId])).get(plantId);
  if (!data) return null;
  return { ...data, analysis: wateringPatternAnalyzer.analyzePattern(data) };
}

/** A longer schedule to offer right after the user found the soil still moist */
export interface ScheduleOffer {
  currentSchedule: number;
  suggestedSchedule: number;
  reasoning: string[];
}

/**
 * The longer schedule the analysis now supports for a plant, if any, so the postpone dialog can
 * offer it in the moment instead of leaving it for the tips badge. It is the same suggestion the
 * badge would show, from the same analysis, so the two can't disagree. Nothing is offered when
 * the user has dismissed schedule tips for this plant.
 */
export async function findLongerScheduleOffer(plantId: string): Promise<ScheduleOffer | null> {
  const [loaded, dismissed] = await Promise.all([
    loadAndAnalyze(plantId),
    supabase
      .from('dismissed_pattern_insights')
      .select('insight_type')
      .eq('user_plant_id', plantId)
      .eq('insight_type', 'schedule_adjustment')
      .limit(1),
  ]);
  if (dismissed.error) throw dismissed.error;
  if (dismissed.data?.length) return null;

  const analysis = loaded?.analysis;
  if (!analysis?.suggestedAdjustment || analysis.suggestedAdjustment <= analysis.currentSchedule) return null;

  return {
    currentSchedule: analysis.currentSchedule,
    suggestedSchedule: analysis.suggestedAdjustment,
    reasoning: analysis.adjustmentReasoning ?? [],
  };
}

interface UseWateringPatternAnalysisOptions {
  plantId?: string;
  autoRefresh?: boolean;
  /**
   * Re-runs the analysis whenever this changes (with autoRefresh). Pass whatever the analysis
   * depends on that can change while the component stays mounted, such as the schedule and
   * the last watering, so a tip that was just applied doesn't linger until a reload.
   */
  refreshKey?: string | number;
  enableRealTimeUpdates?: boolean;
}

interface UseWateringPatternAnalysisReturn {
  analysis: WateringPatternAnalysis | null;
  insights: PatternInsight[];
  stats: PatternAnalysisStats | null;
  isLoading: boolean;
  error: string | null;
  hasInsufficientData: boolean;
  refreshAnalysis: () => Promise<void>;
  analyzeMultiplePlants: (plantIds: string[]) => Promise<Map<string, WateringPatternAnalysis>>;
}

export function useWateringPatternAnalysis(
  options: UseWateringPatternAnalysisOptions = {}
): UseWateringPatternAnalysisReturn {
  const { plantId, autoRefresh = true, enableRealTimeUpdates = false, refreshKey } = options;
  const { toast } = useToast();

  const [analysis, setAnalysis] = useState<WateringPatternAnalysis | null>(null);
  const [stats, setStats] = useState<PatternAnalysisStats | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Ref to stabilize refreshAnalysis callback for real-time subscription
  const refreshAnalysisRef = useRef<() => Promise<void>>();

  // Generate insights from current analysis
  const insights = useMemo(() => {
    if (!analysis) return [];
    return wateringPatternAnalyzer.generateInsights(analysis);
  }, [analysis]);

  // Check if we have insufficient data
  const hasInsufficientData = useMemo(() => {
    return analysis?.confidence === 'low' && analysis.reasoning.some(r => r.includes('Need at least'));
  }, [analysis]);

  /**
   * Perform pattern analysis for a single plant
   */
  const analyzePatternForPlant = useCallback(async (targetPlantId: string): Promise<WateringPatternAnalysis> => {
    const loaded = await loadAndAnalyze(targetPlantId);
    if (!loaded) throw new Error('Failed to fetch plant details');
    return loaded.analysis;
  }, []);

  /**
   * Refresh analysis for current plant
   */
  const refreshAnalysis = useCallback(async () => {
    if (!plantId) return;

    setIsLoading(true);
    setError(null);

    try {
      const loaded = await loadAndAnalyze(plantId);
      if (!loaded) throw new Error('Failed to fetch plant details');

      setAnalysis(loaded.analysis);
      setStats(wateringPatternAnalyzer.getAnalysisStats(loaded.records, loaded.analysisDate));
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : 'Failed to analyze watering pattern';
      setError(errorMessage);
      toast({
        title: 'Analysis Error',
        description: errorMessage,
        variant: 'destructive',
      });
    } finally {
      setIsLoading(false);
    }
  }, [plantId, toast]);

  // Update ref when refreshAnalysis changes
  useEffect(() => {
    refreshAnalysisRef.current = refreshAnalysis;
  }, [refreshAnalysis]);

  /**
   * Analyze multiple plants at once
   */
  const analyzeMultiplePlants = useCallback(async (plantIds: string[]): Promise<Map<string, WateringPatternAnalysis>> => {
    const results = new Map<string, WateringPatternAnalysis>();

    try {
      const analyses = await Promise.allSettled(
        plantIds.map(id => analyzePatternForPlant(id))
      );

      plantIds.forEach((id, index) => {
        const result = analyses[index];
        if (result.status === 'fulfilled') {
          results.set(id, result.value);
        } else {
          hookLogger.error(HOOK_NAME, `Failed to analyze pattern for plant ${id}`, result.reason);
        }
      });
    } catch (err) {
      hookLogger.error(HOOK_NAME, 'Error analyzing multiple plants:', err);
      toast({
        title: 'Bulk Analysis Error',
        description: 'Failed to analyze some plants',
        variant: 'destructive',
      });
    }

    return results;
  }, [analyzePatternForPlant, toast]);

  /**
   * Set up real-time updates for watering records
   */
  useEffect(() => {
    if (!enableRealTimeUpdates || !plantId) return;

    const subscription = supabase
      .channel(`watering_records_${plantId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'watering_records',
          filter: `plant_id=eq.${plantId}`,
        },
        () => {
          // Refresh analysis when new watering record is added
          if (autoRefresh) {
            refreshAnalysisRef.current?.();
          }
        }
      )
      .subscribe();

    return () => {
      subscription.unsubscribe();
    };
  }, [plantId, enableRealTimeUpdates, autoRefresh]); // refreshAnalysis accessed via ref to prevent re-subscription

  /**
   * Load on mount, and again whenever refreshKey says the inputs changed
   */
  useEffect(() => {
    if (plantId && autoRefresh) {
      refreshAnalysis();
    }
  }, [plantId, autoRefresh, refreshAnalysis, refreshKey]);

  /**
   * Clear analysis when plantId changes
   */
  useEffect(() => {
    if (!plantId) {
      setAnalysis(null);
      setStats(null);
      setError(null);
    }
  }, [plantId]);

  return {
    analysis,
    insights,
    stats,
    isLoading,
    error,
    hasInsufficientData,
    refreshAnalysis,
    analyzeMultiplePlants,
  };
}

/**
 * Simplified hook for quick pattern analysis without state management
 */
export function useQuickPatternAnalysis() {
  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const analyzeQuick = useCallback(async (
    plantId: string
  ): Promise<WateringPatternAnalysis | null> => {
    setIsAnalyzing(true);
    
    try {
      // Same inputs as every other tips surface, including the schedule-change cut-off and
      // holds; this one used to skip them, so a tip could pop up right after a change.
      return (await loadAndAnalyze(plantId))?.analysis ?? null;
    } catch (error) {
      hookLogger.error(HOOK_NAME, 'Quick analysis error:', error);
      return null;
    } finally {
      setIsAnalyzing(false);
    }
  }, []);

  return {
    analyzeQuick,
    isAnalyzing,
  };
}

/**
 * Hook for bulk analysis of multiple plants to detect pending suggestions
 */
export function useBulkPatternAnalysis(plantIds: string[]) {
  const [plantsWithSuggestions, setPlantsWithSuggestions] = useState<
    Array<{ plantId: string; insights: PatternInsight[]; analysis: WateringPatternAnalysis }>
  >([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stabilize plantIds to prevent infinite re-renders - create a stable string representation
  const plantIdsKey = useMemo(() => plantIds.join(','), [plantIds]);

  // The list can change while an analysis runs (saved plants, then refreshed ones). Only the
  // latest counts, or a slow older one would drop suggestions for plants it didn't know about
  const latestRun = useRef(0);

  const analyzePlants = useCallback(async () => {
    const run = ++latestRun.current;
    if (plantIds.length === 0) {
      setPlantsWithSuggestions([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    setError(null);

    try {
      // Three requests for all plants together, rather than three per plant
      const dataByPlant = await loadPatternData(plantIds);
      if (run !== latestRun.current) return;

      const results = await Promise.allSettled(
        plantIds.map(async (plantId) => {
          const analysisData = dataByPlant.get(plantId);
          if (!analysisData) return null;

          // Holds (recent seasonal review, recent schedule change) are applied by the analyzer,
          // the same as everywhere else tips are shown
          const analysis = wateringPatternAnalyzer.analyzePattern(analysisData);
          const insights = wateringPatternAnalyzer.generateInsights(analysis);

          // Only include plants with actionable insights
          const actionableInsights = insights.filter(insight => insight.actionable);
          if (actionableInsights.length > 0) {
            return { plantId, insights: actionableInsights, analysis };
          }

          return null;
        })
      );

      const validResults = results
        .filter((result): result is PromiseFulfilledResult<{ plantId: string; insights: PatternInsight[]; analysis: WateringPatternAnalysis }> =>
          result.status === 'fulfilled' && result.value !== null
        )
        .map(result => result.value);

      setPlantsWithSuggestions(validResults);
    } catch (err) {
      if (run !== latestRun.current) return;
      const errorMessage = err instanceof Error ? err.message : 'Failed to analyze plants';
      setError(errorMessage);
      hookLogger.error(HOOK_NAME, 'Bulk analysis error:', err);
    } finally {
      if (run === latestRun.current) setIsLoading(false);
    }
  }, [plantIdsKey, plantIds]);

  useEffect(() => {
    analyzePlants();
  }, [plantIdsKey]);

  const totalSuggestions = plantsWithSuggestions.reduce(
    (sum, plant) => sum + plant.insights.length,
    0
  );

  const highPrioritySuggestions = plantsWithSuggestions.reduce(
    (sum, plant) => sum + plant.insights.filter(insight => insight.severity === 'high').length,
    0
  );

  return {
    plantsWithSuggestions,
    totalSuggestions,
    highPrioritySuggestions,
    isLoading,
    error,
    refreshAnalysis: analyzePlants,
  };
}