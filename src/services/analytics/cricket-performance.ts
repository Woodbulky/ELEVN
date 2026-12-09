import { labelForCode } from '@/lib/display-labels';
import {
  ballsToOvers,
  calculateAggregatedBatting,
  calculateAggregatedBowling,
  calculateAggregatedFielding,
  oversToBalls,
} from '@/engines/cricket-metrics';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Match,
} from '@/lib/db/schema';
import { getPitchTypeLabel, type DataClass } from '@/types';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import {
  computeSharedWellnessAnalytics,
  type SharedWellnessDataset,
  type SharedWellnessReport,
} from './shared-wellness';
import {
  type AnalyticsScopeParams,
  computeHalfSplitTrend,
  computePearsonCorrelation,
  filterByDateWindow,
  meanOrNull,
  resolveAnalyticsContext,
  roundTo,
  sortChronologicalAsc,
  summarizeSeries,
  todayIsoDate,
} from './utils';
import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';
import {
  isDidNotBatDismissal,
  isNotOutDismissal,
  isPlaceholderZeroInnings,
} from '@/services/architecture/normalization';

// ─── Context Separation Types ───────────────────────────────────────────────

export interface CricketContextFilter {
  ballType?: string | null;
  matchEnvironment?: string | null;
  format?: string | null;
  pitchType?: string | null;
  matchOvers?: number | null;
  contextSignature?: string | null;
}

export interface CricketContextIdentity {
  contextSignature: string;
  contextLabel: string;
  ballType: string | null;
  customBallType: string | null;
  matchEnvironment: string | null;
  format: string;
  pitchType: string | null;
  matchOvers: number | null;
}

export interface BattingAnalytics {
  inningsCount: number;
  notOutCount: number;
  dismissals: number;
  totalRuns: number;
  totalBalls: number;
  highScore: number;
  battingAverage: number | null;
  strikeRate: number | null;
  fours: number;
  sixes: number;
  totalBoundaries: number;
  boundaryRuns: number;
  boundaryPercentageOfRuns: number | null;
  boundaryFrequencyPct: number | null; // % of balls hit for 4 or 6
  ballsPerBoundary: number | null;
  fifties: number;
  hundreds: number;
  ducks: number;
  recent5Average: number | null;
  recent5StrikeRate: number | null;
  incompleteOrZeroBallNotOutCount: number;
}

export interface BowlingAnalytics {
  inningsCount: number;
  totalOvers: number;
  totalBallsBowled: number;
  totalRunsConceded: number;
  totalWickets: number;
  totalMaidens: number;
  totalWides: number;
  totalNoBalls: number;
  economy: number | null;
  bowlingStrikeRate: number | null;
  bowlingAverage: number | null;
  wicketsPerInnings: number | null;
  threeWicketHauls: number;
  fiveWicketHauls: number;
  bestFigures: string;
  recent5Economy: number | null;
  recent5Wickets: number | null;
}

export interface FieldingAnalytics {
  matchesLogged: number;
  totalCatches: number;
  totalRunOuts: number;
  totalStumpings: number;
  totalDismissalContributions: number;
  totalErrors: number;
  catchesPerMatch: number | null;
  contributionsPerMatch: number | null;
  cleanFieldingMatchRatePct: number | null;
}

export interface MatchConsistencyAnalytics {
  matchCount: number;
  batting: {
    inningsCount: number;
    runsMean: number | null;
    runsMedian: number | null;
    runsStdDev: number | null;
    runsIQR: number | null;
    runsCoefficientOfVariationPct: number | null;
    strikeRateStdDev: number | null;
    twentyPlusRatePct: number | null;
    thirtyPlusRatePct: number | null;
    fiftyPlusRatePct: number | null;
    singleDigitDismissalRatePct: number | null;
    runsTrend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
  };
  bowling: {
    inningsCount: number;
    economyMean: number | null;
    economyMedian: number | null;
    economyStdDev: number | null;
    economyIQR: number | null;
    wicketTakingMatchRatePct: number | null;
    economicalSpellRatePct: number | null; // % of spells at or below format economy benchmark
    economyTrend: 'improving' | 'stable' | 'declining' | 'insufficient_data';
  };
  resultsBreakdown: Record<string, number>;
}

