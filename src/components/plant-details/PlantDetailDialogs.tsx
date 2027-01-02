import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  confirmCancelClasses,
  confirmDestructiveClasses,
  confirmDialogClasses,
  confirmIconClasses,
  confirmTitleClasses,
} from "@/components/settings/SettingsUI";
import WaterConfirmationDialog from "@/components/WaterConfirmationDialog";
import PostponeConfirmationDialog, { type PostponeChoice } from "@/components/PostponeConfirmationDialog";
import type { PostponeResult } from "@/utils/watering/postponeWatering";
import EditPlantDialog from "@/components/EditPlantDialog";
import WateringHistoryDialog from "@/components/WateringHistoryDialog";
import FullscreenImageModal from "@/components/ui/fullscreen-image-modal";
import { getImageCredit } from "@/utils/plants/images";
import { JournalModal } from "@/components/journal/JournalModal";
import { RepottingDialog } from "@/components/plant-details/RepottingDialog";
import { PatternSuggestionsDialog } from "@/components/watering-patterns";
import type { UserPlant } from "@/hooks/useUserPlants";
import type { CatalogPlant } from "@/data/types";
import type {
  WateringPatternAnalysis,
  PatternInsight,
} from "@/types/wateringPatternTypes";

interface PlantDetailDialogsProps {
  plant: UserPlant;
  catalogPlant?: CatalogPlant;
  imageSrc: string;

  // Water dialog
  showWaterConfirmation: boolean;
  onWaterConfirmationChange: (open: boolean) => void;
  onConfirmWater: (notes?: string) => Promise<void>;
  onAlreadyWatered: (date: Date, notes?: string) => Promise<void>;
  showOverwateringWarning: boolean;
  daysSinceLastWatered: number | null;

  // Edit dialog
  showEditDialog: boolean;
  onEditClose: () => void;
  onPlantUpdate: () => void;

  // History dialog
  showHistoryDialog: boolean;
  onHistoryClose: () => void;
  onPlantDataChange: () => void;

  // Fullscreen image
  showFullscreenImage: boolean;
  onFullscreenImageClose: () => void;

  // Journal
  showJournal: boolean;
  journalStartsWithForm?: boolean;
  onJournalClose: () => void;

  // Repotting
  showRepotting: boolean;
  onRepottingClose: () => void;

  // Pattern suggestions
  showSuggestionsDialog: boolean;
  onSuggestionsClose: () => void;
  onApplySuggestion: (insight: PatternInsight) => Promise<void>;
  analysis: WateringPatternAnalysis | null;
  actionableInsights: PatternInsight[];

  // Postpone dialog
  showPostponeConfirmation: boolean;
  onPostponeConfirmationChange: (open: boolean) => void;
  onConfirmPostpone: (choice: PostponeChoice) => Promise<PostponeResult | void>;
  /** Applies a longer schedule offered after a "soil still moist" postpone */
  onAcceptScheduleOffer?: (newSchedule: number) => Promise<unknown>;
  currentNextWatering: string;

  // Delete dialog
  showDeleteConfirmation: boolean;
  onDeleteConfirmationChange: (open: boolean) => void;
  onConfirmDelete: () => Promise<void>;
}

const PlantDetailDialogs = ({
  plant,
  catalogPlant,
  imageSrc,
  showWaterConfirmation,
  onWaterConfirmationChange,
  onConfirmWater,
  onAlreadyWatered,
  showOverwateringWarning,
  daysSinceLastWatered,
  showEditDialog,
  onEditClose,
  onPlantUpdate,
  showHistoryDialog,
  onHistoryClose,
  onPlantDataChange,
  showFullscreenImage,
  onFullscreenImageClose,
  showJournal,
  journalStartsWithForm,
  onJournalClose,
  showRepotting,
  onRepottingClose,
  showSuggestionsDialog,
  onSuggestionsClose,
  onApplySuggestion,
  analysis,
  actionableInsights,
  showPostponeConfirmation,
  onPostponeConfirmationChange,
  onConfirmPostpone,
  onAcceptScheduleOffer,
  currentNextWatering,
  showDeleteConfirmation,
  onDeleteConfirmationChange,
  onConfirmDelete,
}: PlantDetailDialogsProps) => {
  return (
    <>
      <WaterConfirmationDialog
        plantImage={imageSrc}
        open={showWaterConfirmation}
        onOpenChange={onWaterConfirmationChange}
        onConfirm={onConfirmWater}
        onAlreadyWatered={onAlreadyWatered}
        plantName={plant.nickname}
        showOverwateringWarning={showOverwateringWarning}
        daysSinceLastWatered={daysSinceLastWatered}
        wateringScheduleDays={plant.suggested_watering_days || 7}
        lastWateredDate={plant.latest_watering || undefined}
      />

      <EditPlantDialog
        isOpen={showEditDialog}
        onClose={onEditClose}
        plant={plant}
        onUpdate={onPlantUpdate}
      />

      <WateringHistoryDialog
        isOpen={showHistoryDialog}
        onClose={onHistoryClose}
        plant={plant}
        onPlantDataChange={onPlantDataChange}
      />

      <FullscreenImageModal
        isOpen={showFullscreenImage}
        onClose={onFullscreenImageClose}
        imageSrc={imageSrc}
        imageCredit={getImageCredit(imageSrc)}
        imageAlt={plant.nickname}
        plantName={plant.nickname}
      />

      <JournalModal
        isOpen={showJournal}
        onClose={onJournalClose}
        plantId={plant.id}
        plantNickname={plant.nickname}
        startWithForm={journalStartsWithForm}
      />

      <RepottingDialog
        isOpen={showRepotting}
        onClose={onRepottingClose}
        plantId={plant.id}
        plantNickname={plant.nickname}
        catalogPlant={catalogPlant}
      />

      <PatternSuggestionsDialog
        isOpen={showSuggestionsDialog}
        onClose={onSuggestionsClose}
        plantName={plant.nickname}
        plantId={plant.id}
        analysis={analysis}
        insights={actionableInsights}
        onAcceptSuggestion={onApplySuggestion}
      />

      <PostponeConfirmationDialog
        open={showPostponeConfirmation}
        onOpenChange={onPostponeConfirmationChange}
        onConfirm={onConfirmPostpone}
        onAcceptScheduleOffer={onAcceptScheduleOffer}
        plantName={plant.nickname}
        currentNextWatering={currentNextWatering}
      />

      <AlertDialog
        open={showDeleteConfirmation}
        onOpenChange={onDeleteConfirmationChange}
      >
        <AlertDialogContent className={confirmDialogClasses}>
          <AlertDialogHeader className="text-left">
            <div className="flex items-center gap-3 mb-1">
              <div className={cn(confirmIconClasses, "bg-sprout-warning text-sprout-dark")}>
                <Trash2 className="w-6 h-6" />
              </div>
              <AlertDialogTitle className={confirmTitleClasses}>Delete Plant</AlertDialogTitle>
            </div>
            <AlertDialogDescription className="text-[15px]">
              Are you sure you want to delete "{plant.nickname}"? This action
              cannot be undone and will remove all watering history for this
              plant.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={confirmCancelClasses}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={onConfirmDelete}
              className={confirmDestructiveClasses}
            >
              Delete Plant
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

export default PlantDetailDialogs;
