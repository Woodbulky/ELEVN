import type { ConfidenceLevel, DataClass, GoalProgressStatus, GoalStatus, RecommendationStatus, RecommendationType } from '@/types';
import type { MLQualifiedPrediction } from '@/services/ml/types';
import type { Prompt44RecommendationInputBrief } from '@/services/relationships/types';

export type RecommendationCategoryCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H';

export type RecommendationRegistryStatus =
  | 'active'
  | 'experimental'
  | 'disabled'
  | 'deferred'
  | 'deprecated';

export type RecommendationEligibilityStatus =
  | 'ELIGIBLE'
  | 'ELIGIBLE_WITH_LIMITATIONS'
  | 'MONITORING_ONLY'
  | 'DATA_COLLECTION_REQUIRED'
  | 'EXPERIMENTAL'
  | 'SUPPRESSED';

export type RecommendationPriorityTier =
  | 'high'
  | 'medium'
  | 'low'
  | 'monitoring'
  | 'informational';

export type RecommendationValidityStatus =
  | 'current'
  | 'review_required'
  | 'outdated'
  | 'superseded'
  | 'invalidated';

export type RecommendationGoalRelevance =
  | 'directly_aligned'
  | 'indirectly_aligned'
  | 'general_development'
  | 'low_relevance';

export type RecommendationFeedbackCategory =
  | 'relevant'
  | 'not_relevant'
  | 'already_doing'
  | 'not_practical'
  | 'insufficient_evidence'
  | 'conflicts_goals'
  | 'conflicts_coach'
  | 'prefer_alternative'
  | 'reconsider_later'
  | 'other';

export type InformationProvenanceTag =
  | 'athlete_declared'
  | 'directly_measured'
  | 'system_calculated'
  | 'statistical_association'
  | 'validated_model_estimate'
  | 'data_quality_gap';

export interface ProvenanceTaggedFact {
  label: string;
  value: string;
  provenance: InformationProvenanceTag;
  sourceRef?: string;
  note?: string;
}

export interface AlternativeActionOption {
  id: string;
  label: string;
  actionText: string;
  tradeOffs: string;
  constraintFit: 'standard' | 'low_time' | 'restricted_load' | 'observation_only';
}

export interface RecommendationMonitoringPlan {
  primaryMetric: string;
  processMetrics: string[];
  outcomeMetrics: string[];
  baselineSnapshot: string | null;
  reviewHorizonDays: number;
  reviewCriteria: string;
  targetReviewDate: string;
}

export interface RecommendationPriorityBreakdown {
  totalScore: number;
  tier: RecommendationPriorityTier;
  components: {
    evidenceStrength: number; // max 25
    goalRelevance: number; // max 20
    practicalImportance: number; // max 15
    timeliness: number; // max 10
    actionability: number; // max 10
    feasibility: number; // max 10
    novelty: number; // max 10
    conflictStatusPenalty: number; // 0 to -25
  };
  weightsNote: string;
  rationale: string;
}

export interface RecommendationQualityCheck {
  supportedByValidatedEvidence: boolean;
  safeAndNonCausal: boolean;
  respectsConstraintsAndRole: boolean;
  nonDuplicateAndCooldownSafe: boolean;
  explicitLimitationsIncluded: boolean;
  clearMonitoringPlan: boolean;
  alternativesProvided: boolean;
  freshnessVerified: boolean;
  passed: boolean;
  warnings: string[];
}

export interface RecommendationEvidenceItem {
  evidenceId: string;
  method: string;
  summary: string;
  provenance: InformationProvenanceTag;
  sampleSize: number | null;
  timeWindow: string;
  contextLabel: string;
  confidence: ConfidenceLevel;
  sourceRecordIds: string[];
}

