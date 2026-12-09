import { calculateAggregatedBatting, calculateAggregatedBowling, oversToBalls } from '@/engines/cricket-metrics';
import { calculateTrainingLoad } from '@/engines/training-load';
import type { Recommendation } from '@/lib/db/schema';
import type { ScopedDatasetCache } from '@/services/analytics';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import { parseStoredRecommendationDecisionMetadata } from '@/services/decisions/context';
import type { RecommendationCategoryCode } from '@/services/decisions/types';
import type {
  FrozenBaselineMetricSnapshot,
  OutcomeEvaluationWindowType,
  RecommendationEvaluationPlan,
} from './types';

function shiftIsoDays(isoDate: string, deltaDays: number): string {
  const dt = new Date(`${isoDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return isoDate.slice(0, 10);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().split('T')[0];
}

function resolveEvaluationWindowConfig(categoryCode: RecommendationCategoryCode): {
  windowType: OutcomeEvaluationWindowType;
  horizonDays: number;
  minOutcomeObservations: number;
  minProcessObservations: number;
} {
  switch (categoryCode) {
    case 'H':
      return {
        windowType: 'seven_day_review',
        horizonDays: 7,
        minOutcomeObservations: 2,
        minProcessObservations: 2,
      };
    case 'D':
      return {
        windowType: 'fourteen_day_review',
        horizonDays: 14,
        minOutcomeObservations: 3,
        minProcessObservations: 3,
      };
    case 'E':
    case 'F':
      return {
        windowType: 'fourteen_day_review',
        horizonDays: 14,
        minOutcomeObservations: 5,
        minProcessObservations: 5,
      };
    case 'A':
    case 'B':
    case 'C':
    case 'G':
    default:
      return {
        windowType: 'twenty_eight_day_review',
        horizonDays: 21,
        minOutcomeObservations: 3,
        minProcessObservations: 2,
      };
  }
}

export function inferCategoryCodeFromRecommendation(row: Recommendation): RecommendationCategoryCode {
  const stored = parseStoredRecommendationDecisionMetadata(row.sourceMetadata);
  if (stored?.categoryCode) return stored.categoryCode;
  const cat = (row.category || '').toLowerCase();
  if (cat === 'workload') return 'D';
  if (cat === 'recovery') return 'E';
  if (cat === 'nutrition') return 'F';
  if (cat === 'goals') return 'G';
  if (cat === 'data_collection') return 'H';
  if (cat === 'training') return 'B';
  return 'A';
}

function sampleSd(values: number[]): number | null {
  if (values.length < 2) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  return Number(Math.sqrt(variance).toFixed(2));
}

export function computeBaselineSnapshotsUpToDate(input: {
  ds: ScopedDatasetCache;
  anchorDate: string;
  categoryCode: RecommendationCategoryCode;
  topicKey: string;
  targetContextSignature?: string | null;
}): {
  baselineValues: FrozenBaselineMetricSnapshot[];
  baselinePeriod: { start: string; end: string };
  baselineSampleSize: number;
  contextSignature: string;
  contextLabel: string;
} {
  const { ds, anchorDate, categoryCode, topicKey } = input;
  const periodStart = shiftIsoDays(anchorDate, -28);

  const preMatches = ds
    .matches()
    .filter(m => m.date <= anchorDate && m.date >= shiftIsoDays(anchorDate, -120));
  const matchMap = new Map(preMatches.map(m => [m.id, m]));

  // Determine dominant comparable cricket context up to anchorDate unless explicitly passed
  const contextCounts = new Map<string, { sig: string; label: string; count: number }>();
  for (const m of preMatches) {
    const ctx = buildCricketContextIdentity(m);
    const cur = contextCounts.get(ctx.contextSignature) ?? {
      sig: ctx.contextSignature,
      label: ctx.contextLabel,
      count: 0,
    };
    cur.count += 1;
    contextCounts.set(ctx.contextSignature, cur);
  }
  const dominantCtx = [...contextCounts.values()].sort((a, b) => b.count - a.count)[0] ?? {
    sig: 'all_contexts',
    label: 'All compatible logs',
    count: 0,
  };
  const activeSig = input.targetContextSignature || dominantCtx.sig;
  const activeLabel =
    contextCounts.get(activeSig)?.label ?? dominantCtx.label;

  const matchingMatches =
    activeSig === 'all_contexts'
      ? preMatches
      : preMatches.filter(m => buildCricketContextIdentity(m).contextSignature === activeSig);
  const matchingIds = new Set(matchingMatches.map(m => m.id));

  const preSessions = ds
    .activitySessions()
    .filter(s => s.date <= anchorDate && s.date >= periodStart);
  const ratedSessions = preSessions.filter(s => s.rpe != null);
  const loadSummary = calculateTrainingLoad(preSessions, anchorDate);
  const preSleep = ds
    .sleepRecords()
    .filter(s => s.date <= anchorDate && s.date >= periodStart);
  const preNut = ds
    .nutritionRecords()
    .filter(n => n.date <= anchorDate && n.date >= periodStart);

  const baselineValues: FrozenBaselineMetricSnapshot[] = [];
  let primarySampleSize = 0;

  if (categoryCode === 'A' || /bat|bowling|wicket|strike|economy/i.test(topicKey)) {
    const isBowling = /bowl|economy|wicket/i.test(topicKey);
    if (isBowling) {
      const bowlRows = ds
        .bowlingPerformances()
        .filter(b => matchingIds.has(b.matchId) && b.overs > 0);
      const agg = calculateAggregatedBowling(bowlRows);
      const perSpellEcon = bowlRows
        .map(b => {
          const balls = oversToBalls(b.overs);
          return balls > 0 ? Number((b.runsConceded / (balls / 6)).toFixed(2)) : null;
        })
        .filter((x): x is number => x !== null);

      baselineValues.push({
        metricId: 'bowling_economy',
        label: 'Bowling Economy',
        unit: 'runs/over',
        role: 'primary',
        improvementDirection: 'lower_is_better',
        value: agg.overallEconomy,
        variabilitySd: sampleSd(perSpellEcon),
        sampleSize: bowlRows.length,
        minPracticalDelta: 0.45,
      });
      baselineValues.push({
        metricId: 'bowling_wickets_per_spell',
        label: 'Wickets Per Spell',
        unit: 'wkts',
        role: 'secondary',
        improvementDirection: 'higher_is_better',
        value: bowlRows.length > 0 ? Number((agg.totalWickets / bowlRows.length).toFixed(2)) : null,
        variabilitySd: null,
        sampleSize: bowlRows.length,
        minPracticalDelta: 0.3,
      });
      primarySampleSize = bowlRows.length;
    } else {
      const batRows = ds
        .battingPerformances()
        .filter(
          b =>
            matchingIds.has(b.matchId) &&
            b.dismissal !== 'Did Not Bat' &&
            (b.balls > 0 || b.runs > 0)
        );
      const agg = calculateAggregatedBatting(batRows);
      const srList = batRows
        .filter(b => b.balls > 0)
        .map(b => Number(((b.runs / b.balls) * 100).toFixed(1)));
      const runList = batRows.map(b => b.runs);

      baselineValues.push({
        metricId: 'batting_strike_rate',
        label: 'Batting Strike Rate',
        unit: 'SR',
        role: 'primary',
        improvementDirection: 'higher_is_better',
        value: agg.overallStrikeRate,
        variabilitySd: sampleSd(srList),
        sampleSize: batRows.length,
        minPracticalDelta: 8.0,
      });
      baselineValues.push({
        metricId: 'batting_average',
        label: 'Batting Average',
        unit: 'runs',
        role: 'secondary',
        improvementDirection: 'higher_is_better',
        value: agg.battingAverage,
        variabilitySd: sampleSd(runList),
        sampleSize: batRows.length,
        minPracticalDelta: 4.0,
      });
      primarySampleSize = batRows.length;
    }
  }

  // Always capture process metric baseline (Training Frequency / Rated Ratio / Sleep)
  if (categoryCode === 'B' || categoryCode === 'C' || categoryCode === 'D' || categoryCode === 'A' || categoryCode === 'G') {
    const weeksSpan = 4;
    baselineValues.push({
      metricId: 'training_sessions_per_week',
      label: 'Training Sessions / Week',
      unit: 'sessions/wk',
      role: categoryCode === 'B' || categoryCode === 'C' ? 'primary' : 'process',
      improvementDirection: 'neutral',
      value: preSessions.length > 0 ? Number((preSessions.length / weeksSpan).toFixed(2)) : 0,
      variabilitySd: null,
      sampleSize: preSessions.length,
      minPracticalDelta: 0.5,
    });
    if (categoryCode === 'D') {
      baselineValues.push({
        metricId: 'training_load_7d_au',
        label: 'Weekly Training Load',
        unit: 'AU',
        role: 'primary',
        improvementDirection: 'neutral',
        value: ratedSessions.length > 0 ? loadSummary.load7d : null,
        variabilitySd: null,
        sampleSize: ratedSessions.length,
        minPracticalDelta: 150,
      });
      primarySampleSize = ratedSessions.length;
    } else if (primarySampleSize === 0) {
      primarySampleSize = preSessions.length;
    }
  }

  if (categoryCode === 'H') {
    if (topicKey.includes('rpe')) {
      const rpeRatePct =
        preSessions.length > 0 ? Math.round((ratedSessions.length / preSessions.length) * 100) : null;
      baselineValues.push({
        metricId: 'training_rpe_completeness_pct',
        label: 'Session RPE Completeness',
        unit: '%',
        role: 'process',
        improvementDirection: 'higher_is_better',
        value: rpeRatePct,
        variabilitySd: null,
        sampleSize: preSessions.length,
        minPracticalDelta: 15,
      });
      primarySampleSize = preSessions.length;
    } else {
      const uniqueSleepDays = new Set(preSleep.map(s => s.date)).size;
      baselineValues.push({
        metricId: 'sleep_logging_completeness_pct',
        label: 'Sleep Logging Coverage (28d)',
        unit: '%',
        role: 'process',
        improvementDirection: 'higher_is_better',
        value: Math.round((uniqueSleepDays / 28) * 100),
        variabilitySd: null,
        sampleSize: preSleep.length,
        minPracticalDelta: 15,
      });
      primarySampleSize = preSleep.length;
    }
  }

  if (categoryCode === 'E' || baselineValues.length === 0) {
    const sleepHours = preSleep.map(s => s.durationHours);
    const meanSleep =
      sleepHours.length > 0
        ? Number((sleepHours.reduce((a, b) => a + b, 0) / sleepHours.length).toFixed(2))
        : null;
    baselineValues.push({
      metricId: 'sleep_duration_hours',
      label: 'Mean Sleep Duration',
      unit: 'hrs',
      role: categoryCode === 'E' ? 'primary' : 'process',
      improvementDirection: 'higher_is_better',
      value: meanSleep,
      variabilitySd: sampleSd(sleepHours),
      sampleSize: preSleep.length,
      minPracticalDelta: 0.4,
    });
    if (primarySampleSize === 0) primarySampleSize = preSleep.length;
  }

  if (categoryCode === 'F') {
    const nutDays = new Set(preNut.map(n => n.date)).size;
    baselineValues.push({
      metricId: 'nutrition_logging_completeness_pct',
      label: 'Nutrition Logging Coverage (28d)',
      unit: '%',
      role: 'process',
      improvementDirection: 'higher_is_better',
      value: Math.round((nutDays / 28) * 100),
      variabilitySd: null,
      sampleSize: preNut.length,
      minPracticalDelta: 15,
    });
    primarySampleSize = preNut.length;
  }

  void matchMap;

  return {
    baselineValues,
    baselinePeriod: { start: periodStart, end: anchorDate },
    baselineSampleSize: primarySampleSize,
    contextSignature: activeSig,
    contextLabel: activeLabel,
  };
}

export function createOrPreserveEvaluationPlan(input: {
  recommendation: Recommendation;
  athleteId: string;
  playingRole: string | null;
  ds: ScopedDatasetCache;
  existingPlan?: RecommendationEvaluationPlan | null;
  actionStartDate?: string | null;
}): RecommendationEvaluationPlan {
  const { recommendation, existingPlan, ds } = input;
  const decisionMeta = parseStoredRecommendationDecisionMetadata(recommendation.sourceMetadata);
  const categoryCode = inferCategoryCodeFromRecommendation(recommendation);
  const cfg = resolveEvaluationWindowConfig(categoryCode);

  if (existingPlan) {
    // Never overwrite frozen original baseline or plan criteria! Only allow retrospective check separately.
    const retro = computeBaselineSnapshotsUpToDate({
      ds,
      anchorDate: existingPlan.baselinePeriod.end,
      categoryCode: existingPlan.categoryCode,
      topicKey: existingPlan.topicKey,
      targetContextSignature: existingPlan.baselineContextSignature,
    });

    const changed = retro.baselineValues.some((rb, idx) => {
      const orig = existingPlan.baselineValues[idx];
      return orig && (orig.value !== rb.value || orig.sampleSize !== rb.sampleSize);
    });

    return {
      ...existingPlan,
      actionStartDate: input.actionStartDate ?? existingPlan.actionStartDate,
      retrospectivelyCorrectedBaseline: changed ? retro.baselineValues : existingPlan.retrospectivelyCorrectedBaseline,
    };
  }

  const anchorDate = recommendation.date;
  const baselineSnap = computeBaselineSnapshotsUpToDate({
    ds,
    anchorDate,
    categoryCode,
    topicKey: recommendation.topicKey ?? recommendation.category,
  });

  let evidenceSummary: string[] = [];
  try {
    const parsed = JSON.parse(recommendation.evidencePoints || '[]');
    if (Array.isArray(parsed)) evidenceSummary = parsed.map(x => String(x)).slice(0, 5);
  } catch {
    evidenceSummary = [];
  }

  const primarySnap = baselineSnap.baselineValues.find(b => b.role === 'primary') ?? baselineSnap.baselineValues[0];
  const monitoringStartDate =
    input.actionStartDate ??
    (recommendation.feedbackUpdatedAt ? recommendation.feedbackUpdatedAt.slice(0, 10) : null) ??
    anchorDate;

  return {
    id: `plan|${recommendation.id}`,
    athleteId: input.athleteId,
    recommendationId: recommendation.id,
    recommendationVersion: recommendation.modelUsed ?? '1.0.0',
    categoryCode,
    topicKey: recommendation.topicKey ?? recommendation.category,
    intendedObjective: recommendation.headline,
    suggestedAction: recommendation.actionText,
    processMetrics: decisionMeta?.monitoringPlan?.processMetrics ?? [
      'Relevant session & adherence logging completeness',
    ],
    outcomeMetrics: decisionMeta?.monitoringPlan?.outcomeMetrics ?? [
      recommendation.monitorMetric ?? primarySnap?.label ?? 'Primary metric tracking',
    ],
    contextMetrics: [
      'Match format',
      'Ball type',
      'Pitch type',
      'Match environment',
      'Cricket role & recent workload',
    ],
    baselinePeriod: baselineSnap.baselinePeriod,
    baselineValues: baselineSnap.baselineValues,
    retrospectivelyCorrectedBaseline: null,
    baselineContextSignature: baselineSnap.contextSignature,
    baselineContextLabel: baselineSnap.contextLabel,
    baselineRoleSnapshot: input.playingRole,
    baselineGoalId: recommendation.goalId ?? null,
    baselineSampleSize: baselineSnap.baselineSampleSize,
    acceptanceDate:
      recommendation.feedbackStatus === 'accepted' ||
      recommendation.feedbackStatus === 'in_progress' ||
      recommendation.feedbackStatus === 'completed'
        ? recommendation.feedbackUpdatedAt?.slice(0, 10) ?? anchorDate
        : null,
    actionStartDate: input.actionStartDate ?? null,
    monitoringStartDate,
    reviewDate:
      decisionMeta?.monitoringPlan?.targetReviewDate ?? shiftIsoDays(monitoringStartDate, cfg.horizonDays),
    evaluationWindowType: cfg.windowType,
    observationRequirements: {
      minFollowUpDays: cfg.horizonDays,
      minOutcomeObservations: cfg.minOutcomeObservations,
      minProcessObservations: cfg.minProcessObservations,
    },
    comparisonMethod: 'context_isolated_mean_comparison',
    improvementDirection: primarySnap?.improvementDirection ?? 'neutral',
    practicalChangeCriteria:
      primarySnap
        ? `Requires >= ${cfg.minOutcomeObservations} comparable follow-up observations and delta >= ${primarySnap.minPracticalDelta} ${primarySnap.unit} (and >= 0.5 historical SD when variance is known).`
        : 'Requires sufficient comparable follow-up observations under matching contexts.',
    potentialConfounders: [
      'Match format/ball/pitch variations',
      'Concurrent active recommendations or goals',
      'Natural performance variability & regression toward personal baseline',
      'Changes in sleep, fatigue, or training schedule',
    ],
    knownLimitations: [
      ...(decisionMeta?.limitations ?? []),
      'Observational comparison only: follow-up changes never prove causal recommendation effectiveness.',
    ].slice(0, 4),
    frozenEvidenceSummary: evidenceSummary,
    createdAt: new Date().toISOString(),
  };
}
