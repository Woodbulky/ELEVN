import type { ConfidenceLevel, DataClass, RecommendationStatus } from '@/types';
import type { RecommendationCategoryCode } from '@/services/decisions/types';

export type ActionImplementationStatus =
  | 'not_started'
  | 'in_progress'
  | 'partially_implemented'
  | 'implemented'
  | 'modified'
  | 'paused'
  | 'abandoned'
  | 'unknown';

export type OutcomeEvaluationWindowType =
  | 'immediate_action_review'
  | 'seven_day_review'
  | 'fourteen_day_review'
  | 'twenty_eight_day_review'
  | 'monthly_review'
  | 'quarterly_review'
  | 'goal_specific_review'
  | 'observation_count_review';

export type OutcomeClassification =
  | 'NOT_YET_EVALUABLE'
  | 'INSUFFICIENT_EVIDENCE'
  | 'OBSERVED_FAVOURABLE_CHANGE'
  | 'NO_CLEAR_CHANGE'
  | 'OBSERVED_UNFAVOURABLE_CHANGE'
  | 'MIXED_OUTCOME'
  | 'NOT_COMPARABLE'
  | 'NOT_IMPLEMENTED'
  | 'INVALIDATED';

export type OutcomeEligibilityClassification =
  | 'ELIGIBLE_DESCRIPTIVE'
  | 'ELIGIBLE_CONTEXTUAL_COMPARISON'
  | 'ELIGIBLE_LIMITED_STATISTICAL'
  | 'MONITORING_ONLY'
  | 'INSUFFICIENT_DATA'
  | 'NOT_COMPARABLE'
  | 'INVALIDATED';

export type RecommendationReviewDecision =
  | 'continue_monitoring'
  | 'continue_current_action'
  | 'review_action'
  | 'modify_action'
  | 'complete_review'
  | 'supersede_recommendation'
  | 'archive_recommendation';

export type PerceivedUsefulnessCategory =
  | 'useful'
  | 'somewhat_useful'
  | 'not_useful'
  | 'not_applicable'
  | 'too_early_to_evaluate'
  | 'already_implementing'
  | 'not_practical'
  | 'conflicting_priorities';

export interface FrozenBaselineMetricSnapshot {
  metricId: string;
  label: string;
  unit: string;
  role: 'primary' | 'secondary' | 'process';
  improvementDirection: 'higher_is_better' | 'lower_is_better' | 'neutral';
  value: number | null;
  variabilitySd: number | null;
  sampleSize: number;
  minPracticalDelta: number;
}

export interface RecommendationEvaluationPlan {
  id: string;
  athleteId: string;
  recommendationId: string;
  recommendationVersion: string;
  categoryCode: RecommendationCategoryCode;
  topicKey: string;
  intendedObjective: string;
  suggestedAction: string;
  processMetrics: string[];
  outcomeMetrics: string[];
  contextMetrics: string[];
  baselinePeriod: { start: string; end: string };
  baselineValues: FrozenBaselineMetricSnapshot[];
  retrospectivelyCorrectedBaseline: FrozenBaselineMetricSnapshot[] | null;
  baselineContextSignature: string;
  baselineContextLabel: string;
  baselineRoleSnapshot: string | null;
  baselineGoalId: string | null;
  baselineSampleSize: number;
  acceptanceDate: string | null;
  actionStartDate: string | null;
  monitoringStartDate: string;
  reviewDate: string;
  evaluationWindowType: OutcomeEvaluationWindowType;
  observationRequirements: {
    minFollowUpDays: number;
    minOutcomeObservations: number;
    minProcessObservations: number;
  };
  comparisonMethod: 'context_isolated_mean_comparison';
  improvementDirection: 'higher_is_better' | 'lower_is_better' | 'neutral';
  practicalChangeCriteria: string;
  potentialConfounders: string[];
  knownLimitations: string[];
  frozenEvidenceSummary: string[];
  createdAt: string;
}

export interface ActionImplementationRecord {
  status: ActionImplementationStatus;
  actionStartDate: string | null;
  actionCompletionDate: string | null;
  athleteNotes: string | null;
  modifications: string | null;
  practicalConstraints: string | null;
  incompleteReason: string | null;
  linkedSessionIds: string[];
  linkedMatchIds: string[];
  systemObservedActivityNote: string | null;
  updatedAt: string;
}

export interface PerceivedUsefulnessFeedback {
  usefulness: PerceivedUsefulnessCategory | null;
  wasRelevant: boolean | null;
  wasPractical: boolean | null;
  didImplement: boolean | null;
  didModify: boolean | null;
  wouldConsiderAgain: boolean | null;
  conflictedWithCoach: boolean | null;
  neededMoreContext: boolean | null;
  note: string | null;
  recordedAt: string;
}

