import { sqliteTable, text, integer, real } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';
import type {
  DataClass,
  DataSource,
  GoalDomain,
  GoalPriority,
  GoalProgressStatus,
  GoalStatus,
  ImprovementDirection,
  IntegrationProvider,
  RecommendationStatus,
  RecommendationType,
  RecordStatus,
  TrainingDomain,
} from '@/types';

// ─── 1. Athlete Profile ──────────────────────────────────────────────────────

export const athletes = sqliteTable('athletes', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id'),
  name: text('name').notNull(),
  dateOfBirth: text('date_of_birth'),
  country: text('country'),
  city: text('city'),
  primarySport: text('primary_sport').default('Cricket'),
  playingRole: text('playing_role'), // Batter, Bowler, Batting all-rounder, Bowling all-rounder, Wicketkeeper-batter, etc.
  battingStyle: text('batting_style'), // Right-hand, Left-hand
  bowlingStyle: text('bowling_style'), // Right-arm fast, Left-arm orthodox, None, etc.
  preferredBattingPosition: text('preferred_batting_position'),
  primaryFormatsJson: text('primary_formats_json').default('[]'),
  heightCm: real('height_cm'),
  weightKg: real('weight_kg'),
  experienceLevel: text('experience_level'), // Beginner, Recreational, College, Club, District, State, National, Professional
  teamOrAcademy: text('team_or_academy'),
  yearsExperience: real('years_experience'),
  trainingEnvironment: text('training_environment'),
  developmentPrioritiesJson: text('development_priorities_json').default('[]'),
  primaryGoalTitle: text('primary_goal_title'),
  primaryGoalTargetDate: text('primary_goal_target_date'),
  primaryGoalSummary: text('primary_goal_summary'),
  cricketSessionsPerWeek: integer('cricket_sessions_per_week'),
  physicalSessionsPerWeek: integer('physical_sessions_per_week'),
  avgSleepHours: real('avg_sleep_hours'),
  preferredTrainingDaysJson: text('preferred_training_days_json').default('[]'),
  trainingAvailability: text('training_availability'),
  trainingLimitationNote: text('training_limitation_note'),
  onboardingStatus: text('onboarding_status').notNull().default('not_started'), // not_started | in_progress | completed
  onboardingStep: integer('onboarding_step').notNull().default(1),
  onboardingCompletedAt: text('onboarding_completed_at'),
  guidanceDismissed: integer('guidance_dismissed').notNull().default(0),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"height":"cm","weight":"kg"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 2. Cricket Matches ──────────────────────────────────────────────────────

export const matches = sqliteTable('matches', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(), // ISO date string
  startTime: text('start_time'),
  opponent: text('opponent'),
  format: text('format').notNull(), // T20, ODI, TEST, LIMITED_OVERS
  venue: text('venue'),
  matchType: text('match_type'), // League, Tournament, Practice, Friendly
  result: text('result'), // WON, LOST, TIED, DRAW, NO_RESULT, ABANDONED
  notes: text('notes'),
  // Match experience ratings (1-10)
  energyRating: integer('energy_rating'),
  fatigueRating: integer('fatigue_rating'),
  confidenceRating: integer('confidence_rating'),
  matchIntensity: integer('match_intensity'),
  // Preserved cricket context
  ownTeamName: text('own_team_name'),
  ballType: text('ball_type'), // LEATHER, TENNIS, OTHER
  customBallType: text('custom_ball_type'),
  pitchType: text('pitch_type'), // TURF, ASTROTURF, MATTING, OTHER
  matchOvers: integer('match_overs'),
  matchEnvironment: text('match_environment'), // GROUND | BOX_TURF
  // Unified record metadata & integration readiness
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"overs":"overs_base6","ratings":"scale_1_10"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 3. Batting Performance ──────────────────────────────────────────────────

export const battingPerformances = sqliteTable('batting_performances', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  matchId: text('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date'),
  runs: integer('runs').notNull().default(0),
  balls: integer('balls').notNull().default(0),
  fours: integer('fours').default(0),
  sixes: integer('sixes').default(0),
  battingPosition: integer('batting_position'),
  dismissal: text('dismissal'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"runs":"count","balls":"count","strike_rate":"runs_per_100_balls"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 4. Bowling Performance ──────────────────────────────────────────────────

export const bowlingPerformances = sqliteTable('bowling_performances', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  matchId: text('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date'),
  overs: real('overs').notNull().default(0),
  runsConceded: integer('runs_conceded').notNull().default(0),
  wickets: integer('wickets').default(0),
  maidens: integer('maidens').default(0),
  wides: integer('wides').default(0),
  noBalls: integer('no_balls').default(0),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"overs":"overs_base6","runs_conceded":"runs","economy":"runs_per_over"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 5. Fielding Performance ─────────────────────────────────────────────────

export const fieldingPerformances = sqliteTable('fielding_performances', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  matchId: text('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date'),
  catches: integer('catches').default(0),
  runOuts: integer('run_outs').default(0),
  stumpings: integer('stumpings').default(0),
  errors: integer('errors').default(0),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"events":"count"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 11. Athlete Development Goals ──────────────────────────────────────────

export const athleteGoals = sqliteTable('athlete_goals', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(), // Start / creation date
  startDate: text('start_date'),
  title: text('title').notNull(),
  description: text('description'),
  domain: text('domain').$type<GoalDomain>().notNull(),
  category: text('category').notNull().default('overall'),
  targetMetric: text('target_metric'),
  unit: text('unit'),
  baselineValue: real('baseline_value'),
  targetValue: real('target_value'),
  currentValue: real('current_value'),
  targetDate: text('target_date'),
  goalStatus: text('goal_status').$type<GoalStatus>().notNull().default('active'),
  progressStatus: text('progress_status').$type<GoalProgressStatus>().notNull().default('not_started'),
  priority: text('priority').$type<GoalPriority>().notNull().default('medium'),
  improvementDirection: text('improvement_direction').$type<ImprovementDirection>(),
  isNumeric: integer('is_numeric', { mode: 'boolean' }).notNull().default(true),
  dateRangeStart: text('date_range_start'),
  dateRangeEnd: text('date_range_end'),
  dataSourceLabel: text('data_source_label'),
  notes: text('notes'),
  lastProgressAt: text('last_progress_at'),
  relevantMetricsJson: text('relevant_metrics_json').notNull().default('[]'),
  achievedAt: text('achieved_at'),
  achievedEvidenceJson: text('achieved_evidence_json'),
  // Optional cricket context scoping for cricket goals
  ballType: text('ball_type'),
  pitchType: text('pitch_type'),
  matchEnvironment: text('match_environment'),
  format: text('format'),
  targetOvers: integer('target_overs'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"metric_unit":"domain_specific"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── Unified Activity Log (Parent for Domains 6 & 7) ─────────────────────────

export const activitySessions = sqliteTable('activity_sessions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  startTime: text('start_time'),
  durationMinutes: integer('duration_minutes').notNull(),
  activityType: text('activity_type').notNull(),
  trainingDomain: text('training_domain').$type<TrainingDomain>().notNull().default('PHYSICAL'),
  intensity: text('intensity'),
  rpe: integer('rpe'), // 1-10
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"duration":"minutes","rpe":"scale_1_10","load":"rpe_x_minutes"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 6. Cricket Skill Training ───────────────────────────────────────────────

export const cricketSkillTraining = sqliteTable('cricket_skill_training', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  sessionId: text('session_id').unique().references(() => activitySessions.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  goalId: text('goal_id').references(() => athleteGoals.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  skillType: text('skill_type').notNull(), // batting, bowling, fielding, wicket_keeping, all_round
  drillFocus: text('drill_focus'),
  durationMinutes: integer('duration_minutes').notNull(),
  rpe: integer('rpe'),
  ballsFaced: integer('balls_faced'),
  oversBowled: real('overs_bowled'),
  catchesTaken: integer('catches_taken'),
  qualityRating: integer('quality_rating'), // 1-10
  // Preserved cricket context
  ballType: text('ball_type'),
  customBallType: text('custom_ball_type'),
  pitchType: text('pitch_type'),
  matchEnvironment: text('match_environment'),
  format: text('format'),
  targetOvers: integer('target_overs'),
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"duration":"minutes","rpe":"scale_1_10","balls":"count","overs":"overs_base6"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 7. Physical Training ────────────────────────────────────────────────────

export const physicalTraining = sqliteTable('physical_training', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  sessionId: text('session_id').unique().references(() => activitySessions.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  goalId: text('goal_id').references(() => athleteGoals.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  modality: text('modality').notNull(), // gym, running, cycling, conditioning, mobility, recovery, other
  durationMinutes: integer('duration_minutes').notNull(),
  intensity: text('intensity'),
  rpe: integer('rpe'),
  // Wearable / strength integration fields (Strava, Garmin, Apple Health, WHOOP)
  distanceMeters: real('distance_meters'),
  elevationGainMeters: real('elevation_gain_meters'),
  avgHeartRateBpm: integer('avg_heart_rate_bpm'),
  maxHeartRateBpm: integer('max_heart_rate_bpm'),
  activeCaloriesKcal: integer('active_calories_kcal'),
  strainScore: real('strain_score'),
  setsCompleted: integer('sets_completed'),
  totalVolumeKg: real('total_volume_kg'),
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"duration":"minutes","rpe":"scale_1_10","distance":"meters","hr":"bpm","energy":"kcal"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 11b. Goal Progress History & Activity/Match Links ──────────────────────

export const goalProgressEntries = sqliteTable('goal_progress_entries', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  goalId: text('goal_id').notNull().references(() => athleteGoals.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  recordedDate: text('recorded_date').notNull(),
  entryType: text('entry_type').notNull().default('manual'), // manual | telemetry | milestone | status_note
  value: real('value'),
  unit: text('unit'),
  progressPercent: real('progress_percent'),
  dataSourceLabel: text('data_source_label'),
  note: text('note'),
  dedupeKey: text('dedupe_key'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"metric_unit":"domain_specific"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const goalActivityLinks = sqliteTable('goal_activity_links', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  goalId: text('goal_id').notNull().references(() => athleteGoals.id, { onDelete: 'cascade' }),
  sessionId: text('session_id').notNull().references(() => activitySessions.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  linkRole: text('link_role').notNull().default('manual'), // manual | auto_category
  contributionNote: text('contribution_note'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"link":"session_goal"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const goalMatchLinks = sqliteTable('goal_match_links', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  goalId: text('goal_id').notNull().references(() => athleteGoals.id, { onDelete: 'cascade' }),
  matchId: text('match_id').notNull().references(() => matches.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  linkRole: text('link_role').notNull().default('manual'), // manual | auto_category
  contributionNote: text('contribution_note'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"link":"match_goal"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 8. Sleep ────────────────────────────────────────────────────────────────

export const sleepRecords = sqliteTable('sleep_records', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  durationHours: real('duration_hours').notNull(),
  quality: integer('quality'), // 1-5
  bedtime: text('bedtime'),
  wakeTime: text('wake_time'),
  deepSleepMinutes: integer('deep_sleep_minutes'),
  remSleepMinutes: integer('rem_sleep_minutes'),
  lightSleepMinutes: integer('light_sleep_minutes'),
  sleepEfficiencyPct: real('sleep_efficiency_pct'),
  sleepScore: real('sleep_score'),
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"duration":"hours","quality":"scale_1_5","stages":"minutes"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 9. Recovery ─────────────────────────────────────────────────────────────

export const recoveryRecords = sqliteTable('recovery_records', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  energy: integer('energy'), // 1-10
  fatigue: integer('fatigue'), // 1-10
  soreness: integer('soreness'), // 1-10
  stress: integer('stress'), // 1-10
  restingHrBpm: integer('resting_hr_bpm'),
  hrvMs: real('hrv_ms'),
  readinessScore: real('readiness_score'),
  spo2Pct: real('spo2_pct'),
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"ratings":"scale_1_10","recovery_score":"percent_0_100","hrv":"ms","hr":"bpm"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 10. Nutrition ───────────────────────────────────────────────────────────

export const nutritionRecords = sqliteTable('nutrition_records', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  mealType: text('meal_type'), // daily_total, breakfast, lunch, dinner, snack, pre_match, post_match
  calories: integer('calories'),
  proteinG: real('protein_g'),
  carbohydratesG: real('carbohydrates_g'),
  fatG: real('fat_g'),
  fiberG: real('fiber_g'),
  waterMl: integer('water_ml'),
  notes: text('notes'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"calories":"kcal","macros":"g","water":"ml"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 12. Insights ────────────────────────────────────────────────────────────

export const insights = sqliteTable('insights', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  category: text('category').notNull(), // batting, bowling, training, recovery, sleep, general
  title: text('title').notNull(),
  explanation: text('explanation'),
  confidence: text('confidence').notNull(), // high, moderate, low, insufficient
  evidence: text('evidence').notNull(), // JSON string
  status: text('status').default('active'), // active, dismissed, archived
  dedupeKey: text('dedupe_key'),
  matchId: text('match_id').references(() => matches.id, { onDelete: 'set null' }),
  goalId: text('goal_id').references(() => athleteGoals.id, { onDelete: 'set null' }),
  sessionId: text('session_id').references(() => activitySessions.id, { onDelete: 'set null' }),
  source: text('source').$type<DataSource>().notNull().default('system'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"confidence_score":"percent_0_100"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 13. Recommendations ─────────────────────────────────────────────────────

export const recommendations = sqliteTable('recommendations', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  matchId: text('match_id').references(() => matches.id, { onDelete: 'set null' }),
  sessionId: text('session_id').references(() => activitySessions.id, { onDelete: 'set null' }),
  insightId: text('insight_id').references(() => insights.id, { onDelete: 'set null' }),
  goalId: text('goal_id').references(() => athleteGoals.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  recommendationType: text('recommendation_type').$type<RecommendationType>().notNull().default('immediate'), // immediate, daily, weekly
  category: text('category').notNull().default('performance'),
  topicKey: text('topic_key'),
  headline: text('headline').notNull(),
  observation: text('observation').notNull().default(''),
  summary: text('summary').notNull(), // Reasoning
  evidencePoints: text('evidence_points').notNull().default('[]'), // JSON array
  actionText: text('action_text').notNull(),
  monitorMetric: text('monitor_metric'),
  confidence: text('confidence'),
  confidenceScore: real('confidence_score'),
  modelUsed: text('model_used'),
  feedbackStatus: text('feedback_status').$type<RecommendationStatus>().notNull().default('new'), // new, accepted, dismissed, in_progress, completed
  userFeedbackNote: text('user_feedback_note'),
  feedbackUpdatedAt: text('feedback_updated_at'),
  statusHistoryJson: text('status_history_json').notNull().default('[]'),
  outcomeNote: text('outcome_note'),
  dedupeKey: text('dedupe_key'),
  source: text('source').$type<DataSource>().notNull().default('groq'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"confidence_score":"percent_0_100"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 14. Conversation History ────────────────────────────────────────────────

export const conversationSessions = sqliteTable('conversation_sessions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  matchId: text('match_id').references(() => matches.id, { onDelete: 'set null' }),
  goalId: text('goal_id').references(() => athleteGoals.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  title: text('title'),
  contextSnapshot: text('context_snapshot'), // JSON snapshot of validated context
  modelUsed: text('model_used'),
  source: text('source').$type<DataSource>().notNull().default('system'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"tokens":"count"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const conversationMessages = sqliteTable('conversation_messages', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  sessionId: text('session_id').notNull().references(() => conversationSessions.id, { onDelete: 'cascade' }),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  matchId: text('match_id').references(() => matches.id, { onDelete: 'set null' }),
  insightId: text('insight_id').references(() => insights.id, { onDelete: 'set null' }),
  recommendationId: text('recommendation_id').references(() => recommendations.id, { onDelete: 'set null' }),
  date: text('date').notNull(),
  role: text('role').notNull(), // system, user, assistant
  content: text('content').notNull(),
  sequenceNumber: integer('sequence_number').notNull().default(1),
  evidenceJson: text('evidence_json'),
  modelUsed: text('model_used'),
  source: text('source').$type<DataSource>().notNull().default('manual'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"tokens":"count"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── Supporting Analytics & Integration Tables ───────────────────────────────

export const baselines = sqliteTable('baselines', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date'),
  metric: text('metric').notNull(),
  window: text('window').notNull(), // 7d, 14d, 28d, all
  mean: real('mean'),
  median: real('median'),
  stdDev: real('std_dev'),
  p25: real('p25'),
  p75: real('p75'),
  ewma: real('ewma'),
  sampleCount: integer('sample_count').notNull(),
  source: text('source').$type<DataSource>().notNull().default('system'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"stat":"metric_specific"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  computedAt: text('computed_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const integrationConnections = sqliteTable('integration_connections', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  date: text('date').notNull(),
  provider: text('provider').$type<IntegrationProvider>().notNull(),
  externalAthleteId: text('external_athlete_id'),
  connectionStatus: text('connection_status').notNull().default('disconnected'), // disconnected, connected, paused, error
  scopes: text('scopes'),
  syncCursor: text('sync_cursor'),
  lastSyncedAt: text('last_synced_at'),
  source: text('source').$type<DataSource>().notNull().default('system'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  measurementUnits: text('measurement_units').notNull().default('{"sync":"iso_timestamp"}'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  externalId: text('external_id'),
  sourceSyncedAt: text('source_synced_at'),
  sourceMetadata: text('source_metadata'),
  recordedAt: text('recorded_at').default(sql`(datetime('now'))`),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── Intelligence Triggers, Schedules & Persistent Job History ───────────────

export const intelligenceSchedules = sqliteTable('intelligence_schedules', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  triggerType: text('trigger_type').notNull(), // DAILY, WEEKLY
  cronExpression: text('cron_expression').notNull(),
  enabled: integer('enabled').notNull().default(1),
  lastRunAt: text('last_run_at'),
  lastRunPeriodKey: text('last_run_period_key'),
  nextDueAt: text('next_due_at').notNull(),
  lastJobId: text('last_job_id'),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  recordStatus: text('record_status').$type<RecordStatus>().notNull().default('active'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const intelligenceJobs = sqliteTable('intelligence_jobs', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  athleteId: text('athlete_id').notNull().references(() => athletes.id),
  dataClass: text('data_class').$type<DataClass>().notNull().default('UNKNOWN'),
  triggerType: text('trigger_type').notNull(), // EVENT, DAILY, WEEKLY
  eventName: text('event_name'),
  targetDomain: text('target_domain').notNull(), // cricket, athletic, recovery, nutrition, daily_summary, weekly_summary
  targetEntityId: text('target_entity_id'),
  periodKey: text('period_key').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  status: text('status').notNull().default('pending'), // pending, running, completed, failed, skipped
  attemptCount: integer('attempt_count').notNull().default(0),
  maxAttempts: integer('max_attempts').notNull().default(3),
  nextRetryAt: text('next_retry_at'),
  errorMessage: text('error_message'),
  payloadJson: text('payload_json'),
  resultSummaryJson: text('result_summary_json'),
  insightId: text('insight_id').references(() => insights.id, { onDelete: 'set null' }),
  recommendationId: text('recommendation_id').references(() => recommendations.id, { onDelete: 'set null' }),
  scheduledFor: text('scheduled_for').notNull(),
  startedAt: text('started_at'),
  completedAt: text('completed_at'),
  durationMs: integer('duration_ms'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

// ─── 16. Authentication & Session Lifecycle (Priority 3) ─────────────────────

export const users = sqliteTable('users', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  email: text('email').notNull().unique(),
  name: text('name').notNull(),
  passwordHash: text('password_hash').notNull(),
  athleteId: text('athlete_id').notNull(),
  role: text('role').notNull().default('athlete'),
  recordStatus: text('record_status').notNull().default('active'), // active | disabled
  lastLoginAt: text('last_login_at'),
  passwordUpdatedAt: text('password_updated_at').notNull(),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  updatedAt: text('updated_at').default(sql`(datetime('now'))`),
});

export const userSessions = sqliteTable('user_sessions', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: text('expires_at').notNull(),
  revokedAt: text('revoked_at'),
  userAgent: text('user_agent'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
  lastSeenAt: text('last_seen_at'),
});

export const passwordResetTokens = sqliteTable('password_reset_tokens', {
  id: text('id').primaryKey().$defaultFn(() => crypto.randomUUID()),
  userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: text('expires_at').notNull(),
  usedAt: text('used_at'),
  createdAt: text('created_at').default(sql`(datetime('now'))`),
});

// ─── Type Exports ────────────────────────────────────────────────────────────

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type UserSession = typeof userSessions.$inferSelect;
export type NewUserSession = typeof userSessions.$inferInsert;
export type PasswordResetToken = typeof passwordResetTokens.$inferSelect;
export type NewPasswordResetToken = typeof passwordResetTokens.$inferInsert;

export type Athlete = typeof athletes.$inferSelect;
export type NewAthlete = typeof athletes.$inferInsert;
export type Match = typeof matches.$inferSelect;
export type NewMatch = typeof matches.$inferInsert;
export type BattingPerformance = typeof battingPerformances.$inferSelect;
export type NewBattingPerformance = typeof battingPerformances.$inferInsert;
export type BowlingPerformance = typeof bowlingPerformances.$inferSelect;
export type NewBowlingPerformance = typeof bowlingPerformances.$inferInsert;
export type FieldingPerformance = typeof fieldingPerformances.$inferSelect;
export type NewFieldingPerformance = typeof fieldingPerformances.$inferInsert;
export type ActivitySession = typeof activitySessions.$inferSelect;
export type NewActivitySession = typeof activitySessions.$inferInsert;
export type CricketSkillTraining = typeof cricketSkillTraining.$inferSelect;
export type NewCricketSkillTraining = typeof cricketSkillTraining.$inferInsert;
export type PhysicalTraining = typeof physicalTraining.$inferSelect;
export type NewPhysicalTraining = typeof physicalTraining.$inferInsert;
export type SleepRecord = typeof sleepRecords.$inferSelect;
export type NewSleepRecord = typeof sleepRecords.$inferInsert;
export type RecoveryRecord = typeof recoveryRecords.$inferSelect;
export type NewRecoveryRecord = typeof recoveryRecords.$inferInsert;
export type NutritionRecord = typeof nutritionRecords.$inferSelect;
export type NewNutritionRecord = typeof nutritionRecords.$inferInsert;
export type AthleteGoal = typeof athleteGoals.$inferSelect;
export type NewAthleteGoal = typeof athleteGoals.$inferInsert;
export type GoalProgressEntry = typeof goalProgressEntries.$inferSelect;
export type NewGoalProgressEntry = typeof goalProgressEntries.$inferInsert;
export type GoalActivityLink = typeof goalActivityLinks.$inferSelect;
export type NewGoalActivityLink = typeof goalActivityLinks.$inferInsert;
export type GoalMatchLink = typeof goalMatchLinks.$inferSelect;
export type NewGoalMatchLink = typeof goalMatchLinks.$inferInsert;
export type Insight = typeof insights.$inferSelect;
export type NewInsight = typeof insights.$inferInsert;
export type Recommendation = typeof recommendations.$inferSelect;
export type NewRecommendation = typeof recommendations.$inferInsert;
export type ConversationSession = typeof conversationSessions.$inferSelect;
export type NewConversationSession = typeof conversationSessions.$inferInsert;
export type ConversationMessage = typeof conversationMessages.$inferSelect;
export type NewConversationMessage = typeof conversationMessages.$inferInsert;
export type Baseline = typeof baselines.$inferSelect;
export type NewBaseline = typeof baselines.$inferInsert;
export type IntegrationConnection = typeof integrationConnections.$inferSelect;
export type NewIntegrationConnection = typeof integrationConnections.$inferInsert;
export type IntelligenceSchedule = typeof intelligenceSchedules.$inferSelect;
export type NewIntelligenceSchedule = typeof intelligenceSchedules.$inferInsert;
export type IntelligenceJob = typeof intelligenceJobs.$inferSelect;
export type NewIntelligenceJob = typeof intelligenceJobs.$inferInsert;
