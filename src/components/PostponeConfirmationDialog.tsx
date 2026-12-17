import { useEffect, useState } from "react";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ArrowRight, Clock, Droplets, HeartPulse, Loader2, Plane, Sprout, CalendarX } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  confirmCancelClasses,
  confirmDialogClasses,
  confirmIconClasses,
  confirmPrimaryClasses,
  confirmTitleClasses,
} from "@/components/settings/SettingsUI";
import type { UserPostponeReason } from "@/utils/watering/postponeReasons";
import type { PostponeResult } from "@/utils/watering/postponeWatering";
import type { ScheduleOffer } from "@/hooks/useWateringPatternAnalysis";

export interface PostponeChoice {
  days: number;
  reason: UserPostponeReason;
}

interface PostponeConfirmationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * Postpones with the chosen reason and days. When it resolves to a result carrying a
   * schedule offer and `onAcceptScheduleOffer` is given, the dialog offers it before closing.
   */
  onConfirm: (choice: PostponeChoice) => Promise<PostponeResult | void> | void;
  /** Applies a longer schedule. Without it, offers are never shown. */
  onAcceptScheduleOffer?: (newSchedule: number) => Promise<unknown> | unknown;
  plantName: string;
  currentNextWatering: string;
}

const DAY_OPTIONS = [
  { days: 1, label: "Tomorrow" },
  { days: 2, label: "2 days" },
  { days: 3, label: "3 days" },
  { days: 7, label: "1 week" },
];

const REASON_OPTIONS: {
  reason: UserPostponeReason;
  label: string;
  hint: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { reason: "not_needed", label: "Soil's still moist", hint: "Helps learn how often it really needs water", icon: Droplets },
  { reason: "away", label: "I'm away from home", hint: "Won't change the schedule", icon: Plane },
  { reason: "forgot", label: "Forgot or too busy", hint: "Won't change the schedule", icon: CalendarX },
  { reason: "plant_issue", label: "Plant is unwell or just repotted", hint: "Won't change the schedule", icon: HeartPulse },
];

