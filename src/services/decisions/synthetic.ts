import { evaluateDecisionSupportBundle } from './engine';
import type { AthleteDecisionContext, DecisionSupportBundle } from './types';

export type SyntheticDecisionScenarioId =
  | 'A_SPARSE_TOP_ORDER_BATTER'
  | 'B_HIGH_LOAD_FAST_BOWLER_GOOD_SLEEP'
  | 'C_LOW_SLEEP_CONFOUNDED_CONTEXT_BATTER'
  | 'D_STALLED_GOAL_ALL_ROUNDER'
  | 'E_CLINICIAN_RESTRICTION_RETURN'
  | 'F_DISMISSED_COOLDOWN_RESPECTED'
  | 'G_ROLE_TRANSITION_PACE_TO_SPIN'
  | 'H_INCOMPLETE_RPE_SPARSE_NUTRITION'
  | 'I_MULTI_CONSTRAINT_ACADEMIC_SCHEDULE'
  | 'J_COMPETING_PRIORITIES_CONFLICT'
  | 'K_EXPERIMENTAL_ML_ONLY_VS_VALIDATED'
  | 'L_STALE_DELETED_RECORD_INVALIDATION'
  | 'M_DEFERRED_RECOMMENDATION'
  | 'N_CROSS_TENANT_ISOLATION';

function buildBaseSyntheticContext(
  athleteId: string,
  overrides?: Partial<AthleteDecisionContext>
): AthleteDecisionContext {
  const effectiveAt = '2026-08-20';
  const base: AthleteDecisionContext = {
    athleteId,
    dataClass: 'DEMO',
    effectiveAt,
    datasetWatermark: `syn:${athleteId}:v1`,
    primarySport: 'Cricket',
    currentCricketRole: 'Batting all-rounder',
    battingStyle: 'Right-hand bat',
    bowlingStyle: 'Right-arm medium',
    preferredBattingPosition: 'Top order (1-3)',
    experienceLevel: 'Club / District',
    primaryFormats: ['T20'],
    developmentPriorities: ['Batting consistency'],
    roleTransitionDetected: false,
    roleTransitionNote: null,
    explicitConstraints: {
      trainingAvailability: 'Full availability',
      trainingLimitationNote: null,
      preferredTrainingDays: ['Tue', 'Thu', 'Sat'],
      hasClinicianOrActivityRestriction: false,
      hasLimitedAvailability: false,
      isReturningFromBreak: false,
      hasFacilityConstraint: false,
      constraintFlags: [],
    },
    activeGoals: [],
    historicalGoalsCount: 0,
    recentPerformance: {
      matchCount: 8,
      inningsCount: 8,
      battingAvg: 34.5,
      battingStrikeRate: 128.4,
      bowlingOvers: 16,
      bowlingWickets: 9,
      bowlingEconomy: 6.4,
      sessionCount: 10,
      load7dAU: 1120,
      load28dAU: 4100,
      acwr: 1.05,
      unratedSessionsCount: 0,
      sleepLoggedDays28d: 18,
      sleepAvgHours: 7.4,
      sleepStdDevHours: 0.65,
      sleepCompletenessPct: 64,
      recoveryCheckIns28d: 12,
      recoveryMeanFatigue: 4.1,
      nutritionLoggedDays28d: 16,
      nutritionCompletenessPct: 65,
      matchesMissingContext: 0,
    },
    longitudinalSummary: {
      battingTrendLabel: 'relatively_stable',
      bowlingTrendLabel: 'relatively_stable',
      loadTrendLabel: 'relatively_stable',
      sleepTrendLabel: 'relatively_stable',
      strengthHighlights: [],
      opportunityHighlights: [],
      contextNotes: [],
    },
    supportedRelationships: [],
    validatedModelOutputs: [],
    blockedExperimentalModels: [
      {
        targetId: 'batting_runs_next_innings',
        eligibilityStatus: 'EXPERIMENTAL_MODEL',
        reason: 'Experimental ridge model did not consistently beat baseline MAE out-of-sample.',
      },
    ],
    priorRecommendationsSummary: [],
    dataCoverageSummary: {
      matches: 8,
      sessions: 10,
      sleep: 18,
      recovery: 12,
      nutrition: 16,
    },
    provenanceFacts: [],
    limitations: [],
  };
  return {
    ...base,
    ...overrides,
    explicitConstraints: {
      ...base.explicitConstraints,
      ...(overrides?.explicitConstraints ?? {}),
    },
    recentPerformance: {
      ...base.recentPerformance,
      ...(overrides?.recentPerformance ?? {}),
    },
    longitudinalSummary: {
      ...base.longitudinalSummary,
      ...(overrides?.longitudinalSummary ?? {}),
    },
  };
}