export interface OutcomeMetricComparison {
  metricId: string;
  label: string;
  role: 'primary' | 'secondary' | 'process';
  unit: string;
  baselineValue: number | null;
  followUpValue: number | null;
  retrospectiveBaselineValue: number | null;
  baselineSampleSize: number;
  followUpSampleSize: number;
  absoluteDiff: number | null;
  relativeDiffPct: number | null;
  direction: 'favourable' | 'unfavourable' | 'unchanged' | 'undefined';
  practicalSignificanceMet: boolean;
  practicalNote: string;
  contextMatchTier: 'exact' | 'partial' | 'incompatible';
  baselinePeriod: { start: string; end: string };
  followUpPeriod: { start: string; end: string };
  missingDataLimitation: string | null;
}

export interface OutcomeConfounderAudit {
  contextChangedBetweenPeriods: boolean;
  contextChangeDetails: string[];
  roleTransitionDetected: boolean;
  concurrentGoalOrScheduleShift: boolean;
  otherConfounders: string[];
  regressionToMeanRisk: boolean;
  regressionToMeanNote: string | null;
  overlappingRecommendations: Array<{
    recommendationId: string;
    title: string;
    overlapDays: number;
    sharedMetrics: string[];
  }>;
  attributionCaveat: string;
}

export interface RecommendationIndependentDimensions {
  dimensionA_relevance: string;
  dimensionB_acceptance: RecommendationStatus;
  dimensionC_implementation: ActionImplementationStatus;
  dimensionD_processChange: string;
  dimensionE_observedOutcome: OutcomeClassification;
  dimensionF_perceivedUsefulness: PerceivedUsefulnessCategory | 'unrated';
  dimensionG_evidenceQuality: OutcomeEligibilityClassification;
  dimensionH_causalAttribution: 'unestablished_observational';
}

export interface OutcomeChartPoint {
  label: string;
  baseline: number | null;
  followUp: number | null;
  unit: string;
}

export interface RecommendationOutcomeEvidence {
  id: string;
  version: number;
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  recommendationId: string;
  recommendationTitle: string;
  recommendationStatus: RecommendationStatus;
  recommendationVersion: string;
  datasetWatermark: string;
  evaluationPlanId: string;
  evaluationPlan: RecommendationEvaluationPlan;
  implementation: ActionImplementationRecord;
  followUpPeriod: { start: string; end: string };
  baselineSampleSize: number;
  followUpSampleSize: number;
  processMetricResults: OutcomeMetricComparison[];
  outcomeMetricResults: OutcomeMetricComparison[];
  contextMetricsSummary: {
    baselineContext: string;
    followUpContext: string;
    comparability: 'comparable' | 'partially_comparable' | 'incompatible';
  };
  practicalSignificanceSummary: string;
  confounders: OutcomeConfounderAudit;
  eligibilityStatus: OutcomeEligibilityClassification;
  outcomeClassification: OutcomeClassification;
  evidenceConfidence: ConfidenceLevel;
  suggestedReviewDecision: RecommendationReviewDecision;
  suggestedReviewReason: string;
  confirmedReviewDecision: {
    decision: RecommendationReviewDecision;
    confirmedAt: string;
    note: string | null;
  } | null;
  perceivedFeedback: PerceivedUsefulnessFeedback | null;
  independentDimensions: RecommendationIndependentDimensions;
  chartComparisonSeries: OutcomeChartPoint[];
  sourceRecordReferences: string[];
  calculationVersion: string;
  evaluatedAt: string;
  isHistoricalVersion: boolean;
  limitations: string[];
}

export interface AthleteLearningPreferenceProfile {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  updatedAt: string;
  resettableNote: string;
  totalRecommendationsEvaluated: number;
  acceptedCount: number;
  implementedCount: number;
  usefulRatedCount: number;
  recurringPracticalBarriers: string[];
  preferredMonitoringHorizons: OutcomeEvaluationWindowType[];
  categorySignals: Array<{
    categoryCode: RecommendationCategoryCode;
    acceptedCount: number;
    dismissedCount: number;
    usefulCount: number;
    notPracticalCount: number;
    relevanceAdjustment: number; // Strictly bounded [-10, +10] advisory weight; NEVER overrides safety/eligibility/confidence
    rationale: string;
  }>;
  suppressedManualTopicOverrides: string[];
  safeguardsApplied: string[];
}

export interface OutcomeIntelligenceBundle {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  effectiveAt: string;
  datasetWatermark: string;
  generatedAt: string;
  activeEvaluations: RecommendationOutcomeEvidence[];
  historicalSnapshotsCount: number;
  learningProfile: AthleteLearningPreferenceProfile;
  summaryCounts: {
    totalTracked: number;
    acceptedCount: number;
    implementedCount: number;
    monitoringActiveCount: number;
    favourableObservedCount: number;
    inconclusiveOrPendingCount: number;
    notComparableOrInvalidatedCount: number;
  };
  limitations: string[];
}
