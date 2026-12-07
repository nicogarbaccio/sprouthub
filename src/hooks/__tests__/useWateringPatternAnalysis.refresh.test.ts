import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { supabase } from '@/integrations/supabase/client';
import { useWateringPatternAnalysis } from '../useWateringPatternAnalysis';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn(), rpc: vi.fn() },
}));

// Stable across renders, like the real module-level toast; a fresh fn each render would
// change refreshAnalysis's identity and re-run the load effect forever
vi.mock('@/hooks/use-toast', () => {
  const toast = vi.fn();
  return { useToast: () => ({ toast }) };
});

const DAY = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** A query chain that resolves to `result` however many filters are applied */
function chain(result: { data: unknown; error: unknown }) {
  const c: Record<string, unknown> = {};
  for (const method of ['select', 'in', 'not', 'order']) c[method] = vi.fn(() => c);
  c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return c;
}

/** The stored plant, which the tests change between renders as the app would */
let stored: { suggested_watering_days: number; schedule_changed_at: string | null; previous_watering_days: number | null };

/**
 * Six waterings five days apart, the last two logged as healthy late waterings: on a 3-day
 * schedule that earns a "extend to 5 days" tip; on 5 days it earns none.
 */
const records = Array.from({ length: 6 }, (_, i) => ({
  plant_id: 'p1',
  id: `r${i}`,
  watered_at: daysAgo(1 + i * 5),
  notes: i < 2 ? 'LATE_HEALTHY: fine' : null,
  record_type: 'watering',
}));

describe('useWateringPatternAnalysis refreshKey', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    stored = { suggested_watering_days: 3, schedule_changed_at: null, previous_watering_days: null };
    vi.mocked(supabase.rpc).mockImplementation((() => Promise.resolve({ data: records, error: null })) as never);
    vi.mocked(supabase.from).mockImplementation(((table: string) =>
      table === 'user_plants'
        ? chain({ data: [{ id: 'p1', last_schedule_review: null, ...stored }], error: null })
        : chain({ data: [], error: null })) as never);
  });

  it('re-analyzes when the key changes, so an applied tip goes away without a reload', async () => {
    const { result, rerender } = renderHook(
      ({ refreshKey }) => useWateringPatternAnalysis({ plantId: 'p1', refreshKey }),
      { initialProps: { refreshKey: '3|' } }
    );

    await waitFor(() =>
      expect(result.current.insights.find((i) => i.type === 'schedule_adjustment')?.suggestion?.suggestedSchedule).toBe(5)
    );
    expect(supabase.rpc).toHaveBeenCalledTimes(1);

    // The tip is applied: the stored schedule changes and the caller's key with it
    stored = { suggested_watering_days: 5, schedule_changed_at: new Date().toISOString(), previous_watering_days: 3 };
    rerender({ refreshKey: '5|' });

    await waitFor(() => expect(supabase.rpc).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.analysis?.currentSchedule).toBe(5));
    expect(result.current.insights.filter((i) => i.suggestion)).toEqual([]);
  });

  it('does not reload when re-rendered with the same key', async () => {
    const { result, rerender } = renderHook(
      ({ refreshKey }) => useWateringPatternAnalysis({ plantId: 'p1', refreshKey }),
      { initialProps: { refreshKey: '3|' } }
    );
    await waitFor(() => expect(result.current.analysis).not.toBeNull());

    rerender({ refreshKey: '3|' });
    rerender({ refreshKey: '3|' });

    // Give any stray effect a chance to fire
    await new Promise((r) => setTimeout(r, 20));
    expect(supabase.rpc).toHaveBeenCalledTimes(1);
  });
});
