import type Database from 'better-sqlite3';

const TABLES_WITH_UNIFIED_METADATA = [
  { table: 'athletes', defaultUnits: '{"height":"cm","weight":"kg"}', defaultSource: 'manual' },
  { table: 'matches', defaultUnits: '{"overs":"overs_base6","ratings":"scale_1_10"}', defaultSource: 'manual' },
  { table: 'batting_performances', defaultUnits: '{"runs":"count","balls":"count","strike_rate":"runs_per_100_balls"}', defaultSource: 'manual' },
  { table: 'bowling_performances', defaultUnits: '{"overs":"overs_base6","runs_conceded":"runs","economy":"runs_per_over"}', defaultSource: 'manual' },
  { table: 'fielding_performances', defaultUnits: '{"events":"count"}', defaultSource: 'manual' },
  { table: 'activity_sessions', defaultUnits: '{"duration":"minutes","rpe":"scale_1_10","load":"rpe_x_minutes"}', defaultSource: 'manual' },
  { table: 'cricket_skill_training', defaultUnits: '{"duration":"minutes","rpe":"scale_1_10","balls":"count","overs":"overs_base6"}', defaultSource: 'manual' },
  { table: 'physical_training', defaultUnits: '{"duration":"minutes","rpe":"scale_1_10","distance":"meters","hr":"bpm","energy":"kcal"}', defaultSource: 'manual' },
  { table: 'sleep_records', defaultUnits: '{"duration":"hours","quality":"scale_1_5","stages":"minutes"}', defaultSource: 'manual' },
  { table: 'recovery_records', defaultUnits: '{"ratings":"scale_1_10","recovery_score":"percent_0_100","hrv":"ms","hr":"bpm"}', defaultSource: 'manual' },
  { table: 'nutrition_records', defaultUnits: '{"calories":"kcal","macros":"g","water":"ml"}', defaultSource: 'manual' },
  { table: 'athlete_goals', defaultUnits: '{"metric_unit":"domain_specific"}', defaultSource: 'manual' },
  { table: 'goal_progress_entries', defaultUnits: '{"metric_unit":"domain_specific"}', defaultSource: 'manual' },
  { table: 'goal_activity_links', defaultUnits: '{"link":"session_goal"}', defaultSource: 'manual' },
  { table: 'goal_match_links', defaultUnits: '{"link":"match_goal"}', defaultSource: 'manual' },
  { table: 'insights', defaultUnits: '{"confidence_score":"percent_0_100"}', defaultSource: 'system' },
  { table: 'recommendations', defaultUnits: '{"confidence_score":"percent_0_100"}', defaultSource: 'groq' },
  { table: 'conversation_sessions', defaultUnits: '{"tokens":"count"}', defaultSource: 'system' },
  { table: 'conversation_messages', defaultUnits: '{"tokens":"count"}', defaultSource: 'manual' },
  { table: 'baselines', defaultUnits: '{"stat":"metric_specific"}', defaultSource: 'system' },
  { table: 'integration_connections', defaultUnits: '{"sync":"iso_timestamp"}', defaultSource: 'system' },
] as const;

const DEDUP_EXTERNAL_TABLES = [
  'matches',
  'batting_performances',
  'bowling_performances',
  'fielding_performances',
  'activity_sessions',
  'cricket_skill_training',
  'physical_training',
  'sleep_records',
  'recovery_records',
  'nutrition_records',
] as const;

function hasColumn(sqlite: Database.Database, table: string, column: string): boolean {
  const cols = sqlite.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[];
  return cols.some(c => c.name === column);
}

/**
 * Single canonical SQLite schema initialization and non-destructive additive migration helper.
 * Preserves all existing tables and rows; adds unified metadata columns, domain tables,
 * foreign-key relationships, and integration deduplication indexes.
 */
