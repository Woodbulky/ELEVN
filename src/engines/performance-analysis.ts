/**
 * ELEVN Performance Analysis Engine
 * 
 * Orchestrates the full analysis pipeline:
 * 1. Calculate current metrics
 * 2. Retrieve/compute personal baselines
 * 3. Compute deviation from baseline
 * 4. Examine candidate factors
 * 5. Assemble evidence
 * 6. Score confidence
 */

import { getDb, schema } from '@/lib/db';
import { and, eq, desc } from 'drizzle-orm';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { calculateBattingMetrics, calculateBowlingMetrics, oversToBalls } from './cricket-metrics';
import { calculateTrainingLoad } from './training-load';
import { computeBaseline } from './personal-baseline';
import { assembleEvidence, createFactor, type EvidenceObject, type FactorEvidence } from './evidence';
import { computeConfidence, type ConfidenceResult } from './confidence';
import { findSimilarSessions } from './similar-sessions';
import {
  extractMatchContext,
  getContextualBattingComparison,
  getContextualBowlingComparison,
  type ContextualBattingComparison,
  type ContextualBowlingComparison,
} from './contextual-baseline';
import type { BaselineResult, DeviationResult } from './personal-baseline';
import type { DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export interface PerformanceAnalysis {
  matchId: string;
  date: string;
  battingAnalysis: BattingAnalysis | null;
  bowlingAnalysis: BowlingAnalysis | null;
  contextualBatting: ContextualBattingComparison | null;
  contextualBowling: ContextualBowlingComparison | null;
  factors: FactorEvidence[];
  evidence: EvidenceObject | null;
  confidence: ConfidenceResult | null;
  overallAssessment: string;
}

export interface BattingAnalysis {
  strikeRate: number | null;
  runs: number;
  balls: number;
  baseline: BaselineResult;
  deviation: DeviationResult | null;
}

export interface BowlingAnalysis {
  economy: number | null;
  wickets: number;
  baseline: BaselineResult;
  deviation: DeviationResult | null;
}

// ─── Main Analysis Function ─────────────────────────────────────────────────

export async function analyzeMatchPerformance(
  matchId: string,
  athleteId: string,
  dataClass: DataClass = 'REAL'
): Promise<PerformanceAnalysis> {
  assertAnalyticsDataClass(dataClass);
  const db = getDb();

  // Get the match strictly within the athlete and data_class boundary
  const match = db.select().from(schema.matches).where(and(
    eq(schema.matches.id, matchId),
    eq(schema.matches.athleteId, athleteId),
    eq(schema.matches.dataClass, dataClass),
    eq(schema.matches.recordStatus, 'active')
  )).get();
  if (!match) throw new Error('Match not found');

  // Get performances for this match strictly within data_class
  const batting = db.select().from(schema.battingPerformances)
    .where(and(
      eq(schema.battingPerformances.matchId, matchId),
      eq(schema.battingPerformances.dataClass, dataClass),
      eq(schema.battingPerformances.recordStatus, 'active')
    )).get();
  const bowling = db.select().from(schema.bowlingPerformances)
    .where(and(
      eq(schema.bowlingPerformances.matchId, matchId),
      eq(schema.bowlingPerformances.dataClass, dataClass),
      eq(schema.bowlingPerformances.recordStatus, 'active')
    )).get();

  // ─── Batting Analysis ───────────────────────────────────────────────

  // Extract match context for contextual comparison
  const currentContext = extractMatchContext(match);

  let battingAnalysis: BattingAnalysis | null = null;
  let contextualBatting: ContextualBattingComparison | null = null;
  let primaryMetric = 'batting_strike_rate';
  let primaryValue = 0;
  let primaryBaseline: BaselineResult | null = null;
  let primaryDeviation: DeviationResult | null = null;

  if (batting && batting.dismissal !== 'Did Not Bat') {
    const metrics = calculateBattingMetrics(batting);

    // ── CONTEXTUAL comparison (respects match environment & data_class) ──
    contextualBatting = getContextualBattingComparison(
      athleteId, matchId, currentContext, metrics.strikeRate, dataClass
    );

    battingAnalysis = {
      strikeRate: metrics.strikeRate,
      runs: batting.runs,
      balls: batting.balls,
      baseline: contextualBatting.baseline,
      deviation: contextualBatting.deviation,
    };

    if (metrics.strikeRate !== null) {
      primaryMetric = 'batting_strike_rate';
      primaryValue = metrics.strikeRate;
      primaryBaseline = contextualBatting.baseline;
      primaryDeviation = contextualBatting.deviation;
    }
  }

  // ─── Bowling Analysis ──────────────────────────────────────────────

  let bowlingAnalysis: BowlingAnalysis | null = null;
  let contextualBowling: ContextualBowlingComparison | null = null;

  if (bowling && oversToBalls(bowling.overs) > 0) {
    const metrics = calculateBowlingMetrics(bowling);

    // ── CONTEXTUAL comparison (respects match environment & data_class) ──
    contextualBowling = getContextualBowlingComparison(
      athleteId, matchId, currentContext, metrics.economy, dataClass
    );

    bowlingAnalysis = {
      economy: metrics.economy,
      wickets: bowling.wickets || 0,
      baseline: contextualBowling.baseline,
      deviation: contextualBowling.deviation,
    };

    if (!primaryBaseline && metrics.economy !== null) {
      primaryMetric = 'bowling_economy';
      primaryValue = metrics.economy;
      primaryBaseline = contextualBowling.baseline;
      primaryDeviation = contextualBowling.deviation;
    }
  }

  // ─── Factor Examination ────────────────────────────────────────────

  const factors: FactorEvidence[] = [];

  // Sleep (previous night)
  const sleepRecords = db.select().from(schema.sleepRecords)
    .where(and(
      eq(schema.sleepRecords.athleteId, athleteId),
      eq(schema.sleepRecords.dataClass, dataClass),
      eq(schema.sleepRecords.recordStatus, 'active')
    ))
    .orderBy(desc(schema.sleepRecords.date))
    .all();
  
  const prevNightSleep = sleepRecords.find(s => s.date <= match.date);
  const sleepDurations = sleepRecords.map(s => s.durationHours);
  const sleepBaseline = computeBaseline(sleepDurations, 'sleep_duration', '28d');
  factors.push(createFactor('sleep_duration', 'Sleep Duration', prevNightSleep?.durationHours, sleepBaseline));

  // Recovery
  const recoveryRecs = db.select().from(schema.recoveryRecords)
    .where(and(
      eq(schema.recoveryRecords.athleteId, athleteId),
      eq(schema.recoveryRecords.dataClass, dataClass),
      eq(schema.recoveryRecords.recordStatus, 'active')
    ))
    .orderBy(desc(schema.recoveryRecords.date))
    .all();
  
  const matchRecovery = recoveryRecs.find(r => r.date === match.date || r.date <= match.date);
  
  // Compute recovery composite only from recorded ratings (never substitute 5 for missing values)
  const computeRecoveryComposite = (r: {
    energy: number | null;
    fatigue: number | null;
    soreness: number | null;
    stress: number | null;
  }): number | null => {
    const parts: number[] = [];
    if (r.energy != null) parts.push(r.energy * 10);
    if (r.fatigue != null) parts.push((10 - r.fatigue) * 10);
    if (r.soreness != null) parts.push((10 - r.soreness) * 10);
    if (r.stress != null) parts.push((10 - r.stress) * 10);
    return parts.length > 0 ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
  };

  const recoveryScores = recoveryRecs
    .map(computeRecoveryComposite)
    .filter((v): v is number => v != null);
  const recoveryBaseline = computeBaseline(recoveryScores, 'recovery_score', '28d');
  
  const currentRecovery = matchRecovery ? computeRecoveryComposite(matchRecovery) : null;
  factors.push(createFactor('recovery_score', 'Recovery Score', currentRecovery, recoveryBaseline));

  // Fatigue
  const fatigueValues = recoveryRecs.filter(r => r.fatigue != null).map(r => r.fatigue!);
  const fatigueBaseline = computeBaseline(fatigueValues, 'fatigue', '28d');
  factors.push(createFactor('fatigue', 'Fatigue Level', matchRecovery?.fatigue ?? null, fatigueBaseline));

  // Training Load (7-day) — treat sessions without RPE as unknown rather than assuming RPE = 5
  const sessions = db.select().from(schema.activitySessions)
    .where(and(
      eq(schema.activitySessions.athleteId, athleteId),
      eq(schema.activitySessions.dataClass, dataClass),
      eq(schema.activitySessions.recordStatus, 'active')
    ))
    .all();
  const trainingLoad = calculateTrainingLoad(sessions, match.date);
  const currentLoadValue =
    trainingLoad.totalSessions7d > 0 && trainingLoad.ratedSessions7d === 0
      ? null
      : trainingLoad.load7d;
  
  // Compute baseline for 7d training load over time using weekly snapshots with known load
  const weeklyLoads: number[] = [];
  for (let i = 1; i < 8; i++) {
    const refDate = new Date(`${match.date}T00:00:00.000Z`);
    refDate.setUTCDate(refDate.getUTCDate() - (i * 7));
    const weekLoad = calculateTrainingLoad(sessions, refDate.toISOString().split('T')[0]);
    if (weekLoad.totalSessions7d === 0 || weekLoad.ratedSessions7d > 0) {
      weeklyLoads.push(weekLoad.load7d);
    }
  }
  const loadBaseline = computeBaseline(weeklyLoads, 'training_load_7d', '28d');
  factors.push(createFactor('training_load_7d', 'Training Load (7-day)', currentLoadValue, loadBaseline));

  // Nutrition
  const nutritionRecs = db.select().from(schema.nutritionRecords)
    .where(and(
      eq(schema.nutritionRecords.athleteId, athleteId),
      eq(schema.nutritionRecords.dataClass, dataClass),
      eq(schema.nutritionRecords.recordStatus, 'active')
    ))
    .orderBy(desc(schema.nutritionRecords.date))
    .all();
  
  const matchNutrition = nutritionRecs.find(n => n.date === match.date || n.date <= match.date);
  const calories = nutritionRecs.filter(n => n.calories != null).map(n => n.calories!);
  const calorieBaseline = computeBaseline(calories, 'calories', '28d');
  factors.push(createFactor('calories', 'Caloric Intake', matchNutrition?.calories, calorieBaseline));

  // ─── Assemble Evidence ────────────────────────────────────────────

  let evidence: EvidenceObject | null = null;
  let confidence: ConfidenceResult | null = null;

  if (primaryBaseline && primaryDeviation) {
    // ─── Real Comparable Sessions Engine ───
    const historicalInsights = db.select({
      matchId: schema.insights.matchId,
      date: schema.insights.date,
      evidenceJson: schema.insights.evidence,
    })
    .from(schema.insights)
    .where(and(
      eq(schema.insights.athleteId, athleteId),
      eq(schema.insights.dataClass, dataClass),
      eq(schema.insights.recordStatus, 'active')
    ))
    .all()
    .filter(i => i.matchId && i.matchId !== matchId) as { matchId: string; date: string; evidenceJson: string }[];

    const comparableSessions = findSimilarSessions(factors, historicalInsights);

    evidence = assembleEvidence({
      type: 'performance_analysis',
      metric: primaryMetric,
      currentValue: primaryValue,
      baseline: primaryBaseline,
      deviation: primaryDeviation,
      factors,
      comparableSessions: {
        total: comparableSessions.total,
        belowBaseline: comparableSessions.belowBaseline,
        atBaseline: comparableSessions.atBaseline,
        aboveBaseline: comparableSessions.aboveBaseline,
        avgPerformance: comparableSessions.avgPerformance,
      },
    });

    confidence = computeConfidence(evidence);
  }

  // ─── Overall Assessment ───────────────────────────────────────────

  let overallAssessment = 'Insufficient data for assessment';
  if (primaryDeviation) {
    switch (primaryDeviation.classification) {
      case 'significantly_above': overallAssessment = 'Significantly above baseline'; break;
      case 'above': overallAssessment = 'Above baseline'; break;
      case 'within': overallAssessment = 'Within baseline range'; break;
      case 'below': overallAssessment = 'Below baseline'; break;
      case 'significantly_below': overallAssessment = 'Significantly below baseline'; break;
    }
  }

  return {
    matchId,
    date: match.date,
    battingAnalysis,
    bowlingAnalysis,
    contextualBatting,
    contextualBowling,
    factors,
    evidence,
    confidence,
    overallAssessment,
  };
}
