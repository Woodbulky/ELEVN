import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, schema } from '@/lib/db';
import { auditDataQuality, type DataQualityReport } from '@/lib/data-quality/service';
import { assertAnalyticsDataClass } from '@/lib/environment';
import {
  createScopedDatasetCache,
  todayIsoDate,
  type AnalyticsDb,
  type ScopedDatasetCache,
} from '@/services/analytics';
import { calculateTrainingLoad } from '@/engines/training-load';
import { evaluateAllGoalsProgress, type GoalEvaluationDTO } from '@/services/goals';
import { getLongitudinalAthleteModel } from '@/services/longitudinal';
import type { LongitudinalAthleteState } from '@/services/longitudinal/types';
import { getAthleteMLFoundationBundle } from '@/services/ml';
import type { MLFoundationBundle, MLQualifiedPrediction } from '@/services/ml/types';
import { getContextualRelationshipBundle } from '@/services/relationships';
import type { ContextualRelationshipBundle } from '@/services/relationships/types';
import type { DataClass, RecommendationStatus } from '@/types';
import type {
  AthleteDecisionContext,
  EnrichedRecommendationMetadata,
  ExplicitAthleteConstraints,
  ProvenanceTaggedFact,
  RecommendationFeedbackCategory,
} from './types';

function resolvePair(deps?: { db?: AnalyticsDb; sqlite?: Database.Database }) {
  const db = (deps?.db ?? getDb()) as AnalyticsDb;
  const sqlite = deps?.sqlite ?? resolveSqliteClient(db);
  return { db, sqlite };
}

function safeJsonParseArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [];
  } catch {
    return [];
  }
}

export function extractExplicitAthleteConstraints(athlete: {
  trainingAvailability?: string | null;
  trainingLimitationNote?: string | null;
  preferredTrainingDaysJson?: string | null;
} | null): ExplicitAthleteConstraints {
  const trainingAvailability = athlete?.trainingAvailability?.trim() || null;
  const trainingLimitationNote = athlete?.trainingLimitationNote?.trim() || null;
  const preferredTrainingDays = safeJsonParseArray(athlete?.preferredTrainingDaysJson);
  const combinedNote = `${trainingAvailability ?? ''} ${trainingLimitationNote ?? ''}`.toLowerCase();

  const hasClinicianOrActivityRestriction =
    /\b(physio|doctor|clinician|medical|injury|injured|pain|strain|sprain|soreness limit|rehab|restricted|no bowling|avoid bowling|light only|non-contact|cleared for|medical hold)\b/i.test(
      trainingLimitationNote ?? ''
    );

  const isReturningFromBreak =
    trainingAvailability === 'Returning from break' ||
    /\b(return(ing)? from break|layoff|post-break|easing back)\b/i.test(combinedNote);

  const hasLimitedAvailability =
    trainingAvailability === 'Limited availability' ||
    (preferredTrainingDays.length > 0 && preferredTrainingDays.length <= 2) ||
    /\b(exam|academic|study|travel|work schedule|shift|limited time|only \d+ day|busy week)\b/i.test(
      trainingLimitationNote ?? ''
    );

  const hasFacilityConstraint =
    /\b(no net|no gym|no facility|no ground|no bowling machine|home only|rain|monsoon|weather|outdoor closed)\b/i.test(
      trainingLimitationNote ?? ''
    );

  const constraintFlags: string[] = [];
  if (hasClinicianOrActivityRestriction) constraintFlags.push('activity_or_clinician_restriction');
  if (isReturningFromBreak) constraintFlags.push('returning_from_break');
  if (hasLimitedAvailability) constraintFlags.push('limited_time_or_schedule');
  if (hasFacilityConstraint) constraintFlags.push('facility_or_equipment_limit');

  return {
    trainingAvailability,
    trainingLimitationNote,
    preferredTrainingDays,
    hasClinicianOrActivityRestriction,
    hasLimitedAvailability,
    isReturningFromBreak,
    hasFacilityConstraint,
    constraintFlags,
  };
}

