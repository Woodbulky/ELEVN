import type { DataClass } from '@/types';
import type { CorrelationStats, LinearRegressionResult } from '@/services/analytics/statistical-relations';
import type { ComparableMatchOutcome, ComparableSessionMatchItem } from '@/services/analytics/comparable-sessions';
import type { CricketContextFilter } from '@/services/analytics/cricket-performance';

export type RelationshipCategoryCode = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G';

export type RelationshipHypothesisStatus =
  | 'proposed'
  | 'ready_for_evaluation'
  | 'experimental'
  | 'eligible_for_athlete_facing'
  | 'blocked_insufficient_data'
  | 'disabled'
  | 'deferred';

export type RelationshipEligibilityStatus =
  | 'NOT_EVALUABLE'
  | 'INSUFFICIENT_EVIDENCE'
  | 'EXPLORATORY_PATTERN'
  | 'SUPPORTED_HISTORICAL_ASSOCIATION'
  | 'ROBUST_HISTORICAL_ASSOCIATION';

export type ContextMatchTier = 'EXACT_CONTEXT' | 'PARTIAL_CONTEXT' | 'INCOMPATIBLE_CONTEXT';

export type RelationshipAnalysisFamily = 'planned_primary' | 'exploratory_lag' | 'context_stratification';

export interface RelationshipVariableDef {
  metricId: string;
  label: string;
  unit: string;
  dataSource: string;
  definition: string;
  measurementMethod: string;
  aggregationMethod: string;
  timeWindowDefault: string;
  requiredFields: string[];
  validObservationRule: string;
  missingDataBehavior: string;
  contextRequirements: string[];
  limitations: string[];
}

export interface RelationshipHypothesis {
  id: string;
  name: string;
  categoryCode: RelationshipCategoryCode;
  categoryLabel: string;
  athleteQuestion: string;
  predictorMetricId: string;
  outcomeMetricId: string;
  predictorWindow: string;
  outcomeWindow: string;
  temporalLagDays: number;
  exploratoryLagOptions?: number[];
  analysisFamily: RelationshipAnalysisFamily;
  requiredContext: string[];
  potentialConfounders: string[];
  eligibleMethods: Array<'grouped_summary' | 'pearson' | 'spearman' | 'kendall' | 'simple_ols' | 'multivariable_ridge'>;
  minimumDataRequirements: {
    minPairedObservations: number;
    minPredictorVariation: number;
    minOutcomeVariation: number;
    minDomainCompletenessPct?: number;
  };
  practicalSignificanceCriteria: {
    minAbsEffectR: number;
    minDescriptiveGroupDelta: number;
    note: string;
  };
  higherOutcomeIsFavorable: boolean | null;
  limitations: string[];
  defaultStatus: RelationshipHypothesisStatus;
}

export interface ExtendedPairedObservation {
  date: string;
  factorDate: string;
  xValue: number;
  yValue: number;
  sourceOutcomeId: string;
  sourceFactorIds: string[];
  contextSignature: string;
  contextLabel: string;
  note?: string;
}

export interface KendallTauResult {
  tauB: number;
  pValue: number | null;
  sampleSize: number;
  concordantPairs: number;
  discordantPairs: number;
  tiesX: number;
  tiesY: number;
  direction: 'positive' | 'negative' | 'none';
  strength: 'negligible' | 'weak' | 'moderate' | 'strong' | 'very_strong';
}

export interface GroupedDistributionBucket {
  groupLabel: string;
  rangeMin: number;
  rangeMax: number;
  count: number;
  mean: number;
  median: number;
  mad: number;
  iqr: number;
}

export interface DescriptiveGroupedSummary {
  method: string;
  buckets: GroupedDistributionBucket[];
  meanDifferenceExtremeBuckets: number | null;
  medianDifferenceExtremeBuckets: number | null;
  alternateThresholdShiftNote: string;
  arbitraryThresholdWarning: string;
}

