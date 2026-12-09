# ELEVN — Database Schema, Persistence & Isolation Reference

> **Engine:** SQLite via `better-sqlite3` (`11.7.0`) + Drizzle ORM (`0.38.0`)  
> **Schema Source:** [src/lib/db/schema.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/lib/db/schema.ts) (`26` tables)  
> **Connection & Initialization:** [src/lib/db/index.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/lib/db/index.ts) & [src/lib/db/init.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/lib/db/init.ts)

---

## 1. SQLite Runtime Configuration & Transactions

On first database access in Node (`getDb()`), ELEVN opens the path resolved from `ELEVN_DB_PATH` (defaulting to `./elevn.db`, always enforced outside `src/`, `public/`, `.next/`, and `node_modules/`), and executes:

```sql
PRAGMA busy_timeout = 5000;
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -16000;
```

- **Write Serialization:** Multi-table writes execute synchronously inside `runWriteTransaction(...)` using `better-sqlite3` `db.transaction(...).immediate()` to avoid SQLite write-lock races.
- **Migration Guard (`src/services/backup/migration-guard.ts`):** When `runProtectedMigrationSync` detects schema drift/startup initialization changes on an existing DB file, it creates a verified pre-migration backup (`better-sqlite3` Online Backup API `.backup()`) before running non-destructive `initializeDatabase(sqlite)`.

---

## 2. Unified Ownership, Classification & Integration Standard

Every athlete domain table enforces standardized metadata columns:

| Column | Type | Purpose & Constraints |
|---|---|---|
| `id` | `TEXT PRIMARY KEY` | UUID v4 string (`crypto.randomUUID()`) |
| `athlete_id` | `TEXT NOT NULL` | Foreign key ownership boundary (`REFERENCES athletes(id)`) |
| `data_class` | `TEXT NOT NULL` | Scope classification: `'REAL'`, `'DEMO'`, `'TEST'`, `'UNKNOWN'` (`DEFAULT 'UNKNOWN'`) |
| `record_status` | `TEXT NOT NULL` | Lifecycle filter: `'active'`, `'archived'`, `'deleted'`, `'draft'`, `'superseded'` (`DEFAULT 'active'`) |
| `source` | `TEXT NOT NULL` | Origin system (`'manual'`, `'system'`, `'groq'`, `'cricheroes'`, `'strava'`, `'apple_health'`, `'health_connect'`, `'garmin'`, `'whoop'`) |
| `measurement_units` | `TEXT NOT NULL` | JSON contract storing canonical unit names (e.g., `{"overs":"overs_base6","runs_conceded":"runs"}`) |
| `external_id`, `source_synced_at`, `source_metadata` | `TEXT` | Prepared deduplication cursor (`UNIQUE(athlete_id, source, external_id) WHERE external_id IS NOT NULL`) |
| `date`, `recorded_at`, `created_at`, `updated_at` | `TEXT` | Calendar ISO date `YYYY-MM-DD` and UTC ISO timestamps |

### How `data_class` Isolation Works
1. **Authenticated Users (`REAL`):** Queries strictly filter `eq(table.athleteId, scope.athleteId)`, `eq(table.dataClass, 'REAL')`, and `eq(table.recordStatus, 'active')`.
2. **Sandbox Mode (`DEMO`):** Permitted only when `ELEVN_ALLOW_DEMO_MODE !== 'false'` and `elevn_env=demo` cookie is active; targets `demo-athlete-001` cleanly without touching any user's `REAL` rows.
3. **`TEST` and `UNKNOWN`:** Rejected (`HTTP 403`) across analytics/reporting (`assertAnalyticsDataClass`) and excluded from user calculations.

---

## 3. Entity Relationship Diagram

