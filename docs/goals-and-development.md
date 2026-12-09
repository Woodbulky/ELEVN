# ELEVN — Athlete Goals and Development Management

## 1. Architecture Overview

ELEVN's Goals and Development module converts an athlete's performance, physical conditioning, nutrition/recovery, and career ambitions into structured, verifiable goals evaluated directly against logged data across the central product loop:

`COLLECT -> NORMALIZE -> ANALYZE -> LEARN -> EXPLAIN -> ACT -> MEASURE AGAIN`

The implementation extends ELEVN's single SQLite + Drizzle persistence foundation (`src/lib/db/schema.ts`, `src/lib/db/init.ts`) and deterministic evaluation engine (`src/services/goals/goal-monitor.ts`) without duplicating profile systems or analytics pipelines.

### Database Tables

| Table | Purpose |
| :--- | :--- |
| `athlete_goals` | Goal metadata, category (`domain`/`category`), priority (`low`/`medium`/`high`), numeric vs. qualitative flag (`is_numeric`), improvement direction (`higher_is_better`/`lower_is_better`/`qualitative`), evaluation window (`date_range_start`/`date_range_end`), explicit data source label, notes, and lifecycle state (`active`, `achieved`, `paused`, `abandoned`). |
| `goal_progress_entries` | Immutable progress history timeline (`manual`, `telemetry`, `milestone`, `status_note`), including unique deduplication index (`idx_goal_progress_dedupe`) on `(goal_id, source, dedupe_key)` to prevent duplicate identical check-ins or telemetry snapshots. |
| `goal_activity_links` | Many-to-many manual session linkage between goals and `activity_sessions`, complementing direct `goal_id` foreign keys on `cricket_skill_training` and `physical_training`. |
| `goal_match_links` | Explicit match linkage between goals and `matches` alongside automatic context-matched cricket goal associations. |

## 2. Categories & Goal Types

Supported category groups in `GOAL_CATEGORY_DEFINITIONS` (`src/types/index.ts`):

1. **Cricket Performance (`cricket`)**: Batting (`batting`), Bowling (`bowling`), Fielding (`fielding`), Match performance (`match_performance`). Supports optional cricket context scoping (`ballType`, `matchEnvironment`, `format`, `pitchType`).
2. **Athletic Development (`athletic`)**: Strength (`strength`), Speed (`speed`), Endurance (`endurance`), Conditioning (`conditioning`), Mobility (`mobility`), Overall fitness (`overall_fitness`).
3. **Recovery & Nutrition (`recovery_lifestyle`)**: Sleep consistency (`sleep_consistency`), Recovery habits (`recovery_habits`), Nutrition consistency (`nutrition_targets`), Hydration habits (`hydration_habits`).
4. **General Development (`general_development`)**: Playing level progression (`playing_level_progression`), Competition preparation (`competition_preparation`), Long-term athlete development (`long_term_development`).

Both **Numeric Metric Targets** (`isNumeric = true`) and **Qualitative / Milestone Goals** (`isNumeric = false`) are first-class citizens:
- **Numeric goals** track a verified starting baseline (explicit or derived strictly from `>= 2` pre-start observations in compatible context), latest verified measurement, target value, remaining difference, and progress percentage.
- **Qualitative goals** track milestone check-ins, notes, linked training sessions, and linked matches, leaving `progressPercent = null` instead of fabricating percentages.

## 3. Honest Evaluation & Anti-Fabrication Guarantees

1. **Strict `null` progress percentages**: `progressPercent` returns `null` when a goal is qualitative, missing a pre-start baseline, missing post-start observations, target equals baseline, or target contradicts polarity.
2. **Verified achievement gate**: `verifyAndUpdateGoalStatus` refuses to mark numeric goals `achieved` (`Completed`) unless post-start verified records satisfy `targetValue` in the configured improvement direction; qualitative goals require at least one recorded milestone check-in or linked session/match.
3. **Chart data threshold**: `GoalDetailClient` renders trend curves (`Sparkline`) only when `>= 2` real verified observations exist (`never` interpolated or padded).
4. **History preservation**: Updating goal details (`updateGoalDetailsForScope`) preserves all historical `goal_progress_entries` and appends a `status_note` audit checkpoint.

## 4. Intelligence Integration

`evaluateGoalProgress` computes deterministic, non-causal diagnostics (`intelligenceDiagnostics`) on every evaluation:
- `improving`: `>= 2` observations moving cleanly toward target
- `moving_away`: latest trend moves away from target relative to baseline
- `stagnant`: `>= 3` flat observations or `>= 14` days without updates while active
- `approaching_deadline`: `<= 14` days until or past `targetDate` while active
- `insufficient_data`: fewer than 2 numeric samples (or 0 milestone entries)
- `needs_adjustment`: status marked `At Risk` (`needs_attention`) or weekly consistency `< 50%`

`question-evidence.ts`, `recommendation-engine.ts`, and `chat-service.ts` ingest these verified fields, explicit data source labels, priority weights, and linked match counts so deterministic fallback summaries and Groq responses stay strictly grounded without inventing metrics or claiming causality.

## 5. UI Routes, Actions & API Endpoints

- **UI Pages**: `/goals` (Dedicated Hub), `/goals/[id]` (Detail, Trend Chart, Progress History, Manual Logging, Edit, Link Sessions & Matches), `/profile#goals-section` (Embedded Workspace), `/matches/[id]` (`MatchGoalLinkBar`), `/training/new?goalId=...`
- **Server Actions (`src/actions/goals.ts`)**: `createAthleteGoal`, `getAthleteGoals`, `getGoalsWithProgress`, `getGoalDetail`, `updateGoalStatus`, `updateGoalDetails`, `logGoalProgressEntry`, `refreshGoalProgress`, `toggleGoalLink`, `archiveAthleteGoal`
- **API Routes**:
  - `GET /api/goals` (`?status=...`, `?category=...`, `?group=...`)
  - `POST /api/goals`
  - `PATCH /api/goals`
  - `GET /api/goals/[id]`
  - `POST /api/goals/[id]` (`log_progress`, `refresh`, `link`, `unlink`)
  - `PATCH /api/goals/[id]` (status update, refresh, or metadata edit)
  - `DELETE /api/goals/[id]` (soft archive)
