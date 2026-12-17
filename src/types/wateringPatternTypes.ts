/**
 * TypeScript interfaces for watering pattern analysis system
 */

export interface WateringPatternAnalysis {
  plantId: string;
  currentSchedule: number;
  actualAverageInterval: number;
  pattern: 'early' | 'late' | 'consistent' | 'irregular';
  confidence: 'low' | 'medium' | 'high';
  suggestedAdjustment?: number;
  /** Why `suggestedAdjustment` was suggested; set whenever it is */
  adjustmentReasoning?: string[];
  reasoning: string[];
  /** Health observations logged during late waterings, used to contextualise suggestions */
  healthObservationContext?: {
    healthyCount: number;
    stressedCount: number;
    totalObservations: number;
  };
  /** Postponement behaviour within the analysis window */
  postponementContext?: {
    /** "Soil still moist" postponements under the current schedule */
    count: number;
    /** Average, per watering cycle, of how many days past due the plant was still fine */
    averageDelayDays: number;
    /** count >= 2 AND averageDelayDays >= 2: enough to suggest a longer schedule */
    isSignificant: boolean;
    /** Postponements for other reasons (away, forgot, unwell, rain), which aren't evidence */
    setAsideCount: number;
  };
  /** Set when the analysis window was clipped to a seasonal boundary or a schedule change */
  analysisWindowNote?: string;
  /**
   * When the schedule last changed, if that is recent enough to have clipped the evidence.
   * Only waterings and postponements logged since then are judged against the current schedule.
   */
  scheduleChangedAt?: string;
}

export interface WateringPatternData {
  plantId: string;
  records: WateringRecordForAnalysis[];
  suggestedDays: number;
  analysisDate: Date;
  /** When set, the analysis window is clipped to start from this date (prevents mixing pre/post-seasonal-transition data) */
  lastSeasonalTransitionDate?: Date;
  /**
   * When `suggestedDays` took effect (`user_plants.schedule_changed_at`). Evidence from before
   * this was gathered under a different schedule, so it is ignored: judging a new schedule by
   * the old one's waterings is what made accepted tips produce further tips.
   */
  scheduleChangedAt?: Date;
  /** The schedule before the last change (`user_plants.previous_watering_days`) */
  previousScheduleDays?: number | null;
  /**
   * When the seasonal review last looked at this plant (`user_plants.last_schedule_review`).
   * Schedule suggestions are held for a while after it so they don't contradict the review.
   */
  lastScheduleReviewAt?: Date;
}

export interface WateringRecordForAnalysis {
  id: string;
  watered_at: string;
  notes?: string | null;
  /**
   * Discriminator from `watering_records.record_type`. Authoritative for telling a real
   * watering from a postponement; the legacy notes marker is only a fallback.
   */
  record_type?: string | null;
  /** Why a postponement was made (`watering_records.postpone_reason`); null on older rows */
  postpone_reason?: string | null;
  /** When the record was made. For a postponement, `watered_at` is the day it lands on. */
  created_at?: string | null;
}

export interface PatternAnalysisResult {
  pattern: WateringPatternAnalysis['pattern'];
  confidence: WateringPatternAnalysis['confidence'];
  intervals: number[];
  averageInterval: number;
  deviationFromSchedule: number;
  consistencyScore: number;
  dataQuality: 'insufficient' | 'limited' | 'good' | 'excellent';
}

export interface ScheduleAdjustmentSuggestion {
  currentSchedule: number;
  suggestedSchedule: number;
  adjustmentType: 'increase' | 'decrease' | 'maintain';
  confidence: 'low' | 'medium' | 'high';
  reasoning: string[];
  potentialBenefits: string[];
}

export interface PatternInsight {
  type: 'schedule_adjustment' | 'consistency_improvement' | 'overwatering_risk' | 'underwatering_risk' | 'postponement_pattern';
  severity: 'low' | 'medium' | 'high';
  title: string;
  description: string;
  actionable: boolean;
  suggestion?: ScheduleAdjustmentSuggestion;
}

export interface PatternAnalysisOptions {
  minRecords?: number;
  analysisWindowDays?: number;
  consistencyThreshold?: number;
  earlyLateThresholdDays?: number;
}

export interface PatternAnalysisStats {
  totalRecords: number;
  recordsUsed: number;
  timeSpanDays: number;
  averageInterval: number;
  standardDeviation: number;
  minInterval: number;
  maxInterval: number;
  dataQuality: 'insufficient' | 'limited' | 'good' | 'excellent';
}