```mermaid
erDiagram
    USERS ||--o{ USER_SESSIONS : holds
    USERS ||--o{ PASSWORD_RESET_TOKENS : requests
    USERS ||--|| ATHLETES : owns

    ATHLETES ||--o{ MATCHES : plays
    MATCHES ||--o{ BATTING_PERFORMANCES : contains
    MATCHES ||--o{ BOWLING_PERFORMANCES : contains
    MATCHES ||--o{ FIELDING_PERFORMANCES : contains

    ATHLETES ||--o{ ACTIVITY_SESSIONS : logs
    ACTIVITY_SESSIONS ||--o| CRICKET_SKILL_TRAINING : extends
    ACTIVITY_SESSIONS ||--o| PHYSICAL_TRAINING : extends

    ATHLETES ||--o{ SLEEP_RECORDS : records
    ATHLETES ||--o{ RECOVERY_RECORDS : records
    ATHLETES ||--o{ NUTRITION_RECORDS : logs

    ATHLETES ||--o{ ATHLETE_GOALS : defines
    ATHLETE_GOALS ||--o{ GOAL_PROGRESS_ENTRIES : tracks
    ATHLETE_GOALS ||--o{ GOAL_ACTIVITY_LINKS : links
    ACTIVITY_SESSIONS ||--o{ GOAL_ACTIVITY_LINKS : linked_by
    ATHLETE_GOALS ||--o{ GOAL_MATCH_LINKS : links
    MATCHES ||--o{ GOAL_MATCH_LINKS : linked_by

    ATHLETES ||--o{ INSIGHTS : receives
    ATHLETES ||--o{ RECOMMENDATIONS : receives
    ATHLETES ||--o{ CONVERSATION_SESSIONS : opens
    CONVERSATION_SESSIONS ||--o{ CONVERSATION_MESSAGES : contains

    ATHLETES ||--o{ BASELINES : computes
    ATHLETES ||--o{ INTEGRATION_CONNECTIONS : prepares
    ATHLETES ||--o{ INTELLIGENCE_SCHEDULES : schedules
    ATHLETES ||--o{ INTELLIGENCE_JOBS : executes
```

---

## 4. Complete Table Catalog (All 26 SQLite Tables)

### Authentication & Identity (`4` Tables)
| Table | PK & FKs | Key Columns | Purpose |
|---|---|---|---|
| `users` | PK `id` (`uuid`) | `email` (`UNIQUE`), `name`, `password_hash`, `athlete_id`, `role`, `record_status`, `last_login_at`, `password_updated_at` | User login credentials & linked athlete ownership |
| `user_sessions` | PK `id`; FK `user_id -> users.id` (`CASCADE`) | `token_hash` (`UNIQUE`), `expires_at`, `revoked_at`, `user_agent`, `last_seen_at` | Stateful server-side session revocation |
| `password_reset_tokens` | PK `id`; FK `user_id -> users.id` (`CASCADE`) | `token_hash` (`UNIQUE`), `expires_at`, `used_at` | Single-use 15-minute password reset tokens |
| `athletes` | PK `id` | `user_id`, `name`, `date_of_birth`, `country`, `city`, `primary_sport`, `playing_role`, `batting_style`, `bowling_style`, `preferred_batting_position`, `primary_formats_json`, `height_cm`, `weight_kg`, `experience_level`, `team_or_academy`, `years_experience`, `training_environment`, `development_priorities_json`, `primary_goal_title`, `primary_goal_target_date`, `primary_goal_summary`, `cricket_sessions_per_week`, `physical_sessions_per_week`, `avg_sleep_hours`, `preferred_training_days_json`, `training_availability`, `training_limitation_note`, `onboarding_status`, `onboarding_step`, `onboarding_completed_at`, `guidance_dismissed`, metadata cols | Athlete profile, cricket attributes & onboarding state |

### Cricket Performance (`4` Tables)
| Table | PK & FKs | Key Columns | Purpose |
|---|---|---|---|
| `matches` | PK `id`; FK `athlete_id -> athletes.id` | `date`, `start_time`, `opponent`, `format`, `venue`, `match_type`, `result`, `energy_rating`, `fatigue_rating`, `confidence_rating`, `match_intensity`, `own_team_name`, `ball_type`, `custom_ball_type`, `pitch_type`, `match_overs`, `match_environment`, `notes` | Match header & context isolation dimensions |
| `batting_performances` | PK `id`; FKs `match_id -> matches.id` (`CASCADE`), `athlete_id -> athletes.id` | `date`, `runs`, `balls`, `fours`, `sixes`, `batting_position`, `dismissal` | Innings scoring telemetry |
| `bowling_performances` | PK `id`; FKs `match_id -> matches.id` (`CASCADE`), `athlete_id -> athletes.id` | `date`, `overs` (base-6 float), `runs_conceded`, `wickets`, `maidens`, `wides`, `no_balls` | Spell workload & economy telemetry |
| `fielding_performances` | PK `id`; FKs `match_id -> matches.id` (`CASCADE`), `athlete_id -> athletes.id` | `date`, `catches`, `run_outs`, `stumpings`, `errors` | Match fielding contributions |

