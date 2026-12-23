import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import weatherService from '@/services/weatherService';
import { setDeviceLocationDenied } from '@/utils/weather/savedLocation';
import { useWeatherLocation } from '../useWeatherLocation';

vi.mock('@/services/weatherService', () => ({
  default: { getCurrentLocation: vi.fn(), getLocationFromInput: vi.fn() },
}));

const place = { latitude: 40.7, longitude: -74 };
const home = { enabled: true, canPrompt: true };

describe('useWeatherLocation: isUnavailable', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
  });

  it('waits for the device before giving up, then clears once it answers', async () => {
    let answer!: (value: typeof place) => void;
    vi.mocked(weatherService.getCurrentLocation).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const { result } = renderHook(() => useWeatherLocation(home));
    expect(result.current.isUnavailable).toBe(false);

    await act(async () => answer(place));
    expect(result.current.location).toEqual(place);
    expect(result.current.isUnavailable).toBe(false);
  });

  it.each(['permission_denied', 'network_error'])('is true once the request fails with %s', async (type) => {
    vi.mocked(weatherService.getCurrentLocation).mockRejectedValue({ type, message: 'no' });
    const { result } = renderHook(() => useWeatherLocation(home));
    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
  });

  it('is true from the first render when location was denied on an earlier visit', () => {
    setDeviceLocationDenied(true);
    const { result } = renderHook(() => useWeatherLocation(home));
    expect(result.current.isUnavailable).toBe(true);
    expect(weatherService.getCurrentLocation).not.toHaveBeenCalled();
  });

  it("is true when a typed location can't be looked up", async () => {
    vi.mocked(weatherService.getLocationFromInput).mockRejectedValue(new Error('not found'));
    const { result } = renderHook(() => useWeatherLocation({ ...home, manualLocation: 'Nowhereville' }));
    expect(result.current.isUnavailable).toBe(false);
    await waitFor(() => expect(result.current.isUnavailable).toBe(true));
  });

  it('is false while weather is turned off', () => {
    setDeviceLocationDenied(true);
    const { result } = renderHook(() => useWeatherLocation({ ...home, enabled: false }));
    expect(result.current.isUnavailable).toBe(false);
  });
});
