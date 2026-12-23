import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { HomeTiles, type HomeWeather } from "../BentoHome";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn() } }));

const renderTile = (weather: Partial<HomeWeather>) =>
  render(
    <MemoryRouter>
      <HomeTiles
        weather={{
          enabled: true,
          preferencesLoaded: true,
          locationUnavailable: false,
          data: null,
          unit: "F",
          isLoading: false,
          ...weather,
        }}
        streak={{ days: 0, onTimeRate: null, lookbackDays: 0 }}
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

describe("weather tile", () => {
  it("asks for a location when there's none to check", () => {
    renderTile({ locationUnavailable: true });
    expect(screen.getByRole("link", { name: "Set your location" })).toHaveAttribute("href", "/settings?tab=weather");
    expect(screen.queryByText(/Checking the weather/)).toBeNull();
  });

  it("shows it's checking while a location or forecast is on its way", () => {
    renderTile({});
    expect(screen.getByText(/Checking the weather/)).toBeInTheDocument();
  });

  it("asks to turn weather on, not for a location, when weather is off", () => {
    renderTile({ enabled: false });
    expect(screen.getByRole("link", { name: "Turn on weather" })).toBeInTheDocument();
    expect(screen.queryByTestId("set-location-prompt")).toBeNull();
  });
});
