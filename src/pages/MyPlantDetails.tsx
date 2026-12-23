import { useParams, useNavigate } from "react-router-dom";
import type { PostponeChoice } from "@/components/PostponeConfirmationDialog";
import { useAuth } from "@/contexts/AuthContext";
import { useState, useMemo, useCallback, useEffect } from "react";
import { useUserPlants } from "@/hooks/useUserPlants";
import { CascadingContainer } from "@/components/ui/cascading-container";
import { DelayedSkeleton, LoadingTransition } from "@/components/ui/loading-transition";
import { PlantDetailsPageSkeleton } from "@/components/ui/skeleton";
import { ArrowLeft } from "lucide-react";
import { PlantHero, PlantCareTiles } from "@/components/plant-details/PlantBento";
import PlantActionsMenu from "@/components/plant-details/PlantActionsMenu";
import RepottingGuideCard from "@/components/plant-details/RepottingGuideCard";
import FertilizationCard from "@/components/plant-details/FertilizationCard";
import PlantDetailDialogs from "@/components/plant-details/PlantDetailDialogs";
import PlantCareCards from "@/components/plant-details/PlantCareCards";
import PlantSourcesCard from "@/components/plant-details/PlantSourcesCard";
import PlantGuide from "@/components/plant-details/PlantGuide";
import BlogPostsSection from "@/components/blog/BlogPostsSection";
import { useBadgeInfo } from "@/components/plant-details/usePlantStatusInfo";
import { shouldShowOverwateringWarning } from "@/utils/plants/overwatering";
import { getCatalogPlant } from "@/data/plantData";
import { calculateWateringSchedule } from "@/utils/watering/schedule";
import { getWateringStatus } from "@/utils/watering/status";
import { getPlantFertilizationStatus } from "@/utils/plants/fertilizationAdvice";
import { useWateringPatternAnalysis } from "@/hooks/useWateringPatternAnalysis";
import { useJournalEntries } from "@/hooks/useJournalEntries";
import { usePlantJournalPreview } from "@/hooks/usePlantJournalPreview";
import { useManualNotifications } from "@/hooks/usePlantNotifications";
import { useRainDelay } from "@/hooks/useRainDelay";
import { RainDelayNotification } from "@/components/RainDelayNotification";
import RestPeriodCard from "@/components/plant-details/RestPeriodCard";
import RestPauseDialog from "@/components/plant-details/RestPauseDialog";
import { useRestSuggestions } from "@/hooks/useRestSuggestions";
import { getActiveRestPeriod } from "@/utils/watering/restPeriod";
import { resolveHemisphereFromEnvironment } from "@/utils/season";
import { PLANT_FALLBACK_IMAGE } from "@/lib/constants";

