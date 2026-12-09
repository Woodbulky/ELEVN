// ─── Data Classification & Environment Isolation ─────────────────────────────

export type DataClass = 'REAL' | 'DEMO' | 'TEST' | 'UNKNOWN';

export const DATA_CLASSES: DataClass[] = ['REAL', 'DEMO', 'TEST', 'UNKNOWN'];

export type EnvironmentMode = 'real' | 'demo';

export type RecordStatus = 'active' | 'archived' | 'deleted' | 'draft' | 'superseded';

export const RECORD_STATUSES: RecordStatus[] = ['active', 'archived', 'deleted', 'draft', 'superseded'];

export type TrainingDomain = 'CRICKET_SKILL' | 'PHYSICAL' | 'RECOVERY';

export type GoalCategory =
  | 'batting'
  | 'bowling'
  | 'fielding'
  | 'match_performance'
  | 'strength'
  | 'speed'
  | 'endurance'
  | 'conditioning'
  | 'mobility'
  | 'overall_fitness'
  | 'sleep_consistency'
  | 'recovery_habits'
  | 'nutrition_targets'
  | 'hydration_habits'
  | 'playing_level_progression'
  | 'competition_preparation'
  | 'long_term_development'
  | 'cricket_skill'
  | 'physical'
  | 'sleep'
  | 'recovery'
  | 'nutrition'
  | 'overall';

export type GoalDomain = GoalCategory;

export type GoalPriority = 'low' | 'medium' | 'high';
export const GOAL_PRIORITIES: readonly GoalPriority[] = ['low', 'medium', 'high'] as const;

export type ImprovementDirection = 'higher_is_better' | 'lower_is_better' | 'qualitative';
export const IMPROVEMENT_DIRECTIONS: readonly ImprovementDirection[] = [
  'higher_is_better',
  'lower_is_better',
  'qualitative',
] as const;

export type GoalStatus = 'active' | 'achieved' | 'paused' | 'abandoned';

export type GoalProgressStatus =
  | 'not_started'
  | 'in_progress'
  | 'on_track'
  | 'needs_attention'
  | 'insufficient_data'
  | 'achieved'
  | 'paused'
  | 'abandoned';

export type GoalGroup = 'cricket' | 'athletic' | 'recovery_lifestyle' | 'general_development';

export const GOAL_PROGRESS_STATUS_LABELS: Record<GoalProgressStatus, string> = {
  not_started: 'Not Started',
  in_progress: 'In Progress',
  on_track: 'On Track',
  needs_attention: 'At Risk',
  insufficient_data: 'Insufficient Data',
  achieved: 'Completed',
  paused: 'Paused',
  abandoned: 'Abandoned',
};

