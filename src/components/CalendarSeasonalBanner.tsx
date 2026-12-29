import { Calendar } from "lucide-react";
import type { Season } from "@/utils/season";
import type { SeasonReviewTarget } from "@/utils/watering/seasonalInterval";
import { HomeBanner, SEASON_TILE } from "@/components/dashboard/HomeBanner";
import { SEASON_ICONS } from "@/components/SeasonalReviewBanner";
import { capitalize } from "@/lib/utils";

interface CalendarSeasonalBannerProps {
  review: SeasonReviewTarget;
  plantCount: number;
  onReviewClick: () => void;
  onDismiss: () => void;
  onSnooze: (days: number) => void;
}

const GUIDANCE: Record<Season, string> = {
  spring: "Plants start growing again as the days get longer, so most need water more often than in winter.",
  summer: "Plants are in full growth, so most need water more often than in the colder months.",
  fall: "Growth slows as the days get shorter, so most plants need water less often.",
  winter: "Plants barely grow in low winter light, so most need water much less often.",
};

export function CalendarSeasonalBanner({
  review,
  plantCount,
  onReviewClick,
  onDismiss,
  onSnooze,
}: CalendarSeasonalBannerProps) {
  const { season, daysUntilStart } = review;
  const name = capitalize(season);
  const title =
    daysUntilStart < 0
      ? `${name} schedules are ready`
      : daysUntilStart === 0
        ? `${name} begins today`
        : daysUntilStart === 1
          ? `${name} starts tomorrow`
          : `${name} starts in ${daysUntilStart} days`;

  return (
    <HomeBanner
      tileClasses={SEASON_TILE[season]}
      icon={SEASON_ICONS[season]}
      chip={review.startDate.toLocaleDateString(undefined, { month: "long", day: "numeric" })}
      title={title}
      onDismiss={onDismiss}
      dismissLabel="Dismiss season reminder"
      snoozeOptions={[
        { label: "3 days", onClick: () => onSnooze(3) },
        { label: "1 week", onClick: () => onSnooze(7) },
      ]}
      action={{ label: "Review schedules", icon: Calendar, onClick: onReviewClick }}
    >
      <p>{GUIDANCE[season]}</p>
      <p className="text-[13px] font-bold mt-1.5">
        {plantCount > 0
          ? `${plantCount} plant${plantCount !== 1 ? "s" : ""} may benefit from schedule adjustments`
          : "Review your plant watering schedules for the new season"}
      </p>
    </HomeBanner>
  );
}
