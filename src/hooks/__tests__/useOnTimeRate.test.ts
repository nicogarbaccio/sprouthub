import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { act, renderHook as rtlRenderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useOnTimeRate } from '../useOnTimeRate';

const range = vi.hoisted(() => vi.fn());

vi.mock('@/integrations/supabase/client', () => {
  const query: Record<string, unknown> = { range };
  for (const method of ['select', 'in', 'gte', 'order']) query[method] = () => query;
  // Schedule history: none on record
  const history: Record<string, unknown> = { then: (resolve: (v: unknown) => void) => resolve({ data: [], error: null }) };
  for (const method of ['select', 'in', 'not']) history[method] = () => history;
  return { supabase: { from: (table: string) => (table === 'watering_records' ? query : history) } };
});

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));

const renderHook = <T,>(hook: () => T, client = new QueryClient()) =>
  rtlRenderHook(hook, {
    wrapper: ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children),
  });

const plants = [{ id: 'p1', suggested_watering_days: 7 }];
/** Two waterings a week apart, or two weeks apart (late) */
const watered = (onTime: boolean) => ({
  data: [onTime ? 7 : 14, 0].map((days) => ({
    plant_id: 'p1',
    watered_at: new Date(Date.now() - days * 86_400_000).toISOString(),
  })),
  error: null,
});

describe('useOnTimeRate', () => {
  beforeEach(() => { range.mockReset(); });

  it('reports the rate and the days it covers', async () => {
    const { result } = renderHook(() => useOnTimeRate());
    range.mockResolvedValueOnce(watered(true));
    await act(() => result.current.checkOnTimeRate(plants));
    expect(result.current).toMatchObject({ onTimeRate: 1, lookbackDays: 21 });
  });

  it('keeps the last known rate when a recheck fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useOnTimeRate());
    range.mockResolvedValueOnce(watered(true));
    await act(() => result.current.checkOnTimeRate(plants));

    range.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await act(() => result.current.checkOnTimeRate(plants));
    expect(result.current.onTimeRate).toBe(1);
    expect(result.current.isChecking).toBe(false);
  });

  it('ignores an older check that finishes after a newer one', async () => {
    const { result } = renderHook(() => useOnTimeRate());
    let finishOld!: (value: unknown) => void;
    range.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    range.mockResolvedValueOnce(watered(true));

    await act(async () => {
      const old = result.current.checkOnTimeRate(plants);
      await result.current.checkOnTimeRate(plants);
      finishOld(watered(false));
      await old;
    });
    expect(result.current.onTimeRate).toBe(1);
  });

  it('starts from the last known rate on the next visit', async () => {
    const client = new QueryClient();
    const first = renderHook(() => useOnTimeRate(), client);
    range.mockResolvedValueOnce(watered(true));
    await act(() => first.result.current.checkOnTimeRate(plants));
    first.unmount();

    expect(renderHook(() => useOnTimeRate(), client).result.current.onTimeRate).toBe(1);
  });
});
