import type { PlantCare, ToxicityDetail, CatalogEntry } from './catalog/schema';

/**
 * Catalog plant type representing plant species information
 * Used for the plant catalog and plant details pages
 *
 * Source data lives in src/data/catalog/plants/*.json (see catalog/schema.ts).
 */
export interface CatalogPlant {
  name: string;
  botanicalName: string;
  image: string;
  /** Who took the catalog photo. Users' own photos never have one; see getImageCredit. */
  imageCredit?: CatalogEntry['imageCredit'];
  wateringFrequency: string;
  suggestedWateringDays: number;
  lightRequirement: string;
  careLevel: 'Easy' | 'Medium' | 'Hard';
  category: string;
  description?: string;
  toxicity?: string;
  temperature?: string;
  humidity?: string;
  careInstructions?: string[];
  commonProblems?: string[];
  isOutdoorPlant?: boolean; // Added for weather-based rain delay feature
  otherNames?: string[];
  /** Structured care values for app logic; prefer these over parsing the prose fields */
  care?: PlantCare;
  toxicityDetail?: ToxicityDetail;
  whatsNormal?: CatalogEntry['whatsNormal'];
  propagation?: CatalogEntry['propagation'];
  taxonomy?: CatalogEntry['taxonomy'];
  sources?: CatalogEntry['sources'];
  review?: CatalogEntry['review'];
}

/**
 * @deprecated Use CatalogPlant instead
 * Kept for backward compatibility during migration
 */
export type Plant = CatalogPlant;

/**
 * User plant type representing a user's plant instance
 * Re-exported from useUserPlants hook for centralized type access
 *
 * Use this type when working with user-owned plants (not catalog plants)
 */
export type { UserPlant } from '@/hooks/useUserPlants';