export interface RecommendationDefinition {
  id: string;
  name: string;
  categoryCode: RecommendationCategoryCode;
  categoryLabel: string;
  legacyCategory: string;
  athleteProblem: string;
  applicableRoles: string[];
  requiredEvidence: string[];
  optionalEvidence: string[];
  contraindications: string[];
  defaultCandidateAction: string;
  alternativeActions: AlternativeActionOption[];
  monitoringTemplate: {
    primaryMetric: string;
    processMetrics: string[];
    outcomeMetrics: string[];
    reviewHorizonDays: number;
    reviewCriteria: string;
  };
  reviewCriteria: string;
  limitations: string[];
  version: string;
  status: RecommendationRegistryStatus;
}

export interface ExplicitAthleteConstraints {
  trainingAvailability: string | null;
  trainingLimitationNote: string | null;
  preferredTrainingDays: string[];
  hasClinicianOrActivityRestriction: boolean;
  hasLimitedAvailability: boolean;
  isReturningFromBreak: boolean;
  hasFacilityConstraint: boolean;
  constraintFlags: string[];
}

export interface AthleteDecisionContext {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  effectiveAt: string;
  datasetWatermark: string;
  primarySport: string;
  currentCricketRole: string | null;
  battingStyle: string | null;
  bowlingStyle: string | null;
  preferredBattingPosition: string | null;
  experienceLevel: string | null;
  primaryFormats: string[];
  developmentPriorities: string[];
  roleTransitionDetected: boolean;
  roleTransitionNote: string | null;
  explicitConstraints: ExplicitAthleteConstraints;
  activeGoals: Array<{
    id: string;
    title: string;
    category: string;
    targetMetric: string | null;
    targetValue: number | null;
    currentValue: number | null;
    targetDate: string | null;
    goalStatus: GoalStatus;
    progressStatus: GoalProgressStatus;
    priority: string;
  }>;
  historicalGoalsCount: number;
  recentPerformance: {
    matchCount: number;
    inningsCount: number;
    battingAvg: number | null;
    battingStrikeRate: number | null;
    bowlingOvers: number;
    bowlingWickets: number;
    bowlingEconomy: number | null;
    sessionCount: number;
    load7dAU: number | null;
    load28dAU: number | null;
    acwr: number | null;
    unratedSessionsCount: number;
    sleepLoggedDays28d: number;
    sleepAvgHours: number | null;
    sleepStdDevHours: number | null;
    sleepCompletenessPct: number;
    recoveryCheckIns28d: number;
    recoveryMeanFatigue: number | null;
    nutritionLoggedDays28d: number;
    nutritionCompletenessPct: number;
    matchesMissingContext: number;
  };
  longitudinalSummary: {
    battingTrendLabel: string | null;
    bowlingTrendLabel: string | null;
    loadTrendLabel: string | null;
    sleepTrendLabel: string | null;
    strengthHighlights: string[];
    opportunityHighlights: string[];
    contextNotes: string[];
  };
  supportedRelationships: Prompt44RecommendationInputBrief[];
  validatedModelOutputs: MLQualifiedPrediction[];
  blockedExperimentalModels: Array<{
    targetId: string;
    eligibilityStatus: string;
    reason: string;
  }>;
  priorRecommendationsSummary: Array<{
    id: string;
    topicKey: string | null;
    status: RecommendationStatus;
    feedbackCategory: RecommendationFeedbackCategory | null;
    feedbackUpdatedAt: string | null;
    deferredUntil: string | null;
    creationDate: string;
    matchId: string | null;
    sessionId: string | null;
    goalId: string | null;
    linkedMatchIds?: string[];
    linkedSessionIds?: string[];
  }>;
  dataCoverageSummary: {
    matches: number;
    sessions: number;
    sleep: number;
    recovery: number;
    nutrition: number;
  };
  provenanceFacts: ProvenanceTaggedFact[];
  limitations: string[];
}