export interface SkillTrainingTypeSummary {
  skillType: string;
  sessionCount: number;
  totalDurationMinutes: number;
  avgDurationMinutes: number | null;
  totalBallsFaced: number | null;
  totalOversBowled: number | null;
  totalCatchesTaken: number | null;
  avgQualityRating: number | null;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  drillFocusList: string[];
}

export interface CricketSkillTrainingAnalytics {
  sessionCount: number;
  totalDurationMinutes: number;
  ratedSessionCount: number;
  unratedSessionCount: number;
  avgRpe: number | null;
  totalTrainingLoad: number | null;
  totalBallsFaced: number | null;
  totalOversBowled: number | null;
  totalCatchesTaken: number | null;
  bySkillType: SkillTrainingTypeSummary[];
}

export interface WithinContextWellnessLinks {
  // Deterministic Pearson correlations computed strictly within this compatible context
  sleepDurationVsBattingSR: { r: number; sampleSize: number } | null;
  recoveryEnergyVsBattingSR: { r: number; sampleSize: number } | null;
  sleepDurationVsBowlingEconomy: { r: number; sampleSize: number } | null;
  recoveryFatigueVsBowlingEconomy: { r: number; sampleSize: number } | null;
}

export interface CricketContextCohortAnalytics {
  context: CricketContextIdentity;
  matchCount: number;
  dateRange: { earliest: string | null; latest: string | null };
  batting: BattingAnalytics;
  bowling: BowlingAnalytics;
  fielding: FieldingAnalytics;
  consistency: MatchConsistencyAnalytics;
  skillTraining: CricketSkillTrainingAnalytics;
  wellnessLinks: WithinContextWellnessLinks;
}

export interface CricketPerformanceDataset {
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  fieldingPerformances: FieldingPerformance[];
  cricketSkillTraining: CricketSkillTraining[];
  activitySessions: ActivitySession[];
  sharedWellness: SharedWellnessDataset;
}

export interface CricketPerformanceReport {
  domain: 'cricket_performance';
  referenceDate: string;
  windowDays: number | null;
  activeFilter: CricketContextFilter;
  // Explicit separation guarantee
  incompatibleContextsDetected: boolean;
  mixedAggregateSuppressed: boolean;
  separationNotice: string;
  cohorts: CricketContextCohortAnalytics[];
  // Populated ONLY when all matched records belong to one compatible cricket context
  selectedCohort: CricketContextCohortAnalytics | null;
  // Historical cricket net/skill sessions recorded without full match context tags
  unscopedSkillTraining: CricketSkillTrainingAnalytics;
  // Connected independent shared wellness metrics
  connectedSharedWellness: SharedWellnessReport;
}

// ─── Context Normalization ──────────────────────────────────────────────────

function normalizeOversForContext(format: string, matchOvers: number | null): number | null {
  if (format === 'T20') return matchOvers ?? 20;
  if (format === 'ODI') return matchOvers ?? 50;
  if (format === 'TEST') return null;
  return matchOvers ?? null;
}

export function buildCricketContextIdentity(record: {
  ballType?: string | null;
  customBallType?: string | null;
  matchEnvironment?: string | null;
  format?: string | null;
  pitchType?: string | null;
  matchOvers?: number | null;
}): CricketContextIdentity {
  const format = (record.format || 'UNKNOWN').toUpperCase();
  const ballType = record.ballType ? record.ballType.toUpperCase() : null;
  const customBallType = ballType === 'OTHER' && record.customBallType
    ? record.customBallType.trim()
    : null;
  const matchEnvironment = record.matchEnvironment ? record.matchEnvironment.toUpperCase() : null;
  const pitchType = record.pitchType ? record.pitchType.toUpperCase() : null;
  const matchOvers = normalizeOversForContext(format, record.matchOvers ?? null);

  const ballToken = ballType
    ? customBallType
      ? `${ballType}:${customBallType.toLowerCase()}`
      : ballType
    : 'UNSPECIFIED_BALL';

  const contextSignature = [
    ballToken,
    matchEnvironment || 'UNSPECIFIED_ENV',
    format,
    pitchType || 'UNSPECIFIED_PITCH',
    matchOvers != null ? `${matchOvers}OV` : 'UNSPECIFIED_OVERS',
  ].join('|');

  const ballLabel =
    ballType === 'LEATHER'
      ? 'Leather'
      : ballType === 'TENNIS'
        ? 'Tennis'
        : ballType === 'OTHER'
          ? customBallType || 'Other Ball'
          : 'Unspecified Ball';

  const envLabel =
    matchEnvironment === 'GROUND'
      ? 'Ground'
      : matchEnvironment === 'BOX_TURF'
        ? 'Box/Turf'
        : 'Unspecified Venue';

  const pitchLabel = pitchType ? getPitchTypeLabel(pitchType) || pitchType : 'Unspecified Pitch';
  const oversLabel = matchOvers != null ? ` (${matchOvers} ov)` : '';
  const contextLabel = `${ballLabel} · ${envLabel} · ${labelForCode(format)} · ${pitchLabel}${oversLabel}`;

  return {
    contextSignature,
    contextLabel,
    ballType,
    customBallType,
    matchEnvironment,
    format,
    pitchType,
    matchOvers,
  };
}

