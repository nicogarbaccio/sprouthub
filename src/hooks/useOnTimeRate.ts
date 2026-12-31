import { useState, useCallback, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';
import { useLastKnown } from '@/hooks/useLastKnown';
import { computeOnTimeRate, type CareRecord, type OnTimePlant, type PlantScheduleHistory } from '@/utils/watering/onTimeRate';

interface OnTimeResult {
  /** Share of recent waterings that were on time, 0–1. Null without enough history. */
  onTimeRate: number | null;
  /** How many days `onTimeRate` covers, so the UI can say so */
  lookbackDays: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How far back to load, so the watering before the first one counted is almost always included */
const FETCH_WINDOW_DAYS = 365;

/** Supabase caps a response at 1000 rows by default, so larger histories are paged */
const PAGE_SIZE = 1000;

const EMPTY_RESULT: OnTimeResult = { onTimeRate: null, lookbackDays: 0 };

async function fetchRecords(plantIds: string[], since: Date): Promise<CareRecord[]> {
  const rows: CareRecord[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await supabase
      .from('watering_records')
      .select('plant_id, watered_at, record_type, created_at')
      .in('plant_id', plantIds)
      .gte('watered_at', since.toISOString())
      .order('watered_at', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

/** Past schedules and rests, so old waterings are judged by the schedule they were made under */
async function fetchHistory(plantIds: string[]): Promise<Record<string, PlantScheduleHistory>> {
  const [plants, seasonal] = await Promise.all([
    supabase
      .from('user_plants')
      .select('id, schedule_changed_at, previous_watering_days, watering_paused_until')
      .in('id', plantIds),
    supabase
      .from('plant_seasonal_schedules')
      .select('plant_id, watering_days, applied_at')
      .in('plant_id', plantIds)
      .not('applied_at', 'is', null),
  ]);
  if (plants.error) throw plants.error;
  if (seasonal.error) throw seasonal.error;
  return Object.fromEntries(
    (plants.data ?? []).map(({ id, ...plant }) => [
      id,
      { ...plant, seasonal: (seasonal.data ?? []).filter((row) => row.plant_id === id) },
    ])
  );
}

/**
 * The user's on-time rate, from actual watering records rather than the current snapshot. See
 * `computeOnTimeRate` for what counts as on time.
 */
export const useOnTimeRate = () => {
  const { user } = useAuth();
  const [lastKnown, saveLastKnown] = useLastKnown<OnTimeResult>('on-time-rate', user?.id);
  const [result, setResult] = useState<OnTimeResult>(lastKnown ?? EMPTY_RESULT);
  const [isChecking, setIsChecking] = useState(false);

  useEffect(() => {
    if (result !== EMPTY_RESULT) saveLastKnown(result);
  }, [result, saveLastKnown]);

  // Watering triggers overlapping checks (optimistic update, then refetch); only the latest counts
  const latestCheck = useRef(0);

  const checkOnTimeRate = useCallback(async (plants: OnTimePlant[]): Promise<void> => {
    const check = ++latestCheck.current;

    if (plants.length === 0) {
      setResult(EMPTY_RESULT);
      setIsChecking(false);
      return;
    }

    setIsChecking(true);

    try {
      const now = Date.now();
      // The on-time rate covers roughly the last few waterings of the slowest plant
      const maxSchedule = Math.max(...plants.map(p => p.suggested_watering_days ?? 7));
      const lookbackDays = Math.min(90, maxSchedule * 3);

      const plantIds = plants.map(p => p.id);
      const [records, history] = await Promise.all([
        fetchRecords(plantIds, new Date(now - FETCH_WINDOW_DAYS * DAY_MS)),
        fetchHistory(plantIds),
      ]);

      if (check !== latestCheck.current) return;

      setResult({
        onTimeRate: computeOnTimeRate(plants, records, now, now - lookbackDays * DAY_MS, history),
        lookbackDays,
      });
    } catch (error) {
      // Keep the last known rate; a failed recheck says nothing about it
      console.error('useOnTimeRate: Failed to check the on-time rate', error);
    } finally {
      if (check === latestCheck.current) setIsChecking(false);
    }
  }, []);

  return {
    ...result,
    isChecking,
    checkOnTimeRate,
  };
};
