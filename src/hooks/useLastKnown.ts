import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { LAST_KNOWN_KEY } from '@/lib/queryPersistence';

/**
 * Remembers a hook's last result across page visits and app launches, so it can start from that
 * instead of an empty state that pops to the real value once the request returns. For hooks that
 * keep their data in useState; a useQuery can opt in with `meta: { persist: true }` directly.
 *
 * Saved per user and forgotten on sign-out, along with the rest of the query cache.
 *
 * @returns the value saved when the component mounted (undefined if there's none), and a function
 *   to save a newer one
 */
export function useLastKnown<T>(name: string, userId: string | undefined) {
  const queryClient = useQueryClient();
  const [initial] = useState(() =>
    userId ? queryClient.getQueryData<T>([LAST_KNOWN_KEY, name, userId]) : undefined
  );
  const save = useCallback(
    (value: T) => {
      if (userId) queryClient.setQueryData<T>([LAST_KNOWN_KEY, name, userId], value);
    },
    [queryClient, name, userId]
  );
  return [initial, save] as const;
}