export const GOAL_CATEGORY_DEFINITIONS: ReadonlyArray<{
  value: GoalCategory;
  label: string;
  group: GoalGroup;
  groupLabel: string;
  defaultMetric: string;
  defaultUnit: string;
  supportsNumericMetric: boolean;
  defaultPolarity: ImprovementDirection;
  defaultRelevantMetrics: string[];
  metricPresets: ReadonlyArray<{
    metric: string;
    label: string;
    unit: string;
    polarity: 'higher_is_better' | 'lower_is_better';
  }>;
}> = [
  {
    value: 'batting',
    label: 'Batting',
    group: 'cricket',
    groupLabel: 'Cricket Performance',
    defaultMetric: 'batting_strike_rate',
    defaultUnit: 'strike_rate',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['batting_strike_rate', 'batting_average', 'boundary_frequency_pct'],
    metricPresets: [
      { metric: 'batting_strike_rate', label: 'Batting Strike Rate', unit: 'strike_rate', polarity: 'higher_is_better' },
      { metric: 'batting_average', label: 'Batting Average', unit: 'runs', polarity: 'higher_is_better' },
      { metric: 'boundary_frequency_pct', label: 'Boundary Frequency', unit: 'percent', polarity: 'higher_is_better' },
      { metric: 'runs_per_innings', label: 'Mean Runs Per Innings', unit: 'runs', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'bowling',
    label: 'Bowling',
    group: 'cricket',
    groupLabel: 'Cricket Performance',
    defaultMetric: 'bowling_economy',
    defaultUnit: 'runs_per_over',
    supportsNumericMetric: true,
    defaultPolarity: 'lower_is_better',
    defaultRelevantMetrics: ['bowling_economy', 'bowling_strike_rate', 'wickets_per_match'],
    metricPresets: [
      { metric: 'bowling_economy', label: 'Bowling Economy', unit: 'runs_per_over', polarity: 'lower_is_better' },
      { metric: 'bowling_strike_rate', label: 'Bowling Strike Rate', unit: 'balls_per_wicket', polarity: 'lower_is_better' },
      { metric: 'wickets_per_match', label: 'Wickets Per Match', unit: 'wickets', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'fielding',
    label: 'Fielding',
    group: 'cricket',
    groupLabel: 'Cricket Performance',
    defaultMetric: 'clean_fielding_rate_pct',
    defaultUnit: 'percent',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['clean_fielding_rate_pct', 'catches_per_match', 'errors_per_match'],
    metricPresets: [
      { metric: 'clean_fielding_rate_pct', label: 'Clean Fielding Match Rate', unit: 'percent', polarity: 'higher_is_better' },
      { metric: 'catches_per_match', label: 'Catches Per Match', unit: 'catches', polarity: 'higher_is_better' },
      { metric: 'errors_per_match', label: 'Errors Per Match', unit: 'errors', polarity: 'lower_is_better' },
    ],
  },
  {
    value: 'match_performance',
    label: 'Match performance',
    group: 'cricket',
    groupLabel: 'Cricket Performance',
    defaultMetric: 'match_win_rate_pct',
    defaultUnit: 'percent',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['match_win_rate_pct', 'match_intensity_avg', 'confidence_rating_avg'],
    metricPresets: [
      { metric: 'match_win_rate_pct', label: 'Match Win Rate', unit: 'percent', polarity: 'higher_is_better' },
      { metric: 'confidence_rating_avg', label: 'Post-Match Confidence (1–10)', unit: 'scale_1_10', polarity: 'higher_is_better' },
      { metric: 'match_intensity_avg', label: 'Match Intensity (1–10)', unit: 'scale_1_10', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'strength',
    label: 'Strength',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'strength_volume_kg',
    defaultUnit: 'kg',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['strength_volume_kg', 'gym_session_duration_minutes', 'gym_session_load'],
    metricPresets: [
      { metric: 'strength_volume_kg', label: 'Strength Session Volume', unit: 'kg', polarity: 'higher_is_better' },
      { metric: 'gym_sessions_per_week', label: 'Gym Sessions / Week', unit: 'sessions_per_week', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'speed',
    label: 'Speed',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'running_pace_min_per_km',
    defaultUnit: 'min_per_km',
    supportsNumericMetric: true,
    defaultPolarity: 'lower_is_better',
    defaultRelevantMetrics: ['running_pace_min_per_km', 'sprint_conditioning_minutes'],
    metricPresets: [
      { metric: 'running_pace_min_per_km', label: 'Running Pace', unit: 'min_per_km', polarity: 'lower_is_better' },
      { metric: 'running_time_minutes', label: 'Timed Run Duration', unit: 'minutes', polarity: 'lower_is_better' },
      { metric: 'speed_sessions_per_week', label: 'Speed Sessions / Week', unit: 'sessions_per_week', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'endurance',
    label: 'Endurance',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'running_weekly_distance_km',
    defaultUnit: 'km',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['running_weekly_distance_km', 'running_pace_min_per_km', 'running_duration_minutes'],
    metricPresets: [
      { metric: 'running_weekly_distance_km', label: 'Weekly Running Distance', unit: 'km', polarity: 'higher_is_better' },
      { metric: 'running_total_distance_km', label: 'Total Running Distance', unit: 'km', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'conditioning',
    label: 'Conditioning',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'conditioning_weekly_minutes',
    defaultUnit: 'minutes',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['conditioning_weekly_minutes', 'physical_daily_load', 'acwr'],
    metricPresets: [
      { metric: 'conditioning_weekly_minutes', label: 'Weekly Conditioning Volume', unit: 'minutes', polarity: 'higher_is_better' },
      { metric: 'conditioning_session_minutes', label: 'Conditioning Session Duration', unit: 'minutes', polarity: 'higher_is_better' },
      { metric: 'acwr', label: 'Workload Ratio (ACWR)', unit: 'ratio', polarity: 'lower_is_better' },
    ],
  },
  {
    value: 'mobility',
    label: 'Mobility',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'mobility_weekly_minutes',
    defaultUnit: 'minutes',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['mobility_weekly_minutes', 'mobility_sessions_per_week'],
    metricPresets: [
      { metric: 'mobility_weekly_minutes', label: 'Weekly Mobility Minutes', unit: 'minutes', polarity: 'higher_is_better' },
      { metric: 'mobility_sessions_per_week', label: 'Mobility Sessions / Week', unit: 'sessions_per_week', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'overall_fitness',
    label: 'Overall fitness',
    group: 'athletic',
    groupLabel: 'Athletic Development',
    defaultMetric: 'overall_weekly_sessions',
    defaultUnit: 'sessions_per_week',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['overall_weekly_sessions', 'overall_weekly_minutes'],
    metricPresets: [
      { metric: 'overall_weekly_sessions', label: 'Total Weekly Sessions', unit: 'sessions_per_week', polarity: 'higher_is_better' },
      { metric: 'overall_weekly_minutes', label: 'Weekly Active Minutes', unit: 'minutes', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'sleep_consistency',
    label: 'Sleep consistency',
    group: 'recovery_lifestyle',
    groupLabel: 'Recovery & Nutrition',
    defaultMetric: 'sleep_duration_hours',
    defaultUnit: 'hours',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['sleep_duration_hours', 'sleep_target_adherence_pct', 'sleep_quality'],
    metricPresets: [
      { metric: 'sleep_duration_hours', label: 'Mean Sleep Duration', unit: 'hours', polarity: 'higher_is_better' },
      { metric: 'sleep_quality', label: 'Sleep Quality (1–5)', unit: 'scale_1_5', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'recovery_habits',
    label: 'Recovery habits',
    group: 'recovery_lifestyle',
    groupLabel: 'Recovery & Nutrition',
    defaultMetric: 'energy',
    defaultUnit: 'scale_1_10',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['energy', 'fatigue', 'soreness', 'stress', 'recovery_logs_per_week'],
    metricPresets: [
      { metric: 'energy', label: 'Readiness Energy (1–10)', unit: 'scale_1_10', polarity: 'higher_is_better' },
      { metric: 'fatigue', label: 'Fatigue Level (1–10)', unit: 'scale_1_10', polarity: 'lower_is_better' },
      { metric: 'soreness', label: 'Soreness Level (1–10)', unit: 'scale_1_10', polarity: 'lower_is_better' },
      { metric: 'stress', label: 'Stress Level (1–10)', unit: 'scale_1_10', polarity: 'lower_is_better' },
    ],
  },
  {
    value: 'nutrition_targets',
    label: 'Nutrition consistency',
    group: 'recovery_lifestyle',
    groupLabel: 'Recovery & Nutrition',
    defaultMetric: 'daily_protein_g',
    defaultUnit: 'g',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['daily_protein_g', 'daily_calories_kcal', 'daily_water_ml'],
    metricPresets: [
      { metric: 'daily_protein_g', label: 'Daily Protein Intake', unit: 'g', polarity: 'higher_is_better' },
      { metric: 'daily_calories_kcal', label: 'Daily Calories Intake', unit: 'kcal', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'hydration_habits',
    label: 'Hydration habits',
    group: 'recovery_lifestyle',
    groupLabel: 'Recovery & Nutrition',
    defaultMetric: 'daily_water_ml',
    defaultUnit: 'ml',
    supportsNumericMetric: true,
    defaultPolarity: 'higher_is_better',
    defaultRelevantMetrics: ['daily_water_ml'],
    metricPresets: [
      { metric: 'daily_water_ml', label: 'Daily Hydration', unit: 'ml', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'playing_level_progression',
    label: 'Playing level progression',
    group: 'general_development',
    groupLabel: 'General Development',
    defaultMetric: 'manual_milestone',
    defaultUnit: 'qualitative',
    supportsNumericMetric: false,
    defaultPolarity: 'qualitative',
    defaultRelevantMetrics: ['manual_milestone'],
    metricPresets: [
      { metric: 'manual_milestone', label: 'Qualitative Milestone Progression', unit: 'qualitative', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'competition_preparation',
    label: 'Competition preparation',
    group: 'general_development',
    groupLabel: 'General Development',
    defaultMetric: 'manual_milestone',
    defaultUnit: 'qualitative',
    supportsNumericMetric: false,
    defaultPolarity: 'qualitative',
    defaultRelevantMetrics: ['manual_milestone', 'overall_weekly_sessions'],
    metricPresets: [
      { metric: 'manual_milestone', label: 'Tournament Readiness Milestone', unit: 'qualitative', polarity: 'higher_is_better' },
      { metric: 'overall_weekly_sessions', label: 'Weekly Prep Sessions', unit: 'sessions_per_week', polarity: 'higher_is_better' },
    ],
  },
  {
    value: 'long_term_development',
    label: 'Long-term athlete development',
    group: 'general_development',
    groupLabel: 'General Development',
    defaultMetric: 'manual_milestone',
    defaultUnit: 'qualitative',
    supportsNumericMetric: false,
    defaultPolarity: 'qualitative',
    defaultRelevantMetrics: ['manual_milestone'],
    metricPresets: [
      { metric: 'manual_milestone', label: 'Seasonal Athlete Checkpoint', unit: 'qualitative', polarity: 'higher_is_better' },
    ],
  },
];

export type IntegrationProvider =
  | 'cricheroes'
  | 'strava'
  | 'apple_health'
  | 'health_connect'
  | 'garmin'
  | 'whoop';

// ─── Source Types ────────────────────────────────────────────────────────────

export type DataSource =
  | 'manual'
  | 'cricheroes'
  | 'strava'
  | 'apple_health'
  | 'health_connect'
  | 'garmin'
  | 'whoop'
  | 'system'
  | 'groq';

export function getTrainingDomainForActivity(activityType: string): TrainingDomain {
  if (activityType === 'batting' || activityType === 'bowling' || activityType === 'fielding') {
    return 'CRICKET_SKILL';
  }
  if (activityType === 'mobility' || activityType === 'recovery') {
    return 'RECOVERY';
  }
  return 'PHYSICAL';
}

// ─── Activity Types ─────────────────────────────────────────────────────────

export type ActivityType =
  | 'batting'
  | 'bowling'
  | 'fielding'
  | 'gym'
  | 'running'
  | 'cycling'
  | 'conditioning'
  | 'mobility'
  | 'recovery'
  | 'other';

export const ACTIVITY_TYPES: { value: ActivityType; label: string; category: 'cricket' | 'physical' | 'recovery' }[] = [
  { value: 'batting', label: 'Batting', category: 'cricket' },
  { value: 'bowling', label: 'Bowling', category: 'cricket' },
  { value: 'fielding', label: 'Fielding', category: 'cricket' },
  { value: 'gym', label: 'Gym', category: 'physical' },
  { value: 'running', label: 'Running', category: 'physical' },
  { value: 'cycling', label: 'Cycling', category: 'physical' },
  { value: 'conditioning', label: 'Conditioning', category: 'physical' },
  { value: 'mobility', label: 'Mobility', category: 'recovery' },
  { value: 'recovery', label: 'Recovery', category: 'recovery' },
  { value: 'other', label: 'Other', category: 'physical' },
];

export const CRICKET_ACTIVITY_TYPES: ActivityType[] = ['batting', 'bowling', 'fielding'];
export const PHYSICAL_ACTIVITY_TYPES: ActivityType[] = ['gym', 'running', 'cycling', 'conditioning', 'other'];

// ─── Match Formats ──────────────────────────────────────────────────────────

export type MatchFormat = 'T20' | 'ODI' | 'TEST' | 'LIMITED_OVERS';

export const MATCH_FORMATS: { value: MatchFormat; label: string; overs: number | null }[] = [
  { value: 'T20', label: 'T20', overs: 20 },
  { value: 'ODI', label: 'ODI', overs: 50 },
  { value: 'TEST', label: 'Test Match', overs: null },
  { value: 'LIMITED_OVERS', label: 'Limited Overs', overs: null },
];

/** Formats that require the user to specify number of overs */
export const CUSTOM_OVERS_FORMATS: MatchFormat[] = ['LIMITED_OVERS'];

// ─── Match Environments ──────────────────────────────────────────────────────

export type MatchEnvironment = 'GROUND' | 'BOX_TURF';

export const MATCH_ENVIRONMENTS: { value: MatchEnvironment; label: string }[] = [
  { value: 'GROUND', label: 'Ground' },
  { value: 'BOX_TURF', label: 'Box / Turf' },
];

export type MatchType = 'League' | 'Tournament' | 'Practice' | 'Friendly';

export const MATCH_TYPES: { value: MatchType; label: string }[] = [
  { value: 'League', label: 'League' },
  { value: 'Tournament', label: 'Tournament' },
  { value: 'Practice', label: 'Practice Match' },
  { value: 'Friendly', label: 'Friendly' },
];

// ─── Ball Types ─────────────────────────────────────────────────────────────

export type BallType = 'LEATHER' | 'TENNIS' | 'OTHER';

export const BALL_TYPES: { value: BallType; label: string }[] = [
  { value: 'LEATHER', label: 'Leather' },
  { value: 'TENNIS', label: 'Tennis' },
  { value: 'OTHER', label: 'Other' },
];

// ─── Pitch Types ────────────────────────────────────────────────────────────

export type PitchType = 'TURF' | 'ASTROTURF' | 'MATTING' | 'OTHER';

export const PITCH_TYPES: { value: PitchType; label: string }[] = [
  { value: 'TURF', label: 'Turf' },
  { value: 'ASTROTURF', label: 'Astroturf' },
  { value: 'MATTING', label: 'Matting' },
  { value: 'OTHER', label: 'Other' },
];

/** Safely normalizes pitch type values for forms (maps unknown legacy types to OTHER) */
export function getNormalizedPitchType(value: string | null | undefined): string {
  if (!value) return '';
  const match = PITCH_TYPES.find(p => p.value === value.toUpperCase());
  return match ? match.value : 'OTHER';
}

/** Safely gets the display label for a pitch type (maps unknown legacy types to 'Other') */
export function getPitchTypeLabel(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = PITCH_TYPES.find(p => p.value === value.toUpperCase());
  return match ? match.label : 'Other';
}

// ─── Match Results ──────────────────────────────────────────────────────────

export type MatchResult = 'WON' | 'LOST' | 'TIED' | 'DRAW' | 'NO_RESULT' | 'ABANDONED';

export const MATCH_RESULTS: { value: MatchResult; label: string }[] = [
  { value: 'WON', label: 'Won' },
  { value: 'LOST', label: 'Lost' },
  { value: 'TIED', label: 'Tied' },
  { value: 'DRAW', label: 'Draw' },
  { value: 'NO_RESULT', label: 'No Result' },
  { value: 'ABANDONED', label: 'Abandoned' },
];

/** Results applicable per format */
export const FORMAT_RESULTS: Record<MatchFormat, MatchResult[]> = {
  T20: ['WON', 'LOST', 'TIED', 'NO_RESULT', 'ABANDONED'],
  ODI: ['WON', 'LOST', 'TIED', 'NO_RESULT', 'ABANDONED'],
  TEST: ['WON', 'LOST', 'DRAW', 'TIED'],
  LIMITED_OVERS: ['WON', 'LOST', 'TIED', 'NO_RESULT', 'ABANDONED'],
};

/** Centralized UI configuration for match results */
export const RESULT_STATUS_CONFIG: Record<MatchResult, { label: string; badgeClass: string; }> = {
  WON: { label: 'Won', badgeClass: 'badge-green' },
  LOST: { label: 'Lost', badgeClass: 'badge-red' },
  TIED: { label: 'Tied', badgeClass: 'badge-blue' },
  DRAW: { label: 'Draw', badgeClass: 'badge-white' },
  NO_RESULT: { label: 'No Result', badgeClass: 'badge-gray' },
  ABANDONED: { label: 'Abandoned', badgeClass: 'badge-gray' },
};

/**
 * Returns valid MatchResult options based on the selected format.
 * If no format is provided, returns the standard independent results (Won, Lost, Tied, Draw).
 */
export function getValidResultsForFormat(format?: MatchFormat | string | null): MatchResult[] {
  if (!format) {
    // Default valid list of results when format isn't specified
    return ['WON', 'LOST', 'TIED', 'DRAW'];
  }
  
  if (format in FORMAT_RESULTS) {
    // Filter down to the exact relevant statuses, excluding NO_RESULT/ABANDONED if they shouldn't show by default in standard filters.
    // However, the entry form and filter should just use FORMAT_RESULTS directly.
    return FORMAT_RESULTS[format as MatchFormat];
  }

  // Fallback for Box/Turf or other unknown formats
  return ['WON', 'LOST', 'TIED'];
}

// ─── Dismissal Types ────────────────────────────────────────────────────────

export type DismissalType =
  | 'Bowled'
  | 'Caught'
  | 'LBW'
  | 'Run Out'
  | 'Stumped'
  | 'Hit Wicket'
  | 'Not Out'
  | 'Retired'
  | 'Did Not Bat';

export const DISMISSAL_TYPES: { value: DismissalType; label: string }[] = [
  { value: 'Not Out', label: 'Not Out' },
  { value: 'Bowled', label: 'Bowled' },
  { value: 'Caught', label: 'Caught' },
  { value: 'LBW', label: 'LBW' },
  { value: 'Run Out', label: 'Run Out' },
  { value: 'Stumped', label: 'Stumped' },
  { value: 'Hit Wicket', label: 'Hit Wicket' },
  { value: 'Retired', label: 'Retired' },
  { value: 'Did Not Bat', label: 'Did Not Bat' },
];

// ─── Playing Roles & Athlete Onboarding Constants ───────────────────────────

export const ONBOARDING_PLAYING_ROLES = [
  'Batter',
  'Bowler',
  'Batting all-rounder',
  'Bowling all-rounder',
  'Wicketkeeper-batter',
] as const;

export const PLAYING_ROLES = [
  ...ONBOARDING_PLAYING_ROLES,
  'All-rounder',
  'Wicket-keeper',
] as const;

export const BATTING_STYLES = ['Right-hand', 'Left-hand'] as const;

export const BATTING_STYLE_LABELS: Record<(typeof BATTING_STYLES)[number], string> = {
  'Right-hand': 'Right-handed',
  'Left-hand': 'Left-handed',
};

export const BOWLING_STYLES = [
  'Right-arm fast',
  'Left-arm fast',
  'Right-arm medium',
  'Left-arm medium',
  'Right-arm off-spin',
  'Right-arm leg-spin',
  'Left-arm orthodox',
  'Left-arm wrist-spin',
  'Other',
  'None',
] as const;

export const EXPERIENCE_LEVELS = [
  'Beginner',
  'Recreational',
  'College',
  'Club',
  'District',
  'State',
  'National',
  'Professional',
] as const;

export const PRIMARY_SPORTS = ['Cricket'] as const;

export const BATTING_POSITIONS = [
  'Opener (1-2)',
  'Top Order (3)',
  'Middle Order (4-5)',
  'Lower-Middle / Finisher (6-7)',
  'Lower Order (8-11)',
] as const;

export const ONBOARDING_FORMATS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'TEST', label: 'Test' },
  { value: 'ODI', label: 'ODI' },
  { value: 'T20', label: 'T20' },
  { value: 'LIMITED_OVERS', label: 'Custom limited overs' },
  { value: 'BOX_TURF', label: 'Box / Turf cricket' },
];

export const TRAINING_ENVIRONMENTS = [
  'Academy',
  'Club',
  'College',
  'Independent',
  'Combination',
] as const;

export const DEVELOPMENT_PRIORITIES: ReadonlyArray<{
  value: string;
  label: string;
  goalCategory: GoalCategory;
}> = [
  { value: 'improve_batting', label: 'Improve batting', goalCategory: 'batting' },
  { value: 'improve_bowling', label: 'Improve bowling', goalCategory: 'bowling' },
  { value: 'improve_fielding', label: 'Improve fielding', goalCategory: 'fielding' },
  { value: 'improve_match_performance', label: 'Improve match performance', goalCategory: 'overall' },
  { value: 'improve_strength', label: 'Improve strength', goalCategory: 'strength' },
  { value: 'improve_speed_conditioning', label: 'Improve speed & conditioning', goalCategory: 'conditioning' },
  { value: 'improve_endurance', label: 'Improve endurance', goalCategory: 'endurance' },
  { value: 'improve_mobility', label: 'Improve mobility', goalCategory: 'mobility' },
  { value: 'improve_recovery', label: 'Improve recovery', goalCategory: 'recovery_habits' },
  { value: 'improve_nutrition', label: 'Improve nutrition', goalCategory: 'nutrition_targets' },
];

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const TRAINING_AVAILABILITIES = [
  'Full availability',
  'Managing workload',
  'Limited availability',
  'Returning from break',
] as const;

export const ONBOARDING_STATUSES = ['not_started', 'in_progress', 'completed'] as const;
export type OnboardingStatus = (typeof ONBOARDING_STATUSES)[number];

// ─── Confidence Levels ──────────────────────────────────────────────────────

export type ConfidenceLevel = 'high' | 'moderate' | 'low' | 'insufficient';

// ─── Recommendations ────────────────────────────────────────────────────────

export type RecommendationType = 'immediate' | 'daily' | 'weekly';

export type RecommendationStatus =
  | 'new'
  | 'accepted'
  | 'dismissed'
  | 'in_progress'
  | 'completed'
  | 'deferred';

export const RECOMMENDATION_STATUSES: RecommendationStatus[] = [
  'new',
  'accepted',
  'dismissed',
  'in_progress',
  'completed',
  'deferred',
];

export const RECOMMENDATION_STATUS_CONFIG: Record<
  RecommendationStatus,
  { label: string; badgeClass: string }
> = {
  new: { label: 'New', badgeClass: 'badge-purple' },
  accepted: { label: 'Accepted', badgeClass: 'badge-blue' },
  dismissed: { label: 'Dismissed', badgeClass: 'badge-gray' },
  in_progress: { label: 'In progress', badgeClass: 'badge-yellow' },
  completed: { label: 'Completed', badgeClass: 'badge-green' },
  deferred: { label: 'Deferred', badgeClass: 'badge-gray' },
};

// ─── Insight Categories ─────────────────────────────────────────────────────

export type InsightCategory = 'batting' | 'bowling' | 'training' | 'recovery' | 'sleep' | 'general';

// ─── Intensity Levels ───────────────────────────────────────────────────────

export const INTENSITY_LEVELS = ['Low', 'Moderate', 'High', 'Very High'] as const;

// ─── Action Result Type ─────────────────────────────────────────────────────

import type { ErrorCategory } from '@/lib/errors/categories';

export type ActionResult<T> =
  | { success: true; data: T }
  | {
      success: false;
      error: string;
      category?: ErrorCategory;
      correlationId?: string;
      fieldErrors?: Record<string, string[]>;
    };