const MyPlantDetails = () => {
  const { plantId } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const {
    plants,
    loading: listLoading,
    refreshing,
    overwateringByPlantId,
    waterPlant,
    postponeWatering,
    deletePlant,
    fetchPlants,
    logFertilization,
    setWateringPause,
    updatePlantSchedule,
  } = useUserPlants();

  const { notifyWateringSuccess } = useManualNotifications();

  // Rain delay advice for this plant, resolved through the same shared hook the Dashboard and
  // notification center use, so all three agree.
  const { rainDelayByPlantId } = useRainDelay(plants);

  // Rest-period pause suggestions, shared with the dashboard banner so the two agree
  const { suggestions: restSuggestions, keepReminders } = useRestSuggestions(plants);
  const [showRestPauseDialog, setShowRestPauseDialog] = useState(false);

  const [showWaterConfirmation, setShowWaterConfirmation] = useState(false);
  const [showPostponeConfirmation, setShowPostponeConfirmation] =
    useState(false);
  const [showEditDialog, setShowEditDialog] = useState(false);
  const [showHistoryDialog, setShowHistoryDialog] = useState(false);
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false);
  const [showFullscreenImage, setShowFullscreenImage] = useState(false);
  const [showSuggestionsDialog, setShowSuggestionsDialog] = useState(false);
  // Which view the journal opens on, or null when closed
  const [journalView, setJournalView] = useState<"list" | "form" | null>(null);
  const [showRepotting, setShowRepotting] = useState(false);

  const plant = useMemo(
    () => plants.find((p) => p.id === plantId),
    [plants, plantId],
  );
  // The saved list may predate this plant, so don't call it missing until the refresh is in
  const loading = listLoading || (!plant && refreshing);
  const overwatering = plant ? overwateringByPlantId[plant.id] : undefined;

  const { insights: pendingInsights, analysis, refreshAnalysis } = useWateringPatternAnalysis({
    plantId: plant?.id,
    // Without this nothing ever loaded the analysis here, so the rhythm tile always read
    // "Learning your rhythm" and the tips button never appeared
    autoRefresh: true,
  });

  const { addJournalEntry } = useJournalEntries();
  // Watering and fertilizing each add a journal entry, so the preview refetches when either changes
  const { data: journalPreview, refetch: refetchJournalPreview } = usePlantJournalPreview(plant?.id, [
    plant?.latest_watering,
    plant?.last_fertilized_at,
  ]);


  const catalogPlant = getCatalogPlant(plant?.plant_type);

  const { getActionableInsights, getBadgeInfo } = useBadgeInfo(pendingInsights);

  useEffect(() => {
    if (!loading && !user) {
      navigate(
        "/auth?redirect=" + encodeURIComponent(window.location.pathname),
      );
    }
  }, [user, loading, navigate]);

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    let displayDate = new Date(
      date.getUTCFullYear(),
      date.getUTCMonth(),
      date.getUTCDate(),
    );
    if (date.getUTCHours() < 4) {
      displayDate.setUTCDate(displayDate.getUTCDate() - 1);
    }
    return displayDate.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
  };

  const handleConfirmWater = useCallback(
    async (notes?: string) => {
      if (plant) {
        await waterPlant(plant.id, notes);
        notifyWateringSuccess(plant.nickname);
        setShowWaterConfirmation(false);
      }
    },
    [plant, waterPlant, notifyWateringSuccess],
  );

  const handleAlreadyWatered = useCallback(
    async (date: Date, notes?: string) => {
      if (plant) {
        await waterPlant(plant.id, notes, date);
        notifyWateringSuccess(plant.nickname);
        setShowWaterConfirmation(false);
      }
    },
    [plant, waterPlant, notifyWateringSuccess],
  );

  const handleConfirmPostpone = useCallback(
    async ({ days, reason }: PostponeChoice) => {
      if (plant) {
        return postponeWatering(plant.id, days, reason);
      }
    },
    [plant, postponeWatering],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (plant) {
      const success = await deletePlant(plant.id);
      if (success) {
        navigate("/my-plants");
      }
    }
    setShowDeleteConfirmation(false);
  }, [plant, deletePlant, navigate]);

  const plantDetailsSkeleton = (
    <DelayedSkeleton>
      <div className="bg-background pb-32 lg:pb-10">
        <main className="md:pt-6">
          <PlantDetailsPageSkeleton />
        </main>
      </div>
    </DelayedSkeleton>
  );

  // Show skeleton while plant data is loading
  if (loading && !plant) {
    return plantDetailsSkeleton;
  }

  // Plant not found (after loading completes)
  if (!loading && !plant) {
    return (
      <div className="bg-background pb-32 lg:pb-10 px-4 pt-10">
        <CascadingContainer delay={0}>
          <div className="max-w-md mx-auto rounded-tile bg-card p-6 text-center">
            <h1 className="font-display text-2xl font-bold tracking-[-0.03em] text-foreground">Plant not found</h1>
            <p className="text-[15px] text-muted-foreground mt-1">
              The plant you're looking for doesn't exist or you don't have access to it.
            </p>
            <button
              type="button"
              onClick={() => navigate("/my-plants")}
              className="mt-5 h-12 px-5 rounded-[18px] bg-sprout-dark text-sprout-cream font-bold text-[15px] inline-flex items-center gap-2 shadow-[inset_0_0_0_2px_#dfc490]"
            >
              <ArrowLeft className="w-4 h-4" />
              Back to My Plants
            </button>
          </div>
        </CascadingContainer>
      </div>
    );
  }

  const rainDelay = rainDelayByPlantId[plant.id];
  const wateringCalc = calculateWateringSchedule(plant);
  const restPeriod = getActiveRestPeriod(
    catalogPlant?.care?.watering?.restPeriods,
    resolveHemisphereFromEnvironment().hemisphere
  );
  const restSuggestion = restSuggestions.find((s) => s.plant.id === plant.id);
  const { daysUntilWatering, isOverdue, isPostponed } = wateringCalc;
  const isDueToday = daysUntilWatering === 0 && !isPostponed;
  const canPostpone =
    (isOverdue || isDueToday) && !isPostponed && plant.latest_watering;

  const { showWarning: showOverwateringWarning, daysSinceLastWatered } =
    shouldShowOverwateringWarning(
      plant.latest_watering,
      plant.suggested_watering_days || 7,
    );

  const imageSrc = plant.image || catalogPlant?.image || PLANT_FALLBACK_IMAGE;

  return (
    <LoadingTransition loading={loading} skeleton={plantDetailsSkeleton}>
    <div className="bg-background pb-32 lg:pb-10">
      <main className="md:pt-6">
        <div className="max-w-4xl mx-auto md:px-6 lg:px-8">
          <CascadingContainer delay={0} duration={200}>
            <PlantHero
              plant={plant}
              catalogPlant={catalogPlant}
              imageSrc={imageSrc}
              overwatering={overwatering}
              onBack={() => (window.history.length > 1 ? navigate(-1) : navigate("/my-plants"))}
              onImageClick={() => setShowFullscreenImage(true)}
              actions={
                <PlantActionsMenu
                  canPostpone={!!canPostpone}
                  hasSmartTips={!!getBadgeInfo()}
                  onWaterClick={() => setShowWaterConfirmation(true)}
                  onPostponeClick={() => setShowPostponeConfirmation(true)}
                  onViewHistory={() => setShowHistoryDialog(true)}
                  onEditClick={() => setShowEditDialog(true)}
                  onDeleteClick={() => setShowDeleteConfirmation(true)}
                  isResting={wateringCalc.isResting}
                  onPauseClick={() => setShowRestPauseDialog(true)}
                  onResumeClick={() => setWateringPause(plant.id, null)}
                />
              }
            />
          </CascadingContainer>

          {/*
            Rain delay notice. This is where a watering notification lands, so it is the natural
            place to explain why the user might hold off and to offer the postponement. The
            plant remains due — rain probability carries no timing, so nothing here suppresses
            the reminder.
          */}
          {rainDelay && (
            <CascadingContainer delay={40} duration={200}>
              <div className="px-4 md:px-0 pt-4">
                <RainDelayNotification
                  advice={rainDelay}
                  plantName={plant.nickname}
                  onWaterAnyway={() => setShowWaterConfirmation(true)}
                  onPostpone={(days) =>
                    postponeWatering(plant.id, days, "rain")
                  }
                />
              </div>
            </CascadingContainer>
          )}

          {/* Rest period: offer to pause watering reminders, or show the pause in effect */}
          {(wateringCalc.isResting || restSuggestion) && (
            <CascadingContainer delay={45} duration={200}>
              <div className="px-4 md:px-0 pt-4">
                <RestPeriodCard
                  plantName={plant.nickname}
                  period={restPeriod}
                  restUntil={wateringCalc.restUntil}
                  showSuggestion={Boolean(restSuggestion)}
                  onPause={(until) => setWateringPause(plant.id, until)}
                  onResume={() => setWateringPause(plant.id, null)}
                  onKeepReminders={() => restSuggestion && keepReminders(restSuggestion)}
                />
              </div>
            </CascadingContainer>
          )}

          <CascadingContainer delay={50} duration={200}>
            <PlantCareTiles
              plant={plant}
              calc={wateringCalc}
              status={getWateringStatus(wateringCalc, plant.latest_watering)}
              lightRequirement={catalogPlant?.lightRequirement || "Bright, indirect"}
              humidity={catalogPlant?.humidity || "40-60%"}
              temperature={catalogPlant?.temperature || "65-75°F (18-24°C)"}
              fertilization={getPlantFertilizationStatus(plant)}
              analysis={analysis}
              smartTips={getBadgeInfo()}
              onWaterClick={() => setShowWaterConfirmation(true)}
              onPostponeClick={
                canPostpone ? () => setShowPostponeConfirmation(true) : undefined
              }
              onFertilizeClick={() =>
                document
                  .getElementById("fertilization-card")
                  ?.scrollIntoView({ behavior: "smooth", block: "start" })
              }
              onSmartTipsClick={() => setShowSuggestionsDialog(true)}
              onHistoryClick={() => setShowHistoryDialog(true)}
              journal={journalPreview}
              onJournalClick={() => setJournalView("list")}
              onNewJournalEntry={() => setJournalView("form")}
            />
          </CascadingContainer>

          <div className="px-4 md:px-0 mt-2.5 md:mt-3.5 space-y-2.5 md:space-y-3.5">
          <CascadingContainer delay={125} duration={200}>
            <RepottingGuideCard
              plantNickname={plant.nickname}
              onClick={() => setShowRepotting(true)}
            />
          </CascadingContainer>

          <CascadingContainer delay={150} duration={200}>
            <div id="fertilization-card" className="scroll-mt-6" />
            <FertilizationCard
              plant={plant}
              catalogPlant={catalogPlant}
              onLogFertilization={async (date?: Date) => { await logFertilization(plant.id, date); }}
              onAddJournalEntry={async (title, content) => {
                await addJournalEntry(plant.id, title, content, null, []);
                refetchJournalPreview();
              }}
            />
          </CascadingContainer>

          <CascadingContainer delay={175} duration={200}>
            <div>
              <PlantCareCards
                careInstructions={
                  catalogPlant?.careInstructions || [
                    "Water when top inch of soil feels dry",
                    "Place in appropriate light conditions",
                    "Maintain proper humidity levels",
                    "Remove dead or yellowing leaves",
                    "Fertilize during growing season",
                  ]
                }
                commonProblems={
                  catalogPlant?.commonProblems || [
                    "Overwatering: Yellow leaves and root rot",
                    "Underwatering: Wilting and dry soil",
                    "Poor lighting: Leggy growth or leaf drop",
                    "Low humidity: Brown leaf tips",
                  ]
                }
              />
            </div>
          </CascadingContainer>

          {catalogPlant && (
            <CascadingContainer delay={185} duration={200}>
              <PlantGuide plant={catalogPlant} showPetSummary />
            </CascadingContainer>
          )}

          {catalogPlant && (
            <CascadingContainer delay={190} duration={200}>
              <PlantSourcesCard plant={catalogPlant} />
            </CascadingContainer>
          )}

          <CascadingContainer delay={200} duration={200}>
            <BlogPostsSection plantName={catalogPlant?.name || plant.plant_type} />
          </CascadingContainer>
          </div>
        </div>
      </main>

      <RestPauseDialog
        open={showRestPauseDialog}
        onOpenChange={setShowRestPauseDialog}
        plantName={plant.nickname}
        onPause={(until) => setWateringPause(plant.id, until)}
      />

      <PlantDetailDialogs
        plant={plant}
        catalogPlant={catalogPlant}
        imageSrc={imageSrc}
        showWaterConfirmation={showWaterConfirmation}
        onWaterConfirmationChange={setShowWaterConfirmation}
        onConfirmWater={handleConfirmWater}
        onAlreadyWatered={handleAlreadyWatered}
        showOverwateringWarning={showOverwateringWarning}
        daysSinceLastWatered={daysSinceLastWatered}
        showEditDialog={showEditDialog}
        onEditClose={() => setShowEditDialog(false)}
        onPlantUpdate={() => fetchPlants()}
        showHistoryDialog={showHistoryDialog}
        onHistoryClose={() => setShowHistoryDialog(false)}
        onPlantDataChange={() => fetchPlants()}
        showFullscreenImage={showFullscreenImage}
        onFullscreenImageClose={() => setShowFullscreenImage(false)}
        showJournal={journalView !== null}
        journalStartsWithForm={journalView === "form"}
        onJournalClose={() => {
          setJournalView(null);
          refetchJournalPreview();
        }}
        showRepotting={showRepotting}
        onRepottingClose={() => setShowRepotting(false)}
        showSuggestionsDialog={showSuggestionsDialog}
        onSuggestionsClose={() => setShowSuggestionsDialog(false)}
        onApplySuggestion={async (insight) => {
          if (!insight.suggestion) return;
          if (await updatePlantSchedule(plant.id, insight.suggestion.suggestedSchedule)) {
            // Re-run against the new schedule so the applied tip doesn't linger
            refreshAnalysis();
          }
        }}
        analysis={analysis}
        actionableInsights={getActionableInsights()}
        showPostponeConfirmation={showPostponeConfirmation}
        onPostponeConfirmationChange={setShowPostponeConfirmation}
        onConfirmPostpone={handleConfirmPostpone}
        onAcceptScheduleOffer={async (newSchedule) => {
          if (await updatePlantSchedule(plant.id, newSchedule)) {
            refreshAnalysis();
          }
        }}
        currentNextWatering={formatDate(
          (wateringCalc.effectiveDueDate ?? new Date()).toISOString(),
        )}
        showDeleteConfirmation={showDeleteConfirmation}
        onDeleteConfirmationChange={setShowDeleteConfirmation}
        onConfirmDelete={handleConfirmDelete}
      />
    </div>
    </LoadingTransition>
  );
};

export default MyPlantDetails;
