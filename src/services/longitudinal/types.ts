import type { DataClass, GoalProgressStatus, GoalStatus } from '@/types';
import type { GoalEvaluationDTO } from '@/services/goals/goal-monitor';
import type { MLQualifiedPrediction } from '@/services/ml/types';

export type LongitudinalTimescaleId = '7d' | '14d' | '28d' | '30d' | '90d' | '6m' | '12m' | 'all';

export type LongitudinalTrendClassification =
  | 'improving'
  | 'declining'
  | 'relatively_stable'
  | 'highly_variable'
  | 'insufficient_evidence'
  | 'not_comparable';

export type CoverageCapabilityLevel =
  | 'no_data'
  | 'limited_observations'
  | 'descriptive_available'
  | 'trend_available'
  | 'contextual_comparison_available'
  | 'experimental_modelling_available'
  | 'validated_model_available';

export type TimelineCategory =
  | 'cricket'
  | 'physical_development'
  | 'training'
  | 'recovery'
  | 'nutrition'
  | 'goals'
  | 'intelligence';

export type TimelineSourceType =
  | 'athlete_recorded'
  | 'system_calculated'
  | 'athlete_confirmed'
  | 'analytically_inferred';

export interface LongitudinalConsistencySummary {
  sampleSize: number;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
  mad: number | null;
  iqr: number | null;
  cvPct: number | null; // null whenever mean <= 0 or scale unsuitable
  consistencyChange: 'more_consistent' | 'less_consistent' | 'stable' | 'insufficient_data';
  method: string;
  observationPeriod: { start: string | null; end: string | null };
  limitations: string[];
}

export interface LongitudinalMetricSnapshot {
  metricId: string;
  label: string;
  unit: string;
  domain: 'batting' | 'bowling' | 'fielding' | 'cricket_skill' | 'athletic' | 'recovery' | 'nutrition';
  contextSignature: string | null;
  contextLabel: string;
  polarity: 'higher_is_better' | 'lower_is_better' | 'neutral';
  currentValue: number | null;
  baselineValue: number | null;
  previousValue: number | null;
  absoluteChange: number | null;
  relativeChangePct: number | null;
  observationCount: number;
  dateRange: { start: string | null; end: string | null };
  trend: LongitudinalTrendClassification;
  trendNote: string;
  consistency: LongitudinalConsistencySummary;
  personalBestValue: number | null;
  personalBestDate: string | null;
  dataCoveragePct: number;
  limitations: string[];
}

export interface BaselineEvolutionPeriod {
  periodLabel: string;
  startDate: string;
  endDate: string;
  sampleSize: number;
  mean: number | null;
  median: number | null;
  ewma: number | null;
  stdDev: number | null;
}

export interface BaselineEvolutionRecord {
  metricId: string;
  label: string;
  unit: string;
  contextSignature: string;
  contextLabel: string;
  polarity: 'higher_is_better' | 'lower_is_better' | 'neutral';
  calculationMethod: string;
  baselineVersion: string;
  periods: BaselineEvolutionPeriod[];
  earliestValue: number | null;
  latestValue: number | null;
  absoluteChange: number | null;
  relativeChangePct: number | null;
  meaningfulShift: boolean;
  shiftSummary: string;
  limitations: string[];
}

export interface PersonalBestRecord {
  id: string;
  domain: 'cricket' | 'athletic' | 'development';
  metric: string;
  label: string;
  value: number;
  formattedValue: string;
  unit: string;
  date: string;
  contextLabel: string;
  sourceRecordId: string;
  sourceTable: string;
  previousBestValue: number | null;
  previousBestDate: string | null;
  eligibilityRule: string;
}

export type DevelopmentPhaseType =
  | 'initial_collection'
  | 'stable_performance'
  | 'improving_performance'
  | 'declining_performance'
  | 'high_variability'
  | 'increased_training'
  | 'reduced_training'
  | 'role_transition';

export interface DevelopmentPhaseSegment {
  id: string;
  label: string;
  phaseType: DevelopmentPhaseType;
  startDate: string;
  endDate: string;
  contributingMatches: number;
  contributingSessions: number;
  summary: string;
  evidenceBasis: string;
  athleteContextNote: string | null;
  limitations: string[];
}

export interface RoleParticipationPeriod {
  periodLabel: string;
  startDate: string;
  endDate: string;
  matchesCount: number;
  battingInnings: number;
  bowlingSpells: number;
  bowlingBalls: number;
  avgBattingPosition: number | null;
  dominantFormat: string | null;
  dominantContextLabel: string | null;
  observedBalance: 'batting_heavy' | 'bowling_heavy' | 'all_round' | 'limited_matches';
}

