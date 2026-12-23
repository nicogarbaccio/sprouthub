import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStoredUser } from '../storedSession';

const KEY = 'sb-myproject-auth-token';

describe('getStoredUser', () => {
  beforeEach(() => { vi.stubEnv('VITE_SUPABASE_URL', 'https://myproject.supabase.co'); });
  afterEach(() => { vi.unstubAllEnvs(); localStorage.clear(); });

  it("returns the saved session's user", () => {
    localStorage.setItem(KEY, JSON.stringify({ refresh_token: 'r', user: { id: 'u1' } }));
    expect(getStoredUser()?.id).toBe('u1');
  });

  it.each([
    ['nothing saved', null],
    ['corrupt data', '{oops'],
    ['no user', JSON.stringify({ refresh_token: 'r' })],
    ['no way to refresh the session', JSON.stringify({ user: { id: 'u1' } })],
  ])('returns null with %s', (_name, value) => {
    if (value) localStorage.setItem(KEY, value);
    expect(getStoredUser()).toBeNull();
  });
});