function matchesContextFilter(
  ctx: CricketContextIdentity,
  filter?: CricketContextFilter
): boolean {
  if (!filter) return true;
  if (filter.contextSignature && ctx.contextSignature !== filter.contextSignature) return false;
  if (filter.ballType && ctx.ballType !== filter.ballType.toUpperCase()) return false;
  if (filter.matchEnvironment && ctx.matchEnvironment !== filter.matchEnvironment.toUpperCase()) return false;
  if (filter.format && ctx.format !== filter.format.toUpperCase()) return false;
  if (filter.pitchType && ctx.pitchType !== filter.pitchType.toUpperCase()) return false;
  if (filter.matchOvers != null && ctx.matchOvers !== filter.matchOvers) return false;
  return true;
}

// ─── Pure Metric Builders ───────────────────────────────────────────────────

export function computeBattingAnalytics(performances: BattingPerformance[]): BattingAnalytics {
  const nonDnb = performances.filter(p => !isDidNotBatDismissal(p.dismissal));
  const incompleteZeroNotOut = nonDnb.filter(p => isPlaceholderZeroInnings(p));
  // Exclude phantom 0(0) Not Out entries cleanly so empty rows do not distort innings/consistency stats
  const validInnings = nonDnb.filter(p => !isPlaceholderZeroInnings(p));

  // Order newest-first for calculateAggregatedBatting recent-5 calculations
  const newestFirst = [...validInnings].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const baseAgg = calculateAggregatedBatting(newestFirst);

  const fours = baseAgg.totalFours;
  const sixes = baseAgg.totalSixes;
  const totalBoundaries = fours + sixes;
  const boundaryRuns = fours * 4 + sixes * 6;
  const ducks = validInnings.filter(
    p => p.runs === 0 && !isNotOutDismissal(p.dismissal)
  ).length;

  return {
    inningsCount: baseAgg.totalInnings,
    notOutCount: validInnings.filter(p => isNotOutDismissal(p.dismissal)).length,
    dismissals: baseAgg.dismissals,
    totalRuns: baseAgg.totalRuns,
    totalBalls: baseAgg.totalBalls,
    highScore: baseAgg.highScore,
    battingAverage: baseAgg.battingAverage,
    strikeRate: baseAgg.overallStrikeRate,
    fours,
    sixes,
    totalBoundaries,
    boundaryRuns,
    boundaryPercentageOfRuns:
      baseAgg.totalRuns > 0 ? roundTo((boundaryRuns / baseAgg.totalRuns) * 100, 1) : null,
    boundaryFrequencyPct:
      baseAgg.totalBalls > 0 ? roundTo((totalBoundaries / baseAgg.totalBalls) * 100, 2) : null,
    ballsPerBoundary:
      totalBoundaries > 0 ? roundTo(baseAgg.totalBalls / totalBoundaries, 2) : null,
    fifties: baseAgg.fifties,
    hundreds: baseAgg.hundreds,
    ducks,
    recent5Average: baseAgg.recentAverage5,
    recent5StrikeRate: baseAgg.recentSR5,
    incompleteOrZeroBallNotOutCount: incompleteZeroNotOut.length,
  };
}

