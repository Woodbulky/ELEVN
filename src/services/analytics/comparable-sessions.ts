import { NotFoundAppError } from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { calculateTrainingLoad } from '@/engines/training-load';
import { oversToBalls } from '@/engines/cricket-metrics';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  FieldingPerformance,
  Match,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import type { DataClass } from '@/types';
import { buildCricketContextIdentity, type CricketContextIdentity } from './cricket-performance';
import {
  type AnalyticsScopeParams,
  meanOrNull,
  resolveAnalyticsContext,
  roundTo,
  subtractDaysIso,
} from './utils';
import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';

// ─── Types ──────────────────────────────────────────────────────────────────

export type FeatureKey =
  | 'sleepHours'
  | 'recoveryEnergy'
  | 'fatigue'
  | 'soreness'
  | 'previousTrainingLoad'
  | 'sessionIntensity'
  | 'durationMinutes';

export interface SessionFeatureVector {
  sleepHours: number | null;
  recoveryEnergy: number | null;
  fatigue: number | null;
  soreness: number | null;
  previousTrainingLoad: number | null;
  sessionIntensity: number | null;
  durationMinutes?: number | null;
}

export interface FeatureScalingDiagnostic {
  feature: FeatureKey;
  label: string;
  targetValue: number | null;
  cohortSampleCount: number;
  cohortMean: number | null;
  cohortStdDev: number | null;
  targetScaledZ: number | null;
  usableForKNN: boolean;
  skipReason: string | null;
}

export interface ComparableMatchOutcome {
  runs: number | null;
  balls: number | null;
  strikeRate: number | null;
  dismissal: string | null;
  overs: number | null;
  runsConceded: number | null;
  wickets: number | null;
  economy: number | null;
  catches: number | null;
}

export interface FeatureComparisonDetail {
  feature: FeatureKey;
  label: string;
  targetValue: number;
  candidateValue: number;
  zDiff: number;
}

export interface ComparableSessionMatchItem {
  matchId: string;
  date: string;
  opponent: string | null;
  result: string | null;
  context: CricketContextIdentity;
  filterMatchTier: 'L1_exact_context' | 'L2_ball_env_format' | 'L3_ball_env';
  features: SessionFeatureVector;
  matchedFeatures: FeatureComparisonDetail[];
  missingFeaturesOnCandidate: FeatureKey[];
  distance: number | null; // RMS Z-score distance when KNN applied; null if filter-only
  featureSimilarityPct: number | null;
  outcome: ComparableMatchOutcome;
}

export interface ComparableTrainingSessionItem {
  sessionId: string;
  date: string;
  activityType: string;
  trainingDomain: string;
  intensityLabel: string | null;
  durationMinutes: number;
  rpe: number | null;
  sessionLoad: number | null;
  features: SessionFeatureVector;
  matchedFeatures: FeatureComparisonDetail[];
  missingFeaturesOnCandidate: FeatureKey[];
  distance: number | null;
  featureSimilarityPct: number | null;
}

export interface FilterTrace {
  totalPoolCount: number;
  compatibleCandidatesCount: number;
  mixedContextsExcludedCount: number;
  excludedContextBreakdown: Record<string, number>;
  filterTierUsed: string;
}

export interface KNNValidationSummary {
  knnApplied: boolean;
  knnBlockedReason: string | null;
  minFeaturesRequiredForOverlap: number;
  usableFeaturesCount: number;
  usableFeatureNames: FeatureKey[];
  candidatesSkippedForInsufficientOverlap: number;
  featureScalingDiagnostics: FeatureScalingDiagnostic[];
}

export interface ComparableMatchesResult {
  target: {
    matchId: string;
    date: string;
    opponent: string | null;
    context: CricketContextIdentity;
    features: SessionFeatureVector;
    outcome: ComparableMatchOutcome;
  };
  filterTrace: FilterTrace;
  knnValidation: KNNValidationSummary;
  comparableMatches: ComparableSessionMatchItem[];
  outcomeSummary: {
    sampleCount: number;
    avgRuns: number | null;
    avgStrikeRate: number | null;
    avgEconomy: number | null;
    avgWickets: number | null;
  };
  limitations: string[];
}

