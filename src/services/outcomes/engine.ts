import crypto from 'node:crypto';
import { calculateAggregatedBatting, calculateAggregatedBowling } from '@/engines/cricket-metrics';
import { calculateTrainingLoad } from '@/engines/training-load';
import type { Athlete, Recommendation } from '@/lib/db/schema';
import type { ScopedDatasetCache } from '@/services/analytics';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import { roundTo, todayIsoDate } from '@/services/analytics/utils';
import { parseStoredRecommendationDecisionMetadata } from '@/services/decisions/context';
import type { ConfidenceLevel, DataClass, RecommendationStatus } from '@/types';
import {
  createOrPreserveEvaluationPlan,
  inferCategoryCodeFromRecommendation,
} from './evaluation-plans';
import type {
  ActionImplementationRecord,
  OutcomeChartPoint,
  OutcomeClassification,
  OutcomeConfounderAudit,
  OutcomeEligibilityClassification,
  OutcomeMetricComparison,
  PerceivedUsefulnessFeedback,
  RecommendationEvaluationPlan,
  RecommendationOutcomeEvidence,
  RecommendationReviewDecision,
} from './types';

export const OUTCOME_CALCULATION_VERSION = 'outcome-eval-v1.0.0';

export interface StoredOutcomeTrackingPayload {
  evaluationPlan?: RecommendationEvaluationPlan;
  implementation?: ActionImplementationRecord;
  perceivedFeedback?: PerceivedUsefulnessFeedback | null;
  confirmedReviewDecision?: {
    decision: RecommendationReviewDecision;
    confirmedAt: string;
    note: string | null;
  } | null;
  lastOutcomeClassification?: OutcomeClassification;
  lastEvaluatedAt?: string;
}

export function parseStoredOutcomeTracking(
  sourceMetadata: string | null | undefined
): StoredOutcomeTrackingPayload | null {
  if (!sourceMetadata) return null;
  try {
    const parsed = JSON.parse(sourceMetadata) as {
      outcomeTracking?: StoredOutcomeTrackingPayload;
    };
    if (parsed && typeof parsed === 'object' && parsed.outcomeTracking) {
      return parsed.outcomeTracking;
    }
    return null;
  } catch {
    return null;
  }
}

export function mergeOutcomeTrackingIntoSourceMetadata(
  existingSourceMetadata: string | null | undefined,
  patch: Partial<StoredOutcomeTrackingPayload>
): string {
  let root: Record<string, unknown> = {};
  if (existingSourceMetadata) {
    try {
      const parsed = JSON.parse(existingSourceMetadata);
      if (parsed && typeof parsed === 'object') root = parsed as Record<string, unknown>;
    } catch {
      root = {};
    }
  }
  const existingTracking = (root.outcomeTracking as StoredOutcomeTrackingPayload | undefined) ?? {};
  root.outcomeTracking = {
    ...existingTracking,
    ...patch,
  };
  return JSON.stringify(root);
}