export function computeBowlingAnalytics(performances: BowlingPerformance[]): BowlingAnalytics {
  const activeSpells = performances.filter(p => oversToBalls(p.overs) > 0 || p.runsConceded > 0);
  const newestFirst = [...activeSpells].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  const agg = calculateAggregatedBowling(newestFirst);

  const totalBallsBowled = activeSpells.reduce((s, p) => s + oversToBalls(p.overs), 0);
  const totalWides = activeSpells.reduce((s, p) => s + (p.wides || 0), 0);
  const totalNoBalls = activeSpells.reduce((s, p) => s + (p.noBalls || 0), 0);
  const threeWicketHauls = activeSpells.filter(p => (p.wickets || 0) >= 3).length;
  const fiveWicketHauls = activeSpells.filter(p => (p.wickets || 0) >= 5).length;

  return {
    inningsCount: agg.totalInnings,
    totalOvers: agg.totalOvers,
    totalBallsBowled,
    totalRunsConceded: agg.totalRunsConceded,
    totalWickets: agg.totalWickets,
    totalMaidens: agg.totalMaidens,
    totalWides,
    totalNoBalls,
    economy: agg.overallEconomy,
    bowlingStrikeRate: agg.overallBowlingSR,
    bowlingAverage:
      agg.totalWickets > 0 ? roundTo(agg.totalRunsConceded / agg.totalWickets, 2) : null,
    wicketsPerInnings: agg.wicketsPerMatch,
    threeWicketHauls,
    fiveWicketHauls,
    bestFigures: agg.bestFigures,
    recent5Economy: agg.recentEconomy5,
    recent5Wickets: agg.recentWickets5,
  };
}

export function computeFieldingAnalytics(performances: FieldingPerformance[]): FieldingAnalytics {
  const agg = calculateAggregatedFielding(performances);
  const totalDismissalContributions = agg.totalCatches + agg.totalRunOuts + agg.totalStumpings;
  const cleanMatches = performances.filter(p => (p.errors || 0) === 0).length;

  return {
    matchesLogged: agg.totalMatches,
    totalCatches: agg.totalCatches,
    totalRunOuts: agg.totalRunOuts,
    totalStumpings: agg.totalStumpings,
    totalDismissalContributions,
    totalErrors: agg.totalErrors,
    catchesPerMatch: agg.catchesPerMatch,
    contributionsPerMatch: agg.dismissalsPerMatch,
    cleanFieldingMatchRatePct:
      agg.totalMatches > 0 ? roundTo((cleanMatches / agg.totalMatches) * 100, 1) : null,
  };
}

