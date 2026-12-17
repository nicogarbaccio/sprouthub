/**
 * Core watering pattern analysis service
 * Analyzes user watering behavior and suggests schedule adjustments
 */

import {
  WateringPatternAnalysis,
  WateringPatternData,
  WateringRecordForAnalysis,
  PatternAnalysisResult,
  ScheduleAdjustmentSuggestion,
  PatternInsight,
  PatternAnalysisOptions,
  PatternAnalysisStats,
} from '@/types/wateringPatternTypes';
import {
  LATE_HEALTHY_PREFIX,
  LATE_STRESSED_PREFIX,
  isPostponementRecord,
} from '@/utils/watering/notesPrefixes';
import { getPostponeReason, isScheduleEvidence } from '@/utils/watering/postponeReasons';

const DEFAULT_OPTIONS: Required<PatternAnalysisOptions> = {
  minRecords: 3,
  analysisWindowDays: 60,
  consistencyThreshold: 0.8,
  earlyLateThresholdDays: 1.5, // More sensitive to detect early/late patterns
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * After a schedule change, a suggestion pointing the other way is held for this long. The
 * evidence window already restarts at the change, so this only matters for short schedules,
 * where a handful of waterings fit inside a month: one odd week shouldn't undo a change the
 * user just made. A stressed plant after a lengthened schedule still gets a shorter one.
 */
export const REVERSAL_HOLD_DAYS = 30;

/** Schedule suggestions are held this long after a seasonal review, so they don't contradict it. */
export const REVIEW_HOLD_DAYS = 14;

/** Upper bound for a suggested schedule from pattern analysis. */
const MAX_PATTERN_SUGGESTION_DAYS = 30;

/**
 * A longer schedule suggested from postponements grows by at most this fraction of the current
 * one. A single "check again in a week" on a 7-day plant would otherwise double it in one go.
 * Accepting a suggestion restarts the evidence, so a plant that keeps lasting longer still
 * gets there in a few steps, each one checked against how it actually did.
 */
const MAX_POSTPONEMENT_STEP = 0.5;

/** Where the evidence window starts, and what (if anything) moved it later than the default. */
interface EvidenceWindow {
  start: Date;
  clippedBy: 'schedule_change' | 'season' | null;
}

/** Internal structure returned by analyzePostponementSignal */
interface PostponementSignal {
  /** "Soil still moist" postponements made under the current schedule */
  count: number;
  /** Mean over watering cycles of how many days past due the plant was still fine */
  averageDelayDays: number;
  /** "Soil still moist" postponements in cycles held off 2+ days past due */
  delaysAboveThreshold: number;
  /** count >= 2 AND averageDelayDays >= 2 */
  isSignificant: boolean;
  /** Postponements for other reasons in the window, which say nothing about the schedule */
  setAsideCount: number;
}

/** A postponement placed in the watering cycle it was made in */
interface CycledPostponement {
  record: WateringRecordForAnalysis;
  /** The watering that started the cycle */
  cycleStart: WateringRecordForAnalysis;
  /** The watering that ended it, if the plant has been watered since */
  cycleEnd: WateringRecordForAnalysis | null;
  /** When the postponement was made */
  madeAt: Date;
  isEvidence: boolean;
}

/** Internal structure returned by evaluateUnifiedEvidence */
interface UnifiedEvidenceResult {
  verdict: 'allow' | 'veto' | 'insufficient';
  points: number;
}

export class WateringPatternAnalyzer {
  private options: Required<PatternAnalysisOptions>;

  constructor(options?: PatternAnalysisOptions) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  /**
   * Main analysis method - analyzes watering patterns for a plant
   */
  public analyzePattern(data: WateringPatternData): WateringPatternAnalysis {
    // Only evidence gathered under the current schedule, in the current season, counts.
    const window = this.evidenceWindow(data);

    // Actual waterings in the window (excludes postponements)
    const relevantRecords = this.filterRelevantRecords(data.records, data.analysisDate, window.start);

    // "Soil still moist" postponements are the most reliable signal that a schedule is too
    // aggressive. Postponements for other reasons are set aside.
    const postponementSignal = this.analyzePostponementSignal(
      data.records,
      data.analysisDate,
      window.start,
      data.suggestedDays
    );

    const intervals = this.calculateWateringIntervals(relevantRecords, this.disruptedCycleStarts(data.records));

    // Not enough waterings to read a pattern; postponements alone can still justify a change
    if (relevantRecords.length < this.options.minRecords || intervals.length < this.options.minRecords - 1) {
      const fallback = this.applyHolds(
        this.postponementOnlyAdjustment(data.suggestedDays, relevantRecords, postponementSignal),
        data,
        relevantRecords
      );
      return this.createInsufficientDataAnalysis(data, window, postponementSignal, relevantRecords, fallback);
    }

    // Perform pattern analysis
    const analysisResult = this.performPatternAnalysis(intervals, data.suggestedDays);

    // One schedule suggestion per plant: from the watering intervals when they're conclusive,
    // otherwise from postponements. Then held back if it would contradict a recent change.
    const suggestion = this.applyHolds(
      this.generateScheduleAdjustment(
        data.suggestedDays,
        analysisResult,
        intervals,
        relevantRecords,
        postponementSignal
      ) ?? this.postponementOnlyAdjustment(data.suggestedDays, relevantRecords, postponementSignal),
      data,
      relevantRecords
    );

    // Generate reasoning (enriched with postponement context where relevant)
    const reasoning = this.generateReasoning(
      analysisResult,
      data.suggestedDays,
      intervals,
      postponementSignal
    );

    // Summarise health observations for UI messaging
    const observedRecords = relevantRecords.filter(
      r => r.notes?.startsWith(LATE_HEALTHY_PREFIX) || r.notes?.startsWith(LATE_STRESSED_PREFIX)
    );
    const healthObservationContext = {
      healthyCount: observedRecords.filter(r => r.notes?.startsWith(LATE_HEALTHY_PREFIX)).length,
      stressedCount: observedRecords.filter(r => r.notes?.startsWith(LATE_STRESSED_PREFIX)).length,
      totalObservations: observedRecords.length,
    };

    const postponementContext = this.postponementContext(postponementSignal);

    return {
      plantId: data.plantId,
      currentSchedule: data.suggestedDays,
      actualAverageInterval: Math.round(analysisResult.averageInterval * 10) / 10,
      pattern: analysisResult.pattern,
      confidence: analysisResult.confidence,
      suggestedAdjustment: suggestion?.suggestedSchedule,
      adjustmentReasoning: suggestion?.reasoning,
      reasoning,
      healthObservationContext,
      postponementContext,
      ...this.windowAnnotations(data, window),
    };
  }

  /**
   * Start of the evidence window: the default lookback, moved later by a seasonal transition or
   * a schedule change inside it, whichever is most recent.
   *
   * The schedule-change clip is what keeps an accepted tip from producing another one. Without
   * it, the waterings and postponements that justified moving 7 → 10 days were re-measured
   * against the new 10-day schedule and justified 14, then 14 justified more, and so on.
   */
  private evidenceWindow(data: WateringPatternData): EvidenceWindow {
    let window: EvidenceWindow = {
      start: new Date(data.analysisDate.getTime() - this.options.analysisWindowDays * DAY_MS),
      clippedBy: null,
    };
    if (data.lastSeasonalTransitionDate && data.lastSeasonalTransitionDate > window.start) {
      window = { start: data.lastSeasonalTransitionDate, clippedBy: 'season' };
    }
    if (data.scheduleChangedAt && data.scheduleChangedAt > window.start) {
      window = { start: data.scheduleChangedAt, clippedBy: 'schedule_change' };
    }
    return window;
  }

  /** UI notes explaining a clipped window */
  private windowAnnotations(
    data: WateringPatternData,
    window: EvidenceWindow
  ): Pick<WateringPatternAnalysis, 'analysisWindowNote' | 'scheduleChangedAt'> {
    if (window.clippedBy === 'schedule_change') {
      const changedOn = window.start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      return {
        analysisWindowNote: `Only counting waterings since the schedule changed to every ${data.suggestedDays} days on ${changedOn}`,
        scheduleChangedAt: window.start.toISOString(),
      };
    }
    if (window.clippedBy === 'season') {
      return { analysisWindowNote: 'Using only post-season-change data to give you accurate seasonal analysis' };
    }
    return {};
  }

  /**
   * A longer schedule from postponements alone, for when the watering intervals don't settle the
   * question: the current schedule plus how many days past due the plant was still fine, grown
   * by at most MAX_POSTPONEMENT_STEP at a time.
   *
   * "Soil still moist" is the user saying they checked, so two of them adding up to 2+ days past
   * due are enough on their own (see analyzePostponementSignal). A stressed observation still
   * vetoes it. Because postponements are only counted since the last schedule change, accepting
   * this resets the evidence: it can't fire again until the soil is still moist on the new
   * schedule too.
   */
  private postponementOnlyAdjustment(
    currentSchedule: number,
    records: WateringRecordForAnalysis[],
    postponementSignal: PostponementSignal
  ): ScheduleAdjustmentSuggestion | null {
    if (!postponementSignal.isSignificant) return null;
    if (records.some(r => r.notes?.startsWith(LATE_STRESSED_PREFIX))) return null;

    const maxStep = Math.max(1, Math.round(currentSchedule * MAX_POSTPONEMENT_STEP));
    const suggestedSchedule = Math.min(
      MAX_PATTERN_SUGGESTION_DAYS,
      currentSchedule + maxStep,
      Math.max(2, Math.round(currentSchedule + postponementSignal.averageDelayDays))
    );
    if (suggestedSchedule <= currentSchedule) return null;

    const { count, averageDelayDays } = postponementSignal;
    return {
      currentSchedule,
      suggestedSchedule,
      adjustmentType: 'increase',
      // Repeated checks that found the soil still moist, well past due
      confidence: 'medium',
      reasoning: [
        `The soil was still moist ${count} times when watering was due, and the plant was fine about ${averageDelayDays.toFixed(1)} days past due on average, ` +
          `suggesting the current schedule is more frequent than your plant needs`,
        `Extending to ${suggestedSchedule} days matches how long it's actually been lasting`,
      ],
      potentialBenefits: this.getPotentialBenefits('increase', 'late'),
    };
  }

  /**
   * Withholds a suggestion that would contradict a recent decision:
   *   - any change within REVIEW_HOLD_DAYS of a seasonal review
   *   - a reversal of the last schedule change within REVERSAL_HOLD_DAYS of it, unless it's a
   *     shorter schedule for a plant logged as stressed since the change
   */
  private applyHolds(
    suggestion: ScheduleAdjustmentSuggestion | null,
    data: WateringPatternData,
    recordsSinceChange: WateringRecordForAnalysis[]
  ): ScheduleAdjustmentSuggestion | null {
    if (!suggestion) return null;
    const now = data.analysisDate.getTime();

    if (data.lastScheduleReviewAt && now - data.lastScheduleReviewAt.getTime() < REVIEW_HOLD_DAYS * DAY_MS) {
      return null;
    }

    const previous = data.previousScheduleDays;
    if (
      data.scheduleChangedAt &&
      previous != null &&
      previous !== data.suggestedDays &&
      now - data.scheduleChangedAt.getTime() < REVERSAL_HOLD_DAYS * DAY_MS
    ) {
      const lastDirection = data.suggestedDays > previous ? 'increase' : 'decrease';
      if (suggestion.adjustmentType !== lastDirection) {
        const stressedSinceChange = recordsSinceChange.some(r => r.notes?.startsWith(LATE_STRESSED_PREFIX));
        const isRelief = suggestion.adjustmentType === 'decrease' && stressedSinceChange;
        if (!isRelief) return null;
      }
    }

    return suggestion;
  }

  /**
   * Generate pattern insights for UI display
   */
  public generateInsights(analysis: WateringPatternAnalysis): PatternInsight[] {
    const insights: PatternInsight[] = [];

    // Schedule adjustment insight
    if (analysis.suggestedAdjustment && analysis.suggestedAdjustment !== analysis.currentSchedule) {
      const adjustmentType = analysis.suggestedAdjustment > analysis.currentSchedule ? 'increase' : 'decrease';
      const severity = this.getSeverityFromConfidence(analysis.confidence);

      insights.push({
        type: 'schedule_adjustment',
        severity,
        title: `Schedule ${adjustmentType === 'increase' ? 'Extension' : 'Shortening'} Suggested`,
        description: `Based on how you've been watering, consider ${adjustmentType === 'increase' ? 'extending' : 'shortening'} the schedule to ${analysis.suggestedAdjustment} days.`,
        actionable: true,
        suggestion: {
          currentSchedule: analysis.currentSchedule,
          suggestedSchedule: analysis.suggestedAdjustment,
          adjustmentType,
          confidence: analysis.confidence,
          reasoning: analysis.adjustmentReasoning ?? analysis.reasoning,
          potentialBenefits: this.getPotentialBenefits(adjustmentType, analysis.pattern),
        },
      });
    }

    // Pattern consistency insight
    if (analysis.pattern === 'irregular' && analysis.confidence === 'high') {
      insights.push({
        type: 'consistency_improvement',
        severity: 'medium',
        title: 'Irregular Watering Pattern Detected',
        description: 'Your watering schedule varies significantly. Consider setting reminders for more consistent care.',
        actionable: true,
      });
    }

    // Overwatering risk insight
    if (analysis.pattern === 'early' && analysis.confidence !== 'low') {
      const daysDifference = analysis.currentSchedule - analysis.actualAverageInterval;
      if (daysDifference >= 3) {
        insights.push({
          type: 'overwatering_risk',
          severity: 'high',
          title: 'Potential Overwatering Risk',
          description: `You're watering ${daysDifference.toFixed(1)} days earlier than recommended, which could lead to overwatering.`,
          actionable: true,
        });
      }
    }

    // Underwatering risk insight
    if (analysis.pattern === 'late' && analysis.confidence !== 'low') {
      const daysDifference = analysis.actualAverageInterval - analysis.currentSchedule;
      if (daysDifference >= 3) {
        insights.push({
          type: 'underwatering_risk',
          severity: 'medium',
          title: 'Potential Underwatering Risk',
          description: `You're watering ${daysDifference.toFixed(1)} days later than recommended. Your plant might benefit from more frequent watering.`,
          actionable: true,
        });
      }
    }

    // Postponement pattern insight: advice only. Postponements feed the single schedule
    // suggestion above rather than offering a second, differently-computed number. Shown only
    // when there's no schedule suggestion, so the two never stack.
    const hasScheduleAdjustment = insights.some(i => i.type === 'schedule_adjustment');
    const postponeCount = analysis.postponementContext?.count ?? 0;
    if (!hasScheduleAdjustment && postponeCount >= 2) {
      const isSignificant = analysis.postponementContext?.isSignificant ?? false;
      const avgDelay = analysis.postponementContext?.averageDelayDays ?? 0;
      insights.push({
        type: 'postponement_pattern',
        severity: isSignificant ? 'medium' : 'low',
        title: 'Frequent Postponements Detected',
        description:
          `The soil was still moist ${postponeCount} time${postponeCount !== 1 ? 's' : ''} recently when watering was due` +
          (avgDelay > 0 ? ` (fine about ${avgDelay.toFixed(1)} days past due on average)` : '') +
          '. If that keeps happening, a longer schedule may suit this plant.',
        actionable: false,
      });
    }

    return insights;
  }

  /**
   * Get detailed statistics for pattern analysis
   */
  public getAnalysisStats(records: WateringRecordForAnalysis[], analysisDate: Date): PatternAnalysisStats {
    const relevantRecords = this.filterRelevantRecords(records, analysisDate);
    const intervals = this.calculateWateringIntervals(relevantRecords, this.disruptedCycleStarts(records));

    if (intervals.length === 0) {
      return {
        totalRecords: records.length,
        recordsUsed: relevantRecords.length,
        timeSpanDays: 0,
        averageInterval: 0,
        standardDeviation: 0,
        minInterval: 0,
        maxInterval: 0,
        dataQuality: 'insufficient',
      };
    }

    const average = intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length;
    const variance = intervals.reduce((sum, interval) => sum + Math.pow(interval - average, 2), 0) / intervals.length;
    const standardDeviation = Math.sqrt(variance);

    const firstRecord = new Date(relevantRecords[relevantRecords.length - 1].watered_at);
    const lastRecord = new Date(relevantRecords[0].watered_at);
    const timeSpanDays = Math.ceil((lastRecord.getTime() - firstRecord.getTime()) / (1000 * 60 * 60 * 24));

    const consistencyScore = standardDeviation / average;
    const dataQuality = this.assessDataQuality(relevantRecords.length, 1 - consistencyScore);

    return {
      totalRecords: records.length,
      recordsUsed: relevantRecords.length,
      timeSpanDays,
      averageInterval: Math.round(average * 10) / 10,
      standardDeviation: Math.round(standardDeviation * 10) / 10,
      minInterval: Math.min(...intervals),
      maxInterval: Math.max(...intervals),
      dataQuality,
    };
  }

  /**
   * Filter records to the evidence window and exclude postponements.
   * `windowStart` defaults to the plain lookback; see `evidenceWindow` for the clipped one.
   */
  private filterRelevantRecords(
    records: WateringRecordForAnalysis[],
    analysisDate: Date,
    windowStart: Date = new Date(analysisDate.getTime() - this.options.analysisWindowDays * DAY_MS)
  ): WateringRecordForAnalysis[] {
    return records
      .filter(record => {
        // Exclude postponement records — they are analyzed separately
        if (isPostponementRecord(record)) {
          return false;
        }

        const recordDate = new Date(record.watered_at);
        return recordDate >= windowStart && recordDate <= analysisDate;
      })
      .sort((a, b) => new Date(b.watered_at).getTime() - new Date(a.watered_at).getTime()); // Most recent first
  }

  /**
   * Places each postponement in the watering cycle it was made in: after the last watering
   * before it was made, and before the next one.
   *
   * "Made" is `created_at`. `watered_at` is the day the postponement lands on, which can be a
   * week out, after the user has already watered. Records without `created_at` (tests, rows
   * from before it was selected) fall back to it.
   */
  private cyclePostponements(allRecords: WateringRecordForAnalysis[]): CycledPostponement[] {
    const waterings = allRecords
      .filter(r => !isPostponementRecord(r))
      .sort((a, b) => new Date(a.watered_at).getTime() - new Date(b.watered_at).getTime());

    const cycled: CycledPostponement[] = [];
    for (const record of allRecords) {
      if (!isPostponementRecord(record)) continue;
      const madeAt = new Date(record.created_at ?? record.watered_at);

      let startIndex = -1;
      while (startIndex + 1 < waterings.length && new Date(waterings[startIndex + 1].watered_at) < madeAt) {
        startIndex++;
      }
      // No watering before it: no cycle and no due date to measure against
      if (startIndex === -1) continue;

      cycled.push({
        record,
        cycleStart: waterings[startIndex],
        cycleEnd: waterings[startIndex + 1] ?? null,
        madeAt,
        isEvidence: isScheduleEvidence(getPostponeReason(record)),
      });
    }
    return cycled;
  }

  /**
   * Waterings that started a cycle with a postponement for a reason other than the soil being
   * moist. The gap to the next watering was set by the user being away, forgetting, the plant
   * being unwell or rain, not by how fast the plant dried out, so it is left out of the
   * interval analysis.
   */
  private disruptedCycleStarts(allRecords: WateringRecordForAnalysis[]): Set<string> {
    return new Set(
      this.cyclePostponements(allRecords)
        .filter(p => !p.isEvidence)
        .map(p => p.cycleStart.id)
    );
  }

  /**
   * How strongly "soil still moist" postponements say the schedule is too frequent.
   *
   * Measured per watering cycle rather than per postponement: how many days past due the plant
   * was still fine, which is the last time in the cycle the user checked and found the soil
   * moist (when they made the postponement, not the day it lands on: "check again in a week"
   * is a guess, and only the next check confirms it). Three one-day pushes and two three-day
   * pushes reaching the same day say the same thing, and land on the same number.
   *
   * Postponements for other reasons (away, forgot, unwell, rain) are counted separately and
   * never strengthen the signal.
   *
   * Significant once the soil was found moist at least twice, with the plant fine 2+ days past
   * due on average: two checks are what separates a slow plant from a single guess.
   */
  private analyzePostponementSignal(
    allRecords: WateringRecordForAnalysis[],
    analysisDate: Date,
    windowStart: Date,
    suggestedDays: number
  ): PostponementSignal {
    // Only postponements made under the current schedule (windowStart is at or after the
    // last schedule change) are measured against it. Pending ones can land well after
    // analysisDate, so there's no upper bound on the day they land on.
    const inWindow = this.cyclePostponements(allRecords).filter(
      p => p.madeAt >= windowStart && p.madeAt <= analysisDate
    );

    const setAsideCount = inWindow.filter(p => !p.isEvidence).length;
    const evidence = inWindow.filter(p => p.isEvidence);
    if (evidence.length === 0) {
      return { count: 0, averageDelayDays: 0, delaysAboveThreshold: 0, isSignificant: false, setAsideCount };
    }

    const byCycle = new Map<string, CycledPostponement[]>();
    for (const p of evidence) {
      const list = byCycle.get(p.cycleStart.id) ?? [];
      list.push(p);
      byCycle.set(p.cycleStart.id, list);
    }

    const heldOff: number[] = [];
    let delaysAboveThreshold = 0;
    for (const cycle of byCycle.values()) {
      const { cycleStart, cycleEnd } = cycle[0];
      const dueAt = new Date(cycleStart.watered_at).getTime() + suggestedDays * DAY_MS;
      const lastCheck = Math.max(...cycle.map(p => p.madeAt.getTime()));
      // A watering logged as earlier than the check (backdated) caps it
      const fineUntil = cycleEnd ? Math.min(lastCheck, new Date(cycleEnd.watered_at).getTime()) : lastCheck;
      const days = Math.max(0, (fineUntil - dueAt) / DAY_MS);

      heldOff.push(days);
      if (days >= 2) delaysAboveThreshold += cycle.length;
    }

    const averageDelayDays = heldOff.reduce((sum, d) => sum + d, 0) / heldOff.length;

    return {
      count: evidence.length,
      averageDelayDays,
      delaysAboveThreshold,
      isSignificant: evidence.length >= 2 && averageDelayDays >= 2,
      setAsideCount,
    };
  }

  private postponementContext(signal: PostponementSignal): WateringPatternAnalysis['postponementContext'] {
    return {
      count: signal.count,
      averageDelayDays: Math.round(signal.averageDelayDays * 10) / 10,
      isSignificant: signal.isSignificant,
      setAsideCount: signal.setAsideCount,
    };
  }

  /**
   * Calculate intervals between consecutive watering records
   */
  private calculateWateringIntervals(
    records: WateringRecordForAnalysis[],
    disruptedCycleStarts: Set<string> = new Set()
  ): number[] {
    if (records.length < 2) return [];

    const intervals: number[] = [];

    for (let i = 0; i < records.length - 1; i++) {
      // The cycle after this watering was stretched by circumstance; see disruptedCycleStarts
      if (disruptedCycleStarts.has(records[i + 1].id)) continue;

      const current = new Date(records[i].watered_at);
      const previous = new Date(records[i + 1].watered_at);
      const intervalDays = (current.getTime() - previous.getTime()) / (1000 * 60 * 60 * 24);

      // Only include reasonable intervals (1-90 days).
      // The 45-day cap silently dropped valid intervals for slow-watering plants
      // like cacti and ZZ plants — raised to 90 days to cover them.
      if (intervalDays >= 1 && intervalDays <= 90) {
        intervals.push(intervalDays);
      }
    }

    return intervals;
  }

  /**
   * Perform core pattern analysis
   */
  private performPatternAnalysis(intervals: number[], suggestedDays: number): PatternAnalysisResult {
    if (intervals.length === 0) {
      return {
        pattern: 'irregular',
        confidence: 'low',
        intervals: [],
        averageInterval: 0,
        deviationFromSchedule: 0,
        consistencyScore: 0,
        dataQuality: 'insufficient',
      };
    }

    const averageInterval = intervals.reduce((sum, interval) => sum + interval, 0) / intervals.length;
    const deviationFromSchedule = averageInterval - suggestedDays;

    // Calculate consistency score (1 = perfectly consistent, 0 = completely inconsistent)
    const variance = intervals.reduce((sum, interval) => sum + Math.pow(interval - averageInterval, 2), 0) / intervals.length;
    const standardDeviation = Math.sqrt(variance);
    const coefficientOfVariation = standardDeviation / averageInterval;
    const consistencyScore = Math.max(0, 1 - coefficientOfVariation);

    // Determine pattern type
    const pattern = this.classifyPattern(deviationFromSchedule, consistencyScore);

    // Determine confidence based on data quality and consistency
    const confidence = this.calculateConfidence(intervals.length, consistencyScore, Math.abs(deviationFromSchedule));

    // Assess data quality
    const dataQuality = this.assessDataQuality(intervals.length, consistencyScore);

    return {
      pattern,
      confidence,
      intervals,
      averageInterval,
      deviationFromSchedule,
      consistencyScore,
      dataQuality,
    };
  }

  /**
   * Classify watering pattern based on deviation and consistency
   */
  private classifyPattern(deviationFromSchedule: number, consistencyScore: number): PatternAnalysisResult['pattern'] {
    const absDeviation = Math.abs(deviationFromSchedule);

    // First, check for irregular patterns (high inconsistency should override everything)
    // More strict threshold for irregular patterns to catch highly variable intervals
    if (consistencyScore < 0.7) {
      return 'irregular';
    }

    // Check for early or late patterns with sufficient consistency
    // Early pattern: watering significantly before schedule
    if (deviationFromSchedule <= -this.options.earlyLateThresholdDays) {
      // If reasonably consistent, it's clearly early
      if (consistencyScore >= 0.3) {
        return 'early';
      }
      // Even with low consistency, if highly deviated, still early
      if (deviationFromSchedule <= -3.0) {
        return 'early';
      }
    }

    // Additional check for moderately early patterns with high consistency (respect custom threshold)
    const moderateEarlyThreshold = Math.min(-1.0, -this.options.earlyLateThresholdDays + 0.5);
    if (deviationFromSchedule <= moderateEarlyThreshold && consistencyScore >= 0.7) {
      return 'early';
    }

    // Late pattern: watering significantly after schedule
    if (deviationFromSchedule >= this.options.earlyLateThresholdDays) {
      // If reasonably consistent, it's clearly late
      if (consistencyScore >= 0.3) {
        return 'late';
      }
      // Even with low consistency, if highly deviated, still late
      if (deviationFromSchedule >= 3.0) {
        return 'late';
      }
    }

    // Additional check for moderately late patterns with high consistency (respect custom threshold)
    const moderateLateThreshold = Math.max(1.0, this.options.earlyLateThresholdDays - 0.5);
    if (deviationFromSchedule >= moderateLateThreshold && consistencyScore >= 0.7) {
      return 'late';
    }

    // If very close to schedule and highly consistent, mark as consistent
    // Use dynamic threshold based on custom early/late thresholds
    const consistentDevThreshold = Math.max(1.0, this.options.earlyLateThresholdDays - 1.0);
    if (absDeviation <= consistentDevThreshold && consistencyScore >= this.options.consistencyThreshold) {
      return 'consistent';
    }

    // Default to irregular for ambiguous cases
    return 'irregular';
  }

  /**
   * Calculate confidence level based on multiple factors
   */
  private calculateConfidence(
    dataPoints: number,
    consistencyScore: number,
    deviationMagnitude: number
  ): PatternAnalysisResult['confidence'] {
    // For highly inconsistent patterns, always return low confidence
    if (consistencyScore < 0.5) {
      return 'low';
    }

    // Require at least 5 data points to reach medium confidence.
    // With only 3-4 waterings the pattern is still forming and a single
    // outlier can swing the analysis significantly.
    if (dataPoints < 5) {
      return 'low';
    }

    let confidenceScore = 0;

    // Data quantity factor (0-0.4) - balanced scoring
    if (dataPoints >= 8) confidenceScore += 0.4;
    else if (dataPoints >= 5) confidenceScore += 0.3;
    else if (dataPoints >= 4) confidenceScore += 0.2;
    else if (dataPoints >= 3) confidenceScore += 0.15;

    // Consistency factor (0-0.4) - more weight to consistency
    confidenceScore += consistencyScore * 0.45;

    // Pattern clarity factor (0-0.15) - less generous for unclear patterns
    if (deviationMagnitude >= 2) confidenceScore += 0.15;
    else if (deviationMagnitude >= 1) confidenceScore += 0.1;
    else if (deviationMagnitude >= 0.5) confidenceScore += 0.05;

    // Bonus for very consistent patterns (consistent score > 0.85 and minimal deviation)
    if (consistencyScore >= 0.85 && deviationMagnitude <= 0.5) {
      confidenceScore += 0.2;
    }

    // Adjusted thresholds based on test expectations
    if (confidenceScore >= 0.75) return 'high';
    if (confidenceScore >= 0.5) return 'medium';
    return 'low';
  }

  /**
   * Assess overall data quality
   */
  private assessDataQuality(dataPoints: number, consistencyScore: number): PatternAnalysisStats['dataQuality'] {
    if (dataPoints < this.options.minRecords) return 'insufficient';
    if (dataPoints >= 7 && consistencyScore >= 0.8) return 'excellent'; // 7+ intervals with high consistency
    if (dataPoints >= 5 && consistencyScore >= 0.6) return 'good';
    if (dataPoints >= 3) return 'limited';
    return 'insufficient';
  }

  /**
   * Generate schedule adjustment suggestion.
   *
   * "Increase" suggestions (water less often) are gated behind a unified
   * evidence model that considers both plant health observations and
   * postponement patterns. Either gate passing is sufficient; any stressed
   * observation vetoes regardless of other evidence.
   */
  private generateScheduleAdjustment(
    currentSchedule: number,
    analysis: PatternAnalysisResult,
    intervals: number[],
    records: WateringRecordForAnalysis[],
    postponementSignal: PostponementSignal
  ): ScheduleAdjustmentSuggestion | null {
    if (analysis.confidence === 'low' || analysis.pattern === 'irregular') {
      return null;
    }

    const { averageInterval, deviationFromSchedule } = analysis;

    // Only suggest adjustments for significant deviations
    if (Math.abs(deviationFromSchedule) < 1.5) {
      return null;
    }

    // Calculate suggested schedule with bounds
    let suggestedSchedule = Math.round(averageInterval);
    suggestedSchedule = Math.max(2, Math.min(MAX_PATTERN_SUGGESTION_DAYS, suggestedSchedule)); // Reasonable bounds
    if (suggestedSchedule === currentSchedule) return null;

    const adjustmentType = suggestedSchedule > currentSchedule ? 'increase' : 'decrease';

    if (adjustmentType === 'increase') {
      // Hard veto: any stressed observation overrides all positive evidence
      const stressedCount = records.filter(r => r.notes?.startsWith(LATE_STRESSED_PREFIX)).length;
      if (stressedCount > 0) return null;

      // Allow if EITHER the legacy gate (2 healthy observations) OR the unified
      // evidence gate (3+ combined points from healthy obs + postponements) passes.
      // This preserves existing behaviour while extending it with postponement signals.
      const legacyOk = this.evaluateHealthObservationGate(records) === 'allow';
      const unifiedOk = this.evaluateUnifiedEvidence(records, postponementSignal).verdict === 'allow';
      if (!legacyOk && !unifiedOk) return null;
    }

    const reasoning = this.generateAdjustmentReasoning(
      currentSchedule,
      suggestedSchedule,
      analysis,
      intervals,
      records,
      postponementSignal
    );

    return {
      currentSchedule,
      suggestedSchedule,
      adjustmentType,
      confidence: analysis.confidence,
      reasoning,
      potentialBenefits: this.getPotentialBenefits(adjustmentType, analysis.pattern),
    };
  }

  /**
   * Legacy gate: allows "water less" only when ≥2 healthy observations with zero stressed.
   * Preserved for backward compatibility and used as the lower bar in the unified gate.
   */
  private evaluateHealthObservationGate(
    records: WateringRecordForAnalysis[]
  ): 'allow' | 'suppress' {
    const observedRecords = records.filter(
      r => r.notes?.startsWith(LATE_HEALTHY_PREFIX) || r.notes?.startsWith(LATE_STRESSED_PREFIX)
    );

    if (observedRecords.length === 0) return 'suppress';

    const stressedCount = observedRecords.filter(r => r.notes?.startsWith(LATE_STRESSED_PREFIX)).length;
    if (stressedCount > 0) return 'suppress';

    const healthyCount = observedRecords.filter(r => r.notes?.startsWith(LATE_HEALTHY_PREFIX)).length;
    return healthyCount >= 2 ? 'allow' : 'suppress';
  }

  /**
   * Unified evidence model: combines healthy observations and meaningful postponements.
   *
   * Evidence points:
   *   + min(LATE_HEALTHY count, 3)  — user confirmed plant looked fine when watered late
   *   + min("soil still moist" postponements in cycles held off ≥2 days, 3)
   *
   * Threshold: ≥3 points = 'allow'. Any stressed observation = 'veto'.
   */
  private evaluateUnifiedEvidence(
    records: WateringRecordForAnalysis[],
    postponementSignal: PostponementSignal
  ): UnifiedEvidenceResult {
    const stressedCount = records.filter(r => r.notes?.startsWith(LATE_STRESSED_PREFIX)).length;
    if (stressedCount > 0) {
      return { verdict: 'veto', points: 0 };
    }

    const healthyCount = Math.min(
      records.filter(r => r.notes?.startsWith(LATE_HEALTHY_PREFIX)).length,
      3
    );
    const postponementPoints = Math.min(postponementSignal.delaysAboveThreshold, 3);

    const points = healthyCount + postponementPoints;

    return {
      verdict: points >= 3 ? 'allow' : 'insufficient',
      points,
    };
  }

  /**
   * Generate human-readable reasoning for analysis (enriched with postponement context)
   */
  private generateReasoning(
    analysis: PatternAnalysisResult,
    suggestedDays: number,
    intervals: number[],
    postponementSignal?: PostponementSignal
  ): string[] {
    const reasoning: string[] = [];
    const { pattern, averageInterval, consistencyScore, dataQuality } = analysis;

    // Data quality context
    if (dataQuality === 'excellent') {
      reasoning.push(`Analysis based on ${intervals.length + 1} watering records with high consistency`);
    } else if (dataQuality === 'good') {
      reasoning.push(`Analysis based on ${intervals.length + 1} watering records with good consistency`);
    } else if (dataQuality === 'limited') {
      reasoning.push(`Analysis based on ${intervals.length + 1} watering records with limited data`);
    }

    // Pattern-specific reasoning
    switch (pattern) {
      case 'consistent':
        reasoning.push(`You water consistently every ${averageInterval.toFixed(1)} days on average`);
        reasoning.push(`This aligns well with your ${suggestedDays}-day schedule`);
        break;

      case 'early': {
        const earlyBy = suggestedDays - averageInterval;
        reasoning.push(`You tend to water ${earlyBy.toFixed(1)} days earlier than your ${suggestedDays}-day schedule`);
        if (earlyBy >= 2) {
          reasoning.push('This could indicate the plant needs water sooner than expected');
        }
        break;
      }

      case 'late': {
        const lateBy = averageInterval - suggestedDays;
        reasoning.push(`You tend to water ${lateBy.toFixed(1)} days later than your ${suggestedDays}-day schedule`);
        if (lateBy >= 2) {
          reasoning.push('Consider if the current schedule fits your routine');
        }
        // Surface postponement context here so the user sees the full picture
        if (postponementSignal && postponementSignal.count > 0) {
          reasoning.push(
            `The soil was also still moist ${postponementSignal.count} time${postponementSignal.count !== 1 ? 's' : ''} recently when watering was due` +
            (postponementSignal.averageDelayDays > 0
              ? ` (fine about ${postponementSignal.averageDelayDays.toFixed(1)} days past due on average)`
              : '')
          );
        }
        break;
      }

      case 'irregular':
        reasoning.push('Your watering pattern varies significantly');
        if (intervals.length > 0) {
          reasoning.push(`Intervals range from ${Math.min(...intervals).toFixed(1)} to ${Math.max(...intervals).toFixed(1)} days`);
        }
        reasoning.push('Consider setting reminders for more consistent watering');
        break;
    }

    // Consistency feedback
    if (consistencyScore > 0.8) {
      reasoning.push('Your watering routine is very consistent');
    } else if (consistencyScore > 0.6) {
      reasoning.push('Your watering routine is moderately consistent');
    } else {
      reasoning.push('Consider setting reminders for more consistent watering');
    }

    return reasoning;
  }

  /**
   * Generate reasoning for schedule adjustments (enriched copy when evidence is strong)
   */
  private generateAdjustmentReasoning(
    currentSchedule: number,
    suggestedSchedule: number,
    analysis: PatternAnalysisResult,
    _intervals: number[],
    records?: WateringRecordForAnalysis[],
    postponementSignal?: PostponementSignal
  ): string[] {
    const reasoning: string[] = [];
    const difference = suggestedSchedule - currentSchedule;
    const { averageInterval, pattern } = analysis;

    if (difference > 0) {
      const healthyCount = records
        ? records.filter(r => r.notes?.startsWith(LATE_HEALTHY_PREFIX)).length
        : 0;
      const postponeCount = postponementSignal?.count ?? 0;

      if (healthyCount >= 2 && postponeCount >= 3) {
        // Both signals present — strongest evidence, most compelling copy
        reasoning.push(
          `Your plant looked healthy on ${healthyCount} occasion${healthyCount !== 1 ? 's' : ''} when watered late, ` +
          `and the soil was still moist ${postponeCount} times when watering was due — strong evidence the current schedule is too aggressive`
        );
        reasoning.push(`Extending to ${suggestedSchedule} days aligns with the interval your plant consistently handled well`);
      } else if (postponementSignal?.isSignificant) {
        // Postponements drove the suggestion
        reasoning.push(
          `The soil was still moist ${postponeCount} times when watering was due (fine about ${postponementSignal.averageDelayDays.toFixed(1)} days past due on average), ` +
          `suggesting the current schedule is more frequent than your plant needs`
        );
        reasoning.push(`Extending to ${suggestedSchedule} days better matches how your plant is actually being cared for`);
      } else if (healthyCount >= 2) {
        // Health observations drove the suggestion (original copy)
        reasoning.push(
          `Your plant looked healthy on ${healthyCount} occasion${healthyCount !== 1 ? 's' : ''} when watered late, suggesting it can comfortably go longer between waterings`
        );
        reasoning.push(`Extending to ${suggestedSchedule} days aligns with the interval your plant handled well`);
      } else {
        // Fallback (shouldn't normally be reached given the gate)
        reasoning.push(`Your actual watering average of ${averageInterval.toFixed(1)} days suggests the plant can go longer between waterings`);
        reasoning.push(`Extending to ${suggestedSchedule} days could reduce maintenance while maintaining plant health`);
      }
    } else {
      reasoning.push(`Your actual watering average of ${averageInterval.toFixed(1)} days suggests the plant needs more frequent attention`);
      reasoning.push(`Shortening to ${suggestedSchedule} days aligns better with your natural watering instincts`);
    }

    if (pattern === 'consistent') {
      reasoning.push('Your consistent watering pattern shows you have a good sense of this plant\'s needs');
    }

    return reasoning;
  }

  /**
   * Get potential benefits of schedule adjustment
   */
  private getPotentialBenefits(adjustmentType: string, pattern: string): string[] {
    const benefits: string[] = [];

    if (adjustmentType === 'increase') {
      benefits.push('Reduced maintenance frequency');
      benefits.push('Lower risk of overwatering');
      if (pattern === 'consistent') {
        benefits.push('Schedule better matches your natural timing');
      }
    } else {
      benefits.push('Better plant health through adequate hydration');
      benefits.push('Reduced stress on the plant');
      if (pattern === 'consistent') {
        benefits.push('Schedule aligns with your watering instincts');
      }
    }

    return benefits;
  }

  /**
   * Create analysis result for insufficient data.
   * Still includes postponement context so the UI can surface early nudges
   * even before there are enough watering records for timing analysis.
   */
  private createInsufficientDataAnalysis(
    data: WateringPatternData,
    window: EvidenceWindow,
    postponementSignal: PostponementSignal,
    records: WateringRecordForAnalysis[],
    suggestion: ScheduleAdjustmentSuggestion | null
  ): WateringPatternAnalysis {
    const reasoning = [
      window.clippedBy === 'schedule_change'
        ? `Need at least ${this.options.minRecords} watering records on the new schedule for pattern analysis`
        : `Need at least ${this.options.minRecords} watering records for pattern analysis`,
      'Keep tracking your watering to unlock personalized insights',
    ];

    const observed = records.filter(
      r => r.notes?.startsWith(LATE_HEALTHY_PREFIX) || r.notes?.startsWith(LATE_STRESSED_PREFIX)
    );

    return {
      plantId: data.plantId,
      currentSchedule: data.suggestedDays,
      actualAverageInterval: 0,
      pattern: 'irregular',
      confidence: 'low',
      suggestedAdjustment: suggestion?.suggestedSchedule,
      adjustmentReasoning: suggestion?.reasoning,
      reasoning,
      healthObservationContext: {
        healthyCount: observed.filter(r => r.notes?.startsWith(LATE_HEALTHY_PREFIX)).length,
        stressedCount: observed.filter(r => r.notes?.startsWith(LATE_STRESSED_PREFIX)).length,
        totalObservations: observed.length,
      },
      postponementContext: this.postponementContext(postponementSignal),
      ...this.windowAnnotations(data, window),
    };
  }

  /**
   * Convert confidence level to severity
   */
  private getSeverityFromConfidence(confidence: string): 'low' | 'medium' | 'high' {
    switch (confidence) {
      case 'high': return 'high';
      case 'medium': return 'medium';
      default: return 'low';
    }
  }
}

// Export default instance for convenience
export const wateringPatternAnalyzer = new WateringPatternAnalyzer();