### Personal Training & Wellness (`6` Tables)
| Table | PK & FKs | Key Columns | Purpose |
|---|---|---|---|
| `activity_sessions` | PK `id`; FK `athlete_id -> athletes.id` | `date`, `start_time`, `duration_minutes`, `activity_type`, `training_domain` (`CRICKET_SKILL`/`PHYSICAL`/`RECOVERY`), `intensity`, `rpe` (nullable `1-10`), `notes` | Unified parent activity table for load & duration |
| `cricket_skill_training` | PK `id`; FKs `session_id -> activity_sessions.id` (`UNIQUE, CASCADE`), `athlete_id`, `goal_id -> athlete_goals.id` (`SET NULL`) | `date`, `skill_type`, `drill_focus`, `duration_minutes`, `rpe`, `balls_faced`, `overs_bowled`, `catches_taken`, `quality_rating`, `ball_type`, `pitch_type`, `match_environment`, `format`, `target_overs` | Cricket-specific practice telemetry |
| `physical_training` | PK `id`; FKs `session_id -> activity_sessions.id` (`UNIQUE, CASCADE`), `athlete_id`, `goal_id -> athlete_goals.id` (`SET NULL`) | `date`, `modality`, `duration_minutes`, `intensity`, `rpe`, `distance_meters`, `elevation_gain_meters`, `avg_heart_rate_bpm`, `max_heart_rate_bpm`, `active_calories_kcal`, `strain_score`, `sets_completed`, `total_volume_kg` | Running, gym, conditioning & mobility metrics + wearable fields |
| `sleep_records` | PK `id`; FK `athlete_id -> athletes.id` | `date`, `duration_hours`, `quality`, `bedtime`, `wake_time`, `deep_sleep_minutes`, `rem_sleep_minutes`, `light_sleep_minutes`, `sleep_efficiency_pct`, `sleep_score` | Sleep duration, schedule consistency & stage fields |
| `recovery_records` | PK `id`; FK `athlete_id -> athletes.id` | `date`, `energy`, `fatigue`, `soreness`, `stress`, `resting_hr_bpm`, `hrv_ms`, `readiness_score`, `spo2_pct` | Subjective 1–10 recovery dimensions & physiology |
| `nutrition_records` | PK `id`; FK `athlete_id -> athletes.id` | `date`, `meal_type`, `calories`, `protein_g`, `carbohydrates_g`, `fat_g`, `fiber_g`, `water_ml` | Logged nutrition intake (`daily_total` vs individual meals) |

### Athlete Development Goals (`4` Tables)
| Table | PK & FKs | Key Columns | Purpose |
|---|---|---|---|
| `athlete_goals` | PK `id`; FK `athlete_id -> athletes.id` | `title`, `description`, `domain`, `category`, `target_metric`, `unit`, `baseline_value`, `target_value`, `current_value`, `start_date`, `target_date`, `goal_status`, `progress_status`, `priority`, `improvement_direction`, `is_numeric`, `date_range_start`, `date_range_end`, `data_source_label`, `last_progress_at`, `relevant_metrics_json`, `achieved_at`, `achieved_evidence_json`, context filters | Quantitative & qualitative goal definitions |
| `goal_progress_entries` | PK `id`; FKs `goal_id -> athlete_goals.id` (`CASCADE`), `athlete_id` | `recorded_date`, `entry_type` (`manual`/`telemetry`/`milestone`/`status_note`), `value`, `unit`, `progress_percent`, `data_source_label`, `dedupe_key` | Historical goal progress checkpoints |
| `goal_activity_links` | PK `id`; FKs `goal_id` (`CASCADE`), `session_id -> activity_sessions.id` (`CASCADE`), `athlete_id` | `link_role` (`manual`/`auto_category`), `contribution_note` | Connects training sessions to goals without assuming progress |
| `goal_match_links` | PK `id`; FKs `goal_id` (`CASCADE`), `match_id -> matches.id` (`CASCADE`), `athlete_id` | `link_role`, `contribution_note` | Connects relevant matches to goals |

