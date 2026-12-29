import { supabase } from '@/integrations/supabase/client';
import { WeatherData } from './weatherTypes';
import { Season } from './seasonalDetectionService';
import type { Database } from '@/integrations/supabase/types';
import { getPlantSummary } from '@/data/plantSummaries';
import { getSeasonalSuggestion } from './calendarSeasonalService';
import { getSeasonYear, resolveHemisphereFromEnvironment } from '@/utils/season';
import { chosenSchedule, readSchedule, seasonalSchedule } from '@/utils/watering/seasonalInterval';

type PlantSeasonalSchedule = Database['public']['Tables']['plant_seasonal_schedules']['Row'];
type PlantSeasonalScheduleInsert = Database['public']['Tables']['plant_seasonal_schedules']['Insert'];

export interface SeasonalScheduleSuggestion {
  plant_id: string;
  plant_nickname: string;
  current_watering_days: number;
  suggested_days: number;
  confidence: 'high' | 'medium' | 'low';
  reasoning: string[];
  based_on: 'species' | 'typical_houseplant' | 'your_choice';
  growing_season_days: number;
}

class ScheduleVersioningService {
  /**
   * Generate seasonal schedule suggestions for all user plants
   */
  async generateSeasonalSuggestions(
    userId: string,
    newSeason: Season
  ): Promise<SeasonalScheduleSuggestion[]> {
    try {
      // Get user's plants
      const { data: plants, error: plantsError } = await supabase
        .from('user_plants')
        .select('*')
        .eq('user_id', userId);

      if (plantsError) throw plantsError;
      if (!plants || plants.length === 0) return [];

      const suggestions: SeasonalScheduleSuggestion[] = [];

      for (const plant of plants) {
        const suggestion = await this.generatePlantSuggestion(plant, newSeason);

        if (suggestion) {
          suggestions.push(suggestion);
        }
      }

      return suggestions;
    } catch (error) {
      console.error('Error generating seasonal suggestions:', error);
      throw error;
    }
  }

  /** The same suggestion the calendar review makes; weather decides when, not how much. */
  private async generatePlantSuggestion(
    plant: Database['public']['Tables']['user_plants']['Row'],
    season: Season
  ): Promise<SeasonalScheduleSuggestion | null> {
    const { data: lastSeasonal, error } = await supabase
      .from('plant_seasonal_schedules')
      .select('season, watering_days')
      .eq('plant_id', plant.id)
      .not('applied_at', 'is', null)
      .order('applied_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      console.error(`Error generating suggestion for plant ${plant.id}:`, error);
      return null;
    }

    const species = getPlantSummary(plant.plant_type);
    const suggestion = getSeasonalSuggestion({
      plant,
      species,
      season,
      hemisphere: resolveHemisphereFromEnvironment().hemisphere,
      lastSeasonal,
    });
    if (!suggestion) return null;

    const hasSpeciesData = Boolean(species?.care?.watering);
    return {
      plant_id: plant.id,
      plant_nickname: plant.nickname,
      current_watering_days: suggestion.currentDays,
      suggested_days: suggestion.suggestedDays,
      growing_season_days: suggestion.growingSeasonDays,
      confidence: hasSpeciesData ? 'high' : 'medium',
      reasoning: [suggestion.reasoning],
      based_on: hasSpeciesData ? 'species' : 'typical_houseplant',
    };
  }

  /**
   * Save a seasonal schedule to the database
   *
   * @param growingSeasonDays - the suggestion's anchor; omit when the user picked the number
   */
  async saveSeasonalSchedule(
    plantId: string,
    season: Season,
    wateringDays: number,
    weatherConditions: WeatherData,
    growingSeasonDays?: number
  ): Promise<void> {
    try {
      const { hemisphere } = resolveHemisphereFromEnvironment();
      const scheduleData: PlantSeasonalScheduleInsert = {
        plant_id: plantId,
        season,
        watering_days: wateringDays,
        year: getSeasonYear(season, new Date(), hemisphere),
        weather_conditions: {
          temperature: weatherConditions.current_temp_celsius,
          humidity: weatherConditions.current_humidity_percent,
          daylight_hours: weatherConditions.daylight_hours,
          season: weatherConditions.season
        },
        user_modified: growingSeasonDays === undefined,
        applied_at: new Date().toISOString()
      };

      const { error } = await supabase
        .from('plant_seasonal_schedules')
        .upsert(scheduleData, {
          onConflict: 'plant_id,season,year'
        });

      if (error) throw error;

      // Also update the plant's current watering schedule
      const { data: plant, error: fetchError } = await supabase
        .from('user_plants')
        .select('plant_type, suggested_watering_days, growing_season_days, schedule_season, schedule_changed_at, created_at')
        .eq('id', plantId)
        .single();
      if (fetchError) throw fetchError;
      const species = getPlantSummary(plant.plant_type);

      const { error: plantError } = await supabase
        .from('user_plants')
        .update({
          ...(growingSeasonDays === undefined
            ? chosenSchedule(species, wateringDays, season, readSchedule(plant, species, hemisphere))
            : seasonalSchedule(species, growingSeasonDays, season)),
          last_schedule_review: new Date().toISOString()
        })
        .eq('id', plantId);

      if (plantError) throw plantError;

    } catch (error) {
      console.error('Error saving seasonal schedule:', error);
      throw error;
    }
  }

  /**
   * Get schedule history for a plant and season
   */
  async getScheduleHistory(
    plantId: string,
    season: Season
  ): Promise<PlantSeasonalSchedule[]> {
    try {
      const { data, error } = await supabase
        .from('plant_seasonal_schedules')
        .select('*')
        .eq('plant_id', plantId)
        .eq('season', season)
        .order('year', { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error('Error getting schedule history:', error);
      throw error;
    }
  }

  /**
   * Get all seasonal schedules for a user's plants
   */
  async getUserSeasonalSchedules(userId: string): Promise<PlantSeasonalSchedule[]> {
    try {
      const { data, error } = await supabase
        .from('plant_seasonal_schedules')
        .select(`
          *,
          user_plants!inner(user_id, nickname, plant_type)
        `)
        .eq('user_plants.user_id', userId)
        .order('year', { ascending: false });

      if (error) throw error;
      return data || [];
    } catch (error) {
      console.error('Error getting user seasonal schedules:', error);
      throw error;
    }
  }

  /**
   * Mark plants as reviewed for a season
   */
  async markPlantsReviewed(plantIds: string[]): Promise<void> {
    try {
      const { error } = await supabase
        .from('user_plants')
        .update({ last_schedule_review: new Date().toISOString() })
        .in('id', plantIds);

      if (error) throw error;
    } catch (error) {
      console.error('Error marking plants as reviewed:', error);
      throw error;
    }
  }
}

// Export singleton instance
export const scheduleVersioningService = new ScheduleVersioningService();
export default scheduleVersioningService;
