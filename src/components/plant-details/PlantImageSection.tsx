import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import PlantImage from "@/components/ui/plant-image";
import FullscreenImageModal from "@/components/ui/fullscreen-image-modal";
import { getImageCredit } from "@/utils/plants/images";

interface PlantImageSectionProps {
  image: string;
  name: string;
  onBack: () => void;
}

/** Catalog hero: the photo in a rounded well with a back button, like a plant's own page */
const PlantImageSection = ({ image, name, onBack }: PlantImageSectionProps) => {
  const [showFullscreenImage, setShowFullscreenImage] = useState(false);

  return (
    <div
      data-testid="plant-image-section"
      className="relative h-[340px] md:h-[400px] lg:h-full lg:min-h-[440px] rounded-b-[40px] md:rounded-[40px] overflow-hidden bg-field"
    >
      <button
        type="button"
        onClick={() => setShowFullscreenImage(true)}
        className="absolute inset-0 w-full h-full"
        aria-label={`View ${name} image in fullscreen`}
      >
        <PlantImage src={image} alt={name} className="w-full h-full" />
      </button>
      <button
        type="button"
        onClick={onBack}
        className="absolute top-3.5 left-6 md:left-4 w-12 h-12 rounded-2xl bg-card text-foreground flex items-center justify-center shadow-sm"
        aria-label="Back to catalog"
        data-testid="back-to-catalog-button"
      >
        <ChevronLeft className="w-[22px] h-[22px]" strokeWidth={2.2} />
      </button>

      <FullscreenImageModal
        isOpen={showFullscreenImage}
        onClose={() => setShowFullscreenImage(false)}
        imageSrc={image}
        imageCredit={getImageCredit(image)}
        imageAlt={name}
        plantName={name}
      />
    </div>
  );
};

export default PlantImageSection;
