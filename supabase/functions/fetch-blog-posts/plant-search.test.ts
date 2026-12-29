import { describe, it, expect } from 'vitest';
import { ownedCatalogPlants, plantsForDay, searchFeedUrl } from './plant-search';

const catalog = [
  { name: 'Chinese Money Plant', botanicalName: 'Pilea peperomioides', otherNames: ['UFO Plant'] },
  { name: 'Rubber Plant', botanicalName: 'Ficus elastica' },
];

describe('ownedCatalogPlants', () => {
  it('resolves common, botanical and alternative names to one catalog plant', () => {
    expect(
      ownedCatalogPlants(['chinese money plant', 'Pilea peperomioides', ' UFO Plant', 'Ficus elastica'], catalog)
    ).toEqual(['Chinese Money Plant', 'Rubber Plant']);
  });

  it('never passes on free text that is not in the catalog', () => {
    expect(ownedCatalogPlants(["Grandma's mystery plant", ''], catalog)).toEqual([]);
  });
});

describe('plantsForDay', () => {
  const plants = ['a', 'b', 'c', 'd', 'e'];

  it('returns everything when under the limit', () => {
    expect(plantsForDay(plants, 8, new Date())).toEqual(plants);
  });

  it('covers every plant over consecutive days, without repeats in a day', () => {
    const seen = new Set<string>();
    for (let day = 0; day < 3; day++) {
      const picked = plantsForDay(plants, 2, new Date(Date.UTC(2026, 11, 28 + day, 6)));
      expect(new Set(picked).size).toBe(2);
      picked.forEach((p) => seen.add(p));
    }
    expect(seen.size).toBe(5);
  });
});

it('builds an encoded search feed url', () => {
  expect(searchFeedUrl({ name: 'X', sourceUrl: 'https://x.com' }, "Bird's Nest Fern")).toBe(
    'https://x.com/?s=Bird%27s+Nest+Fern&feed=rss2'
  );
});