export function computeMatchConsistency(
  matches: Match[],
  battingRows: BattingPerformance[],
  bowlingRows: BowlingPerformance[],
  context: CricketContextIdentity
): MatchConsistencyAnalytics {
  const matchDateMap = new Map(matches.map(m => [m.id, m.date]));

  const validBat = sortChronologicalAsc(
    battingRows
      .filter(b => b.dismissal !== 'Did Not Bat' && !(b.runs === 0 && b.balls === 0 && b.dismissal === 'Not Out'))
      .map(b => ({ ...b, date: b.date || matchDateMap.get(b.matchId) || '' }))
  );

  const runsSeries = validBat.map(b => b.runs);
  const srSeries = validBat.filter(b => b.balls > 0).map(b => (b.runs / b.balls) * 100);
  const runsSummary = summarizeSeries(runsSeries);
  const srSummary = summarizeSeries(srSeries);

  const dismissalsForLowScore = validBat.filter(
    b => b.runs < 10 && b.dismissal !== 'Not Out' && b.dismissal !== 'Retired'
  ).length;

  const validBowl = sortChronologicalAsc(
    bowlingRows
      .filter(bw => oversToBalls(bw.overs) > 0)
      .map(bw => ({ ...bw, date: bw.date || matchDateMap.get(bw.matchId) || '' }))
  );
  const econSeries = validBowl.map(bw => bw.runsConceded / (oversToBalls(bw.overs) / 6));
  const econSummary = summarizeSeries(econSeries);
  const wicketMatches = validBowl.filter(bw => (bw.wickets || 0) >= 1).length;

  const econBenchmark = context.format === 'ODI' ? 6.0 : context.format === 'TEST' ? 3.5 : 7.0;
  const economicalSpells = econSeries.filter(e => e <= econBenchmark).length;

  const resultsBreakdown: Record<string, number> = {};
  for (const m of matches) {
    const res = m.result ? m.result.toUpperCase() : 'UNSPECIFIED';
    resultsBreakdown[res] = (resultsBreakdown[res] ?? 0) + 1;
  }

  return {
    matchCount: matches.length,
    batting: {
      inningsCount: validBat.length,
      runsMean: runsSummary.mean,
      runsMedian: runsSummary.median,
      runsStdDev: runsSummary.stdDev,
      runsIQR: runsSummary.iqr,
      runsCoefficientOfVariationPct:
        runsSummary.mean != null && runsSummary.mean > 0 && runsSummary.stdDev != null
          ? roundTo((runsSummary.stdDev / runsSummary.mean) * 100, 1)
          : null,
      strikeRateStdDev: srSummary.stdDev,
      twentyPlusRatePct:
        validBat.length > 0
          ? roundTo((validBat.filter(b => b.runs >= 20).length / validBat.length) * 100, 1)
          : null,
      thirtyPlusRatePct:
        validBat.length > 0
          ? roundTo((validBat.filter(b => b.runs >= 30).length / validBat.length) * 100, 1)
          : null,
      fiftyPlusRatePct:
        validBat.length > 0
          ? roundTo((validBat.filter(b => b.runs >= 50).length / validBat.length) * 100, 1)
          : null,
      singleDigitDismissalRatePct:
        validBat.length > 0
          ? roundTo((dismissalsForLowScore / validBat.length) * 100, 1)
          : null,
      runsTrend: computeHalfSplitTrend(runsSeries, 4.0, false),
    },
    bowling: {
      inningsCount: validBowl.length,
      economyMean: econSummary.mean,
      economyMedian: econSummary.median,
      economyStdDev: econSummary.stdDev,
      economyIQR: econSummary.iqr,
      wicketTakingMatchRatePct:
        validBowl.length > 0 ? roundTo((wicketMatches / validBowl.length) * 100, 1) : null,
      economicalSpellRatePct:
        econSeries.length > 0 ? roundTo((economicalSpells / econSeries.length) * 100, 1) : null,
      economyTrend: computeHalfSplitTrend(econSeries, 0.5, true),
    },
    resultsBreakdown,
  };
}

function normalizeSkillRecords(
  skillRows: CricketSkillTraining[],
  activityRows: ActivitySession[]
): CricketSkillTraining[] {
  const seenSessionIds = new Set<string>();
  const normalized: CricketSkillTraining[] = [];

  for (const s of skillRows) {
    if (s.sessionId) seenSessionIds.add(s.sessionId);
    normalized.push(s);
  }

  // Fallback for legacy CRICKET_SKILL activity_sessions lacking a linked child row
  const activityTypes = new Set(['batting', 'bowling', 'fielding', 'wicket_keeping', 'all_round']);
  for (const a of activityRows) {
    if (seenSessionIds.has(a.id)) continue;
    if (a.trainingDomain === 'CRICKET_SKILL' || activityTypes.has(a.activityType.toLowerCase())) {
      normalized.push({
        id: a.id,
        sessionId: a.id,
        athleteId: a.athleteId,
        goalId: null,
        date: a.date,
        skillType: a.activityType,
        drillFocus: null,
        durationMinutes: a.durationMinutes,
        rpe: a.rpe,
        ballsFaced: null,
        oversBowled: null,
        catchesTaken: null,
        qualityRating: null,
        ballType: null,
        customBallType: null,
        pitchType: null,
        matchEnvironment: null,
        format: null,
        targetOvers: null,
        notes: a.notes,
        source: a.source,
        dataClass: a.dataClass,
        measurementUnits: a.measurementUnits,
        recordStatus: a.recordStatus,
        externalId: a.externalId,
        sourceSyncedAt: a.sourceSyncedAt,
        sourceMetadata: a.sourceMetadata,
        recordedAt: a.recordedAt,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      });
    }
  }

  return normalized;
}