export interface RoleEvolutionSummary {
  declared: {
    playingRole: string | null;
    battingStyle: string | null;
    bowlingStyle: string | null;
    preferredBattingPosition: string | null;
    primaryFormats: string[];
    developmentPriorities: string[];
    trainingEnvironment: string | null;
    updatedAt: string | null;
  };
  inferredParticipationSummary: string;
  periods: RoleParticipationPeriod[];
  roleTransitionObserved: boolean;
  roleTransitionNote: string | null;
  incompatibleContextWarnings: string[];
  limitations: string[];
}

export interface StrengthOrOpportunityFinding {
  id: string;
  kind: 'strength' | 'opportunity';
  title: string;
  dimension: string;
  observation: string;
  supportingEvidence: string;
  historicalComparison: string;
  sampleSize: number;
  contextLabel: string;
  confidence: 'high' | 'moderate' | 'low' | 'insufficient';
  limitations: string[];
  relatedGoalId: string | null;
  sourceRecordIds: string[];
}

export interface TrainingSkillShare {
  activityType: string;
  sessions: number;
  durationMinutes: number;
  sharePct: number;
}

export interface TrainingDevelopmentProfile {
  windowLabel: string;
  sessionCount: number;
  cricketSkillSessions: number;
  physicalSessions: number;
  recoverySessions: number;
  totalDurationMinutes: number;
  cricketDurationMinutes: number;
  physicalDurationMinutes: number;
  ratedSessionsCount: number;
  unratedSessionsCount: number;
  totalLoadAU: number | null;
  avgSessionsPerWeek: number | null;
  restDaysInWindow: number;
  skillDistribution: TrainingSkillShare[];
  recentVsPriorDurationDeltaPct: number | null;
  recentVsPriorLoadDeltaPct: number | null;
  consistencyNote: string;
  priorityEvolutionNote: string;
  limitations: string[];
}

export interface RecoveryAndNutritionProfile {
  sleep: {
    loggedNights: number;
    windowDays: number;
    loggingCompletenessPct: number;
    meanDurationHours: number | null;
    stdDevHours: number | null;
    madHours: number | null;
    bedtimeConsistencySdMinutes: number | null;
    wakeConsistencySdMinutes: number | null;
    trend: LongitudinalTrendClassification;
  };
  recovery: {
    checkInCount: number;
    loggingCompletenessPct: number;
    meanEnergy: number | null;
    meanFatigue: number | null;
    meanSoreness: number | null;
    meanStress: number | null;
    energyTrend: LongitudinalTrendClassification;
    fatigueTrend: LongitudinalTrendClassification;
  };
  nutrition: {
    loggedDays: number;
    windowDays: number;
    loggingCompletenessPct: number;
    ambiguousDaysExcluded: number;
    meanCaloriesKcal: number | null;
    meanProteinG: number | null;
    meanCarbohydratesG: number | null;
    meanFatG: number | null;
    meanWaterMl: number | null;
  };
  limitations: string[];
}

export interface GoalAlignmentEntry {
  goalId: string;
  title: string;
  categoryLabel: string;
  goalStatus: GoalStatus;
  progressStatus: GoalProgressStatus;
  targetMetric: string | null;
  startValue: number | null;
  currentValue: number | null;
  targetValue: number | null;
  unit: string | null;
  targetDate: string | null;
  progressPercent: number | null;
  alignedTrainingSessions: number;
  alignedTrainingMinutes: number;
  shareOfRecentSessionsPct: number | null;
  relatedMatchesCount: number;
  priorityMatched: boolean;
  alignmentStatus: 'aligned' | 'under_allocated' | 'unmeasured_target' | 'achieved' | 'paused_or_closed';
  alignmentObservation: string;
  requiresAthleteConfirmation: boolean;
  limitations: string[];
}

export interface DevelopmentTimelineEvent {
  id: string;
  athleteId: string;
  date: string;
  category: TimelineCategory;
  title: string;
  description: string;
  sourceType: TimelineSourceType;
  sourceRecordId: string | null;
  sourceTable: string | null;
  supportingEvidence: string | null;
  href?: string;
}

export interface LongitudinalEvidenceItem {
  id: string;
  athleteId: string;
  findingType:
    | 'baseline_improvement'
    | 'baseline_decline'
    | 'increased_consistency'
    | 'decreased_consistency'
    | 'training_pattern_change'
    | 'goal_progress'
    | 'personal_best'
    | 'role_transition'
    | 'development_opportunity'
    | 'insufficient_evidence';
  metric: string;
  historicalPeriod: string;
  currentPeriod: string;
  historicalValue: string | null;
  currentValue: string | null;
  observedDifference: string | null;
  contextLabel: string;
  observationCount: number;
  dataCoverageNote: string;
  sourceRecordIds: string[];
  analyticalMethod: string;
  confidence: 'high' | 'moderate' | 'low' | 'insufficient';
  limitations: string[];
  generatedAt: string;
}