export interface ComparableTrainingResult {
  target: {
    sessionId: string;
    date: string;
    activityType: string;
    trainingDomain: string;
    features: SessionFeatureVector;
    rpe: number | null;
    sessionLoad: number | null;
  };
  filterTrace: FilterTrace;
  knnValidation: KNNValidationSummary;
  comparableSessions: ComparableTrainingSessionItem[];
  outcomeSummary: {
    sampleCount: number;
    avgDurationMinutes: number | null;
    avgRpe: number | null;
    avgSessionLoad: number | null;
  };
  limitations: string[];
}

export interface ComparableDataset {
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  fieldingPerformances: FieldingPerformance[];
  activitySessions: ActivitySession[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
}

// ─── Feature Alignment Helpers ──────────────────────────────────────────────

const FEATURE_LABELS: Record<FeatureKey, string> = {
  sleepHours: 'Previous Night Sleep (hours)',
  recoveryEnergy: 'Recovery Energy (1-10)',
  fatigue: 'Fatigue Level (1-10)',
  soreness: 'Soreness Level (1-10)',
  previousTrainingLoad: 'Prior 7-Day Training Load',
  sessionIntensity: 'Session Intensity / RPE (1-10)',
  durationMinutes: 'Session Duration (minutes)',
};

function findPriorNightSleep(sleepByDate: Map<string, SleepRecord>, eventDate: string): SleepRecord | null {
  if (sleepByDate.has(eventDate)) return sleepByDate.get(eventDate)!;
  const prevDate = subtractDaysIso(eventDate, 1);
  return sleepByDate.get(prevDate) ?? null;
}

function buildFeatureVectorForDate(params: {
  date: string;
  sleepByDate: Map<string, SleepRecord>;
  recoveryByDate: Map<string, RecoveryRecord>;
  allSessions: ActivitySession[];
  fallbackFatigue?: number | null;
  fallbackEnergy?: number | null;
  sessionIntensity?: number | null;
  durationMinutes?: number | null;
}): SessionFeatureVector {
  const sleep = findPriorNightSleep(params.sleepByDate, params.date);
  const rec = params.recoveryByDate.get(params.date) ?? null;

  // Compute prior 7-day load strictly up to day before event [date - 7d .. date - 1d]
  const priorEnd = subtractDaysIso(params.date, 1);
  const priorStart = subtractDaysIso(params.date, 7);
  const priorSessions = params.allSessions.filter(s => s.date >= priorStart && s.date <= priorEnd);
  const hasAnyWindowTracking = params.allSessions.some(
    s => s.date >= subtractDaysIso(params.date, 30) && s.date <= params.date
  );

  let previousTrainingLoad: number | null = null;
  if (priorSessions.length > 0) {
    const loadRes = calculateTrainingLoad(params.allSessions, priorEnd);
    // Do not substitute zero when all prior sessions are missing RPE
    previousTrainingLoad =
      loadRes.totalSessions7d > 0 && loadRes.ratedSessions7d === 0
        ? null
        : loadRes.load7d;
  } else if (hasAnyWindowTracking) {
    previousTrainingLoad = 0;
  }

  return {
    sleepHours: sleep?.durationHours ?? null,
    recoveryEnergy: rec?.energy ?? params.fallbackEnergy ?? null,
    fatigue: rec?.fatigue ?? params.fallbackFatigue ?? null,
    soreness: rec?.soreness ?? null,
    previousTrainingLoad,
    sessionIntensity: params.sessionIntensity ?? null,
    ...(params.durationMinutes !== undefined ? { durationMinutes: params.durationMinutes } : {}),
  };
}

// ─── Validated Feature Scaling + Normalized KNN Core ────────────────────────

interface GenericKNNEntry<T> {
  item: T;
  features: SessionFeatureVector;
}

function runValidatedScaledKNN<T>(
  targetFeatures: SessionFeatureVector,
  candidates: GenericKNNEntry<T>[],
  featureKeys: FeatureKey[],
  options: { k: number; minCohortForScaling?: number; enableKNN?: boolean }
): {
  knnValidation: KNNValidationSummary;
  ranked: {
    item: T;
    features: SessionFeatureVector;
    matchedFeatures: FeatureComparisonDetail[];
    missingFeatures: FeatureKey[];
    distance: number | null;
    featureSimilarityPct: number | null;
  }[];
} {
  const minCohortForScaling = options.minCohortForScaling ?? 3;
  const featureDiagnostics: FeatureScalingDiagnostic[] = [];

  if (options.enableKNN === false) {
    return {
      knnValidation: {
        knnApplied: false,
        knnBlockedReason: 'KNN disabled by caller; returning transparent rule-filtered candidates only.',
        minFeaturesRequiredForOverlap: 0,
        usableFeaturesCount: 0,
        usableFeatureNames: [],
        candidatesSkippedForInsufficientOverlap: 0,
        featureScalingDiagnostics: [],
      },
      ranked: candidates.slice(0, options.k).map(c => ({
        item: c.item,
        features: c.features,
        matchedFeatures: [],
        missingFeatures: featureKeys.filter(fk => c.features[fk] == null),
        distance: null,
        featureSimilarityPct: null,
      })),
    };
  }

  // Validate cohort variance and target presence before scaling
  const scaledStats = new Map<FeatureKey, { mean: number; stdDev: number; targetZ: number }>();

  for (const fk of featureKeys) {
    const targetVal = targetFeatures[fk] ?? null;
    const cohortVals = candidates
      .map(c => c.features[fk])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    if (targetVal == null || !Number.isFinite(targetVal)) {
      featureDiagnostics.push({
        feature: fk,
        label: FEATURE_LABELS[fk],
        targetValue: null,
        cohortSampleCount: cohortVals.length,
        cohortMean: meanOrNull(cohortVals),
        cohortStdDev: null,
        targetScaledZ: null,
        usableForKNN: false,
        skipReason: 'Target session missing this feature',
      });
      continue;
    }

    if (cohortVals.length < minCohortForScaling) {
      featureDiagnostics.push({
        feature: fk,
        label: FEATURE_LABELS[fk],
        targetValue: targetVal,
        cohortSampleCount: cohortVals.length,
        cohortMean: meanOrNull(cohortVals),
        cohortStdDev: null,
        targetScaledZ: null,
        usableForKNN: false,
        skipReason: `Insufficient cohort samples (${cohortVals.length} < ${minCohortForScaling}) for reliable scaling`,
      });
      continue;
    }

    // Pool cohort values for standardization
    const allForScale = [...cohortVals, targetVal];
    const mean = allForScale.reduce((s, v) => s + v, 0) / allForScale.length;
    const variance = allForScale.reduce((s, v) => s + (v - mean) ** 2, 0) / allForScale.length;
    const stdDev = Math.sqrt(variance);

    if (stdDev <= 1e-9) {
      featureDiagnostics.push({
        feature: fk,
        label: FEATURE_LABELS[fk],
        targetValue: targetVal,
        cohortSampleCount: cohortVals.length,
        cohortMean: roundTo(mean, 2),
        cohortStdDev: 0,
        targetScaledZ: null,
        usableForKNN: false,
        skipReason: 'Zero variance in cohort (cannot z-score normalize)',
      });
      continue;
    }

    const targetZ = (targetVal - mean) / stdDev;
    scaledStats.set(fk, { mean, stdDev, targetZ });
    featureDiagnostics.push({
      feature: fk,
      label: FEATURE_LABELS[fk],
      targetValue: roundTo(targetVal, 2),
      cohortSampleCount: cohortVals.length,
      cohortMean: roundTo(mean, 2),
      cohortStdDev: roundTo(stdDev, 2),
      targetScaledZ: roundTo(targetZ, 3),
      usableForKNN: true,
      skipReason: null,
    });
  }

  const usableFeatureNames = Array.from(scaledStats.keys());

  if (candidates.length < 2 || usableFeatureNames.length === 0) {
    const blockedReason =
      candidates.length < 2
        ? `Only ${candidates.length} context-compatible candidate(s) available; minimum 2 needed for KNN comparison.`
        : 'No physiological/load features passed scaling validation (missing target data, < 3 cohort observations, or zero variance).';

    return {
      knnValidation: {
        knnApplied: false,
        knnBlockedReason: blockedReason,
        minFeaturesRequiredForOverlap: 0,
        usableFeaturesCount: usableFeatureNames.length,
        usableFeatureNames,
        candidatesSkippedForInsufficientOverlap: 0,
        featureScalingDiagnostics: featureDiagnostics,
      },
      ranked: candidates.slice(0, options.k).map(c => ({
        item: c.item,
        features: c.features,
        matchedFeatures: [],
        missingFeatures: featureKeys.filter(fk => c.features[fk] == null),
        distance: null,
        featureSimilarityPct: null,
      })),
    };
  }

  const minFeaturesRequiredForOverlap = Math.max(1, Math.min(2, usableFeatureNames.length));
  let candidatesSkippedForInsufficientOverlap = 0;

  const scored: {
    item: T;
    features: SessionFeatureVector;
    matchedFeatures: FeatureComparisonDetail[];
    missingFeatures: FeatureKey[];
    distance: number;
    featureSimilarityPct: number;
  }[] = [];

  for (const c of candidates) {
    const matchedFeatures: FeatureComparisonDetail[] = [];
    const missingFeatures: FeatureKey[] = [];
    let sumSq = 0;

    for (const fk of usableFeatureNames) {
      const candVal = c.features[fk];
      if (candVal == null || !Number.isFinite(candVal)) {
        missingFeatures.push(fk);
        continue;
      }
      const stat = scaledStats.get(fk)!;
      const candZ = (candVal - stat.mean) / stat.stdDev;
      const zDiff = Math.abs(stat.targetZ - candZ);
      sumSq += zDiff * zDiff;
      matchedFeatures.push({
        feature: fk,
        label: FEATURE_LABELS[fk],
        targetValue: roundTo(targetFeatures[fk]!, 2),
        candidateValue: roundTo(candVal, 2),
        zDiff: roundTo(zDiff, 3),
      });
    }

    if (matchedFeatures.length < minFeaturesRequiredForOverlap) {
      candidatesSkippedForInsufficientOverlap++;
      continue;
    }

    // Normalized RMS standardized Euclidean distance (fair across varying shared-feature counts)
    const rmsDistance = Math.sqrt(sumSq / matchedFeatures.length);
    const similarityPct = roundTo(100 / (1 + rmsDistance), 1);

    scored.push({
      item: c.item,
      features: c.features,
      matchedFeatures,
      missingFeatures,
      distance: roundTo(rmsDistance, 3),
      featureSimilarityPct: similarityPct,
    });
  }

  if (scored.length === 0) {
    return {
      knnValidation: {
        knnApplied: false,
        knnBlockedReason: `No candidates met the minimum ${minFeaturesRequiredForOverlap}-feature overlap without imputing missing values.`,
        minFeaturesRequiredForOverlap,
        usableFeaturesCount: usableFeatureNames.length,
        usableFeatureNames,
        candidatesSkippedForInsufficientOverlap,
        featureScalingDiagnostics: featureDiagnostics,
      },
      ranked: candidates.slice(0, options.k).map(c => ({
        item: c.item,
        features: c.features,
        matchedFeatures: [],
        missingFeatures: featureKeys.filter(fk => c.features[fk] == null),
        distance: null,
        featureSimilarityPct: null,
      })),
    };
  }

  scored.sort((a, b) => a.distance - b.distance);

  return {
    knnValidation: {
      knnApplied: true,
      knnBlockedReason: null,
      minFeaturesRequiredForOverlap,
      usableFeaturesCount: usableFeatureNames.length,
      usableFeatureNames,
      candidatesSkippedForInsufficientOverlap,
      featureScalingDiagnostics: featureDiagnostics,
    },
    ranked: scored.slice(0, options.k),
  };
}

// ─── Comparable Cricket Matches Retrieval ───────────────────────────────────

export function findComparableMatches(
  targetMatchId: string,
  dataset: ComparableDataset,
  options?: {
    k?: number;
    strictContext?: boolean;
    historicalOnly?: boolean;
    enableKNN?: boolean;
  }
): ComparableMatchesResult {
  const k = options?.k ?? 5;
  const strictContext = options?.strictContext ?? true;
  const historicalOnly = options?.historicalOnly ?? true;

  const targetMatch = dataset.matches.find(m => m.id === targetMatchId);
  if (!targetMatch) {
    throw new NotFoundAppError(`Match '${targetMatchId}' not found in dataset.`);
  }

  const targetContext = buildCricketContextIdentity(targetMatch);
  const sleepByDate = new Map(dataset.sleepRecords.map(s => [s.date, s]));
  const recoveryByDate = new Map(dataset.recoveryRecords.map(r => [r.date, r]));
  const batMap = new Map(dataset.battingPerformances.map(b => [b.matchId, b]));
  const bowlMap = new Map(dataset.bowlingPerformances.map(bw => [bw.matchId, bw]));
  const fieldMap = new Map(dataset.fieldingPerformances.map(f => [f.matchId, f]));

  const buildOutcome = (matchId: string): ComparableMatchOutcome => {
    const bat = batMap.get(matchId);
    const bowl = bowlMap.get(matchId);
    const field = fieldMap.get(matchId);

    const validBat =
      bat &&
      bat.dismissal !== 'Did Not Bat' &&
      !(bat.runs === 0 && bat.balls === 0 && bat.dismissal === 'Not Out');
    const bowlBalls = bowl ? oversToBalls(bowl.overs) : 0;

    return {
      runs: validBat ? bat!.runs : null,
      balls: validBat ? bat!.balls : null,
      strikeRate: validBat && bat!.balls > 0 ? roundTo((bat!.runs / bat!.balls) * 100, 1) : null,
      dismissal: bat?.dismissal ?? null,
      overs: bowl && bowlBalls > 0 ? bowl.overs : null,
      runsConceded: bowl && bowlBalls > 0 ? bowl.runsConceded : null,
      wickets: bowl && bowlBalls > 0 ? (bowl.wickets ?? 0) : null,
      economy: bowl && bowlBalls > 0 ? roundTo(bowl.runsConceded / (bowlBalls / 6), 2) : null,
      catches: field?.catches ?? null,
    };
  };

  // Phase 1: Transparent rule-based context filtering
  const pool = dataset.matches.filter(
    m => m.id !== targetMatchId && (!historicalOnly || m.date <= targetMatch.date)
  );

  const excludedContextBreakdown: Record<string, number> = {};
  let mixedContextsExcludedCount = 0;

  type Tier = 'L1_exact_context' | 'L2_ball_env_format' | 'L3_ball_env';
  const matchesTier = (ctx: CricketContextIdentity, tier: Tier): boolean => {
    if (tier === 'L1_exact_context') {
      return ctx.contextSignature === targetContext.contextSignature;
    }
    if (tier === 'L2_ball_env_format') {
      return (
        ctx.ballType === targetContext.ballType &&
        ctx.matchEnvironment === targetContext.matchEnvironment &&
        ctx.format === targetContext.format
      );
    }
    // L3 preserves compatible ballType & Ground vs Box/Turf boundary
    return (
      ctx.ballType === targetContext.ballType &&
      ctx.matchEnvironment === targetContext.matchEnvironment
    );
  };

  const tiersToTry: Tier[] = strictContext
    ? ['L1_exact_context']
    : ['L1_exact_context', 'L2_ball_env_format', 'L3_ball_env'];

  let selectedTier: Tier = 'L1_exact_context';
  let compatibleMatches: { match: Match; context: CricketContextIdentity }[] = [];

  for (const tier of tiersToTry) {
    const matched = pool
      .map(match => ({ match, context: buildCricketContextIdentity(match) }))
      .filter(entry => matchesTier(entry.context, tier));

    if (matched.length >= 2 || tier === tiersToTry[tiersToTry.length - 1]) {
      selectedTier = tier;
      compatibleMatches = matched.sort((a, b) => b.match.date.localeCompare(a.match.date));
      break;
    }
  }

  const matchedIds = new Set(compatibleMatches.map(x => x.match.id));
  for (const m of pool) {
    if (!matchedIds.has(m.id)) {
      mixedContextsExcludedCount++;
      const cLabel = buildCricketContextIdentity(m).contextLabel;
      excludedContextBreakdown[cLabel] = (excludedContextBreakdown[cLabel] ?? 0) + 1;
    }
  }

  const targetFeatures = buildFeatureVectorForDate({
    date: targetMatch.date,
    sleepByDate,
    recoveryByDate,
    allSessions: dataset.activitySessions,
    fallbackEnergy: targetMatch.energyRating,
    fallbackFatigue: targetMatch.fatigueRating,
    sessionIntensity: targetMatch.matchIntensity,
  });

  const matchFeatureKeys: FeatureKey[] = [
    'sleepHours',
    'recoveryEnergy',
    'fatigue',
    'soreness',
    'previousTrainingLoad',
    'sessionIntensity',
  ];

  const knnCandidates = compatibleMatches.map(({ match, context }) => ({
    item: { match, context },
    features: buildFeatureVectorForDate({
      date: match.date,
      sleepByDate,
      recoveryByDate,
      allSessions: dataset.activitySessions,
      fallbackEnergy: match.energyRating,
      fallbackFatigue: match.fatigueRating,
      sessionIntensity: match.matchIntensity,
    }),
  }));

  // Phase 2: Validated feature scaling & KNN (only applied if validation passes!)
  const { knnValidation, ranked } = runValidatedScaledKNN(
    targetFeatures,
    knnCandidates,
    matchFeatureKeys,
    { k, enableKNN: options?.enableKNN }
  );

  const items: ComparableSessionMatchItem[] = ranked.map(r => ({
    matchId: r.item.match.id,
    date: r.item.match.date,
    opponent: r.item.match.opponent,
    result: r.item.match.result,
    context: r.item.context,
    filterMatchTier: selectedTier,
    features: r.features,
    matchedFeatures: r.matchedFeatures,
    missingFeaturesOnCandidate: r.missingFeatures,
    distance: r.distance,
    featureSimilarityPct: r.featureSimilarityPct,
    outcome: buildOutcome(r.item.match.id),
  }));

  const limitations: string[] = [
    'Comparable matches identify historical context & physiological similarity, not causal drivers.',
    'Unmeasured match variables (opponent bowling quality, batting position, match situation, pitch wear) influence outcomes.',
  ];
  if (!knnValidation.knnApplied && knnValidation.knnBlockedReason) {
    limitations.push(`KNN skipped: ${knnValidation.knnBlockedReason}`);
  }
  if (selectedTier !== 'L1_exact_context') {
    limitations.push(`Context filter relaxed to ${selectedTier} while preserving ball type and playing environment.`);
  }

  return {
    target: {
      matchId: targetMatch.id,
      date: targetMatch.date,
      opponent: targetMatch.opponent,
      context: targetContext,
      features: targetFeatures,
      outcome: buildOutcome(targetMatch.id),
    },
    filterTrace: {
      totalPoolCount: pool.length,
      compatibleCandidatesCount: compatibleMatches.length,
      mixedContextsExcludedCount,
      excludedContextBreakdown,
      filterTierUsed: selectedTier,
    },
    knnValidation,
    comparableMatches: items,
    outcomeSummary: {
      sampleCount: items.length,
      avgRuns: meanOrNull(items.map(i => i.outcome.runs), 1),
      avgStrikeRate: meanOrNull(items.map(i => i.outcome.strikeRate), 1),
      avgEconomy: meanOrNull(items.map(i => i.outcome.economy), 2),
      avgWickets: meanOrNull(items.map(i => i.outcome.wickets), 2),
    },
    limitations,
  };
}

// ─── Comparable Training Sessions Retrieval ─────────────────────────────────

export function findComparableTrainingSessions(
  targetSessionId: string,
  dataset: Pick<ComparableDataset, 'activitySessions' | 'sleepRecords' | 'recoveryRecords'>,
  options?: {
    k?: number;
    strictActivityType?: boolean;
    enableKNN?: boolean;
  }
): ComparableTrainingResult {
  const k = options?.k ?? 5;
  const strictActivityType = options?.strictActivityType ?? true;

  const targetSession = dataset.activitySessions.find(s => s.id === targetSessionId);
  if (!targetSession) {
    throw new NotFoundAppError(`Training session '${targetSessionId}' not found.`);
  }

  const sleepByDate = new Map(dataset.sleepRecords.map(s => [s.date, s]));
  const recoveryByDate = new Map(dataset.recoveryRecords.map(r => [r.date, r]));

  const pool = dataset.activitySessions.filter(s => s.id !== targetSessionId && s.date <= targetSession.date);
  const excludedBreakdown: Record<string, number> = {};
  const compatible: ActivitySession[] = [];

  for (const s of pool) {
    const matchesDomain = s.trainingDomain === targetSession.trainingDomain;
    const matchesType = !strictActivityType || s.activityType === targetSession.activityType;
    if (matchesDomain && matchesType) {
      compatible.push(s);
    } else {
      const key = `${s.trainingDomain}:${s.activityType}`;
      excludedBreakdown[key] = (excludedBreakdown[key] ?? 0) + 1;
    }
  }
  compatible.sort((a, b) => b.date.localeCompare(a.date));

  const targetFeatures = buildFeatureVectorForDate({
    date: targetSession.date,
    sleepByDate,
    recoveryByDate,
    allSessions: dataset.activitySessions,
    sessionIntensity: targetSession.rpe,
    durationMinutes: targetSession.durationMinutes,
  });

  const trainingFeatureKeys: FeatureKey[] = [
    'durationMinutes',
    'previousTrainingLoad',
    'sleepHours',
    'recoveryEnergy',
    'fatigue',
    'soreness',
  ];

  const knnCandidates = compatible.map(s => ({
    item: s,
    features: buildFeatureVectorForDate({
      date: s.date,
      sleepByDate,
      recoveryByDate,
      allSessions: dataset.activitySessions,
      sessionIntensity: s.rpe,
      durationMinutes: s.durationMinutes,
    }),
  }));

  const { knnValidation, ranked } = runValidatedScaledKNN(
    targetFeatures,
    knnCandidates,
    trainingFeatureKeys,
    { k, enableKNN: options?.enableKNN }
  );

  const items: ComparableTrainingSessionItem[] = ranked.map(r => ({
    sessionId: r.item.id,
    date: r.item.date,
    activityType: r.item.activityType,
    trainingDomain: r.item.trainingDomain,
    intensityLabel: r.item.intensity,
    durationMinutes: r.item.durationMinutes,
    rpe: r.item.rpe,
    sessionLoad: r.item.rpe != null ? r.item.durationMinutes * r.item.rpe : null,
    features: r.features,
    matchedFeatures: r.matchedFeatures,
    missingFeaturesOnCandidate: r.missingFeatures,
    distance: r.distance,
    featureSimilarityPct: r.featureSimilarityPct,
  }));

  const limitations: string[] = [
    'Comparable sessions surface similar historical training and readiness conditions without implying causation.',
  ];
  if (!knnValidation.knnApplied && knnValidation.knnBlockedReason) {
    limitations.push(`KNN skipped: ${knnValidation.knnBlockedReason}`);
  }

  return {
    target: {
      sessionId: targetSession.id,
      date: targetSession.date,
      activityType: targetSession.activityType,
      trainingDomain: targetSession.trainingDomain,
      features: targetFeatures,
      rpe: targetSession.rpe,
      sessionLoad: targetSession.rpe != null ? targetSession.durationMinutes * targetSession.rpe : null,
    },
    filterTrace: {
      totalPoolCount: pool.length,
      compatibleCandidatesCount: compatible.length,
      mixedContextsExcludedCount: pool.length - compatible.length,
      excludedContextBreakdown: excludedBreakdown,
      filterTierUsed: strictActivityType ? 'same_domain_and_activity_type' : 'same_domain',
    },
    knnValidation,
    comparableSessions: items,
    outcomeSummary: {
      sampleCount: items.length,
      avgDurationMinutes: meanOrNull(items.map(i => i.durationMinutes), 1),
      avgRpe: meanOrNull(items.map(i => i.rpe), 1),
      avgSessionLoad: meanOrNull(items.map(i => i.sessionLoad), 0),
    },
    limitations,
  };
}

// ─── DB-Backed Loader ───────────────────────────────────────────────────────

export async function getComparableSessionsForMatch(
  params: AnalyticsScopeParams & {
    matchId: string;
    k?: number;
    strictContext?: boolean;
    historicalOnly?: boolean;
    enableKNN?: boolean;
    datasetCache?: ScopedDatasetCache;
  }
): Promise<{ athleteId: string; dataClass: DataClass; result: ComparableMatchesResult }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const ds = params.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);

  const matches = ds.matches();
  const battingPerformances = ds.battingPerformances();
  const bowlingPerformances = ds.bowlingPerformances();
  const fieldingPerformances = ds.fieldingPerformances();
  const activitySessions = ds.activitySessions();
  const sleepRecords = ds.sleepRecords();
  const recoveryRecords = ds.recoveryRecords();

  const result = findComparableMatches(
    params.matchId,
    {
      matches,
      battingPerformances,
      bowlingPerformances,
      fieldingPerformances,
      activitySessions,
      sleepRecords,
      recoveryRecords,
    },
    {
      k: params.k,
      strictContext: params.strictContext,
      historicalOnly: params.historicalOnly,
      enableKNN: params.enableKNN,
    }
  );

  logger.perf('analytics.comparable_sessions', timer(), {
    athleteId,
    dataClass,
    entityId: params.matchId,
    comparableCount: result.comparableMatches.length,
  });

  return { athleteId, dataClass, result };
}