export function computeSkillTrainingAnalytics(
  sessions: CricketSkillTraining[]
): CricketSkillTrainingAnalytics {
  const byTypeMap = new Map<string, CricketSkillTraining[]>();
  for (const s of sessions) {
    const key = s.skillType.toLowerCase();
    if (!byTypeMap.has(key)) byTypeMap.set(key, []);
    byTypeMap.get(key)!.push(s);
  }

  const summarizeSkillGroup = (skillType: string, group: CricketSkillTraining[]): SkillTrainingTypeSummary => {
    const rated = group.filter(s => s.rpe != null);
    const totalLoad = rated.length > 0
      ? rated.reduce((sum, s) => sum + s.durationMinutes * s.rpe!, 0)
      : null;
    const ballsVals = group.filter(s => s.ballsFaced != null).map(s => s.ballsFaced!);
    const oversVals = group.filter(s => s.oversBowled != null).map(s => oversToBalls(s.oversBowled!));
    const catchesVals = group.filter(s => s.catchesTaken != null).map(s => s.catchesTaken!);
    const totalDuration = group.reduce((sum, s) => sum + s.durationMinutes, 0);

    return {
      skillType,
      sessionCount: group.length,
      totalDurationMinutes: totalDuration,
      avgDurationMinutes: group.length > 0 ? roundTo(totalDuration / group.length, 1) : null,
      totalBallsFaced: ballsVals.length > 0 ? ballsVals.reduce((a, b) => a + b, 0) : null,
      totalOversBowled: oversVals.length > 0 ? ballsToOvers(oversVals.reduce((a, b) => a + b, 0)) : null,
      totalCatchesTaken: catchesVals.length > 0 ? catchesVals.reduce((a, b) => a + b, 0) : null,
      avgQualityRating: meanOrNull(group.map(s => s.qualityRating), 1),
      ratedSessionCount: rated.length,
      unratedSessionCount: group.length - rated.length,
      avgRpe: meanOrNull(rated.map(s => s.rpe), 1),
      totalTrainingLoad: totalLoad,
      drillFocusList: Array.from(
        new Set(group.map(s => s.drillFocus?.trim()).filter((x): x is string => Boolean(x)))
      ),
    };
  };

  const bySkillType = Array.from(byTypeMap.entries())
    .map(([skillType, group]) => summarizeSkillGroup(skillType, group))
    .sort((a, b) => b.totalDurationMinutes - a.totalDurationMinutes);

  const ratedAll = sessions.filter(s => s.rpe != null);
  const totalBallsAll = sessions.filter(s => s.ballsFaced != null).map(s => s.ballsFaced!);
  const totalOversAll = sessions.filter(s => s.oversBowled != null).map(s => oversToBalls(s.oversBowled!));
  const totalCatchesAll = sessions.filter(s => s.catchesTaken != null).map(s => s.catchesTaken!);

  return {
    sessionCount: sessions.length,
    totalDurationMinutes: sessions.reduce((s, x) => s + x.durationMinutes, 0),
    ratedSessionCount: ratedAll.length,
    unratedSessionCount: sessions.length - ratedAll.length,
    avgRpe: meanOrNull(ratedAll.map(s => s.rpe), 1),
    totalTrainingLoad:
      ratedAll.length > 0
        ? ratedAll.reduce((sum, s) => sum + s.durationMinutes * s.rpe!, 0)
        : null,
    totalBallsFaced: totalBallsAll.length > 0 ? totalBallsAll.reduce((a, b) => a + b, 0) : null,
    totalOversBowled: totalOversAll.length > 0 ? ballsToOvers(totalOversAll.reduce((a, b) => a + b, 0)) : null,
    totalCatchesTaken: totalCatchesAll.length > 0 ? totalCatchesAll.reduce((a, b) => a + b, 0) : null,
    bySkillType,
  };
}