export interface DimensionCoverageReport {
  dimension: string;
  label: string;
  recordCount: number;
  dateStart: string | null;
  dateEnd: string | null;
  metricAvailabilityPct: number;
  missingFields: string[];
  capabilityLevel: CoverageCapabilityLevel;
  eligibleMethods: string[];
  unsupportedMethods: string[];
  nextStepGuidance: string;
}

export interface TimescaleStateWindow {
  windowId: LongitudinalTimescaleId;
  label: string;
  startDate: string;
  endDate: string;
  calendarDays: number;
  contributingMatches: number;
  contributingTrainingSessions: number;
  contributingSleepLogs: number;
  contributingRecoveryLogs: number;
  contributingNutritionLogs: number;
  cricketContextCount: number;
  dominantContextLabel: string | null;
  dataCoverageNote: string;
  missingDataLimitations: string[];
  summaryMetrics: {
    battingRuns: number | null;
    battingAverage: number | null;
    battingStrikeRate: number | null;
    bowlingWickets: number | null;
    bowlingEconomy: number | null;
    trainingDurationMinutes: number;
    trainingLoadAU: number | null;
    meanSleepHours: number | null;
  };
}

export interface DimensionTrajectorySummary {
  dimension:
    | 'batting'
    | 'bowling'
    | 'fielding'
    | 'cricket_training'
    | 'physical_development'
    | 'recovery'
    | 'nutrition'
    | 'goals';
  label: string;
  startingPoint: string;
  currentState: string;
  trend: LongitudinalTrendClassification;
  consistencyNote: string;
  baselineShiftNote: string;
  personalBestNote: string;
  limitations: string[];
}

export interface LongitudinalSnapshotSummary {
  jobId: string;
  effectiveAt: string;
  capturedAt: string;
  mode: 'as_known_snapshot' | 'retrospective';
  watermark: string;
  modelVersion: string;
  reason: string;
  headlineMetrics: {
    matchesCount: number;
    sessionsCount: number;
    activeGoalsCount: number;
    pbCount: number;
    strengthCount: number;
    opportunityCount: number;
  };
}

export interface LongitudinalAthleteState {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt: string;
  reconstructionMode: 'as_known_snapshot' | 'retrospective';
  datasetWatermark: string;
  modelVersion: string;
  generatedAt: string;

  // Dimension A: Athlete Identity (Declared vs Analytically Inferred)
  identity: {
    athleteName: string;
    primarySport: string;
    declaredContext: RoleEvolutionSummary['declared'];
    inferredParticipationContext: string;
    activeContextsCount: number;
    dominantCricketContextLabel: string | null;
  };

  // Multi-timescale windows (7d, 14d, 28d, 30d, 90d, 6m, 12m, all)
  timescales: Record<LongitudinalTimescaleId, TimescaleStateWindow>;
  activeTimescale: LongitudinalTimescaleId;

  // Dimensions B–H (explicitly independent; never merged into a fake overall score)
  cricketMetrics: LongitudinalMetricSnapshot[];
  physicalMetrics: LongitudinalMetricSnapshot[];
  baselineEvolution: BaselineEvolutionRecord[];
  developmentPhases: DevelopmentPhaseSegment[];
  roleEvolution: RoleEvolutionSummary;
  skillAndTrainingProfile: TrainingDevelopmentProfile;
  recoveryAndNutritionProfile: RecoveryAndNutritionProfile;
  goalsSummary: {
    activeCount: number;
    achievedCount: number;
    pausedCount: number;
    abandonedCount: number;
    evaluations: GoalEvaluationDTO[];
    alignment: GoalAlignmentEntry[];
    priorityAlignmentOverview: string;
  };
  intelligenceSummary: {
    validatedMlEstimates: MLQualifiedPrediction[];
    suppressedMlTargetsCount: number;
    adequateRelationshipsCount: number;
    savedInsightsCount: number;
    activeRecommendationsCount: number;
    completedRecommendationsCount: number;
    mlNote: string;
  };

  personalBests: PersonalBestRecord[];
  strengths: StrengthOrOpportunityFinding[];
  developmentOpportunities: StrengthOrOpportunityFinding[];
  trajectories: DimensionTrajectorySummary[];
  timeline: DevelopmentTimelineEvent[];
  longitudinalEvidence: LongitudinalEvidenceItem[];
  coverageMatrix: DimensionCoverageReport[];
  evidenceReferences: string[];
  limitations: string[];
}
