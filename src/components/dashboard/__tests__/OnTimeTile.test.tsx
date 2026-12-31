import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HomeTiles, type HomeOnTime } from "../BentoHome";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));

const tiles = (onTime: HomeOnTime) => (
  <MemoryRouter>
    <HomeTiles
      weather={{ enabled: false, preferencesLoaded: true, locationUnavailable: false, data: null, unit: "F", isLoading: false }}
      onTime={onTime}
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

const shown = () => screen.getByTestId("on-time-tile").querySelector(".font-display")?.textContent;
const ringOffset = () =>
  Number(screen.getByTestId("on-time-tile").querySelectorAll("circle")[1].getAttribute("stroke-dashoffset"));
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });

describe("on-time tile", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("shows no number until there is enough history, then counts up from zero", () => {
    const { rerender } = render(tiles({ rate: null, lookbackDays: 0 }));
    expect(shown()).toBe("–");
    expect(screen.getByText("Builds as you water")).toBeInTheDocument();

    rerender(tiles({ rate: 0.89, lookbackDays: 78 }));
    expect(shown()).toBe("0%");
    advance(3000);
    expect(shown()).toBe("89%");
    expect(screen.getByRole("button", { name: "89% on time, last 78 days. Replay animation" })).toBeInTheDocument();
  });

  it("moves from the current number, up or down, when the rate changes", () => {
    const { rerender } = render(tiles({ rate: 0.9, lookbackDays: 21 }));
    advance(3000);

    rerender(tiles({ rate: 0.92, lookbackDays: 21 }));
    expect(shown()).toBe("90%");
    expect(ringOffset()).toBeCloseTo(289 * 0.08);
    advance(500);
    expect(shown()).toBe("92%");

    rerender(tiles({ rate: 0.85, lookbackDays: 21 }));
    expect(shown()).toBe("85%");
  });

  it("still replays from zero when tapped", () => {
    render(tiles({ rate: 0.9, lookbackDays: 21 }));
    advance(3000);
    fireEvent.click(screen.getByTestId("on-time-tile"));
    expect(shown()).toBe("0%");
    advance(3000);
    expect(shown()).toBe("90%");
  });
});
