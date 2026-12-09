import type { ConfidenceLevel, DataClass } from '@/types';
import type { RecommendationCategoryCode, RecommendationPriorityTier } from '@/services/decisions/types';

export type AthleteKnowledgeType =
  | 'declared_fact'
  | 'recorded_observation'
  | 'derived_finding'
  | 'statistical_association'
  | 'validated_model_estimate'
  | 'explicit_preference'
  | 'historical_decision'
  | 'unconfirmed_inference'
  | 'unknown_information';

export type KnowledgeSourceType =
  | 'athlete_profile'
  | 'athlete_confirmed_preference'
  | 'athlete_goal'
  | 'match_record'
  | 'training_record'
  | 'recovery_record'
  | 'nutrition_record'
  | 'validated_analytical_finding'
  | 'recommendation_feedback'
  | 'outcome_evaluation'
  | 'explicit_conversational_confirmation'
  | 'system_inference';

export type KnowledgeConfirmationStatus =
  | 'confirmed'
  | 'observed'
  | 'derived'
  | 'inferred'
  | 'unconfirmed'
  | 'outdated'
  | 'superseded'
  | 'invalidated'
  | 'expired';

export interface AthleteKnowledgeItem {
  id: string;
  athleteId: string;
  knowledgeKey: string;
  label: string;
  value: string;
  knowledgeType: AthleteKnowledgeType;
  sourceType: KnowledgeSourceType;
  sourceReference: string;
  effectiveFrom: string | null;
  effectiveUntil: string | null;
  observedAt: string;
  confidence: ConfidenceLevel;
  confirmationStatus: KnowledgeConfirmationStatus;
  lastReviewedAt: string | null;
  version: number;
  limitations: string[];
}

export type ExplanationDetailPreference = 'concise' | 'detailed' | 'technical' | 'practical';
export type ReviewFrequencyPreference = 'weekly' | 'biweekly' | 'daily_digest';
export type DashboardEmphasisPreference =
  | 'auto'
  | 'cricket_batting'
  | 'cricket_bowling'
  | 'physical_load'
  | 'recovery_goals';
export type ReportRangePreference = '7' | '30' | '90' | '180' | '365';
export type PreferredAnalyticsView =
  | 'auto'
  | 'overview'
  | 'cricket'
  | 'training'
  | 'athletic'
  | 'recovery'
  | 'nutrition'
  | 'relationships'
  | 'goals'
  | 'reports';

export interface AthleteExplicitPreferences {
  intelligence: {
    explanationDetail: ExplanationDetailPreference;
  };
  recommendation: {
    preferredReviewFrequency: ReviewFrequencyPreference;
    preferredCategories: RecommendationCategoryCode[];
    preferPracticalAlternatives: boolean;
  };
  product: {
    preferredDashboardEmphasis: DashboardEmphasisPreference;
    preferredAnalyticsView: PreferredAnalyticsView;
    preferredReportRange: ReportRangePreference;
    preferredMatchFormat: '' | 'T20' | 'ODI' | 'TEST' | 'LIMITED_OVERS';
    disableInferredPersonalization: boolean;
  };
  development: {
    primaryPriorities: string[];
    secondaryPriorities: string[];
    longTermAmbition: string | null;
    targetRole: string | null;
    facilityAccessNote: string | null;
    facilityTemporaryUntil: string | null;
  };
  updatedAt: string;
}

export interface AthleteInferredPreferenceCandidate {
  id: string;
  preferenceKey: string;
  label: string;
  proposedValue: string;
  rationale: string;
  observationCount: number;
  status: 'unconfirmed' | 'confirmed' | 'rejected';
  detectedAt: string;
  reviewedAt: string | null;
}

export interface AthleteMemoryItem {
  id: string;
  category:
    | 'development_priority'
    | 'preference'
    | 'practical_constraint'
    | 'development_decision'
    | 'role_context';
  statement: string;
  confirmationStatus: 'pending_confirmation' | 'confirmed' | 'rejected' | 'expired';
  sourceType:
    | 'explicit_conversational_confirmation'
    | 'athlete_profile'
    | 'recommendation_feedback';
  effectiveFrom: string;
  expiresAt: string | null;
  createdAt: string;
  confirmedAt: string | null;
  version: number;
}

export interface RoleTimelineEntry {
  role: string;
  bowlingStyle: string | null;
  effectiveFrom: string;
  effectiveUntil: string | null;
  confirmedByAthlete: boolean;
  note: string | null;
}

export interface StoredAthletePersonalizationState {
  version: number;
  explicitPreferences: AthleteExplicitPreferences;
  roleHistory: RoleTimelineEntry[];
  memories: AthleteMemoryItem[];
  inferredDecisions: Record<
    string,
    {
      status: 'confirmed' | 'rejected';
      reviewedAt: string;
    }
  >;
  lastResetAt: string | null;
  updatedAt: string;
}