function computeWithinContextWellnessLinks(
  cohortMatches: Match[],
  battingRows: BattingPerformance[],
  bowlingRows: BowlingPerformance[],
  wellness: SharedWellnessDataset
): WithinContextWellnessLinks {
  const sleepSortedDesc = [...wellness.sleepRecords].sort((a, b) => b.date.localeCompare(a.date));
  const recSortedDesc = [...wellness.recoveryRecords].sort((a, b) => b.date.localeCompare(a.date));
  const batByMatch = new Map(battingRows.map(b => [b.matchId, b]));
  const bowlByMatch = new Map(bowlingRows.map(bw => [bw.matchId, bw]));

  const sleepVsSr: { x: number; y: number }[] = [];
  const energyVsSr: { x: number; y: number }[] = [];
  const sleepVsEcon: { x: number; y: number }[] = [];
  const fatigueVsEcon: { x: number; y: number }[] = [];

  for (const m of cohortMatches) {
    const prevSleep = sleepSortedDesc.find(s => s.date <= m.date);
    const sameDayRec = recSortedDesc.find(r => r.date === m.date) ?? recSortedDesc.find(r => r.date <= m.date);

    const bat = batByMatch.get(m.id);
    if (bat && bat.balls > 0 && bat.dismissal !== 'Did Not Bat') {
      const sr = (bat.runs / bat.balls) * 100;
      if (prevSleep) sleepVsSr.push({ x: prevSleep.durationHours, y: sr });
      if (sameDayRec?.energy != null) energyVsSr.push({ x: sameDayRec.energy, y: sr });
    }

    const bowl = bowlByMatch.get(m.id);
    const balls = bowl ? oversToBalls(bowl.overs) : 0;
    if (bowl && balls > 0) {
      const econ = bowl.runsConceded / (balls / 6);
      if (prevSleep) sleepVsEcon.push({ x: prevSleep.durationHours, y: econ });
      if (sameDayRec?.fatigue != null) fatigueVsEcon.push({ x: sameDayRec.fatigue, y: econ });
    }
  }

  return {
    sleepDurationVsBattingSR: computePearsonCorrelation(sleepVsSr),
    recoveryEnergyVsBattingSR: computePearsonCorrelation(energyVsSr),
    sleepDurationVsBowlingEconomy: computePearsonCorrelation(sleepVsEcon),
    recoveryFatigueVsBowlingEconomy: computePearsonCorrelation(fatigueVsEcon),
  };
}

// ─── Main Pure Orchestrator ─────────────────────────────────────────────────

