import type { DataClass } from '@/types';

export type MLTargetId =
  | 'batting_runs_next_innings'
  | 'batting_sr_next_innings'
  | 'bowling_economy_next_match'
  | 'training_weekly_load_au';

export type MLModelAlgorithmId =
  | 'historical_mean'
  | 'historical_median'
  | 'recent_observation'
  | 'rolling_5_mean'
  | 'ewma_0_3'
  | 'contextual_baseline'
  | 'ridge_regression'
  | 'weighted_knn';

export type MLModelEligibilityStatus =
  | 'INSUFFICIENT_DATA'
  | 'BASELINE_ONLY'
  | 'EXPERIMENTAL_MODEL'
  | 'VALIDATED_FOR_LIMITED_USE'
  | 'DISABLED';

export type MLRegistryLifecycleStatus =
  | 'experimental'
  | 'training'
  | 'evaluated'
  | 'validated'
  | 'active'
  | 'superseded'
  | 'disabled'
  | 'failed';

export type MLScalingMethod = 'zscore' | 'minmax' | 'robust_iqr';

export interface MLFeatureDefinition {
  id: string;
  group:
    | 'context'
    | 'recent_performance'
    | 'training'
    | 'recovery'
    | 'nutrition'
    | 'temporal'
    | 'personal_baseline';
  label: string;
  definition: string;
  formula: string;
  dataSource: string;
  unit: string;
  window: string;
  requiredFields: string[];
  missingBehavior: string;
  limitations: string;
}

export interface MLTargetDefinition {
  id: MLTargetId;
  label: string;
  unit: string;
  horizon: string;
  validObservationRule: string;
  exclusionRules: string[];
  featureKeys: string[];
  primaryBaseline: MLModelAlgorithmId;
  minBaselineSamples: number;
  minExperimentalSamples: number;
  minValidatedSamples: number;
  minEvaluatedSteps: number;
  requiredMaeImprovementRatio: number; // e.g. 0.05 = must beat best baseline MAE by >= 5%
  limitations: string;
}

export interface MLDatasetRow {
  rowId: string;
  sourceRecordId: string;
  sourceTable: 'batting_performances' | 'bowling_performances' | 'activity_sessions';
  date: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  contextSignature: string;
  contextLabel: string;
  features: Record<string, number | null>;
  missingIndicators: Record<string, 0 | 1>;
  targetValue: number;
  provenanceNote: string;
}

export interface MLTargetReadinessReport {
  targetId: MLTargetId;
  targetLabel: string;
  unit: string;
  dataClass: 'REAL' | 'DEMO';
  totalRecordsInDomain: number;
  usableObservations: number;
  dominantContextSignature: string | null;
  dominantContextLabel: string | null;
  dominantContextCount: number;
  completenessByFeaturePct: Record<string, number>;
  readinessState: MLModelEligibilityStatus;
  explanation: string;
  usefulNextRecords: string;
}

export interface MLDataReadinessSummary {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  assessedAt: string;
  watermark: string;
  isSyntheticExperiment?: boolean;
  targets: MLTargetReadinessReport[];
}

export interface MLPreprocessingSpec {
  scalingMethod: MLScalingMethod;
  featureKeys: string[];
  trainSampleCount: number;
  statsByFeature: Record<
    string,
    {
      mean: number;
      stdDev: number;
      median: number;
      iqr: number;
      min: number;
      max: number;
      missingRateTrain: number;
    }
  >;
}

export interface MLWalkForwardStep {
  index: number;
  date: string;
  sourceRecordId: string;
  actual: number;
  predicted: number;
  residual: number; // actual - predicted
  absError: number;
}

export interface MLEvaluationMetrics {
  evaluatedCount: number;
  mae: number | null;
  rmse: number | null;
  medAe: number | null;
  meanBias: number | null;
  rSquared: number | null;
  empiricalInterval80Width: number | null;
  empiricalCoverage80Pct: number | null;
}

export interface MLAlgorithmEvaluation {
  algorithmId: MLModelAlgorithmId;
  label: string;
  kind: 'baseline' | 'candidate_ml';
  metrics: MLEvaluationMetrics;
  recent5Mae: number | null;
  errorDeltaVsBestBaseline: number | null; // negative means improvement (lower MAE)
  errorImprovementPctVsBestBaseline: number | null;
  featureContributions?: Array<{
    featureId: string;
    label: string;
    standardizedWeight: number;
    direction: 'positive_association' | 'negative_association' | 'neutral';
  }>;
  steps?: MLWalkForwardStep[];
}

