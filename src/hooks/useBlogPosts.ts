import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { PERSISTED_QUERY_GC_TIME } from '@/lib/queryPersistence';
import { format } from 'date-fns';
import type { BlogPost } from '@/types/blogTypes';
import { pickRotatingPosts, type RotationCandidate } from '@/lib/articleRotation';

/** How many matching posts the home row rotates through */
const MY_PLANTS_POOL_SIZE = 300;

/** How many matching posts a single plant's row rotates through, and shows at once */
const PLANT_POOL_SIZE = 100;
const PLANT_ROW_SIZE = 6;

const byNewest = (a: BlogPost, b: BlogPost) =>
  new Date(b.published_at ?? b.fetched_at).getTime() - new Date(a.published_at ?? a.fetched_at).getTime();

export function usePlantBlogPosts(plantName: string | undefined) {
  // The row reshuffles once a day, so the day is part of the cache key
  const day = format(new Date(), 'yyyy-MM-dd');
  return useQuery({
    queryKey: ['blog-posts', 'plant', plantName, day],
    queryFn: async (): Promise<BlogPost[]> => {
      if (!plantName) return [];

      // Partial match on plant_name in junction table
      const { data, error } = await supabase
        .from('blog_post_plants')
        .select('relevance_score, blog_posts(*)')
        .ilike('plant_name', `%${plantName}%`)
        .order('relevance_score', { ascending: false })
        .limit(PLANT_POOL_SIZE);

      if (error) throw error;

      const seen = new Set<string>();
      const candidates: RotationCandidate[] = [];
      for (const row of data ?? []) {
        const post = row.blog_posts as unknown as BlogPost;
        if (!post || seen.has(post.id)) continue;
        seen.add(post.id);
        candidates.push({ post, relevance: row.relevance_score ?? 0.5, plantKey: plantName });
      }

      // Rotate through every match, favoring recent ones, so the row isn't the same six forever
      if (candidates.length >= 3) {
        return pickRotatingPosts(candidates, { limit: PLANT_ROW_SIZE, seed: day }).map(({ post }) => post);
      }

      const posts = candidates.map(({ post }) => post);

      // Fallback: search post titles/summaries directly,
      // including genus (first word) so "Monstera Deliciosa" also finds "Monstera" posts
      const nameFilters = [
        `title.ilike.%${plantName}%`,
        `summary.ilike.%${plantName}%`,
      ];
      const firstWord = plantName.split(/[\s''']/)[0];
      if (firstWord.length >= 6 && firstWord !== plantName) {
        nameFilters.push(`title.ilike.%${firstWord}%`, `summary.ilike.%${firstWord}%`);
      }

      const { data: searchData, error: searchError } = await supabase
        .from('blog_posts')
        .select('*')
        .or(nameFilters.join(','))
        .order('published_at', { ascending: false })
        .limit(PLANT_ROW_SIZE);

      if (searchError) throw searchError;

      for (const post of (searchData ?? []) as unknown as BlogPost[]) {
        if (!seen.has(post.id)) {
          posts.push(post);
          seen.add(post.id);
        }
      }

      return posts.slice(0, PLANT_ROW_SIZE);
    },
    enabled: !!plantName,
    staleTime: 1000 * 60 * 60,
  });
}

export function useGeneralBlogPosts(limit = 10) {
  return useQuery({
    queryKey: ['blog-posts', 'general', limit],
    queryFn: async (): Promise<BlogPost[]> => {
      const { data, error } = await supabase
        .from('blog_posts')
        .select('*')
        .eq('is_general', true)
        .order('published_at', { ascending: false })
        .limit(limit);

      if (error) throw error;
      return (data ?? []) as unknown as BlogPost[];
    },
    staleTime: 1000 * 60 * 60,
    meta: { persist: true },
    gcTime: PERSISTED_QUERY_GC_TIME,
  });
}

export interface BlogPostWithPlants extends BlogPost {
  matchedPlants: string[];
}

export function useMyPlantsBlogPosts(plantNames: string[]) {
  // The row reshuffles once a day, so the day is part of the cache key
  const day = format(new Date(), 'yyyy-MM-dd');
  return useQuery({
    queryKey: ['blog-posts', 'my-plants', plantNames, day],
    queryFn: async (): Promise<BlogPostWithPlants[]> => {
      if (plantNames.length === 0) return [];

      // The user's plant a matched name belongs to ("Marble Queen Pothos" -> "Pothos")
      const userPlantFor = (name: string) => {
        const lower = name.toLowerCase();
        return (
          plantNames.find((n) => lower.includes(n.toLowerCase()) || n.toLowerCase().includes(lower)) ??
          name
        );
      };

      // Pull the whole pool of real matches, not just the top few, so the row can rotate.
      // Use ilike per plant name so "Monstera" matches "Monstera Deliciosa", etc.
      const ilikeFilters = plantNames.map((n) => `plant_name.ilike.%${n}%`).join(',');
      const { data: junctionData, error: junctionError } = await supabase
        .from('blog_post_plants')
        .select('relevance_score, plant_name, blog_posts(*)')
        .or(ilikeFilters)
        .order('relevance_score', { ascending: false })
        .limit(MY_PLANTS_POOL_SIZE);

      if (junctionError) throw junctionError;

      const candidates = new Map<string, RotationCandidate>();
      const plantMap = new Map<string, string[]>();

      for (const row of junctionData ?? []) {
        const post = row.blog_posts as unknown as BlogPost;
        if (!post) continue;

        // Track matched plants per post
        const existing = plantMap.get(post.id) ?? [];
        if (row.plant_name) existing.push(row.plant_name);
        plantMap.set(post.id, existing);

        if (!candidates.has(post.id)) {
          candidates.set(post.id, {
            post,
            relevance: row.relevance_score ?? 0.5,
            plantKey: userPlantFor(row.plant_name ?? ''),
          });
        }
      }

      // Find user plants with no junction table matches
      const junctionMatchedSet = new Set<string>();
      for (const names of plantMap.values()) {
        for (const name of names) junctionMatchedSet.add(name.toLowerCase());
      }
      const unmatchedPlants = plantNames.filter((n) => {
        const nLower = n.toLowerCase();
        return ![...junctionMatchedSet].some(
          (jn) => jn.includes(nLower) || nLower.includes(jn)
        );
      });

      if (unmatchedPlants.length > 0 || candidates.size < 3) {
        // Fallback: search post titles/summaries for plant names directly.
        // For unmatched plants, also search by genus (first word if >= 6 chars)
        // so e.g. "Monstera Deliciosa" finds posts about any Monstera species.
        const searchPlants = unmatchedPlants.length > 0 ? unmatchedPlants : plantNames;
        const nameFilters = searchPlants.flatMap((name) => {
          const filters = [
            `title.ilike.%${name}%`,
            `summary.ilike.%${name}%`,
          ];
          const firstWord = name.split(/[\s''']/)[0];
          if (firstWord.length >= 6 && firstWord !== name) {
            filters.push(`title.ilike.%${firstWord}%`, `summary.ilike.%${firstWord}%`);
          }
          return filters;
        });
        const orFilters = nameFilters.join(',');

        if (orFilters) {
          const { data: searchData, error: searchError } = await supabase
            .from('blog_posts')
            .select('*')
            .or(orFilters)
            .order('published_at', { ascending: false })
            .limit(MY_PLANTS_POOL_SIZE);

          if (searchError) throw searchError;

          for (const post of (searchData ?? []) as unknown as BlogPost[]) {
            if (candidates.has(post.id)) continue;
            // Text-match fallback: check which plant names appear in content,
            // also matching by genus (first word) for multi-word plant names
            const text = `${post.title} ${post.summary ?? ''}`.toLowerCase();
            const matched = plantNames.filter((n) => {
              if (text.includes(n.toLowerCase())) return true;
              const firstWord = n.split(/[\s''']/)[0];
              return firstWord.length >= 6 && firstWord !== n && text.includes(firstWord.toLowerCase());
            });
            if (matched.length > 0) plantMap.set(post.id, matched);
            candidates.set(post.id, { post, relevance: 0.5, plantKey: matched[0] ?? '' });
          }
        }
      }

      return pickRotatingPosts([...candidates.values()], { limit: 12, seed: day }).map(({ post }) => ({
        ...post,
        matchedPlants: plantMap.get(post.id) ?? [],
      }));
    },
    enabled: plantNames.length > 0,
    staleTime: 1000 * 60 * 60,
    meta: { persist: true },
    gcTime: PERSISTED_QUERY_GC_TIME,
  });
}

export type GridMode = 'seasonal' | 'general' | 'my-plants' | 'plant';

interface GridParams {
  season?: string;
  plantName?: string;
  plantNames?: string[];
}

interface GridResult {
  posts: BlogPost[];
  totalCount: number;
}

export function useBlogPostsGrid(mode: GridMode, params: GridParams, page: number, pageSize = 24) {
  return useQuery({
    queryKey: ['blog-posts', 'grid', mode, params, page, pageSize],
    queryFn: async (): Promise<GridResult> => {
      const from = (page - 1) * pageSize;
      const to = from + pageSize - 1;

      if (mode === 'seasonal') {
        const { data, error, count } = await supabase
          .from('blog_posts')
          .select('*', { count: 'exact' })
          .eq('is_seasonal', true)
          .eq('season', params.season ?? '')
          .order('published_at', { ascending: false })
          .range(from, to);

        if (error) throw error;
        return { posts: (data ?? []) as unknown as BlogPost[], totalCount: count ?? 0 };
      }

      if (mode === 'general') {
        const { data, error, count } = await supabase
          .from('blog_posts')
          .select('*', { count: 'exact' })
          .eq('is_general', true)
          .order('published_at', { ascending: false })
          .range(from, to);

        if (error) throw error;
        return { posts: (data ?? []) as unknown as BlogPost[], totalCount: count ?? 0 };
      }

      if (mode === 'plant') {
        const plantName = params.plantName ?? '';

        // Junction table query
        const { data: junctionData, error: junctionError } = await supabase
          .from('blog_post_plants')
          .select('blog_posts(*)')
          .ilike('plant_name', `%${plantName}%`)
          .order('relevance_score', { ascending: false });

        if (junctionError) throw junctionError;

        const seen = new Set<string>();
        const allPosts: BlogPost[] = [];

        for (const row of junctionData ?? []) {
          const post = row.blog_posts as unknown as BlogPost;
          if (post && !seen.has(post.id)) {
            seen.add(post.id);
            allPosts.push(post);
          }
        }

        // Fallback: text search for more results
        const nameFilters = [`title.ilike.%${plantName}%`, `summary.ilike.%${plantName}%`];
        const firstWord = plantName.split(/[\s''']/)[0];
        if (firstWord.length >= 6 && firstWord !== plantName) {
          nameFilters.push(`title.ilike.%${firstWord}%`, `summary.ilike.%${firstWord}%`);
        }

        const { data: searchData, error: searchError } = await supabase
          .from('blog_posts')
          .select('*')
          .or(nameFilters.join(','))
          .order('published_at', { ascending: false });

        if (searchError) throw searchError;

        for (const post of (searchData ?? []) as unknown as BlogPost[]) {
          if (!seen.has(post.id)) {
            seen.add(post.id);
            allPosts.push(post);
          }
        }

        allPosts.sort(byNewest);

        return {
          posts: allPosts.slice(from, to + 1),
          totalCount: allPosts.length,
        };
      }

      // mode === 'my-plants'
      const plantNames = params.plantNames ?? [];
      if (plantNames.length === 0) return { posts: [], totalCount: 0 };

      const ilikeFilters = plantNames.map((n) => `plant_name.ilike.%${n}%`).join(',');
      const { data: junctionData, error: junctionError } = await supabase
        .from('blog_post_plants')
        .select('blog_posts(*)')
        .or(ilikeFilters)
        .order('relevance_score', { ascending: false });

      if (junctionError) throw junctionError;

      const seen = new Set<string>();
      const allPosts: BlogPost[] = [];

      for (const row of junctionData ?? []) {
        const post = row.blog_posts as unknown as BlogPost;
        if (post && !seen.has(post.id)) {
          seen.add(post.id);
          allPosts.push(post);
        }
      }

      // Fallback text search for unmatched plants
      const junctionNames = new Set(
        (junctionData ?? []).map((r) => (r as { plant_name?: string }).plant_name?.toLowerCase()).filter(Boolean)
      );
      const unmatchedPlants = plantNames.filter((n) => {
        const nLower = n.toLowerCase();
        return ![...junctionNames].some((jn) => jn!.includes(nLower) || nLower.includes(jn!));
      });

      if (unmatchedPlants.length > 0 || allPosts.length < pageSize) {
        const searchPlants = unmatchedPlants.length > 0 ? unmatchedPlants : plantNames;
        const nameFilters = searchPlants.flatMap((name) => {
          const filters = [`title.ilike.%${name}%`, `summary.ilike.%${name}%`];
          const firstWord = name.split(/[\s''']/)[0];
          if (firstWord.length >= 6 && firstWord !== name) {
            filters.push(`title.ilike.%${firstWord}%`, `summary.ilike.%${firstWord}%`);
          }
          return filters;
        });

        if (nameFilters.length > 0) {
          const { data: searchData, error: searchError } = await supabase
            .from('blog_posts')
            .select('*')
            .or(nameFilters.join(','))
            .order('published_at', { ascending: false });

          if (searchError) throw searchError;

          for (const post of (searchData ?? []) as unknown as BlogPost[]) {
            if (!seen.has(post.id)) {
              seen.add(post.id);
              allPosts.push(post);
            }
          }
        }
      }

      allPosts.sort(byNewest);

      return {
        posts: allPosts.slice(from, to + 1),
        totalCount: allPosts.length,
      };
    },
    staleTime: 1000 * 60 * 60,
  });
}

export function useSeasonalBlogPosts(season: string | null) {
  return useQuery({
    queryKey: ['blog-posts', 'seasonal', season],
    queryFn: async (): Promise<BlogPost[]> => {
      if (!season) return [];

      const { data, error } = await supabase
        .from('blog_posts')
        .select('*')
        .eq('is_seasonal', true)
        .eq('season', season)
        .order('published_at', { ascending: false })
        .limit(8);

      if (error) throw error;
      return (data ?? []) as unknown as BlogPost[];
    },
    enabled: !!season,
    staleTime: 1000 * 60 * 60,
    meta: { persist: true },
    gcTime: PERSISTED_QUERY_GC_TIME,
  });
}
