import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HomeTiles, type HomeStreak } from "../BentoHome";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));

const tiles = (streak: HomeStreak) => (
  <MemoryRouter>
    <HomeTiles
      weather={{ enabled: false, preferencesLoaded: true, locationUnavailable: false, data: null, unit: "F", isLoading: false }}
      streak={streak}
      hasPlants
      dueCount={0}
      dueNames={[]}
      wateredToday={0}
      nextUp={null}
      onWaterAll={() => {}}
      attention={{ mostOverdue: null, overdueCount: 0, readyToFeed: [], unscheduled: [], dueThisWeek: 0 }}
    />
  </MemoryRouter>
);

const shownDays = () =>
  Number(screen.getByTestId("care-streak-tile").querySelector(".font-display")?.textContent);
const ringOffset = () =>
  Number(screen.getByTestId("care-streak-tile").querySelectorAll("circle")[1].getAttribute("stroke-dashoffset"));
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe("care streak tile", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("counts up from zero when the streak first loads", () => {
    const { rerender } = render(tiles({ days: 0, onTimeRate: null, lookbackDays: 0 }));
    rerender(tiles({ days: 28, onTimeRate: 0.9, lookbackDays: 21 }));
    expect(shownDays()).toBe(0);
    advance(3000);
    expect(shownDays()).toBe(28);
  });

  it("holds the number and ring when a watering changes only the on-time rate", () => {
    const { rerender } = render(tiles({ days: 28, onTimeRate: 0.9, lookbackDays: 21 }));
    advance(3000);

    rerender(tiles({ days: 28, onTimeRate: 0.92, lookbackDays: 21 }));
    for (let i = 0; i < 30; i++) {
      expect(shownDays()).toBe(28);
      expect(ringOffset()).toBeCloseTo(289 * 0.08);
      advance(50);
    }
  });

  it("continues from the current number when the streak grows", () => {
    const { rerender } = render(tiles({ days: 28, onTimeRate: 0.9, lookbackDays: 21 }));
    advance(3000);
    rerender(tiles({ days: 29, onTimeRate: 0.9, lookbackDays: 21 }));
    expect(shownDays()).toBe(28);
    advance(100);
    expect(shownDays()).toBe(29);
  });

  it("still replays from zero when tapped", () => {
    render(tiles({ days: 28, onTimeRate: 0.9, lookbackDays: 21 }));
    advance(3000);
    fireEvent.click(screen.getByTestId("care-streak-tile"));
    expect(shownDays()).toBe(0);
    advance(3000);
    expect(shownDays()).toBe(28);
  });
});