export interface MLMonitoringPredictionRecord {
  predictionDate: string;
  sourceRecordId: string;
  predictedValue: number;
  actualValue: number;
  absError: number;
  residual: number;
  baselinePredictedValue: number | null;
  baselineAbsError: number | null;
  modelVersion: string;
  contextLabel: string;
}

export interface MLModelMonitoringSummary {
  errorTrend: 'improving' | 'stable' | 'worsening' | 'insufficient_steps';
  earlyHalfMae: number | null;
  recentHalfMae: number | null;
  recentVsBaselineDeltaMae: number | null;
  featureAvailabilityDeltaPct: number | null;
  targetDistributionShift: {
    earlyMean: number | null;
    recentMean: number | null;
    earlyStdDev: number | null;
    recentStdDev: number | null;
  };
  recentEvaluations: MLMonitoringPredictionRecord[];
  monitoringNotes: string[];
}

export interface MLModelRegistryEntry {
  modelId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  targetId: MLTargetId;
  targetLabel: string;
  unit: string;
  selectedAlgorithm: MLModelAlgorithmId;
  selectedAlgorithmLabel: string;
  candidateEvaluatedAlgorithm: MLModelAlgorithmId | null;
  modelVersion: string;
  featureSetVersion: string;
  datasetFingerprint: string;
  contextSignature: string;
  contextLabel: string;
  trainedAt: string;
  trainingPeriod: { start: string | null; end: string | null };
  evaluationPeriod: { start: string | null; end: string | null };
  sampleSize: number;
  evaluatedSteps: number;
  featureCount: number;
  preprocessingMethod: MLScalingMethod;
  eligibilityStatus: MLModelEligibilityStatus;
  lifecycleStatus: MLRegistryLifecycleStatus;
  bestBaselineId: MLModelAlgorithmId;
  bestBaselineMae: number | null;
  selectedModelMae: number | null;
  candidateEvaluations: MLAlgorithmEvaluation[];
  driftDetected: boolean;
  driftDetail: string | null;
  monitoring?: MLModelMonitoringSummary;
  limitations: string[];
  explainabilityNotes: string[];
}

export interface MLQualifiedPrediction {
  predictionId: string;
  targetId: MLTargetId;
  targetLabel: string;
  unit: string;
  estimatedValue: number | null;
  estimatedRangeLow: number | null;
  estimatedRangeHigh: number | null;
  rangeNote: string;
  predictionDate: string;
  horizon: string;
  contextLabel: string;
  modelId: string;
  modelVersion: string;
  selectedAlgorithmLabel: string;
  eligibilityStatus: MLModelEligibilityStatus;
  historicalSampleSize: number;
  baselineReferenceValue: number | null;
  baselineMae: number | null;
  modelMae: number | null;
  supportingNeighbors: Array<{
    date: string;
    contextLabel: string;
    observedTarget: number;
    similarityPct: number;
  }>;
  explainabilitySummary: string;
  limitations: string[];
  suppressed: boolean;
  suppressionReason: string | null;
}

export interface MLAnomalyObservation {
  id: string;
  domain: 'cricket_batting' | 'cricket_bowling' | 'training_load' | 'sleep_duration';
  metricLabel: string;
  unit: string;
  date: string;
  sourceRecordId: string;
  observedValue: number;
  historicalMedian: number;
  historicalMad: number | null;
  normalRangeLow: number | null;
  normalRangeHigh: number | null;
  robustZScore: number | null;
  comparisonSampleSize: number;
  comparisonPeriod: { start: string; end: string };
  direction: 'higher_than_usual' | 'lower_than_usual';
  detectionMethod: 'MAD_plus_IQR_robust_bounds';
  contextLabel: string;
  interpretationNote: string;
  limitations: string[];
}

export interface MLFoundationBundle {
  athleteId: string;
  dataClass: DataClass;
  generatedAt: string;
  datasetWatermark: string;
  cacheStatus: 'computed_fresh' | 'loaded_from_registry' | 'recomputed_after_invalidation';
  dataReadiness: MLDataReadinessSummary;
  registryEntries: MLModelRegistryEntry[];
  predictions: MLQualifiedPrediction[];
  anomalies: MLAnomalyObservation[];
  architectureSummary: {
    executionMode: 'typescript_in_process_deterministic';
    selectedAlgorithms: string[];
    rejectedAlgorithms: string[];
  };
}