### Intelligence, Baselines & Background Worker (`8` Tables)
| Table | PK & FKs | Key Columns | Purpose |
|---|---|---|---|
| `insights` | PK `id`; FKs `athlete_id`, nullable `match_id`/`goal_id`/`session_id` (`SET NULL`) | `date`, `category`, `title`, `explanation`, `confidence`, `evidence` (JSON), `status`, `dedupe_key` | Validated analytical findings & evidence |
| `recommendations` | PK `id`; FKs `athlete_id`, nullable `match_id`/`session_id`/`insight_id`/`goal_id` (`SET NULL`) | `date`, `recommendation_type` (`immediate`/`daily`/`weekly`), `category`, `topic_key`, `headline`, `observation`, `summary`, `evidence_points`, `action_text`, `monitor_metric`, `confidence`, `confidence_score`, `model_used`, `feedback_status`, `user_feedback_note`, `status_history_json`, `outcome_note`, `dedupe_key` | Actionable recommendations with feedback lifecycle |
| `conversation_sessions` | PK `id`; FKs `athlete_id`, nullable `match_id`/`goal_id` | `date`, `title`, `context_snapshot`, `model_used` | Interactive Intelligence Q&A sessions |
| `conversation_messages` | PK `id`; FKs `session_id` (`CASCADE`), `athlete_id`, nullable `match_id`/`insight_id`/`recommendation_id` | `date`, `role` (`system`/`user`/`assistant`), `content`, `sequence_number`, `evidence_json`, `model_used` | Grounded conversation turns |
| `baselines` | PK `id`; FK `athlete_id` | `date`, `metric`, `window`, `mean`, `median`, `std_dev`, `p25`, `p75`, `ewma`, `sample_count` | Materialized statistical baselines |
| `integration_connections` | PK `id`; FK `athlete_id` | `provider`, `external_athlete_id`, `connection_status`, `scopes`, `sync_cursor`, `last_synced_at` | Prepared state table for future wearable/scorecard adapters |
| `intelligence_schedules` | PK `id`; FK `athlete_id` | `trigger_type` (`DAILY`/`WEEKLY`), `cron_expression`, `enabled`, `last_run_at`, `last_run_period_key`, `next_due_at`, `last_job_id` | Recurring intelligence watermarks |
| `intelligence_jobs` | PK `id`; FKs `athlete_id`, nullable `insight_id`/`recommendation_id` | `trigger_type`, `event_name`, `target_domain`, `target_entity_id`, `period_key`, `dedupe_key`, `status`, `attempt_count`, `max_attempts`, `next_retry_at`, `error_message`, `payload_json`, `result_summary_json`, `scheduled_for`, `started_at`, `completed_at`, `duration_ms` | Persistent idempotent job queue & retry state |

---

## 5. Key Indexes

`src/lib/db/init.ts` creates scoping, ordering, unique session/baseline, and external-sync deduplication indexes matching these exact names:
- **Authentication & Sessions:** `idx_users_email`, `idx_users_athlete`, `idx_user_sessions_token`, `idx_user_sessions_user`, `idx_reset_tokens_hash`, `idx_reset_tokens_user`, `idx_athletes_class`, `idx_athletes_user`
- **Matches, Training & Wellness Scoping:** `idx_matches_athlete_date`, `idx_matches_athlete_class`, `idx_matches_context`, `idx_batting_athlete_class`, `idx_bowling_athlete_class`, `idx_fielding_athlete_class`, `idx_activity_athlete_date`, `idx_activity_athlete_class`, `idx_activity_domain`, `idx_cricket_skill_athlete_date`, `idx_cricket_skill_goal`, `idx_physical_training_athlete_date`, `idx_physical_training_goal`, `idx_sleep_athlete_date`, `idx_recovery_athlete_date`, `idx_nutrition_athlete_date`
- **Goals & Relationships:** `idx_goals_athlete_class`, `idx_goal_progress_goal`, `idx_goal_progress_dedupe`, `idx_goal_activity_link_unique`, `idx_goal_match_link_unique`
- **Intelligence, Queues & Sync Dedupe:** `idx_baselines_unique`, `idx_insights_dedupe`, `idx_recommendations_dedupe`, `idx_recommendations_status_topic`, `idx_intelligence_jobs_active_dedupe`, `idx_intelligence_jobs_lookup`, `idx_intelligence_schedules_due`, `idx_integrations_provider`, plus `idx_${table}_external_dedup` (`WHERE external_id IS NOT NULL`) across `10` domain tables.
