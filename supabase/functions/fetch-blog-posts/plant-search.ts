// Picks which plants to look up on each run, and where. Regular feeds only carry a
// site's latest ~10 posts, so articles about any one plant rarely pass through them.
// These sites also serve search results as RSS, which reaches their back catalogue.

export interface SearchSite {
  name: string;
  sourceUrl: string;
}

// All verified to answer searches from Supabase's network, not just a home connection
export const SEARCH_SITES: SearchSite[] = [
  { name: 'Houseplant Central', sourceUrl: 'https://houseplantcentral.com' },
  { name: 'Balcony Garden Web', sourceUrl: 'https://balconygardenweb.com' },
  { name: 'Epic Gardening', sourceUrl: 'https://www.epicgardening.com' },
  { name: 'Get Busy Gardening', sourceUrl: 'https://getbusygardening.com' },
  { name: 'Ohio Tropics', sourceUrl: 'https://www.ohiotropics.com' },
  { name: 'Savvy Gardening', sourceUrl: 'https://savvygardening.com' },
  { name: 'Terrarium Tribe', sourceUrl: 'https://terrariumtribe.com' },
  { name: 'Garden Betty', sourceUrl: 'https://www.gardenbetty.com' },
  { name: 'House Plant Journal', sourceUrl: 'https://www.houseplantjournal.com' },
  { name: 'Simplify Gardening', sourceUrl: 'https://simplifygardening.com' },
  { name: 'Garden Therapy', sourceUrl: 'https://gardentherapy.ca' },
  { name: 'Leafy Place', sourceUrl: 'https://leafyplace.com' },
  { name: 'Plant Care Today', sourceUrl: 'https://plantcaretoday.com' },
];

export function searchFeedUrl(site: SearchSite, plantName: string): string {
  return `${site.sourceUrl}/?${new URLSearchParams({ s: plantName, feed: 'rss2' })}`;
}

interface CatalogPlant {
  name: string;
  botanicalName: string;
  otherNames?: string[];
}

/**
 * The catalog plants people actually own. Only catalog names are returned: plant types
 * can be free text, and what someone typed shouldn't be sent to other sites.
 */
export function ownedCatalogPlants(plantTypes: string[], catalog: CatalogPlant[]): string[] {
  const byName = new Map<string, string>();
  // Main names win over another plant's botanical or alternative name
  for (const plant of catalog) byName.set(plant.name.toLowerCase(), plant.name);
  for (const plant of catalog) {
    for (const alias of [plant.botanicalName, ...(plant.otherNames ?? [])]) {
      const key = alias.toLowerCase();
      if (!byName.has(key)) byName.set(key, plant.name);
    }
  }
  const owned = new Set<string>();
  for (const type of plantTypes) {
    const match = byName.get(type.trim().toLowerCase());
    if (match) owned.add(match);
  }
  return [...owned].sort();
}

/** Today's `limit` plants, moving along the list each day so all of them get a turn. */
export function plantsForDay(plants: string[], limit: number, now: Date): string[] {
  if (plants.length <= limit) return plants;
  const day = Math.floor(now.getTime() / 86_400_000);
  const start = (day * limit) % plants.length;
  return Array.from({ length: limit }, (_, i) => plants[(start + i) % plants.length]);
}