export function initializeDatabase(sqlite: Database.Database): void {
  sqlite.exec(`
    -- 1. Athlete Profile
    CREATE TABLE IF NOT EXISTS athletes (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT NOT NULL,
      date_of_birth TEXT,
      country TEXT,
      city TEXT,
      primary_sport TEXT DEFAULT 'Cricket',
      playing_role TEXT,
      batting_style TEXT,
      bowling_style TEXT,
      preferred_batting_position TEXT,
      primary_formats_json TEXT DEFAULT '[]',
      height_cm REAL,
      weight_kg REAL,
      experience_level TEXT,
      team_or_academy TEXT,
      years_experience REAL,
      training_environment TEXT,
      development_priorities_json TEXT DEFAULT '[]',
      primary_goal_title TEXT,
      primary_goal_target_date TEXT,
      primary_goal_summary TEXT,
      cricket_sessions_per_week INTEGER,
      physical_sessions_per_week INTEGER,
      avg_sleep_hours REAL,
      preferred_training_days_json TEXT DEFAULT '[]',
      training_availability TEXT,
      training_limitation_note TEXT,
      onboarding_status TEXT NOT NULL DEFAULT 'not_started',
      onboarding_step INTEGER NOT NULL DEFAULT 1,
      onboarding_completed_at TEXT,
      guidance_dismissed INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"height":"cm","weight":"kg"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 2. Cricket Matches
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      start_time TEXT,
      opponent TEXT,
      format TEXT NOT NULL,
      venue TEXT,
      match_type TEXT,
      result TEXT,
      notes TEXT,
      energy_rating INTEGER,
      fatigue_rating INTEGER,
      confidence_rating INTEGER,
      match_intensity INTEGER,
      own_team_name TEXT,
      ball_type TEXT,
      custom_ball_type TEXT,
      pitch_type TEXT,
      match_overs INTEGER,
      match_environment TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"overs":"overs_base6","ratings":"scale_1_10"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 3. Batting Performance
    CREATE TABLE IF NOT EXISTS batting_performances (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT,
      runs INTEGER NOT NULL DEFAULT 0,
      balls INTEGER NOT NULL DEFAULT 0,
      fours INTEGER DEFAULT 0,
      sixes INTEGER DEFAULT 0,
      batting_position INTEGER,
      dismissal TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"runs":"count","balls":"count","strike_rate":"runs_per_100_balls"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 4. Bowling Performance
    CREATE TABLE IF NOT EXISTS bowling_performances (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT,
      overs REAL NOT NULL DEFAULT 0,
      runs_conceded INTEGER NOT NULL DEFAULT 0,
      wickets INTEGER DEFAULT 0,
      maidens INTEGER DEFAULT 0,
      wides INTEGER DEFAULT 0,
      no_balls INTEGER DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"overs":"overs_base6","runs_conceded":"runs","economy":"runs_per_over"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 5. Fielding Performance
    CREATE TABLE IF NOT EXISTS fielding_performances (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL UNIQUE REFERENCES matches(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT,
      catches INTEGER DEFAULT 0,
      run_outs INTEGER DEFAULT 0,
      stumpings INTEGER DEFAULT 0,
      errors INTEGER DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"events":"count"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 11. Athlete Development Goals
    CREATE TABLE IF NOT EXISTS athlete_goals (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      start_date TEXT,
      title TEXT NOT NULL,
      description TEXT,
      domain TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'overall',
      target_metric TEXT,
      unit TEXT,
      baseline_value REAL,
      target_value REAL,
      current_value REAL,
      target_date TEXT,
      goal_status TEXT NOT NULL DEFAULT 'active' CHECK (goal_status IN ('active', 'achieved', 'paused', 'abandoned')),
      progress_status TEXT NOT NULL DEFAULT 'not_started',
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
      improvement_direction TEXT,
      is_numeric INTEGER NOT NULL DEFAULT 1,
      date_range_start TEXT,
      date_range_end TEXT,
      data_source_label TEXT,
      notes TEXT,
      last_progress_at TEXT,
      relevant_metrics_json TEXT NOT NULL DEFAULT '[]',
      achieved_at TEXT,
      achieved_evidence_json TEXT,
      ball_type TEXT,
      pitch_type TEXT,
      match_environment TEXT,
      format TEXT,
      target_overs INTEGER,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"metric_unit":"domain_specific"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 11b. Goal Progress Entries, Activity Links & Match Links
    CREATE TABLE IF NOT EXISTS goal_progress_entries (
      id TEXT PRIMARY KEY,
      goal_id TEXT NOT NULL REFERENCES athlete_goals(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      recorded_date TEXT NOT NULL,
      entry_type TEXT NOT NULL DEFAULT 'manual',
      value REAL,
      unit TEXT,
      progress_percent REAL,
      data_source_label TEXT,
      note TEXT,
      dedupe_key TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"metric_unit":"domain_specific"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS goal_activity_links (
      id TEXT PRIMARY KEY,
      goal_id TEXT NOT NULL REFERENCES athlete_goals(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES activity_sessions(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      link_role TEXT NOT NULL DEFAULT 'manual',
      contribution_note TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"link":"session_goal"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS goal_match_links (
      id TEXT PRIMARY KEY,
      goal_id TEXT NOT NULL REFERENCES athlete_goals(id) ON DELETE CASCADE,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      link_role TEXT NOT NULL DEFAULT 'manual',
      contribution_note TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"link":"match_goal"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Unified Activity Sessions (Parent for Domains 6 & 7)
    CREATE TABLE IF NOT EXISTS activity_sessions (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      start_time TEXT,
      duration_minutes INTEGER NOT NULL,
      activity_type TEXT NOT NULL,
      training_domain TEXT NOT NULL DEFAULT 'PHYSICAL' CHECK (training_domain IN ('CRICKET_SKILL', 'PHYSICAL', 'RECOVERY')),
      intensity TEXT,
      rpe INTEGER,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"duration":"minutes","rpe":"scale_1_10","load":"rpe_x_minutes"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 6. Cricket Skill Training
    CREATE TABLE IF NOT EXISTS cricket_skill_training (
      id TEXT PRIMARY KEY,
      session_id TEXT UNIQUE REFERENCES activity_sessions(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      skill_type TEXT NOT NULL,
      drill_focus TEXT,
      duration_minutes INTEGER NOT NULL,
      rpe INTEGER,
      balls_faced INTEGER,
      overs_bowled REAL,
      catches_taken INTEGER,
      quality_rating INTEGER,
      ball_type TEXT,
      custom_ball_type TEXT,
      pitch_type TEXT,
      match_environment TEXT,
      format TEXT,
      target_overs INTEGER,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"duration":"minutes","rpe":"scale_1_10","balls":"count","overs":"overs_base6"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 7. Physical Training
    CREATE TABLE IF NOT EXISTS physical_training (
      id TEXT PRIMARY KEY,
      session_id TEXT UNIQUE REFERENCES activity_sessions(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      modality TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      intensity TEXT,
      rpe INTEGER,
      distance_meters REAL,
      elevation_gain_meters REAL,
      avg_heart_rate_bpm INTEGER,
      max_heart_rate_bpm INTEGER,
      active_calories_kcal INTEGER,
      strain_score REAL,
      sets_completed INTEGER,
      total_volume_kg REAL,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"duration":"minutes","rpe":"scale_1_10","distance":"meters","hr":"bpm","energy":"kcal"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 8. Sleep
    CREATE TABLE IF NOT EXISTS sleep_records (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      duration_hours REAL NOT NULL,
      quality INTEGER,
      bedtime TEXT,
      wake_time TEXT,
      deep_sleep_minutes INTEGER,
      rem_sleep_minutes INTEGER,
      light_sleep_minutes INTEGER,
      sleep_efficiency_pct REAL,
      sleep_score REAL,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"duration":"hours","quality":"scale_1_5","stages":"minutes"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 9. Recovery
    CREATE TABLE IF NOT EXISTS recovery_records (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      energy INTEGER,
      fatigue INTEGER,
      soreness INTEGER,
      stress INTEGER,
      resting_hr_bpm INTEGER,
      hrv_ms REAL,
      readiness_score REAL,
      spo2_pct REAL,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"ratings":"scale_1_10","recovery_score":"percent_0_100","hrv":"ms","hr":"bpm"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 10. Nutrition
    CREATE TABLE IF NOT EXISTS nutrition_records (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      meal_type TEXT,
      calories INTEGER,
      protein_g REAL,
      carbohydrates_g REAL,
      fat_g REAL,
      fiber_g REAL,
      water_ml INTEGER,
      notes TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"calories":"kcal","macros":"g","water":"ml"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 12. Insights
    CREATE TABLE IF NOT EXISTS insights (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      explanation TEXT,
      confidence TEXT NOT NULL,
      evidence TEXT NOT NULL,
      status TEXT DEFAULT 'active',
      match_id TEXT REFERENCES matches(id) ON DELETE SET NULL,
      goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES activity_sessions(id) ON DELETE SET NULL,
      source TEXT NOT NULL DEFAULT 'system',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"confidence_score":"percent_0_100"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 13. Recommendations
    CREATE TABLE IF NOT EXISTS recommendations (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      match_id TEXT REFERENCES matches(id) ON DELETE SET NULL,
      session_id TEXT REFERENCES activity_sessions(id) ON DELETE SET NULL,
      insight_id TEXT REFERENCES insights(id) ON DELETE SET NULL,
      goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      recommendation_type TEXT NOT NULL DEFAULT 'immediate' CHECK (recommendation_type IN ('immediate', 'daily', 'weekly')),
      category TEXT NOT NULL DEFAULT 'performance',
      topic_key TEXT,
      headline TEXT NOT NULL,
      observation TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL,
      evidence_points TEXT NOT NULL DEFAULT '[]',
      action_text TEXT NOT NULL,
      monitor_metric TEXT,
      confidence TEXT,
      confidence_score REAL,
      model_used TEXT,
      feedback_status TEXT NOT NULL DEFAULT 'new' CHECK (feedback_status IN ('new', 'accepted', 'dismissed', 'in_progress', 'completed')),
      user_feedback_note TEXT,
      feedback_updated_at TEXT,
      status_history_json TEXT NOT NULL DEFAULT '[]',
      outcome_note TEXT,
      dedupe_key TEXT,
      source TEXT NOT NULL DEFAULT 'groq',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"confidence_score":"percent_0_100"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- 14. Conversation History
    CREATE TABLE IF NOT EXISTS conversation_sessions (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      match_id TEXT REFERENCES matches(id) ON DELETE SET NULL,
      goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      title TEXT,
      context_snapshot TEXT,
      model_used TEXT,
      source TEXT NOT NULL DEFAULT 'system',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"tokens":"count"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS conversation_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES conversation_sessions(id) ON DELETE CASCADE,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      match_id TEXT REFERENCES matches(id) ON DELETE SET NULL,
      insight_id TEXT REFERENCES insights(id) ON DELETE SET NULL,
      recommendation_id TEXT REFERENCES recommendations(id) ON DELETE SET NULL,
      date TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant')),
      content TEXT NOT NULL,
      sequence_number INTEGER NOT NULL DEFAULT 1,
      model_used TEXT,
      source TEXT NOT NULL DEFAULT 'manual',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"tokens":"count"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Supporting Baselines & External Integration Connections
    CREATE TABLE IF NOT EXISTS baselines (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT,
      metric TEXT NOT NULL,
      window TEXT NOT NULL,
      mean REAL,
      median REAL,
      std_dev REAL,
      p25 REAL,
      p75 REAL,
      ewma REAL,
      sample_count INTEGER NOT NULL,
      source TEXT NOT NULL DEFAULT 'system',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"stat":"metric_specific"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      recorded_at TEXT DEFAULT (datetime('now')),
      computed_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS integration_connections (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      date TEXT NOT NULL,
      provider TEXT NOT NULL CHECK (provider IN ('cricheroes', 'strava', 'apple_health', 'health_connect', 'garmin', 'whoop')),
      external_athlete_id TEXT,
      connection_status TEXT NOT NULL DEFAULT 'disconnected' CHECK (connection_status IN ('disconnected', 'connected', 'paused', 'error')),
      scopes TEXT,
      sync_cursor TEXT,
      last_synced_at TEXT,
      source TEXT NOT NULL DEFAULT 'system',
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      measurement_units TEXT NOT NULL DEFAULT '{"sync":"iso_timestamp"}',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      external_id TEXT,
      source_synced_at TEXT,
      source_metadata TEXT,
      recorded_at TEXT DEFAULT (datetime('now')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Persistent Intelligence Schedules & Trigger Jobs
    CREATE TABLE IF NOT EXISTS intelligence_schedules (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('DAILY', 'WEEKLY')),
      cron_expression TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT,
      last_run_period_key TEXT,
      next_due_at TEXT NOT NULL,
      last_job_id TEXT,
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS intelligence_jobs (
      id TEXT PRIMARY KEY,
      athlete_id TEXT NOT NULL REFERENCES athletes(id),
      data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
      trigger_type TEXT NOT NULL CHECK (trigger_type IN ('EVENT', 'DAILY', 'WEEKLY')),
      event_name TEXT,
      target_domain TEXT NOT NULL,
      target_entity_id TEXT,
      period_key TEXT NOT NULL,
      dedupe_key TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped')),
      attempt_count INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      next_retry_at TEXT,
      error_message TEXT,
      payload_json TEXT,
      result_summary_json TEXT,
      insight_id TEXT REFERENCES insights(id) ON DELETE SET NULL,
      recommendation_id TEXT REFERENCES recommendations(id) ON DELETE SET NULL,
      scheduled_for TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      duration_ms INTEGER,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Safe additive column migrations for existing tables (preserves all rows & FKs)
  const matchAlterations: [string, string][] = [
    ['own_team_name', 'ALTER TABLE matches ADD COLUMN own_team_name TEXT'],
    ['ball_type', 'ALTER TABLE matches ADD COLUMN ball_type TEXT'],
    ['custom_ball_type', 'ALTER TABLE matches ADD COLUMN custom_ball_type TEXT'],
    ['pitch_type', 'ALTER TABLE matches ADD COLUMN pitch_type TEXT'],
    ['match_overs', 'ALTER TABLE matches ADD COLUMN match_overs INTEGER'],
    ['match_environment', 'ALTER TABLE matches ADD COLUMN match_environment TEXT'],
    ['start_time', 'ALTER TABLE matches ADD COLUMN start_time TEXT'],
  ];
  for (const [col, stmt] of matchAlterations) {
    if (!hasColumn(sqlite, 'matches', col)) sqlite.exec(stmt);
  }

  // Domain-specific safe additive columns
  if (!hasColumn(sqlite, 'athletes', 'source')) {
    sqlite.exec(`ALTER TABLE athletes ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'`);
  }
  if (!hasColumn(sqlite, 'activity_sessions', 'training_domain')) {
    sqlite.exec(`ALTER TABLE activity_sessions ADD COLUMN training_domain TEXT NOT NULL DEFAULT 'PHYSICAL'`);
    sqlite.exec(`
      UPDATE activity_sessions
      SET training_domain = CASE
        WHEN activity_type IN ('batting', 'bowling', 'fielding') THEN 'CRICKET_SKILL'
        WHEN activity_type IN ('mobility', 'recovery') THEN 'RECOVERY'
        ELSE 'PHYSICAL'
      END
    `);
  }
  for (const perfTable of ['batting_performances', 'bowling_performances', 'fielding_performances'] as const) {
    if (!hasColumn(sqlite, perfTable, 'date')) {
      sqlite.exec(`ALTER TABLE "${perfTable}" ADD COLUMN date TEXT`);
      sqlite.exec(`
        UPDATE "${perfTable}"
        SET date = (SELECT m.date FROM matches m WHERE m.id = "${perfTable}".match_id)
        WHERE date IS NULL
      `);
    }
  }
  for (const [col, sqlStmt] of [
    ['deep_sleep_minutes', 'ALTER TABLE sleep_records ADD COLUMN deep_sleep_minutes INTEGER'],
    ['rem_sleep_minutes', 'ALTER TABLE sleep_records ADD COLUMN rem_sleep_minutes INTEGER'],
    ['light_sleep_minutes', 'ALTER TABLE sleep_records ADD COLUMN light_sleep_minutes INTEGER'],
    ['sleep_efficiency_pct', 'ALTER TABLE sleep_records ADD COLUMN sleep_efficiency_pct REAL'],
    ['sleep_score', 'ALTER TABLE sleep_records ADD COLUMN sleep_score REAL'],
  ] as const) {
    if (!hasColumn(sqlite, 'sleep_records', col)) sqlite.exec(sqlStmt);
  }
  for (const [col, sqlStmt] of [
    ['resting_hr_bpm', 'ALTER TABLE recovery_records ADD COLUMN resting_hr_bpm INTEGER'],
    ['hrv_ms', 'ALTER TABLE recovery_records ADD COLUMN hrv_ms REAL'],
    ['readiness_score', 'ALTER TABLE recovery_records ADD COLUMN readiness_score REAL'],
    ['spo2_pct', 'ALTER TABLE recovery_records ADD COLUMN spo2_pct REAL'],
  ] as const) {
    if (!hasColumn(sqlite, 'recovery_records', col)) sqlite.exec(sqlStmt);
  }
  for (const [col, sqlStmt] of [
    ['meal_type', 'ALTER TABLE nutrition_records ADD COLUMN meal_type TEXT'],
    ['fiber_g', 'ALTER TABLE nutrition_records ADD COLUMN fiber_g REAL'],
  ] as const) {
    if (!hasColumn(sqlite, 'nutrition_records', col)) sqlite.exec(sqlStmt);
  }
  if (!hasColumn(sqlite, 'insights', 'goal_id')) {
    sqlite.exec(`ALTER TABLE insights ADD COLUMN goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL`);
  }
  if (!hasColumn(sqlite, 'insights', 'session_id')) {
    sqlite.exec(`ALTER TABLE insights ADD COLUMN session_id TEXT REFERENCES activity_sessions(id) ON DELETE SET NULL`);
  }
  if (!hasColumn(sqlite, 'insights', 'dedupe_key')) {
    sqlite.exec(`ALTER TABLE insights ADD COLUMN dedupe_key TEXT`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'dedupe_key')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN dedupe_key TEXT`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'recommendation_type')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN recommendation_type TEXT NOT NULL DEFAULT 'immediate'`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'session_id')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN session_id TEXT REFERENCES activity_sessions(id) ON DELETE SET NULL`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'topic_key')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN topic_key TEXT`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'observation')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN observation TEXT NOT NULL DEFAULT ''`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'confidence_score')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN confidence_score REAL`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'user_feedback_note')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN user_feedback_note TEXT`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'feedback_updated_at')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN feedback_updated_at TEXT`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'status_history_json')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN status_history_json TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!hasColumn(sqlite, 'recommendations', 'outcome_note')) {
    sqlite.exec(`ALTER TABLE recommendations ADD COLUMN outcome_note TEXT`);
  }

  // Safely upgrade legacy recommendations CHECK constraint ('pending' -> 'new', add 'in_progress') while preserving FKs
  const recMeta = sqlite
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'recommendations'`)
    .get() as { sql?: string } | undefined;
  if (recMeta?.sql && !recMeta.sql.includes('in_progress')) {
    sqlite.pragma('foreign_keys = OFF');
    try {
      sqlite.transaction(() => {
        sqlite.exec(`
          CREATE TABLE recommendations_v2 (
            id TEXT PRIMARY KEY,
            athlete_id TEXT NOT NULL REFERENCES athletes(id),
            match_id TEXT REFERENCES matches(id) ON DELETE SET NULL,
            session_id TEXT REFERENCES activity_sessions(id) ON DELETE SET NULL,
            insight_id TEXT REFERENCES insights(id) ON DELETE SET NULL,
            goal_id TEXT REFERENCES athlete_goals(id) ON DELETE SET NULL,
            date TEXT NOT NULL,
            recommendation_type TEXT NOT NULL DEFAULT 'immediate' CHECK (recommendation_type IN ('immediate', 'daily', 'weekly')),
            category TEXT NOT NULL DEFAULT 'performance',
            topic_key TEXT,
            headline TEXT NOT NULL,
            observation TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL,
            evidence_points TEXT NOT NULL DEFAULT '[]',
            action_text TEXT NOT NULL,
            monitor_metric TEXT,
            confidence TEXT,
            confidence_score REAL,
            model_used TEXT,
            feedback_status TEXT NOT NULL DEFAULT 'new' CHECK (feedback_status IN ('new', 'accepted', 'dismissed', 'in_progress', 'completed')),
            user_feedback_note TEXT,
            feedback_updated_at TEXT,
            status_history_json TEXT NOT NULL DEFAULT '[]',
            outcome_note TEXT,
            dedupe_key TEXT,
            source TEXT NOT NULL DEFAULT 'groq',
            data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN')),
            measurement_units TEXT NOT NULL DEFAULT '{"confidence_score":"percent_0_100"}',
            record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded')),
            external_id TEXT,
            source_synced_at TEXT,
            source_metadata TEXT,
            recorded_at TEXT DEFAULT (datetime('now')),
            created_at TEXT DEFAULT (datetime('now')),
            updated_at TEXT DEFAULT (datetime('now'))
          );

          INSERT INTO recommendations_v2 (
            id, athlete_id, match_id, session_id, insight_id, goal_id, date,
            recommendation_type, category, topic_key, headline, observation, summary,
            evidence_points, action_text, monitor_metric, confidence, confidence_score,
            model_used, feedback_status, user_feedback_note, feedback_updated_at,
            status_history_json, outcome_note, dedupe_key, source, data_class,
            measurement_units, record_status, external_id, source_synced_at, source_metadata,
            recorded_at, created_at, updated_at
          )
          SELECT
            id, athlete_id, match_id, session_id, insight_id, goal_id, date,
            COALESCE(NULLIF(recommendation_type, ''), 'immediate'),
            category,
            topic_key,
            headline,
            COALESCE(NULLIF(observation, ''), summary),
            summary,
            evidence_points,
            action_text,
            monitor_metric,
            confidence,
            confidence_score,
            model_used,
            CASE WHEN feedback_status = 'pending' THEN 'new' ELSE feedback_status END,
            user_feedback_note,
            feedback_updated_at,
            COALESCE(NULLIF(status_history_json, ''), '[]'),
            outcome_note,
            dedupe_key,
            source,
            data_class,
            measurement_units,
            record_status,
            external_id,
            source_synced_at,
            source_metadata,
            recorded_at,
            created_at,
            updated_at
          FROM recommendations;

          DROP TABLE recommendations;
          ALTER TABLE recommendations_v2 RENAME TO recommendations;
        `);
      })();
    } finally {
      sqlite.pragma('foreign_keys = ON');
    }
  }
  if (!hasColumn(sqlite, 'athletes', 'user_id')) {
    sqlite.exec(`ALTER TABLE athletes ADD COLUMN user_id TEXT`);
  }

  sqlite.exec(`
    -- 16. Authentication Users, Sessions & Recovery Tokens
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      athlete_id TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'athlete',
      record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'disabled')),
      last_login_at TEXT,
      password_updated_at TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      revoked_at TEXT,
      user_agent TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      last_seen_at TEXT
    );

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  if (!hasColumn(sqlite, 'baselines', 'date')) {
    sqlite.exec(`ALTER TABLE baselines ADD COLUMN date TEXT`);
  }
  if (!hasColumn(sqlite, 'conversation_messages', 'evidence_json')) {
    sqlite.exec(`ALTER TABLE conversation_messages ADD COLUMN evidence_json TEXT`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'start_date')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN start_date TEXT`);
    sqlite.exec(`UPDATE athlete_goals SET start_date = date WHERE start_date IS NULL`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'category')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN category TEXT NOT NULL DEFAULT 'overall'`);
    sqlite.exec(`
      UPDATE athlete_goals SET category = CASE
        WHEN domain = 'physical' THEN 'conditioning'
        WHEN domain = 'sleep' THEN 'sleep_consistency'
        WHEN domain = 'recovery' THEN 'recovery_habits'
        WHEN domain = 'nutrition' THEN 'nutrition_targets'
        ELSE domain
      END
      WHERE category IS NULL OR category = 'overall'
    `);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'unit')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN unit TEXT`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'progress_status')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN progress_status TEXT NOT NULL DEFAULT 'not_started'`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'relevant_metrics_json')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN relevant_metrics_json TEXT NOT NULL DEFAULT '[]'`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'achieved_at')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN achieved_at TEXT`);
  }
  if (!hasColumn(sqlite, 'athlete_goals', 'achieved_evidence_json')) {
    sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN achieved_evidence_json TEXT`);
  }

  // Prompt 36 additive Goal Management columns (non-destructive)
  const goalManagementCols: Array<[string, string]> = [
    ['priority', "TEXT NOT NULL DEFAULT 'medium'"],
    ['improvement_direction', 'TEXT'],
    ['is_numeric', 'INTEGER NOT NULL DEFAULT 1'],
    ['date_range_start', 'TEXT'],
    ['date_range_end', 'TEXT'],
    ['data_source_label', 'TEXT'],
    ['notes', 'TEXT'],
    ['last_progress_at', 'TEXT'],
  ];
  for (const [col, def] of goalManagementCols) {
    if (!hasColumn(sqlite, 'athlete_goals', col)) {
      sqlite.exec(`ALTER TABLE athlete_goals ADD COLUMN ${col} ${def}`);
    }
  }

  // Prompt 35 additive onboarding & extended athlete profile columns (non-destructive)
  const needsOnboardingBackfill = !hasColumn(sqlite, 'athletes', 'onboarding_status');
  const athleteOnboardingCols: Array<[string, string]> = [
    ['country', 'TEXT'],
    ['city', 'TEXT'],
    ['primary_sport', "TEXT DEFAULT 'Cricket'"],
    ['preferred_batting_position', 'TEXT'],
    ['primary_formats_json', "TEXT DEFAULT '[]'"],
    ['team_or_academy', 'TEXT'],
    ['years_experience', 'REAL'],
    ['training_environment', 'TEXT'],
    ['development_priorities_json', "TEXT DEFAULT '[]'"],
    ['primary_goal_title', 'TEXT'],
    ['primary_goal_target_date', 'TEXT'],
    ['primary_goal_summary', 'TEXT'],
    ['cricket_sessions_per_week', 'INTEGER'],
    ['physical_sessions_per_week', 'INTEGER'],
    ['avg_sleep_hours', 'REAL'],
    ['preferred_training_days_json', "TEXT DEFAULT '[]'"],
    ['training_availability', 'TEXT'],
    ['training_limitation_note', 'TEXT'],
    ['onboarding_status', "TEXT NOT NULL DEFAULT 'not_started'"],
    ['onboarding_step', 'INTEGER NOT NULL DEFAULT 1'],
    ['onboarding_completed_at', 'TEXT'],
    ['guidance_dismissed', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [col, def] of athleteOnboardingCols) {
    if (!hasColumn(sqlite, 'athletes', col)) {
      sqlite.exec(`ALTER TABLE athletes ADD COLUMN ${col} ${def}`);
    }
  }
  if (needsOnboardingBackfill) {
    // Preserve existing pre-Prompt-35 completed or data-active athletes cleanly so they are never forced back through onboarding
    sqlite.exec(`
      UPDATE athletes
      SET primary_sport = COALESCE(primary_sport, 'Cricket');

      UPDATE athletes
      SET
        onboarding_status = 'completed',
        onboarding_step = 6,
        onboarding_completed_at = COALESCE(onboarding_completed_at, updated_at, datetime('now'))
      WHERE onboarding_status = 'not_started'
        AND (
          (playing_role IS NOT NULL AND experience_level IS NOT NULL)
          OR EXISTS (SELECT 1 FROM matches WHERE matches.athlete_id = athletes.id AND matches.record_status = 'active')
          OR EXISTS (SELECT 1 FROM activity_sessions WHERE activity_sessions.athlete_id = athletes.id AND activity_sessions.record_status = 'active')
        );

      UPDATE athletes
      SET onboarding_status = 'in_progress'
      WHERE onboarding_status = 'not_started'
        AND (date_of_birth IS NOT NULL OR playing_role IS NOT NULL OR batting_style IS NOT NULL OR height_cm IS NOT NULL);
    `);
  }

  // Ensure universal metadata columns on every table
  for (const cfg of TABLES_WITH_UNIFIED_METADATA) {
    if (!hasColumn(sqlite, cfg.table, 'data_class')) {
      sqlite.exec(
        `ALTER TABLE "${cfg.table}" ADD COLUMN data_class TEXT NOT NULL DEFAULT 'UNKNOWN' CHECK (data_class IN ('REAL', 'DEMO', 'TEST', 'UNKNOWN'))`
      );
    }
    if (!hasColumn(sqlite, cfg.table, 'source')) {
      sqlite.exec(
        `ALTER TABLE "${cfg.table}" ADD COLUMN source TEXT NOT NULL DEFAULT '${cfg.defaultSource}'`
      );
    }
    if (!hasColumn(sqlite, cfg.table, 'measurement_units')) {
      sqlite.exec(
        `ALTER TABLE "${cfg.table}" ADD COLUMN measurement_units TEXT NOT NULL DEFAULT '${cfg.defaultUnits}'`
      );
    }
    if (!hasColumn(sqlite, cfg.table, 'record_status')) {
      sqlite.exec(
        `ALTER TABLE "${cfg.table}" ADD COLUMN record_status TEXT NOT NULL DEFAULT 'active' CHECK (record_status IN ('active', 'archived', 'deleted', 'draft', 'superseded'))`
      );
    }
    if (!hasColumn(sqlite, cfg.table, 'external_id')) {
      sqlite.exec(`ALTER TABLE "${cfg.table}" ADD COLUMN external_id TEXT`);
    }
    if (!hasColumn(sqlite, cfg.table, 'source_synced_at')) {
      sqlite.exec(`ALTER TABLE "${cfg.table}" ADD COLUMN source_synced_at TEXT`);
    }
    if (!hasColumn(sqlite, cfg.table, 'source_metadata')) {
      sqlite.exec(`ALTER TABLE "${cfg.table}" ADD COLUMN source_metadata TEXT`);
    }
    if (!hasColumn(sqlite, cfg.table, 'recorded_at')) {
      sqlite.exec(`ALTER TABLE "${cfg.table}" ADD COLUMN recorded_at TEXT`);
      const dateExpr = hasColumn(sqlite, cfg.table, 'date') ? 'date, ' : '';
      sqlite.exec(
        `UPDATE "${cfg.table}" SET recorded_at = COALESCE(created_at, ${dateExpr}datetime('now')) WHERE recorded_at IS NULL`
      );
    }
    if (!hasColumn(sqlite, cfg.table, 'updated_at')) {
      sqlite.exec(`ALTER TABLE "${cfg.table}" ADD COLUMN updated_at TEXT`);
      sqlite.exec(
        `UPDATE "${cfg.table}" SET updated_at = COALESCE(created_at, datetime('now')) WHERE updated_at IS NULL`
      );
    }
  }

  // Backfill cricket_skill_training and physical_training from existing activity_sessions (idempotent)
  sqlite.exec(`
    INSERT OR IGNORE INTO cricket_skill_training (
      id, session_id, athlete_id, date, skill_type, duration_minutes, rpe, notes,
      source, data_class, measurement_units, record_status, external_id, source_synced_at, source_metadata,
      recorded_at, created_at, updated_at
    )
    SELECT
      id, id, athlete_id, date, activity_type, duration_minutes, rpe, notes,
      source, data_class, '{"duration":"minutes","rpe":"scale_1_10","balls":"count","overs":"overs_base6"}',
      record_status, external_id, source_synced_at, source_metadata,
      recorded_at, created_at, updated_at
    FROM activity_sessions
    WHERE training_domain = 'CRICKET_SKILL';

    INSERT OR IGNORE INTO physical_training (
      id, session_id, athlete_id, date, modality, duration_minutes, intensity, rpe, notes,
      source, data_class, measurement_units, record_status, external_id, source_synced_at, source_metadata,
      recorded_at, created_at, updated_at
    )
    SELECT
      id, id, athlete_id, date, activity_type, duration_minutes, intensity, rpe, notes,
      source, data_class, '{"duration":"minutes","rpe":"scale_1_10","distance":"meters","hr":"bpm","energy":"kcal"}',
      record_status, external_id, source_synced_at, source_metadata,
      recorded_at, created_at, updated_at
    FROM activity_sessions
    WHERE training_domain IN ('PHYSICAL', 'RECOVERY');
  `);

  // Create indexes for query performance, classification isolation, and external sync deduplication
  sqlite.exec(`
    CREATE INDEX IF NOT EXISTS idx_athletes_class ON athletes(data_class);
    CREATE INDEX IF NOT EXISTS idx_athletes_user ON athletes(user_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_users_athlete ON users(athlete_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_user_sessions_token ON user_sessions(token_hash);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id, revoked_at, expires_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_reset_tokens_hash ON password_reset_tokens(token_hash);
    CREATE INDEX IF NOT EXISTS idx_reset_tokens_user ON password_reset_tokens(user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_matches_athlete ON matches(athlete_id);
    CREATE INDEX IF NOT EXISTS idx_matches_athlete_date ON matches(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_matches_athlete_class ON matches(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_matches_context ON matches(athlete_id, data_class, ball_type, match_environment, format, pitch_type);
    CREATE INDEX IF NOT EXISTS idx_batting_athlete ON batting_performances(athlete_id);
    CREATE INDEX IF NOT EXISTS idx_batting_athlete_class ON batting_performances(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_bowling_athlete ON bowling_performances(athlete_id);
    CREATE INDEX IF NOT EXISTS idx_bowling_athlete_class ON bowling_performances(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_fielding_athlete ON fielding_performances(athlete_id);
    CREATE INDEX IF NOT EXISTS idx_fielding_athlete_class ON fielding_performances(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_activity_athlete ON activity_sessions(athlete_id);
    CREATE INDEX IF NOT EXISTS idx_activity_athlete_date ON activity_sessions(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_activity_athlete_class ON activity_sessions(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_activity_domain ON activity_sessions(athlete_id, data_class, training_domain);
    CREATE INDEX IF NOT EXISTS idx_cricket_skill_athlete_date ON cricket_skill_training(athlete_id, data_class, date);
    CREATE INDEX IF NOT EXISTS idx_cricket_skill_goal ON cricket_skill_training(goal_id);
    CREATE INDEX IF NOT EXISTS idx_physical_training_athlete_date ON physical_training(athlete_id, data_class, date);
    CREATE INDEX IF NOT EXISTS idx_physical_training_goal ON physical_training(goal_id);
    CREATE INDEX IF NOT EXISTS idx_sleep_athlete_date ON sleep_records(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_sleep_athlete_class ON sleep_records(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_recovery_athlete_date ON recovery_records(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_recovery_athlete_class ON recovery_records(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_nutrition_athlete_date ON nutrition_records(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_nutrition_athlete_class ON nutrition_records(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_goals_athlete_class ON athlete_goals(athlete_id, data_class, goal_status);
    CREATE INDEX IF NOT EXISTS idx_goal_progress_goal ON goal_progress_entries(goal_id, athlete_id, data_class, recorded_date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_goal_progress_dedupe ON goal_progress_entries(goal_id, source, dedupe_key) WHERE dedupe_key IS NOT NULL AND record_status = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_goal_activity_link_unique ON goal_activity_links(goal_id, session_id) WHERE record_status = 'active';
    CREATE INDEX IF NOT EXISTS idx_goal_activity_link_athlete ON goal_activity_links(athlete_id, data_class, goal_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_goal_match_link_unique ON goal_match_links(goal_id, match_id) WHERE record_status = 'active';
    CREATE INDEX IF NOT EXISTS idx_goal_match_link_athlete ON goal_match_links(athlete_id, data_class, goal_id);
    CREATE INDEX IF NOT EXISTS idx_insights_athlete_date ON insights(athlete_id, date);
    CREATE INDEX IF NOT EXISTS idx_insights_athlete_status ON insights(athlete_id, status);
    CREATE INDEX IF NOT EXISTS idx_insights_athlete_class ON insights(athlete_id, data_class);
    CREATE INDEX IF NOT EXISTS idx_recommendations_athlete_class ON recommendations(athlete_id, data_class, date);
    CREATE INDEX IF NOT EXISTS idx_recommendations_status_topic ON recommendations(athlete_id, data_class, feedback_status, topic_key);
    CREATE INDEX IF NOT EXISTS idx_recommendations_match ON recommendations(match_id);
    CREATE INDEX IF NOT EXISTS idx_recommendations_insight ON recommendations(insight_id);
    CREATE INDEX IF NOT EXISTS idx_conv_sessions_athlete_class ON conversation_sessions(athlete_id, data_class, date);
    CREATE INDEX IF NOT EXISTS idx_conv_messages_session ON conversation_messages(session_id, sequence_number);
    CREATE INDEX IF NOT EXISTS idx_conv_messages_athlete_class ON conversation_messages(athlete_id, data_class, date);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_baselines_unique ON baselines(athlete_id, metric, window, data_class);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_integrations_provider ON integration_connections(athlete_id, provider, data_class);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_insights_dedupe ON insights(dedupe_key) WHERE dedupe_key IS NOT NULL AND record_status = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_recommendations_dedupe ON recommendations(dedupe_key) WHERE dedupe_key IS NOT NULL AND record_status = 'active';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_intelligence_jobs_active_dedupe ON intelligence_jobs(dedupe_key) WHERE status IN ('pending', 'running', 'completed');
    CREATE INDEX IF NOT EXISTS idx_intelligence_jobs_lookup ON intelligence_jobs(athlete_id, data_class, trigger_type, status, scheduled_for);
    CREATE INDEX IF NOT EXISTS idx_intelligence_schedules_due ON intelligence_schedules(enabled, next_due_at);
  `);

  for (const t of DEDUP_EXTERNAL_TABLES) {
    sqlite.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_${t}_external_dedup" ON "${t}"(athlete_id, source, external_id) WHERE external_id IS NOT NULL`
    );
  }

  // Promote legacy athlete-primary owner to admin once if no admin exists yet
  sqlite.exec(`
    UPDATE users
    SET role = 'admin'
    WHERE athlete_id = 'athlete-primary'
      AND role = 'athlete'
      AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin');
  `);
}