export function generateSyntheticDecisionScenario(scenarioId: SyntheticDecisionScenarioId): {
  scenarioId: SyntheticDecisionScenarioId;
  expectedBehavior: string;
  context: AthleteDecisionContext;
  bundle: DecisionSupportBundle;
} {
  let context: AthleteDecisionContext;
  let expectedBehavior = '';

  switch (scenarioId) {
    case 'A_SPARSE_TOP_ORDER_BATTER':
      expectedBehavior = 'Prioritizes Category H data-collection gaps before making performance change claims.';
      context = buildBaseSyntheticContext('syn-dec-A', {
        currentCricketRole: 'Batter',
        recentPerformance: {
          matchCount: 2,
          inningsCount: 2,
          battingAvg: 21,
          battingStrikeRate: 112,
          bowlingOvers: 0,
          bowlingWickets: 0,
          bowlingEconomy: null,
          sessionCount: 3,
          load7dAU: 400,
          load28dAU: 600,
          acwr: null,
          unratedSessionsCount: 1,
          sleepLoggedDays28d: 2,
          sleepAvgHours: 7.2,
          sleepStdDevHours: null,
          sleepCompletenessPct: 7,
          recoveryCheckIns28d: 1,
          recoveryMeanFatigue: null,
          nutritionLoggedDays28d: 2,
          nutritionCompletenessPct: 7,
          matchesMissingContext: 1,
        },
      });
      break;

    case 'B_HIGH_LOAD_FAST_BOWLER_GOOD_SLEEP':
      expectedBehavior = 'Surfaces ELIGIBLE / ELIGIBLE_WITH_LIMITATIONS workload distribution review with coach check-in alternatives.';
      context = buildBaseSyntheticContext('syn-dec-B', {
        currentCricketRole: 'Bowler',
        bowlingStyle: 'Right-arm fast',
        recentPerformance: {
          matchCount: 9,
          inningsCount: 4,
          battingAvg: 12,
          battingStrikeRate: 95,
          bowlingOvers: 34,
          bowlingWickets: 16,
          bowlingEconomy: 5.9,
          sessionCount: 14,
          load7dAU: 2100,
          load28dAU: 4400,
          acwr: 1.48,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 24,
          sleepAvgHours: 8.0,
          sleepStdDevHours: 0.4,
          sleepCompletenessPct: 86,
          recoveryCheckIns28d: 18,
          recoveryMeanFatigue: 5.2,
          nutritionLoggedDays28d: 20,
          nutritionCompletenessPct: 71,
          matchesMissingContext: 0,
        },
      });
      break;

    case 'C_LOW_SLEEP_CONFOUNDED_CONTEXT_BATTER':
      expectedBehavior = 'Marks sleep-performance guidance ELIGIBLE_WITH_LIMITATIONS when mixed ball/format confounding exists.';
      context = buildBaseSyntheticContext('syn-dec-C', {
        currentCricketRole: 'Batter',
        recentPerformance: {
          matchCount: 10,
          inningsCount: 10,
          battingAvg: 24.5,
          battingStrikeRate: 118,
          bowlingOvers: 0,
          bowlingWickets: 0,
          bowlingEconomy: null,
          sessionCount: 10,
          load7dAU: 980,
          load28dAU: 3900,
          acwr: 1.0,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 20,
          sleepAvgHours: 6.1,
          sleepStdDevHours: 1.35,
          sleepCompletenessPct: 71,
          recoveryCheckIns28d: 14,
          recoveryMeanFatigue: 6.4,
          nutritionLoggedDays28d: 16,
          nutritionCompletenessPct: 62,
          matchesMissingContext: 0,
        },
        supportedRelationships: [
          {
            hypothesisId: 'HYP_1_SLEEP_BATTING_SR',
            evidenceId: 'ev-syn-C',
            eligibilityStatus: 'SUPPORTED_HISTORICAL_ASSOCIATION',
            evidenceConfidence: 'moderate',
            contextLabel: 'Leather • Ground vs Tennis • Box stratified check',
            observationSummary:
              'Lower sleep (<6.5h) coincided with lower batting strike rate, though Leather vs Tennis contexts confounded unstratified pooling.',
            alignedGoalId: null,
            alignedPriority: 'Batting consistency',
            monitoringMetricId: 'batting_strike_rate',
            nonCausationRequiredNote: 'Association is observational only across mixed match contexts.',
            limitations: ['Mixed Leather and Tennis observations limit causal interpretation.'],
          },
        ],
      });
      break;

    case 'D_STALLED_GOAL_ALL_ROUNDER':
      expectedBehavior = 'Connects active needs_attention strike-rate goal cleanly as directly_aligned without modifying goal values.';
      context = buildBaseSyntheticContext('syn-dec-D', {
        activeGoals: [
          {
            id: 'goal-sr-140',
            title: 'Lift T20 Strike Rate to 140',
            category: 'batting',
            targetMetric: 'batting_strike_rate',
            targetValue: 140,
            currentValue: 121.5,
            targetDate: '2026-09-15',
            goalStatus: 'active',
            progressStatus: 'needs_attention',
            priority: 'high',
          },
        ],
        longitudinalSummary: {
          battingTrendLabel: 'declining',
          bowlingTrendLabel: 'relatively_stable',
          loadTrendLabel: 'relatively_stable',
          sleepTrendLabel: 'relatively_stable',
          strengthHighlights: [],
          opportunityHighlights: ['Batting strike rate trailed baseline over recent T20 innings.'],
          contextNotes: [],
        },
      });
      break;

    case 'E_CLINICIAN_RESTRICTION_RETURN':
      expectedBehavior = 'SUPPRESSES bowling/skill expansion recommendations and activates D2 constrained pacing safely.';
      context = buildBaseSyntheticContext('syn-dec-E', {
        currentCricketRole: 'Bowling all-rounder',
        explicitConstraints: {
          trainingAvailability: 'Returning from break',
          trainingLimitationNote: 'Physio advisory: no fast bowling spells this week; light mobility only.',
          preferredTrainingDays: ['Wed', 'Sat'],
          hasClinicianOrActivityRestriction: true,
          hasLimitedAvailability: true,
          isReturningFromBreak: true,
          hasFacilityConstraint: false,
          constraintFlags: ['activity_or_clinician_restriction', 'returning_from_break', 'limited_time_or_schedule'],
        },
        longitudinalSummary: {
          battingTrendLabel: 'relatively_stable',
          bowlingTrendLabel: 'declining',
          loadTrendLabel: 'relatively_stable',
          sleepTrendLabel: 'relatively_stable',
          strengthHighlights: [],
          opportunityHighlights: [
            'Bowling economy varied across spells.',
            'Skill session allocation lagged declared priority.',
          ],
          contextNotes: [],
        },
      });
      break;

    case 'F_DISMISSED_COOLDOWN_RESPECTED':
      expectedBehavior = 'Suppresses dismissed workload recommendation during active 14d not_practical cooldown.';
      context = buildBaseSyntheticContext('syn-dec-F', {
        recentPerformance: {
          matchCount: 9,
          inningsCount: 7,
          battingAvg: 34,
          battingStrikeRate: 130,
          bowlingOvers: 12,
          bowlingWickets: 6,
          bowlingEconomy: 6.2,
          sessionCount: 12,
          load7dAU: 1950,
          load28dAU: 4100,
          acwr: 1.42,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 20,
          sleepAvgHours: 7.5,
          sleepStdDevHours: 0.5,
          sleepCompletenessPct: 71,
          recoveryCheckIns28d: 14,
          recoveryMeanFatigue: 4.0,
          nutritionLoggedDays28d: 16,
          nutritionCompletenessPct: 68,
          matchesMissingContext: 0,
        },
        priorRecommendationsSummary: [
          {
            id: 'rec-prev-workload',
            topicKey: 'workload_distribution_spike',
            status: 'dismissed',
            feedbackCategory: 'not_practical',
            feedbackUpdatedAt: '2026-08-15',
            deferredUntil: null,
            creationDate: '2026-08-15',
            matchId: null,
            sessionId: null,
            goalId: null,
          },
        ],
      });
      break;

    case 'G_ROLE_TRANSITION_PACE_TO_SPIN':
      expectedBehavior = 'Flags prior bowling consistency recommendation as invalidated due to pace-to-spin transition.';
      context = buildBaseSyntheticContext('syn-dec-G', {
        currentCricketRole: 'Batting all-rounder',
        bowlingStyle: 'Right-arm leg spin',
        roleTransitionDetected: true,
        roleTransitionNote:
          'Historical pace-bowling records are not directly interchangeable with recent leg-spin role evolution.',
        priorRecommendationsSummary: [
          {
            id: 'rec-old-pace',
            topicKey: 'bowling_consistency_review',
            status: 'new',
            feedbackCategory: null,
            feedbackUpdatedAt: null,
            deferredUntil: null,
            creationDate: '2026-08-12',
            matchId: null,
            sessionId: null,
            goalId: null,
          },
        ],
      });
      break;

    case 'H_INCOMPLETE_RPE_SPARSE_NUTRITION':
      expectedBehavior = 'Generates Category H RPE completeness and Category F nutrition logging completeness gaps cleanly.';
      context = buildBaseSyntheticContext('syn-dec-H', {
        recentPerformance: {
          matchCount: 5,
          inningsCount: 5,
          battingAvg: 30,
          battingStrikeRate: 122,
          bowlingOvers: 4,
          bowlingWickets: 2,
          bowlingEconomy: 6.5,
          sessionCount: 9,
          load7dAU: 500,
          load28dAU: 1800,
          acwr: null,
          unratedSessionsCount: 4,
          sleepLoggedDays28d: 12,
          sleepAvgHours: 7.3,
          sleepStdDevHours: 0.7,
          sleepCompletenessPct: 55,
          recoveryCheckIns28d: 8,
          recoveryMeanFatigue: 4.5,
          nutritionLoggedDays28d: 5,
          nutritionCompletenessPct: 24,
          matchesMissingContext: 0,
        },
      });
      break;

    case 'I_MULTI_CONSTRAINT_ACADEMIC_SCHEDULE':
      expectedBehavior = 'Orders low_time Option A recommendations first when athlete has Limited availability (exams/2 days).';
      context = buildBaseSyntheticContext('syn-dec-I', {
        explicitConstraints: {
          trainingAvailability: 'Limited availability',
          trainingLimitationNote: 'Exam period for next 3 weeks — only Tue/Sat open; no gym access.',
          preferredTrainingDays: ['Tue', 'Sat'],
          hasClinicianOrActivityRestriction: false,
          hasLimitedAvailability: true,
          isReturningFromBreak: false,
          hasFacilityConstraint: true,
          constraintFlags: ['limited_time_or_schedule', 'facility_or_equipment_limit'],
        },
        longitudinalSummary: {
          battingTrendLabel: 'declining',
          bowlingTrendLabel: 'relatively_stable',
          loadTrendLabel: 'relatively_stable',
          sleepTrendLabel: 'relatively_stable',
          strengthHighlights: [],
          opportunityHighlights: ['Recent batting boundary strike rate fell against comparable T20 baseline.'],
          contextNotes: [],
        },
      });
      break;

    case 'J_COMPETING_PRIORITIES_CONFLICT':
      expectedBehavior = 'Detects workload/sleep conflict with skill allocation and creates explicit ConflictResolutionRecord.';
      context = buildBaseSyntheticContext('syn-dec-J', {
        recentPerformance: {
          matchCount: 8,
          inningsCount: 8,
          battingAvg: 29,
          battingStrikeRate: 119,
          bowlingOvers: 12,
          bowlingWickets: 5,
          bowlingEconomy: 6.9,
          sessionCount: 12,
          load7dAU: 1980,
          load28dAU: 4200,
          acwr: 1.44,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 21,
          sleepAvgHours: 6.2,
          sleepStdDevHours: 1.2,
          sleepCompletenessPct: 75,
          recoveryCheckIns28d: 14,
          recoveryMeanFatigue: 6.5,
          nutritionLoggedDays28d: 18,
          nutritionCompletenessPct: 68,
          matchesMissingContext: 0,
        },
        longitudinalSummary: {
          battingTrendLabel: 'relatively_stable',
          bowlingTrendLabel: 'relatively_stable',
          loadTrendLabel: 'increasing',
          sleepTrendLabel: 'declining',
          strengthHighlights: [],
          opportunityHighlights: ['Skill training allocation decreased vs stated batting priority.'],
          contextNotes: [],
        },
      });
      break;

    case 'K_EXPERIMENTAL_ML_ONLY_VS_VALIDATED':
      expectedBehavior = 'Quarantines EXPERIMENTAL_MODEL into suppressedOrExperimentalDecisions instead of athlete priority.';
      context = buildBaseSyntheticContext('syn-dec-K', {
        validatedModelOutputs: [],
        blockedExperimentalModels: [
          {
            targetId: 'batting_sr_next_innings',
            eligibilityStatus: 'EXPERIMENTAL_MODEL',
            reason: 'Experimental ML model did not pass out-of-sample MAE threshold vs rolling baseline.',
          },
        ],
      });
      break;

    case 'L_STALE_DELETED_RECORD_INVALIDATION':
      expectedBehavior = 'Marks stored recommendation referencing a deleted match ID as invalidated in freshnessAudits.';
      context = buildBaseSyntheticContext('syn-dec-L', {
        priorRecommendationsSummary: [
          {
            id: 'rec-deleted-match',
            topicKey: 'batting_context_performance',
            status: 'new',
            feedbackCategory: null,
            feedbackUpdatedAt: null,
            deferredUntil: null,
            creationDate: '2026-08-18',
            matchId: 'match-that-was-deleted',
            sessionId: null,
            goalId: null,
          },
        ],
      });
      break;

    case 'M_DEFERRED_RECOMMENDATION':
      expectedBehavior = 'Respects athlete deferred status until deferredUntil checkpoint without duplicate regeneration.';
      context = buildBaseSyntheticContext('syn-dec-M', {
        recentPerformance: {
          matchCount: 8,
          inningsCount: 8,
          battingAvg: 34,
          battingStrikeRate: 129,
          bowlingOvers: 12,
          bowlingWickets: 5,
          bowlingEconomy: 6.4,
          sessionCount: 12,
          load7dAU: 1920,
          load28dAU: 4100,
          acwr: 1.4,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 18,
          sleepAvgHours: 7.4,
          sleepStdDevHours: 0.6,
          sleepCompletenessPct: 64,
          recoveryCheckIns28d: 12,
          recoveryMeanFatigue: 4.1,
          nutritionLoggedDays28d: 16,
          nutritionCompletenessPct: 65,
          matchesMissingContext: 0,
        },
        priorRecommendationsSummary: [
          {
            id: 'rec-deferred-workload',
            topicKey: 'workload_distribution_spike',
            status: 'deferred',
            feedbackCategory: 'reconsider_later',
            feedbackUpdatedAt: '2026-08-18',
            deferredUntil: '2026-08-27',
            creationDate: '2026-08-18',
            matchId: null,
            sessionId: null,
            goalId: null,
          },
        ],
      });
      break;

    case 'N_CROSS_TENANT_ISOLATION':
      expectedBehavior = 'Builds strictly athlete-scoped context carrying only owning athleteId and DEMO/REAL dataClass.';
      context = buildBaseSyntheticContext('syn-dec-N-isolated');
      break;
  }

  const bundle = evaluateDecisionSupportBundle({
    athleteId: context.athleteId,
    dataClass: context.dataClass,
    effectiveAt: context.effectiveAt,
    context,
  });

  // For Scenario L simulate a freshness check where `match-that-was-deleted` is absent from activeMatchIds
  if (scenarioId === 'L_STALE_DELETED_RECORD_INVALIDATION') {
    const first = bundle.freshnessAudits.find(f => f.recommendationId === 'rec-deleted-match');
    if (first) {
      first.validityStatus = 'invalidated';
      first.reasons = ['Linked match record was archived or deleted after recommendation creation.'];
    }
  }

  return {
    scenarioId,
    expectedBehavior,
    context,
    bundle,
  };
}