export function parseStoredRecommendationDecisionMetadata(
  sourceMetadata: string | null | undefined
): Partial<EnrichedRecommendationMetadata> | null {
  if (!sourceMetadata) return null;
  try {
    const parsed = JSON.parse(sourceMetadata) as {
      decisionSupport?: Partial<EnrichedRecommendationMetadata>;
    };
    if (parsed && typeof parsed === 'object' && parsed.decisionSupport) {
      return parsed.decisionSupport;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildAthleteDecisionContext(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
  athleteRow?: typeof schema.athletes.$inferSelect | null;
  longitudinalState?: LongitudinalAthleteState;
  relationshipBundle?: ContextualRelationshipBundle;
  mlBundle?: MLFoundationBundle;
  goalEvaluations?: GoalEvaluationDTO[];
  dataQuality?: DataQualityReport;
}): AthleteDecisionContext {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolvePair(input);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, dataClass);
  const effectiveAt = todayIsoDate(input.effectiveAt);

  const athlete =
    input.athleteRow !== undefined
      ? input.athleteRow
      : db
          .select()
          .from(schema.athletes)
          .where(
            and(
              eq(schema.athletes.id, input.athleteId),
              eq(schema.athletes.dataClass, dataClass),
              eq(schema.athletes.recordStatus, 'active')
            )
          )
          .get() ?? null;

  const explicitConstraints = extractExplicitAthleteConstraints(athlete);
  const mlBundle =
    input.mlBundle ??
    getAthleteMLFoundationBundle({
      athleteId: input.athleteId,
      dataClass,
      referenceDate: effectiveAt,
      db,
      sqlite,
      datasetCache: ds,
    });

  const goalEvaluations =
    input.goalEvaluations ??
    evaluateAllGoalsProgress({
      athleteId: input.athleteId,
      dataClass,
      referenceDate: effectiveAt,
      sqlite,
      db,
      datasetCache: ds,
    });

  const longitudinalState =
    input.longitudinalState ??
    getLongitudinalAthleteModel({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt,
      timescale: '28d',
      db,
      sqlite,
      datasetCache: ds,
    });

  const relationshipBundle =
    input.relationshipBundle ??
    getContextualRelationshipBundle({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt,
      includeExploratoryLags: false,
      includeMultivariable: false,
      includeHistory: false,
      db,
      sqlite,
      datasetCache: ds,
    });

  const dataQuality = input.dataQuality ?? auditDataQuality(sqlite, input.athleteId, dataClass, ds);
  const trainingLoadSummary = calculateTrainingLoad(ds.activitySessions(), effectiveAt);

  const primaryFormats = safeJsonParseArray(athlete?.primaryFormatsJson);
  const developmentPriorities = safeJsonParseArray(athlete?.developmentPrioritiesJson);

  const matches = ds.matches();
  const batting = ds.battingPerformances();
  const bowling = ds.bowlingPerformances();
  const sessions = ds.activitySessions();
  const sleep = ds.sleepRecords();
  const recovery = ds.recoveryRecords();
  const nutrition = ds.nutritionRecords();

  const matchesMissingContext = matches.filter(
    m => !m.format || !m.ballType || !m.pitchType || !m.matchEnvironment
  ).length;

  const ratedSessions = sessions.filter(s => typeof s.rpe === 'number' && s.rpe !== null && s.durationMinutes > 0);
  const unratedSessionsCount = sessions.filter(
    s => s.durationMinutes > 0 && (s.rpe === null || s.rpe === undefined)
  ).length;

  const validInnings = batting.filter(b => b.dismissal !== 'Did Not Bat' && (b.balls > 0 || b.runs > 0));
  const dismissals = validInnings.filter(
    b => b.dismissal && b.dismissal !== 'Not Out' && b.dismissal !== 'Did Not Bat'
  ).length;
  const totalRuns = validInnings.reduce((acc, b) => acc + b.runs, 0);
  const totalBalls = validInnings.reduce((acc, b) => acc + b.balls, 0);

  const battingAvg =
    validInnings.length > 0 && dismissals > 0 ? Number((totalRuns / dismissals).toFixed(2)) : null;
  const battingStrikeRate =
    totalBalls > 0 ? Number(((totalRuns / totalBalls) * 100).toFixed(1)) : null;

  const validBowling = bowling.filter(b => b.overs > 0);
  const totalBowlingBalls = validBowling.reduce((acc, b) => {
    const whole = Math.floor(b.overs);
    const rem = Math.round((b.overs - whole) * 10);
    return acc + whole * 6 + rem;
  }, 0);
  const totalBowlingRuns = validBowling.reduce((acc, b) => acc + b.runsConceded, 0);
  const totalBowlingWickets = validBowling.reduce((acc, b) => acc + (b.wickets ?? 0), 0);
  const bowlingEconomy =
    totalBowlingBalls > 0 ? Number((totalBowlingRuns / (totalBowlingBalls / 6)).toFixed(2)) : null;

  const window28 = longitudinalState.timescales['28d'];
  const trainingProfile = longitudinalState.skillAndTrainingProfile;
  const recovNutrition = longitudinalState.recoveryAndNutritionProfile;

  const validatedModelOutputs: MLQualifiedPrediction[] = mlBundle.predictions.filter(
    p => !p.suppressed && p.eligibilityStatus === 'VALIDATED_FOR_LIMITED_USE'
  );
  const blockedExperimentalModels = mlBundle.predictions
    .filter(p => p.suppressed || p.eligibilityStatus !== 'VALIDATED_FOR_LIMITED_USE')
    .map(p => ({
      targetId: p.targetId,
      eligibilityStatus: p.eligibilityStatus,
      reason: p.suppressionReason ?? `Model status is ${p.eligibilityStatus}; withheld from priority guidance.`,
    }));

  const rawRecs = ds.recommendations();
  const priorRecommendationsSummary = rawRecs
    .slice()
    .sort((a, b) => (b.date < a.date ? -1 : b.date > a.date ? 1 : 0))
    .slice(0, 40)
    .map(r => {
      const storedMeta = parseStoredRecommendationDecisionMetadata(r.sourceMetadata);
      const effectiveStatus = (storedMeta?.effectiveStatus ?? r.feedbackStatus ?? 'new') as RecommendationStatus;
      let linkedMatchIds: string[] = [];
      let linkedSessionIds: string[] = [];
      if (r.sourceMetadata) {
        try {
          const raw = JSON.parse(r.sourceMetadata) as {
            outcomeTracking?: {
              implementation?: { linkedMatchIds?: unknown; linkedSessionIds?: unknown };
            };
          };
          if (Array.isArray(raw.outcomeTracking?.implementation?.linkedMatchIds)) {
            linkedMatchIds = raw.outcomeTracking.implementation.linkedMatchIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0
            );
          }
          if (Array.isArray(raw.outcomeTracking?.implementation?.linkedSessionIds)) {
            linkedSessionIds = raw.outcomeTracking.implementation.linkedSessionIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0
            );
          }
        } catch {
          // Malformed metadata ignored safely
        }
      }
      return {
        id: r.id,
        topicKey: r.topicKey ?? null,
        status: effectiveStatus,
        feedbackCategory: (storedMeta?.feedbackCategory ?? null) as RecommendationFeedbackCategory | null,
        feedbackUpdatedAt: r.feedbackUpdatedAt ?? null,
        deferredUntil: storedMeta?.deferredUntil ?? null,
        creationDate: r.date,
        matchId: r.matchId ?? null,
        sessionId: r.sessionId ?? null,
        goalId: r.goalId ?? null,
        linkedMatchIds,
        linkedSessionIds,
      };
    });

  const provenanceFacts: ProvenanceTaggedFact[] = [
    {
      label: 'Primary role',
      value: athlete?.playingRole ?? 'Not declared',
      provenance: 'athlete_declared',
      sourceRef: `athletes:${input.athleteId}`,
    },
    {
      label: 'Training availability',
      value: explicitConstraints.trainingAvailability ?? 'Standard / not restricted',
      provenance: 'athlete_declared',
      sourceRef: `athletes:${input.athleteId}`,
    },
    {
      label: 'Match sample',
      value: `${matches.length} matches (${validInnings.length} innings, ${validBowling.length} spells)`,
      provenance: 'directly_measured',
    },
    {
      label: '7d / 28d training load',
      value:
        window28.summaryMetrics.trainingLoadAU !== null
          ? `${window28.summaryMetrics.trainingLoadAU} AU (rated sessions: ${ratedSessions.length}/${sessions.length})`
          : `Unrated or empty (${unratedSessionsCount} sessions missing RPE)`,
      provenance: unratedSessionsCount > 0 ? 'data_quality_gap' : 'system_calculated',
    },
    {
      label: 'Supported contextual relationships',
      value: `${relationshipBundle.prompt44Inputs.length} relationship findings audited`,
      provenance: 'statistical_association',
    },
    {
      label: 'Validated ML forecasts',
      value: `${validatedModelOutputs.length} eligible / ${blockedExperimentalModels.length} withheld`,
      provenance: 'validated_model_estimate',
    },
  ];

  const limitations: string[] = [
    ...explicitConstraints.constraintFlags.map(f => `Declared athlete constraint active: ${f.replace(/_/g, ' ')}.`),
    ...(unratedSessionsCount > 0
      ? [`${unratedSessionsCount} session(s) have missing RPE and are excluded from 0 AU load fabrication.`]
      : []),
    ...(matchesMissingContext > 0
      ? [`${matchesMissingContext} match(es) lack full format/ball/pitch context metadata.`]
      : []),
    ...(blockedExperimentalModels.length > 0
      ? [`${blockedExperimentalModels.length} ML forecast target(s) are not yet validated for athlete-facing decisions and remain withheld.`]
      : []),
    ...relationshipBundle.limitations.slice(0, 2),
  ];

  const loadDomain = dataQuality.domainCompleteness.find(d => d.domain === 'training');
  const batTrend = longitudinalState.trajectories.find(t => t.dimension === 'batting');
  const bowlTrend = longitudinalState.trajectories.find(t => t.dimension === 'bowling');
  const goalLoadSummary = longitudinalState.trajectories.find(t => t.dimension === 'cricket_training');

  return {
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    datasetWatermark: mlBundle.datasetWatermark,
    primarySport: athlete?.primarySport ?? 'Cricket',
    currentCricketRole: athlete?.playingRole ?? null,
    battingStyle: athlete?.battingStyle ?? null,
    bowlingStyle: athlete?.bowlingStyle ?? null,
    preferredBattingPosition: athlete?.preferredBattingPosition ?? null,
    experienceLevel: athlete?.experienceLevel ?? null,
    primaryFormats,
    developmentPriorities,
    roleTransitionDetected: longitudinalState.roleEvolution.roleTransitionObserved,
    roleTransitionNote: longitudinalState.roleEvolution.roleTransitionNote,
    explicitConstraints,
    activeGoals: goalEvaluations
      .filter(g => g.goalStatus === 'active')
      .map(g => ({
        id: g.id,
        title: g.title,
        category: g.category,
        targetMetric: g.targetMetric,
        targetValue: g.targetValue,
        currentValue: g.currentValue,
        targetDate: g.targetDate,
        goalStatus: g.goalStatus,
        progressStatus: g.progressStatus,
        priority: g.priority ?? 'medium',
      })),
    historicalGoalsCount: goalEvaluations.filter(g => g.goalStatus !== 'active').length,
    recentPerformance: {
      matchCount: matches.length,
      inningsCount: validInnings.length,
      battingAvg,
      battingStrikeRate,
      bowlingOvers: Number((Math.floor(totalBowlingBalls / 6) + (totalBowlingBalls % 6) / 10).toFixed(1)),
      bowlingWickets: totalBowlingWickets,
      bowlingEconomy,
      sessionCount: sessions.length,
      load7dAU: longitudinalState.timescales['7d'].summaryMetrics.trainingLoadAU,
      load28dAU: window28.summaryMetrics.trainingLoadAU,
      acwr: trainingLoadSummary.acwr,
      unratedSessionsCount,
      sleepLoggedDays28d: recovNutrition.sleep.loggedNights,
      sleepAvgHours: recovNutrition.sleep.meanDurationHours,
      sleepStdDevHours: recovNutrition.sleep.stdDevHours,
      sleepCompletenessPct: recovNutrition.sleep.loggingCompletenessPct,
      recoveryCheckIns28d: recovNutrition.recovery.checkInCount,
      recoveryMeanFatigue: recovNutrition.recovery.meanFatigue,
      nutritionLoggedDays28d: recovNutrition.nutrition.loggedDays,
      nutritionCompletenessPct: recovNutrition.nutrition.loggingCompletenessPct,
      matchesMissingContext,
    },
    longitudinalSummary: {
      battingTrendLabel: batTrend?.trend ?? null,
      bowlingTrendLabel: bowlTrend?.trend ?? null,
      loadTrendLabel: goalLoadSummary?.trend ?? null,
      sleepTrendLabel: recovNutrition.sleep.trend ?? null,
      strengthHighlights: longitudinalState.strengths.slice(0, 3).map(s => `${s.title}: ${s.observation}`),
      opportunityHighlights: longitudinalState.developmentOpportunities
        .slice(0, 4)
        .map(o => `${o.title}: ${o.observation}`),
      contextNotes: [
        ...(loadDomain?.missingFields.map(f => `Training field missing in subset: ${f}`) ?? []),
        ...(trainingProfile.limitations ?? []),
      ].slice(0, 3),
    },
    supportedRelationships: relationshipBundle.prompt44Inputs,
    validatedModelOutputs,
    blockedExperimentalModels,
    priorRecommendationsSummary,
    dataCoverageSummary: {
      matches: matches.length,
      sessions: sessions.length,
      sleep: sleep.length,
      recovery: recovery.length,
      nutrition: nutrition.length,
    },
    provenanceFacts,
    limitations,
  };
}