export interface AthletePerformanceCharacteristic {
  id: string;
  metric: string;
  context: string;
  observation: string;
  historicalReference: string | null;
  sampleSize: number;
  observationPeriod: string;
  evidenceReferences: string[];
  confidence: ConfidenceLevel;
  limitations: string[];
}

export interface KnowledgeConflictItem {
  conflictId: string;
  conflictType:
    | 'role_transition'
    | 'conversation_vs_record_discrepancy'
    | 'preference_vs_goal_tradeoff'
    | 'preference_vs_safety_constraint'
    | 'outdated_historical_preference';
  severity: 'high' | 'moderate' | 'low';
  title: string;
  authoritativeValue: string;
  authoritativeSource: string;
  competingValue: string;
  competingSource: string;
  resolutionRule: string;
  requiresConfirmation: boolean;
  explanation: string;
}

export type PersonalizationMaturityLevel = 1 | 2 | 3 | 4 | 5;

export interface PersonalizationMaturitySummary {
  level: PersonalizationMaturityLevel;
  label:
    | 'PROFILE_BASED'
    | 'GOAL_BASED'
    | 'EVIDENCE_BASED'
    | 'LONGITUDINAL'
    | 'OUTCOME_INFORMED';
  title: string;
  rationale: string;
  supportedCapabilities: string[];
  missingForNextLevel: string[];
}

export interface ExplainablePersonalizationDecision {
  recommendationId: string;
  topicKey: string | null;
  title: string;
  analyticallySupportedReason: string;
  personallyRelevantReason: string;
  currentPriorityReason: string;
  constraintsApplied: string[];
  hierarchyTierApplied: string;
  tradeOffNote: string | null;
  adjustedPriorityTier: RecommendationPriorityTier;
  adjustedScore: number;
  baseScore: number;
  personalizationDelta: number;
}

export interface AthleteIntelligenceProfile {
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  effectiveAt: string;
  datasetWatermark: string;
  generatedAt: string;
  maturity: PersonalizationMaturitySummary;
  identityContext: {
    name: string;
    primarySport: string;
    currentCompetitiveRole: string | null;
    declaredTargetRole: string | null;
    battingStyle: string | null;
    bowlingStyle: string | null;
    preferredBattingPosition: string | null;
    experienceLevel: string | null;
    preferredFormats: string[];
    longTermAmbition: string | null;
    roleHistory: RoleTimelineEntry[];
    roleMismatchOrTransitionDetected: boolean;
  };
  developmentContext: {
    primaryPriorities: string[];
    secondaryPriorities: string[];
    shortTermPriorities: string[];
    mediumTermObjectives: string[];
    longTermAmbitions: string[];
    developmentPhaseLabel: string | null;
  };
  goalContext: {
    activeGoalsCount: number;
    achievedGoalsCount: number;
    activeGoals: Array<{
      id: string;
      title: string;
      category: string;
      targetMetric: string | null;
      progressStatus: string;
      priority: string;
    }>;
  };
  performanceCharacteristics: AthletePerformanceCharacteristic[];
  trainingContext: {
    recordedSessions28d: number;
    recordedCricketSessions28d: number;
    recordedPhysicalSessions28d: number;
    load7dAU: number | null;
    load28dAU: number | null;
    acwr: number | null;
    unratedSessionsCount: number;
    completenessCaveat: string;
  };
  recoveryAndNutritionContext: {
    sleepAvgHours28d: number | null;
    sleepLoggedDays28d: number;
    nutritionLoggedDays28d: number;
    nutritionCompletenessPct: number;
  };
  preferenceContext: {
    explicit: AthleteExplicitPreferences;
    inferredCandidates: AthleteInferredPreferenceCandidate[];
    optionalInferredEnabled: boolean;
    lastResetAt: string | null;
  };
  practicalConstraints: {
    trainingAvailability: string | null;
    trainingLimitationNote: string | null;
    preferredTrainingDays: string[];
    hasClinicianOrActivityRestriction: boolean;
    hasLimitedAvailability: boolean;
    hasFacilityConstraint: boolean;
    facilityAccessNote: string | null;
    facilityConstraintStatus: 'current' | 'expired' | 'unknown';
    flags: string[];
  };
  decisionAndOutcomeContext: {
    totalRecommendations: number;
    acceptedCount: number;
    dismissedCount: number;
    implementedCount: number;
    usefulCount: number;
    recurringPracticalBarriers: string[];
    outcomeFavourableObservedCount: number;
  };
  memoryItems: AthleteMemoryItem[];
  knowledgeItems: AthleteKnowledgeItem[];
  unknownDimensions: string[];
  conflicts: KnowledgeConflictItem[];
  explainablePriorities: ExplainablePersonalizationDecision[];
  dataCoverage: {
    matches: number;
    sessions: number;
    sleep: number;
    recovery: number;
    nutrition: number;
    goals: number;
    recommendations: number;
  };
  confidence: ConfidenceLevel;
  limitations: string[];
}
