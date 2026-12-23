import type { User } from '@supabase/supabase-js';

/**
 * The signed-in user saved on this device, read without waiting for Supabase.
 *
 * `supabase.auth.getSession()` is async even when the session is already in localStorage, so
 * waiting for it left every launch blank for a moment. This only decides what to draw first:
 * requests still go through the Supabase client, which refreshes or rejects the real session.
 */
export function getStoredUser(): User | null {
  try {
    // supabase-js's default storage key: sb-<project ref>-auth-token
    const projectRef = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0];
    const raw = window.localStorage.getItem(`sb-${projectRef}-auth-token`);
    const session = raw ? JSON.parse(raw) : null;
    return session?.refresh_token && session.user?.id ? session.user : null;
  } catch {
    return null;
  }
}