export interface DevelopmentOpportunity {
  id: string;
  athleteId: string;
  definitionId: string;
  categoryCode: RecommendationCategoryCode;
  categoryLabel: string;
  topicKey: string;
  title: string;
  metricId: string;
  contextLabel: string;
  observation: string;
  interpretation: string;
  currentState: string;
  historicalReference: string | null;
  suggestedAction: string;
  alternativeActions: AlternativeActionOption[];
  monitoringPlan: RecommendationMonitoringPlan;
  relatedGoalId: string | null;
  relatedGoalTitle: string | null;
  matchId?: string | null;
  sessionId?: string | null;
  evidenceItems: RecommendationEvidenceItem[];
  confidence: Exclude<ConfidenceLevel, 'insufficient'>;
  confidenceScore: number;
  provenance: InformationProvenanceTag;
  isDataCollectionOpportunity: boolean;
  isExploratoryOnly: boolean;
  isExperimentalSource: boolean;
  limitations: string[];
  detectedAt: string;
}

export interface RecommendationConflictRecord {
  conflictId: string;
  conflictType:
    | 'workload_vs_recovery_or_restriction'
    | 'competing_skill_priorities'
    | 'role_transition_vs_legacy_metric'
    | 'goal_review_vs_insufficient_data';
  severity: 'high' | 'moderate';
  topicKeys: string[];
  titleSummary: string;
  explanation: string;
  resolutionStrategy:
    | 'suppressed_conflicting'
    | 'deferred_secondary'
    | 'merged_tradeoff_note';
  retainedTopicKey: string;
  adjustedTopicKey: string;
}

export interface EnrichedRecommendationMetadata {
  definitionId: string;
  categoryCode: RecommendationCategoryCode;
  categoryLabel: string;
  eligibilityStatus: RecommendationEligibilityStatus;
  eligibilityReasons: string[];
  priorityTier: RecommendationPriorityTier;
  priorityBreakdown: RecommendationPriorityBreakdown;
  validityStatus: RecommendationValidityStatus;
  validityReason: string;
  goalRelevance: RecommendationGoalRelevance;
  roleFitNote: string;
  interpretation: string;
  alternativeActions: AlternativeActionOption[];
  selectedAlternativeId: string | null;
  monitoringPlan: RecommendationMonitoringPlan;
  feedbackCategory: RecommendationFeedbackCategory | null;
  deferredUntil: string | null;
  constraintsApplied: string[];
  conflictNotes: string[];
  evidenceItems: RecommendationEvidenceItem[];
  limitations: string[];
  qualityCheck: RecommendationQualityCheck;
  datasetWatermark: string;
  effectiveStatus?: RecommendationStatus;
  recommendationHorizon?: RecommendationType;
}

export interface EvaluatedRecommendationDecision {
  opportunity: DevelopmentOpportunity;
  metadata: EnrichedRecommendationMetadata;
  legacyCategory: string;
  suppressedBySafetyOrConstraint: boolean;
  suppressedByCooldown: boolean;
  suppressedByConflict: boolean;
  cooldownReason: string | null;
}

export interface RecommendationFreshnessAudit {
  recommendationId: string;
  topicKey: string | null;
  headline: string;
  previousStatus: RecommendationStatus;
  validityStatus: RecommendationValidityStatus;
  reasons: string[];
}

export interface DecisionSupportBundle {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  effectiveAt: string;
  datasetWatermark: string;
  generatedAt: string;
  context: AthleteDecisionContext;
  registryStats: {
    total: number;
    active: number;
    experimental: number;
    deferred: number;
  };
  opportunitiesDetected: DevelopmentOpportunity[];
  prioritizedDecisions: EvaluatedRecommendationDecision[];
  monitoringDecisions: EvaluatedRecommendationDecision[];
  dataCollectionDecisions: EvaluatedRecommendationDecision[];
  suppressedOrExperimentalDecisions: EvaluatedRecommendationDecision[];
  conflicts: RecommendationConflictRecord[];
  freshnessAudits: RecommendationFreshnessAudit[];
  qualitySummary: {
    evaluatedCount: number;
    passedQualityCheckCount: number;
    eligibleCount: number;
    suppressedCount: number;
    blockedExperimentalModelsCount: number;
  };
  limitations: string[];
}
