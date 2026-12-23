import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/integrations/supabase/client';
import { wateringPatternAnalyzer } from '@/utils/watering/patternAnalyzer';
import { useBulkPatternAnalysis } from '../useWateringPatternAnalysis';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn(), rpc: vi.fn() },
}));

vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

/** A query chain that resolves to `result` however many filters are applied */
function chain(result: { data: unknown; error: unknown }) {
  const c: Record<string, unknown> = {};
  for (const method of ['select', 'in', 'not', 'order']) c[method] = vi.fn(() => c);
  c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return c;
}

describe('useBulkPatternAnalysis', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('loads every plant with three requests and analyzes each plant with its own data', async () => {
    const latestTransition = daysAgo(20);
    const scheduleChange = daysAgo(4);
    const reviewed = daysAgo(2);
    vi.mocked(supabase.rpc).mockResolvedValue({
      data: [
        { plant_id: 'a', id: 'r1', watered_at: daysAgo(1), notes: null, record_type: 'watering' },
        { plant_id: 'a', id: 'r2', watered_at: daysAgo(8), notes: null, record_type: 'watering' },
        { plant_id: 'b', id: 'r3', watered_at: daysAgo(3), notes: null, record_type: 'watering' },
      ],
      error: null,
    } as never);
    vi.mocked(supabase.from).mockImplementation(((table: string) =>
      table === 'user_plants'
        ? chain({
            data: [
              { id: 'a', suggested_watering_days: 7, last_schedule_review: null, schedule_changed_at: null, previous_watering_days: null },
              { id: 'b', suggested_watering_days: 10, last_schedule_review: null, schedule_changed_at: scheduleChange, previous_watering_days: 7 },
              // Reviewed recently: still analyzed, and the analyzer holds its schedule suggestions
              { id: 'c', suggested_watering_days: 5, last_schedule_review: reviewed, schedule_changed_at: null, previous_watering_days: null },
            ],
            error: null,
          })
        : chain({
            data: [
              { plant_id: 'b', applied_at: latestTransition },
              { plant_id: 'b', applied_at: daysAgo(200) },
            ],
            error: null,
          })) as never);
    const analyze = vi.spyOn(wateringPatternAnalyzer, 'analyzePattern');

    const { result } = renderHook(() => useBulkPatternAnalysis(['a', 'b', 'c']));
    await waitFor(() => expect(analyze).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    expect(supabase.rpc).toHaveBeenCalledTimes(1);
    expect(supabase.rpc).toHaveBeenCalledWith('recent_watering_records', { p_plant_ids: ['a', 'b', 'c'], p_per_plant: 20 });
    expect(supabase.from).toHaveBeenCalledTimes(2);

    const byPlant = Object.fromEntries(analyze.mock.calls.map(([data]) => [data.plantId, data]));
    expect(byPlant.a.records.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(byPlant.a.suggestedDays).toBe(7);
    expect(byPlant.a.lastSeasonalTransitionDate).toBeUndefined();
    expect(byPlant.b.records.map((r) => r.id)).toEqual(['r3']);
    expect(byPlant.b.suggestedDays).toBe(10);
    // The newest transition wins
    expect(byPlant.b.lastSeasonalTransitionDate?.toISOString()).toBe(latestTransition);
    // The schedule-change inputs reach the analyzer
    expect(byPlant.a.scheduleChangedAt).toBeUndefined();
    expect(byPlant.b.scheduleChangedAt?.toISOString()).toBe(scheduleChange);
    expect(byPlant.b.previousScheduleDays).toBe(7);
    expect(byPlant.c.lastScheduleReviewAt?.toISOString()).toBe(reviewed);
  });

  it('ignores the analysis of an older plant list that finishes after the current one', async () => {
    // Home analyzes the saved plant list, then again once the list is refreshed
    const finish: Record<string, () => void> = {};
    vi.mocked(supabase.rpc).mockImplementation(((_fn: string, args: { p_plant_ids: string[] }) =>
      new Promise((resolve) => {
        finish[args.p_plant_ids.join()] = () => resolve({ data: [], error: null });
      })) as never);
    vi.mocked(supabase.from).mockImplementation(((table: string) =>
      chain({
        data: table === 'user_plants' ? ['old', 'new'].map((id) => ({ id, suggested_watering_days: 7 })) : [],
        error: null,
      })) as never);
    vi.spyOn(wateringPatternAnalyzer, 'generateInsights').mockReturnValue([{ actionable: true, severity: 'low' }] as never);

    const { result, rerender } = renderHook(({ ids }) => useBulkPatternAnalysis(ids), {
      initialProps: { ids: ['old'] },
    });
    rerender({ ids: ['old', 'new'] });
    await act(async () => finish['old,new']());
    await act(async () => finish['old']());

    expect(result.current.plantsWithSuggestions.map((p) => p.plantId)).toEqual(['old', 'new']);
    expect(result.current.isLoading).toBe(false);
  });
});