function formatPostponedDate(days: number): string {
  if (days === 1) return "Tomorrow";
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

export function PostponeConfirmationDialog({
  open,
  onOpenChange,
  onConfirm,
  onAcceptScheduleOffer,
  plantName,
  currentNextWatering,
}: PostponeConfirmationDialogProps) {
  const [days, setDays] = useState(1);
  const [pending, setPending] = useState<UserPostponeReason | "offer" | null>(null);
  const [offer, setOffer] = useState<ScheduleOffer | null>(null);

  // Start fresh each time it opens
  useEffect(() => {
    if (open) {
      setDays(1);
      setPending(null);
      setOffer(null);
    }
  }, [open]);

  const handleReason = async (reason: UserPostponeReason) => {
    setPending(reason);
    try {
      const result = (await onConfirm({ days, reason })) as PostponeResult | undefined;
      if (result?.scheduleOffer && onAcceptScheduleOffer) {
        setOffer(result.scheduleOffer);
        return;
      }
      onOpenChange(false);
    } finally {
      setPending(null);
    }
  };

  const handleAcceptOffer = async () => {
    if (!offer || !onAcceptScheduleOffer) return;
    setPending("offer");
    try {
      await onAcceptScheduleOffer(offer.suggestedSchedule);
      onOpenChange(false);
    } finally {
      setPending(null);
    }
  };

  const busy = pending !== null;

  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent data-testid="postpone-confirmation-dialog" className={confirmDialogClasses}>
        {offer ? (
          <>
            <AlertDialogHeader className="text-left">
              <div className="flex items-center gap-3 mb-1">
                <div className={cn(confirmIconClasses, "bg-sprout-water text-sprout-dark")}>
                  <Sprout className="w-6 h-6" />
                </div>
                <AlertDialogTitle data-testid="schedule-offer-title" className={confirmTitleClasses}>
                  {plantName} is lasting longer
                </AlertDialogTitle>
              </div>
              <AlertDialogDescription asChild>
                <div className="space-y-3 text-[15px]" data-testid="schedule-offer-description">
                  <p>
                    The soil has still been moist after it was due. Water every{" "}
                    <strong className="font-bold text-foreground">{offer.suggestedSchedule} days</strong> instead of every{" "}
                    {offer.currentSchedule}?
                  </p>
                  {offer.reasoning[0] && <p className="text-[13px]">{offer.reasoning[0]}.</p>}
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <button
                type="button"
                data-testid="schedule-offer-decline"
                disabled={busy}
                onClick={() => onOpenChange(false)}
                className={cn(confirmCancelClasses, "px-4 text-foreground")}
              >
                Keep every {offer.currentSchedule} days
              </button>
              <button
                type="button"
                data-testid="schedule-offer-accept"
                disabled={busy}
                onClick={handleAcceptOffer}
                className={cn(confirmPrimaryClasses, "px-4 inline-flex items-center justify-center gap-2")}
              >
                {pending === "offer" && <Loader2 className="w-4 h-4 animate-spin" />}
                Water every {offer.suggestedSchedule} days
              </button>
            </AlertDialogFooter>
          </>
        ) : (
          <>
            <AlertDialogHeader className="text-left">
              <div className="flex items-center gap-3 mb-1">
                <div className={cn(confirmIconClasses, "bg-sprout-cream text-sprout-dark")}>
                  <Clock className="w-6 h-6" />
                </div>
                <AlertDialogTitle data-testid="postpone-confirmation-title" className={confirmTitleClasses}>
                  Postpone watering for {plantName}?
                </AlertDialogTitle>
              </div>
              <AlertDialogDescription data-testid="postpone-confirmation-description" asChild>
                <div className="space-y-3 text-[15px]">
                  <div data-testid="postpone-date-info" className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
                    <div data-testid="current-next-watering" className="rounded-[18px] bg-card p-3">
                      <div className="text-xs font-bold uppercase tracking-[0.8px] text-muted-foreground">Now due</div>
                      <div className="font-display text-base font-bold text-foreground mt-0.5">{currentNextWatering}</div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-muted-foreground" aria-label="moves to" />
                    <div data-testid="new-next-watering" className="rounded-[18px] bg-sprout-cream text-sprout-dark p-3">
                      <div className="text-xs font-bold uppercase tracking-[0.8px]">New date</div>
                      <div className="font-display text-base font-bold mt-0.5">{formatPostponedDate(days)}</div>
                    </div>
                  </div>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>

            <div className="space-y-2 text-foreground">
              <div className="rounded-3xl bg-card p-4" role="radiogroup" aria-label="Remind me again">
                <p className="text-xs font-bold uppercase tracking-[0.8px] text-muted-foreground">Remind me again</p>
                <div className="grid grid-cols-4 gap-1.5 mt-2">
                  {DAY_OPTIONS.map((option) => {
                    const selected = days === option.days;
                    return (
                      <button
                        key={option.days}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-testid={`postpone-days-${option.days}`}
                        disabled={busy}
                        onClick={() => setDays(option.days)}
                        className={cn(
                          "h-11 rounded-2xl text-sm font-bold",
                          selected ? "bg-sprout-cream text-sprout-dark" : "bg-field text-foreground"
                        )}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="rounded-3xl bg-card p-4">
                <p className="text-[15px] font-bold">Why are you holding off?</p>
                <div className="flex flex-col gap-1.5 mt-2.5">
                  {REASON_OPTIONS.map(({ reason, label, hint, icon: Icon }) => (
                    <button
                      key={reason}
                      type="button"
                      data-testid={`postpone-reason-${reason}`}
                      disabled={busy}
                      onClick={() => handleReason(reason)}
                      className="min-h-14 px-3.5 py-2 rounded-2xl bg-field text-foreground flex items-center gap-3 text-left hover:bg-sprout-cream hover:text-sprout-dark transition-colors disabled:opacity-60"
                    >
                      {pending === reason ? (
                        <Loader2 className="w-5 h-5 shrink-0 animate-spin" />
                      ) : (
                        <Icon className="w-5 h-5 shrink-0" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-[15px] font-semibold">{label}</span>
                        <span className="block text-[13px] opacity-70">{hint}</span>
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <AlertDialogFooter>
              <AlertDialogCancel data-testid="postpone-cancel-button" disabled={busy} className={confirmCancelClasses}>
                Cancel
              </AlertDialogCancel>
            </AlertDialogFooter>
          </>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default PostponeConfirmationDialog;