function daysBetween(olderIso: string, newerIso: string): number {
  const a = new Date(`${olderIso.slice(0, 10)}T00:00:00Z`).getTime();
  const b = new Date(`${newerIso.slice(0, 10)}T00:00:00Z`).getTime();
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

function computeDatasetWatermarkFromCache(ds: ScopedDatasetCache, effectiveAt: string): string {
  const matches = ds.matches().filter(m => m.date <= effectiveAt).length;
  const sessions = ds.activitySessions().filter(s => s.date <= effectiveAt).length;
  const sleep = ds.sleepRecords().filter(s => s.date <= effectiveAt).length;
  const recs = ds.recommendations().length;
  return crypto
    .createHash('sha256')
    .update(`OUTCOME|${effectiveAt}|m:${matches}|s:${sessions}|sl:${sleep}|r:${recs}`)
    .digest('hex')
    .slice(0, 16);
}

function computeFollowUpMetricValue(input: {
  metricId: string;
  ds: ScopedDatasetCache;
  followUpStart: string;
  followUpEnd: string;
  targetContextSignature: string;
}): {
  value: number | null;
  sampleSize: number;
  contextMatchTier: 'exact' | 'partial' | 'incompatible';
  incompatibleRecordsPresent: number;
  sourceIds: string[];
} {
  const { metricId, ds, followUpStart, followUpEnd, targetContextSignature } = input;
  const followMatchesAll = ds
    .matches()
    .filter(m => m.date >= followUpStart && m.date <= followUpEnd);

  const matchingMatches =
    targetContextSignature === 'all_contexts'
      ? followMatchesAll
      : followMatchesAll.filter(
          m => buildCricketContextIdentity(m).contextSignature === targetContextSignature
        );
  const matchingIds = new Set(matchingMatches.map(m => m.id));
  const incompatibleMatchCount = followMatchesAll.length - matchingMatches.length;

  const followSessions = ds
    .activitySessions()
    .filter(s => s.date >= followUpStart && s.date <= followUpEnd);
  const ratedFollowSessions = followSessions.filter(s => s.rpe != null);
  const followSleep = ds
    .sleepRecords()
    .filter(s => s.date >= followUpStart && s.date <= followUpEnd);
  const followNut = ds
    .nutritionRecords()
    .filter(n => n.date >= followUpStart && n.date <= followUpEnd);

  const daysSpan = Math.max(1, daysBetween(followUpStart, followUpEnd) + 1);
  const weeksSpan = Math.max(1, daysSpan / 7);

  if (metricId === 'batting_strike_rate' || metricId === 'batting_average') {
    const rows = ds
      .battingPerformances()
      .filter(
        b =>
          matchingIds.has(b.matchId) &&
          b.dismissal !== 'Did Not Bat' &&
          (b.balls > 0 || b.runs > 0)
      );
    const agg = calculateAggregatedBatting(rows);
    const allInWindowBat = ds
      .battingPerformances()
      .filter(
        b =>
          followMatchesAll.some(m => m.id === b.matchId) &&
          b.dismissal !== 'Did Not Bat' &&
          (b.balls > 0 || b.runs > 0)
      );
    const incompatibleCount = rows.length === 0 && allInWindowBat.length > 0 ? allInWindowBat.length : 0;

    return {
      value: metricId === 'batting_strike_rate' ? agg.overallStrikeRate : agg.battingAverage,
      sampleSize: rows.length,
      contextMatchTier: incompatibleCount > 0 ? 'incompatible' : incompatibleMatchCount > 0 ? 'partial' : 'exact',
      incompatibleRecordsPresent: incompatibleCount,
      sourceIds: rows.map(r => r.matchId),
    };
  }

  if (metricId === 'bowling_economy' || metricId === 'bowling_wickets_per_spell') {
    const rows = ds
      .bowlingPerformances()
      .filter(b => matchingIds.has(b.matchId) && b.overs > 0);
    const agg = calculateAggregatedBowling(rows);
    const allInWindowBowl = ds
      .bowlingPerformances()
      .filter(b => followMatchesAll.some(m => m.id === b.matchId) && b.overs > 0);
    const incompatibleCount = rows.length === 0 && allInWindowBowl.length > 0 ? allInWindowBowl.length : 0;

    return {
      value:
        metricId === 'bowling_economy'
          ? agg.overallEconomy
          : rows.length > 0
            ? roundTo(agg.totalWickets / rows.length, 2)
            : null,
      sampleSize: rows.length,
      contextMatchTier: incompatibleCount > 0 ? 'incompatible' : incompatibleMatchCount > 0 ? 'partial' : 'exact',
      incompatibleRecordsPresent: incompatibleCount,
      sourceIds: rows.map(r => r.matchId),
    };
  }

  if (metricId === 'training_sessions_per_week') {
    return {
      value: roundTo(followSessions.length / weeksSpan, 2),
      sampleSize: followSessions.length,
      contextMatchTier: 'exact',
      incompatibleRecordsPresent: 0,
      sourceIds: followSessions.map(s => s.id),
    };
  }

  if (metricId === 'training_load_7d_au') {
    const load = calculateTrainingLoad(ds.activitySessions().filter(s => s.date <= followUpEnd), followUpEnd);
    return {
      value: ratedFollowSessions.length > 0 ? load.load7d : null,
      sampleSize: ratedFollowSessions.length,
      contextMatchTier: 'exact',
      incompatibleRecordsPresent: 0,
      sourceIds: ratedFollowSessions.map(s => s.id),
    };
  }

  if (metricId === 'training_rpe_completeness_pct') {
    const allRecent = ds.activitySessions().filter(s => s.date <= followUpEnd);
    const allRated = allRecent.filter(s => s.rpe != null);
    return {
      value: allRecent.length > 0 ? Math.round((allRated.length / allRecent.length) * 100) : null,
      sampleSize: allRecent.length,
      contextMatchTier: 'exact',
      incompatibleRecordsPresent: 0,
      sourceIds: allRecent.slice(-8).map(s => s.id),
    };
  }

  if (metricId === 'sleep_logging_completeness_pct') {
    const uniqueDays = new Set(followSleep.map(s => s.date)).size;
    return {
      value: Math.round((uniqueDays / Math.min(28, daysSpan)) * 100),
      sampleSize: followSleep.length,
      contextMatchTier: 'exact',
      incompatibleRecordsPresent: 0,
      sourceIds: followSleep.map(s => s.id),
    };
  }

  if (metricId === 'nutrition_logging_completeness_pct') {
    const uniqueDays = new Set(followNut.map(n => n.date)).size;
    return {
      value: Math.round((uniqueDays / Math.min(28, daysSpan)) * 100),
      sampleSize: followNut.length,
      contextMatchTier: 'exact',
      incompatibleRecordsPresent: 0,
      sourceIds: followNut.map(n => n.id),
    };
  }

  // Default: sleep_duration_hours
  const hours = followSleep.map(s => s.durationHours);
  return {
    value:
      hours.length > 0
        ? roundTo(hours.reduce((a, b) => a + b, 0) / hours.length, 2)
        : null,
    sampleSize: followSleep.length,
    contextMatchTier: 'exact',
    incompatibleRecordsPresent: 0,
    sourceIds: followSleep.map(s => s.id),
  };
}

export function evaluateRecommendationOutcome(input: {
  recommendation: Recommendation;
  athlete: Athlete | null;
  ds: ScopedDatasetCache;
  allRecommendations: Recommendation[];
  effectiveAt?: string;
}): RecommendationOutcomeEvidence {
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const { recommendation, athlete, ds } = input;
  const storedDecision = parseStoredRecommendationDecisionMetadata(recommendation.sourceMetadata);
  const storedOutcome = parseStoredOutcomeTracking(recommendation.sourceMetadata);

  const effectiveStatus = (storedDecision?.effectiveStatus ??
    recommendation.feedbackStatus ??
    'new') as RecommendationStatus;

  const existingImpl = storedOutcome?.implementation;
  const followStart =
    existingImpl?.actionStartDate ??
    storedOutcome?.evaluationPlan?.actionStartDate ??
    (recommendation.feedbackUpdatedAt ? recommendation.feedbackUpdatedAt.slice(0, 10) : recommendation.date);

  const plan = createOrPreserveEvaluationPlan({
    recommendation,
    athleteId: recommendation.athleteId,
    playingRole: athlete?.playingRole ?? null,
    ds,
    existingPlan: storedOutcome?.evaluationPlan ?? null,
    actionStartDate: existingImpl?.actionStartDate ?? null,
  });

  // System observation of recent activity (distinguished strictly from declared implementation!)
  const followSessionsCount = ds
    .activitySessions()
    .filter(s => s.date >= followStart && s.date <= effectiveAt).length;
  const followMatchesCount = ds
    .matches()
    .filter(m => m.date >= followStart && m.date <= effectiveAt).length;

  const implementation: ActionImplementationRecord = existingImpl
    ? {
        ...existingImpl,
        systemObservedActivityNote: `${followSessionsCount} session(s) and ${followMatchesCount} match(es) recorded since ${followStart} (system observation only; does not prove adherence).`,
      }
    : {
        status:
          effectiveStatus === 'completed'
            ? 'unknown' // Never auto-mark implemented purely from legacy status without athlete tracking!
            : effectiveStatus === 'in_progress'
              ? 'in_progress'
              : 'not_started',
        actionStartDate: null,
        actionCompletionDate: null,
        athleteNotes: null,
        modifications: null,
        practicalConstraints: athlete?.trainingLimitationNote ?? null,
        incompleteReason: null,
        linkedSessionIds: recommendation.sessionId ? [recommendation.sessionId] : [],
        linkedMatchIds: recommendation.matchId ? [recommendation.matchId] : [],
        systemObservedActivityNote: `${followSessionsCount} session(s) and ${followMatchesCount} match(es) recorded since ${followStart} (acceptance does not imply implementation).`,
        updatedAt: recommendation.feedbackUpdatedAt ?? recommendation.updatedAt ?? new Date().toISOString(),
      };

  const activeMatchIds = new Set(ds.matches().map(m => m.id));
  const activeSessionIds = new Set(ds.activitySessions().map(s => s.id));
  const missingLinkedMatch = Boolean(recommendation.matchId && !activeMatchIds.has(recommendation.matchId));
  const missingLinkedSession = Boolean(recommendation.sessionId && !activeSessionIds.has(recommendation.sessionId));
  const roleChanged =
    Boolean(plan.baselineRoleSnapshot && athlete?.playingRole && plan.baselineRoleSnapshot !== athlete.playingRole) &&
    (plan.categoryCode === 'A' || /bowl/i.test(plan.topicKey));

  const followPeriod = {
    start: followStart <= effectiveAt ? followStart : effectiveAt,
    end: effectiveAt,
  };

  const processMetricResults: OutcomeMetricComparison[] = [];
  const outcomeMetricResults: OutcomeMetricComparison[] = [];
  const allSourceRefs = new Set<string>();
  let anyIncompatibleFollowUp = false;

  for (const snap of plan.baselineValues) {
    const fu = computeFollowUpMetricValue({
      metricId: snap.metricId,
      ds,
      followUpStart: followPeriod.start,
      followUpEnd: followPeriod.end,
      targetContextSignature: plan.baselineContextSignature,
    });
    for (const id of fu.sourceIds) allSourceRefs.add(id);
    if (fu.incompatibleRecordsPresent > 0 && fu.sampleSize === 0) {
      anyIncompatibleFollowUp = true;
    }

    const retroSnap = plan.retrospectivelyCorrectedBaseline?.find(r => r.metricId === snap.metricId);
    const absDiff =
      snap.value !== null && fu.value !== null ? roundTo(fu.value - snap.value, 2) : null;
    const relDiffPct =
      snap.value !== null && snap.value !== 0 && fu.value !== null
        ? roundTo(((fu.value - snap.value) / Math.abs(snap.value)) * 100, 1)
        : null;

    let direction: OutcomeMetricComparison['direction'] = 'undefined';
    let practicalMet = false;
    let practicalNote = 'Insufficient follow-up observations for practical difference check.';

    if (absDiff !== null) {
      const absMag = Math.abs(absDiff);
      const sdFloor = snap.variabilitySd !== null ? Number((0.5 * snap.variabilitySd).toFixed(2)) : 0;
      const threshold = Math.max(snap.minPracticalDelta, sdFloor);
      practicalMet = absMag >= threshold && fu.sampleSize >= (snap.role === 'process' ? 1 : 2);

      if (absDiff === 0 || (!practicalMet && snap.improvementDirection !== 'neutral')) {
        direction = 'unchanged';
        practicalNote = `Delta (${absDiff >= 0 ? '+' : ''}${absDiff} ${snap.unit}) is below practical significance floor (${threshold} ${snap.unit}).`;
      } else if (snap.improvementDirection === 'higher_is_better') {
        direction = absDiff > 0 ? 'favourable' : 'unfavourable';
        practicalNote = `Observed ${absDiff > 0 ? 'increase' : 'decrease'} of ${absDiff >= 0 ? '+' : ''}${absDiff} ${snap.unit} exceeded practical floor (${threshold} ${snap.unit}).`;
      } else if (snap.improvementDirection === 'lower_is_better') {
        direction = absDiff < 0 ? 'favourable' : 'unfavourable';
        practicalNote = `Observed ${absDiff < 0 ? 'reduction' : 'increase'} of ${absDiff >= 0 ? '+' : ''}${absDiff} ${snap.unit} exceeded practical floor (${threshold} ${snap.unit}).`;
      } else {
        direction = absMag >= snap.minPracticalDelta ? 'favourable' : 'unchanged';
        practicalNote = `Shift of ${absDiff >= 0 ? '+' : ''}${absDiff} ${snap.unit} tracked direction-neutrally.`;
      }
    }

    const rowResult: OutcomeMetricComparison = {
      metricId: snap.metricId,
      label: snap.label,
      role: snap.role,
      unit: snap.unit,
      baselineValue: snap.value,
      followUpValue: fu.value,
      retrospectiveBaselineValue: retroSnap?.value ?? null,
      baselineSampleSize: snap.sampleSize,
      followUpSampleSize: fu.sampleSize,
      absoluteDiff: absDiff,
      relativeDiffPct: relDiffPct,
      direction,
      practicalSignificanceMet: practicalMet,
      practicalNote,
      contextMatchTier: fu.contextMatchTier,
      baselinePeriod: plan.baselinePeriod,
      followUpPeriod: followPeriod,
      missingDataLimitation:
        snap.value === null
          ? 'Baseline value unavailable; percentage delta undefined.'
          : fu.value === null
            ? 'No compatible follow-up observations yet.'
            : null,
    };

    if (snap.role === 'process') processMetricResults.push(rowResult);
    else outcomeMetricResults.push(rowResult);
  }

  // Confounding & Concurrent Recommendation checks
  const overlappingRecommendations = input.allRecommendations
    .filter(other => {
      if (other.id === recommendation.id) return false;
      if (other.recordStatus !== 'active') return false;
      const otherMeta = parseStoredRecommendationDecisionMetadata(other.sourceMetadata);
      const otherStatus = (otherMeta?.effectiveStatus ?? other.feedbackStatus) as RecommendationStatus;
      if (otherStatus === 'dismissed' || otherStatus === 'deferred') return false;
      const dDiff = Math.abs(daysBetween(other.date, followStart));
      return dDiff <= 28;
    })
    .slice(0, 5)
    .map(other => ({
      recommendationId: other.id,
      title: other.headline,
      overlapDays: Math.max(1, 28 - Math.abs(daysBetween(other.date, followStart))),
      sharedMetrics: [other.monitorMetric || other.category].filter(Boolean) as string[],
    }));

  // Regression toward mean check: compare pre-plan baseline vs broad 120d history
  const broaderMatches = ds.matches().filter(m => m.date <= plan.baselinePeriod.end);
  const preIds = new Set(broaderMatches.map(m => m.id));
  let regressionToMeanRisk = false;
  let regressionToMeanNote: string | null = null;
  const batPrimary = plan.baselineValues.find(v => v.metricId === 'batting_strike_rate');
  if (batPrimary && batPrimary.value !== null && batPrimary.variabilitySd !== null) {
    const broadBat = calculateAggregatedBatting(
      ds.battingPerformances().filter(b => preIds.has(b.matchId) && b.balls > 0)
    );
    if (
      broadBat.overallStrikeRate !== null &&
      broadBat.overallStrikeRate - batPrimary.value >= Math.max(10, 0.8 * batPrimary.variabilitySd)
    ) {
      regressionToMeanRisk = true;
      regressionToMeanNote = `Pre-recommendation SR (${batPrimary.value}) sat well below broader historical SR (${broadBat.overallStrikeRate}); follow-up gains may partly reflect regression toward your long-run mean.`;
    }
  }

  const contextChangeDetails: string[] = [];
  if (anyIncompatibleFollowUp) {
    contextChangeDetails.push(
      `Follow-up matches occurred outside baseline context "${plan.baselineContextLabel}".`
    );
  }
  if (roleChanged) {
    contextChangeDetails.push(
      `Declared athlete cricket role transitioned from "${plan.baselineRoleSnapshot}" to "${athlete?.playingRole}".`
    );
  }

  const confounders: OutcomeConfounderAudit = {
    contextChangedBetweenPeriods: anyIncompatibleFollowUp || roleChanged,
    contextChangeDetails,
    roleTransitionDetected: roleChanged,
    concurrentGoalOrScheduleShift: Boolean(athlete?.trainingLimitationNote),
    otherConfounders: [
      ...(overlappingRecommendations.length > 0
        ? [`${overlappingRecommendations.length} concurrent active recommendation(s) overlap in this window.`]
        : []),
      ...(regressionToMeanNote ? [regressionToMeanNote] : []),
    ],
    regressionToMeanRisk,
    regressionToMeanNote,
    overlappingRecommendations,
    attributionCaveat:
      'Observational comparison only: follow-up shifts may reflect concurrent training, context changes, regression toward the mean, or natural variation and do not prove causal recommendation effectiveness.',
  };

  // Outcome Eligibility & Classification
  const daysElapsed = Math.max(0, daysBetween(followStart, effectiveAt));
  const primaryOut = outcomeMetricResults.find(o => o.role === 'primary') ?? outcomeMetricResults[0] ?? processMetricResults[0];
  const primaryFollowCount = primaryOut?.followUpSampleSize ?? 0;

  let eligibilityStatus: OutcomeEligibilityClassification = 'ELIGIBLE_CONTEXTUAL_COMPARISON';
  let outcomeClassification: OutcomeClassification = 'NOT_YET_EVALUABLE';
  let evidenceConfidence: ConfidenceLevel = 'insufficient';
  let suggestedReviewDecision: RecommendationReviewDecision = 'continue_monitoring';
  let suggestedReviewReason = 'Monitoring period active; collecting additional comparable follow-up observations.';

  if (missingLinkedMatch || missingLinkedSession || roleChanged) {
    eligibilityStatus = 'INVALIDATED';
    outcomeClassification = 'INVALIDATED';
    evidenceConfidence = 'insufficient';
    suggestedReviewDecision = 'supersede_recommendation';
    suggestedReviewReason = missingLinkedMatch || missingLinkedSession
      ? 'Original source record linked to this recommendation was archived or deleted.'
      : 'Athlete role/context changed incompatibly since recommendation creation.';
  } else if (anyIncompatibleFollowUp) {
    eligibilityStatus = 'NOT_COMPARABLE';
    outcomeClassification = 'NOT_COMPARABLE';
    evidenceConfidence = 'insufficient';
    suggestedReviewDecision = 'review_action';
    suggestedReviewReason = 'Follow-up matches occurred under a different ball/format/environment context than baseline.';
  } else if (implementation.status === 'unknown') {
    eligibilityStatus = 'ELIGIBLE_DESCRIPTIVE';
    outcomeClassification = 'INSUFFICIENT_EVIDENCE';
    evidenceConfidence = 'insufficient';
    suggestedReviewDecision = 'review_action';
    suggestedReviewReason =
      'Legacy completed status lacks explicit athlete implementation confirmation; verify what actions were actually applied.';
  } else if (
    (implementation.status === 'not_started' || implementation.status === 'abandoned') &&
    (daysElapsed >= 1 || primaryFollowCount > 0 || effectiveStatus === 'completed')
  ) {
    eligibilityStatus = 'ELIGIBLE_DESCRIPTIVE';
    outcomeClassification = 'NOT_IMPLEMENTED';
    evidenceConfidence = 'low';
    suggestedReviewDecision =
      implementation.status === 'abandoned' ? 'archive_recommendation' : 'review_action';
    suggestedReviewReason = 'Suggested action has not been marked as implemented; review barriers or reschedule.';
  } else if (
    daysElapsed < 3 &&
    primaryFollowCount < plan.observationRequirements.minOutcomeObservations
  ) {
    eligibilityStatus = 'MONITORING_ONLY';
    outcomeClassification = 'NOT_YET_EVALUABLE';
    evidenceConfidence = 'insufficient';
    suggestedReviewDecision = 'continue_monitoring';
    suggestedReviewReason = `Need >= ${plan.observationRequirements.minOutcomeObservations} comparable observations over ~${plan.observationRequirements.minFollowUpDays} days (currently ${primaryFollowCount}).`;
  } else if (primaryFollowCount < plan.observationRequirements.minOutcomeObservations) {
    eligibilityStatus = 'INSUFFICIENT_DATA';
    outcomeClassification = 'INSUFFICIENT_EVIDENCE';
    evidenceConfidence = 'insufficient';
    suggestedReviewDecision = 'continue_monitoring';
    suggestedReviewReason = `Follow-up sample (${primaryFollowCount}/${plan.observationRequirements.minOutcomeObservations} required) is too sparse; insufficient evidence never implies recommendation failure.`;
  } else {
    eligibilityStatus =
      primaryOut && primaryOut.baselineSampleSize >= 5 && primaryFollowCount >= 5
        ? 'ELIGIBLE_LIMITED_STATISTICAL'
        : 'ELIGIBLE_CONTEXTUAL_COMPARISON';

    const metricPool = outcomeMetricResults.length > 0 ? outcomeMetricResults : processMetricResults;
    const favCount = metricPool.filter(m => m.practicalSignificanceMet && m.direction === 'favourable').length;
    const unfavCount = metricPool.filter(m => m.practicalSignificanceMet && m.direction === 'unfavourable').length;
    const processFavCount = processMetricResults.filter(
      p => p.practicalSignificanceMet && p.direction === 'favourable'
    ).length;

    if ((favCount > 0 && unfavCount > 0) || (processFavCount > 0 && unfavCount > 0)) {
      outcomeClassification = 'MIXED_OUTCOME';
      suggestedReviewDecision = 'modify_action';
      suggestedReviewReason = 'Primary and secondary metrics moved in differing directions; review trade-offs.';
    } else if (favCount > 0) {
      outcomeClassification = 'OBSERVED_FAVOURABLE_CHANGE';
      suggestedReviewDecision =
        implementation.status === 'implemented' ? 'complete_review' : 'continue_current_action';
      suggestedReviewReason = 'Favourable change observed under comparable context (without establishing causal proof).';
    } else if (unfavCount > 0) {
      outcomeClassification = 'OBSERVED_UNFAVOURABLE_CHANGE';
      suggestedReviewDecision = 'review_action';
      suggestedReviewReason = 'Metric moved opposite to objective; consider confounding factors and discuss adjustments.';
    } else {
      outcomeClassification = 'NO_CLEAR_CHANGE';
      suggestedReviewDecision =
        storedOutcome?.perceivedFeedback?.usefulness === 'useful'
          ? 'continue_current_action'
          : 'review_action';
      suggestedReviewReason = 'Changes stayed within normal variability / below practical change threshold.';
    }

    evidenceConfidence =
      primaryFollowCount >= 5 && !confounders.contextChangedBetweenPeriods
        ? 'high'
        : primaryFollowCount >= 3
          ? 'moderate'
          : 'low';
  }

  const perceivedFeedback = storedOutcome?.perceivedFeedback ?? null;
  const procChangedText =
    processMetricResults.length > 0
      ? processMetricResults
          .map(p => `${p.label}: ${p.baselineValue ?? '—'} → ${p.followUpValue ?? '—'} ${p.unit}`)
          .join('; ')
      : 'No separate process delta recorded.';

  const chartComparisonSeries: OutcomeChartPoint[] = [
    ...processMetricResults.map(m => ({
      label: `${m.label} (Process)`,
      baseline: m.baselineValue,
      followUp: m.followUpValue,
      unit: m.unit,
    })),
    ...outcomeMetricResults.map(m => ({
      label: m.label,
      baseline: m.baselineValue,
      followUp: m.followUpValue,
      unit: m.unit,
    })),
  ];

  const limitations = [
    ...plan.knownLimitations,
    ...(plan.retrospectivelyCorrectedBaseline
      ? ['Earlier baseline records were edited after original recommendation generation; both original and retrospective baselines are preserved.']
      : []),
    ...(overlappingRecommendations.length > 0
      ? ['Overlapping active recommendations share this follow-up window; individual causal impact cannot be isolated.']
      : []),
  ].slice(0, 5);

  return {
    id: `out_eval|${recommendation.id}|${computeDatasetWatermarkFromCache(ds, effectiveAt)}`,
    version: 1,
    athleteId: recommendation.athleteId,
    dataClass: (recommendation.dataClass === 'DEMO' ? 'DEMO' : 'REAL') as Exclude<DataClass, 'TEST' | 'UNKNOWN'>,
    recommendationId: recommendation.id,
    recommendationTitle: recommendation.headline,
    recommendationStatus: effectiveStatus,
    recommendationVersion: plan.recommendationVersion,
    datasetWatermark: computeDatasetWatermarkFromCache(ds, effectiveAt),
    evaluationPlanId: plan.id,
    evaluationPlan: plan,
    implementation,
    followUpPeriod: followPeriod,
    baselineSampleSize: plan.baselineSampleSize,
    followUpSampleSize: primaryFollowCount,
    processMetricResults,
    outcomeMetricResults,
    contextMetricsSummary: {
      baselineContext: plan.baselineContextLabel,
      followUpContext: anyIncompatibleFollowUp
        ? 'Shifted / non-comparable match context detected'
        : plan.baselineContextLabel,
      comparability: anyIncompatibleFollowUp || roleChanged
        ? 'incompatible'
        : outcomeMetricResults.some(o => o.contextMatchTier === 'partial')
          ? 'partially_comparable'
          : 'comparable',
    },
    practicalSignificanceSummary: primaryOut?.practicalNote ?? plan.practicalChangeCriteria,
    confounders,
    eligibilityStatus,
    outcomeClassification,
    evidenceConfidence,
    suggestedReviewDecision,
    suggestedReviewReason,
    confirmedReviewDecision: storedOutcome?.confirmedReviewDecision ?? null,
    perceivedFeedback,
    independentDimensions: {
      dimensionA_relevance: storedDecision?.goalRelevance
        ? `${storedDecision.goalRelevance.replace(/_/g, ' ')} (${inferCategoryCodeFromRecommendation(recommendation)})`
        : 'aligned_with_profile',
      dimensionB_acceptance: effectiveStatus,
      dimensionC_implementation: implementation.status,
      dimensionD_processChange: procChangedText,
      dimensionE_observedOutcome: outcomeClassification,
      dimensionF_perceivedUsefulness: perceivedFeedback?.usefulness ?? 'unrated',
      dimensionG_evidenceQuality: eligibilityStatus,
      dimensionH_causalAttribution: 'unestablished_observational',
    },
    chartComparisonSeries,
    sourceRecordReferences: Array.from(allSourceRefs).slice(0, 25),
    calculationVersion: OUTCOME_CALCULATION_VERSION,
    evaluatedAt: new Date().toISOString(),
    isHistoricalVersion: false,
    limitations,
  };
}