export interface OutlierRobustnessResult {
  evaluated: boolean;
  sampleSize: number;
  fullPearsonR: number | null;
  minLooPearsonR: number | null;
  maxLooPearsonR: number | null;
  maxAbsDeltaR: number | null;
  mostInfluentialDate: string | null;
  mostInfluentialPointValue: { x: number; y: number } | null;
  directionFlipped: boolean;
  collapsedToNegligible: boolean;
  classification: 'robust' | 'moderately_sensitive' | 'outlier_driven' | 'not_evaluated';
  summary: string;
}

export interface ConfoundingAuditResult {
  pooledCrossContextR: number | null;
  pooledSampleSize: number;
  stratifiedContextCount: number;
  directionReversedOrCollapsedWhenStratified: boolean;
  identifiedConfounders: string[];
  roleTransitionAffected: boolean;
  summary: string;
}

export interface RelationshipStabilityResult {
  evaluated: boolean;
  earlyPeriod: {
    startDate: string | null;
    endDate: string | null;
    sampleSize: number;
    pearsonR: number | null;
    spearmanR: number | null;
  } | null;
  recentPeriod: {
    startDate: string | null;
    endDate: string | null;
    sampleSize: number;
    pearsonR: number | null;
    spearmanR: number | null;
  } | null;
  stabilityStatus: 'consistent' | 'shifted' | 'divergent_context' | 'insufficient_history';
  summary: string;
}

export interface MultivariableCoefficient {
  variableId: string;
  label: string;
  standardizedBeta: number;
  rawSlope: number;
  vif: number | null;
}

export interface MultivariableAnalysisResult {
  evaluated: boolean;
  targetMetricId: string;
  targetLabel: string;
  contextLabel: string;
  sampleSize: number;
  predictorCount: number;
  method: 'ols_standardized' | 'ridge_l2_stabilized' | 'suppressed';
  ridgeLambda: number;
  rSquared: number | null;
  adjustedRSquared: number | null;
  rmse: number | null;
  maxVif: number | null;
  coefficients: MultivariableCoefficient[];
  blockReason: string | null;
  summary: string;
  limitations: string[];
}

export interface LagSensitivityPoint {
  lagDays: number;
  lagLabel: string;
  sampleSize: number;
  pearsonR: number | null;
  spearmanR: number | null;
  pValueRaw: number | null;
  pValueFdrAdjusted: number | null;
  eligibleStatus: RelationshipEligibilityStatus;
}

export interface MissingDataSelectionAudit {
  totalCandidateEvents: number;
  pairedObservationsCount: number;
  excludedCount: number;
  excludedMissingFactorCount: number;
  excludedUnratedLoadCount: number;
  excludedSameDayAmbiguousCount: number;
  excludedIncompatibleContextCount: number;
  factorCompletenessPct: number;
  selectionBiasRisk: 'low' | 'moderate' | 'high';
  selectionBiasNotes: string[];
}

export interface ContextComparisonStratificationRow {
  contextSignature: string;
  contextLabel: string;
  matchTier: ContextMatchTier;
  sampleSize: number;
  outcomeMean: number | null;
  outcomeMedian: number | null;
  outcomeMad: number | null;
  contextLimitations: string[];
}

