import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { act, renderHook as rtlRenderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useCareStreak } from '../useCareStreak';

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

const plants = [{ id: 'p1', suggested_watering_days: 30 }];
const wateredDaysAgo = (days: number) => ({
  data: [{ plant_id: 'p1', watered_at: new Date(Date.now() - days * 86_400_000).toISOString() }],
  error: null,
});

describe('useCareStreak', () => {
  beforeEach(() => { range.mockReset(); });

  it('keeps the last known streak when a recheck fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { result } = renderHook(() => useCareStreak());
    range.mockResolvedValueOnce(wateredDaysAgo(10));
    await act(() => result.current.checkStreak(plants));
    expect(result.current.streakDays).toBe(10);

    range.mockResolvedValueOnce({ data: null, error: new Error('offline') });
    await act(() => result.current.checkStreak(plants));
    expect(result.current.streakDays).toBe(10);
    expect(result.current.isChecking).toBe(false);
  });

  it('ignores an older check that finishes after a newer one', async () => {
    const { result } = renderHook(() => useCareStreak());
    let finishOld!: (value: unknown) => void;
    range.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; }));
    range.mockResolvedValueOnce(wateredDaysAgo(10));

    await act(async () => {
      const old = result.current.checkStreak(plants);
      await result.current.checkStreak(plants);
      finishOld(wateredDaysAgo(3));
      await old;
    });
    expect(result.current.streakDays).toBe(10);
  });

  it('starts from the last known streak on the next visit', async () => {
    const client = new QueryClient();
    const first = renderHook(() => useCareStreak(), client);
    range.mockResolvedValueOnce(wateredDaysAgo(10));
    await act(() => first.result.current.checkStreak(plants));
    first.unmount();

    expect(renderHook(() => useCareStreak(), client).result.current.streakDays).toBe(10);
  });
});