export function computeCricketPerformanceAnalytics(
  dataset: CricketPerformanceDataset,
  options?: {
    referenceDate?: string;
    windowDays?: number;
    filter?: CricketContextFilter;
  }
): CricketPerformanceReport {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const windowDays = options?.windowDays && options.windowDays > 0 ? options.windowDays : null;
  const activeFilter = options?.filter ?? {};

  const filteredMatchesByDate = filterByDateWindow(dataset.matches, referenceDate, windowDays ?? undefined);
  const matchIdSet = new Set(filteredMatchesByDate.map(m => m.id));

  // Separate incompatible match contexts
  const cohortsMap = new Map<
    string,
    {
      context: CricketContextIdentity;
      matches: Match[];
      matchIds: Set<string>;
    }
  >();

  for (const m of filteredMatchesByDate) {
    const ctx = buildCricketContextIdentity(m);
    if (!matchesContextFilter(ctx, activeFilter)) continue;

    if (!cohortsMap.has(ctx.contextSignature)) {
      cohortsMap.set(ctx.contextSignature, { context: ctx, matches: [], matchIds: new Set() });
    }
    const bucket = cohortsMap.get(ctx.contextSignature)!;
    bucket.matches.push(m);
    bucket.matchIds.add(m.id);
  }

  // Group skill sessions into context-scoped vs unscoped (never merge across contexts)
  const allSkill = normalizeSkillRecords(dataset.cricketSkillTraining, dataset.activitySessions);
  const skillByDate = filterByDateWindow(allSkill, referenceDate, windowDays ?? undefined);
  const scopedSkillMap = new Map<string, CricketSkillTraining[]>();
  const unscopedSkillList: CricketSkillTraining[] = [];

  for (const sk of skillByDate) {
    if (sk.ballType && sk.format && sk.matchEnvironment && sk.pitchType) {
      const ctx = buildCricketContextIdentity(sk);
      if (!matchesContextFilter(ctx, activeFilter)) continue;
      if (!scopedSkillMap.has(ctx.contextSignature)) scopedSkillMap.set(ctx.contextSignature, []);
      scopedSkillMap.get(ctx.contextSignature)!.push(sk);
    } else if (
      !activeFilter.contextSignature &&
      !activeFilter.ballType &&
      !activeFilter.format &&
      !activeFilter.matchEnvironment &&
      !activeFilter.pitchType
    ) {
      unscopedSkillList.push(sk);
    }
  }

  const cohorts: CricketContextCohortAnalytics[] = Array.from(cohortsMap.values())
    .map(({ context, matches, matchIds }) => {
      const sortedMatches = sortChronologicalAsc(matches);
      const bat = dataset.battingPerformances.filter(b => matchIdSet.has(b.matchId) && matchIds.has(b.matchId));
      const bowl = dataset.bowlingPerformances.filter(bw => matchIdSet.has(bw.matchId) && matchIds.has(bw.matchId));
      const field = dataset.fieldingPerformances.filter(f => matchIdSet.has(f.matchId) && matchIds.has(f.matchId));
      const scopedSkills = scopedSkillMap.get(context.contextSignature) ?? [];

      return {
        context,
        matchCount: sortedMatches.length,
        dateRange: {
          earliest: sortedMatches[0]?.date ?? null,
          latest: sortedMatches[sortedMatches.length - 1]?.date ?? null,
        },
        batting: computeBattingAnalytics(bat),
        bowling: computeBowlingAnalytics(bowl),
        fielding: computeFieldingAnalytics(field),
        consistency: computeMatchConsistency(sortedMatches, bat, bowl, context),
        skillTraining: computeSkillTrainingAnalytics(scopedSkills),
        wellnessLinks: computeWithinContextWellnessLinks(
          sortedMatches,
          bat,
          bowl,
          dataset.sharedWellness
        ),
      };
    })
    .sort((a, b) => b.matchCount - a.matchCount);

  const incompatibleContextsDetected = cohorts.length > 1;
  const mixedAggregateSuppressed = cohorts.length > 1;
  const selectedCohort = cohorts.length === 1 ? cohorts[0] : null;

  const separationNotice =
    cohorts.length === 0
      ? 'No cricket matches matched the selected scope and context filter.'
      : cohorts.length === 1
        ? `All ${cohorts[0].matchCount} matches belong to compatible context (${cohorts[0].context.contextLabel}).`
        : `${cohorts.length} incompatible cricket contexts detected (separated into independent cohorts; cross-context aggregation is suppressed).`;

  const connectedSharedWellness = computeSharedWellnessAnalytics(dataset.sharedWellness, {
    referenceDate,
    windowDays: windowDays ?? undefined,
  });

  return {
    domain: 'cricket_performance',
    referenceDate,
    windowDays,
    activeFilter,
    incompatibleContextsDetected,
    mixedAggregateSuppressed,
    separationNotice,
    cohorts,
    selectedCohort,
    unscopedSkillTraining: computeSkillTrainingAnalytics(unscopedSkillList),
    connectedSharedWellness,
  };
}

// ─── DB-Backed Service Function ─────────────────────────────────────────────

export async function getCricketPerformanceAnalytics(
  params?: AnalyticsScopeParams & {
    referenceDate?: string;
    windowDays?: number;
    filter?: CricketContextFilter;
    datasetCache?: ScopedDatasetCache;
  }
): Promise<{ athleteId: string; dataClass: DataClass; report: CricketPerformanceReport }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const ds = params?.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);

  const report = computeCricketPerformanceAnalytics(
    {
      matches: ds.matches(),
      battingPerformances: ds.battingPerformances(),
      bowlingPerformances: ds.bowlingPerformances(),
      fieldingPerformances: ds.fieldingPerformances(),
      cricketSkillTraining: ds.cricketSkillTraining(),
      activitySessions: ds.activitySessions(),
      sharedWellness: {
        sleepRecords: ds.sleepRecords(),
        recoveryRecords: ds.recoveryRecords(),
        nutritionRecords: ds.nutritionRecords(),
      },
    },
    {
      referenceDate: params?.referenceDate,
      windowDays: params?.windowDays,
      filter: params?.filter,
    }
  );

  logger.perf('analytics.cricket', timer(), {
    athleteId,
    dataClass,
    cohortCount: report.cohorts.length,
    matchCount: report.cohorts.reduce((s, c) => s + c.matchCount, 0),
  });

  return { athleteId, dataClass, report };
}