export interface PerformanceRelationshipEvidence {
  id: string;
  hypothesisId: string;
  name: string;
  categoryCode: RelationshipCategoryCode;
  categoryLabel: string;
  athleteQuestion: string;
  predictorMetricId: string;
  predictorLabel: string;
  predictorUnit: string;
  outcomeMetricId: string;
  outcomeLabel: string;
  outcomeUnit: string;
  predictorWindow: string;
  outcomeWindow: string;
  temporalLagDays: number;
  analysisFamily: RelationshipAnalysisFamily;
  contextSignature: string;
  contextLabel: string;
  contextMatchTier: ContextMatchTier;
  analysisMethodsUsed: string[];
  observationCount: number;
  minRequiredSampleSize: number;
  effectiveSampleSizeNote: string;
  historicalPeriod: {
    startDate: string | null;
    endDate: string | null;
  };
  relationshipEstimate: {
    pearson: CorrelationStats | null;
    spearman: CorrelationStats | null;
    kendall: KendallTauResult | null;
    linearRegression: LinearRegressionResult | null;
    groupedComparison: DescriptiveGroupedSummary | null;
    rawPValue: number | null;
    holmAdjustedPValue: number | null;
    fdrAdjustedPValue: number | null;
    multipleComparisonFamily: string;
    familyHypothesisCount: number;
  };
  practicalSignificance: {
    practicallyMeaningful: boolean;
    criteriaNote: string;
    effectDescription: string;
  };
  missingDataSummary: MissingDataSelectionAudit;
  potentialConfounders: string[];
  confoundingAudit: ConfoundingAuditResult;
  robustnessResults: OutlierRobustnessResult;
  stabilityResults: RelationshipStabilityResult;
  lagSensitivitySeries: LagSensitivityPoint[];
  comparableMatchPeers: Array<{
    matchId: string;
    date: string;
    opponent: string | null;
    similarityPct: number | null;
    outcome: ComparableMatchOutcome;
    contextLabel: string;
  }>;
  pairedObservations: ExtendedPairedObservation[];
  eligibilityStatus: RelationshipEligibilityStatus;
  hypothesisStatus: RelationshipHypothesisStatus;
  evidenceConfidence: 'high' | 'moderate' | 'low' | 'insufficient';
  prioritizationRankScore: number;
  prioritizationRationale: string;
  priorityAligned: boolean;
  goalAligned: boolean;
  monitoringSuggestion: string;
  additionalDataGuidance: string;
  sourceRecordReferences: string[];
  calculationVersion: string;
  generatedAt: string;
  limitations: string[];
  plainLanguageConclusion: string;
}

export interface Prompt44RecommendationInputBrief {
  hypothesisId: string;
  evidenceId: string;
  eligibilityStatus: RelationshipEligibilityStatus;
  evidenceConfidence: 'high' | 'moderate' | 'low' | 'insufficient';
  contextLabel: string;
  observationSummary: string;
  alignedGoalId: string | null;
  alignedPriority: string | null;
  monitoringMetricId: string;
  nonCausationRequiredNote: string;
  limitations: string[];
}

export interface ContextualRelationshipEvaluationSnapshot {
  jobId: string;
  effectiveAt: string;
  evaluatedAt: string;
  watermark: string;
  calculationVersion: string;
  supportedCount: number;
  exploratoryCount: number;
  insufficientCount: number;
  topFindingTitle: string | null;
}

export interface ContextualRelationshipBundle {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt: string;
  calculationVersion: string;
  datasetWatermark: string;
  generatedAt: string;
  filterApplied: CricketContextFilter;
  summaryCounts: {
    hypothesesRegistered: number;
    evaluated: number;
    robustCount: number;
    supportedCount: number;
    exploratoryCount: number;
    insufficientCount: number;
    notEvaluableCount: number;
  };
  hypothesesCatalog: RelationshipHypothesis[];
  variableDictionary: RelationshipVariableDef[];
  evaluations: PerformanceRelationshipEvidence[];
  prioritizedFindings: PerformanceRelationshipEvidence[];
  multivariableModels: MultivariableAnalysisResult[];
  contextStratifications: {
    battingByContext: ContextComparisonStratificationRow[];
    bowlingByContext: ContextComparisonStratificationRow[];
  };
  prompt44Inputs: Prompt44RecommendationInputBrief[];
  comparablePeersUsed: ComparableSessionMatchItem[];
  limitations: string[];
  epistemicGuardrail: string;
  history: ContextualRelationshipEvaluationSnapshot[];
}
