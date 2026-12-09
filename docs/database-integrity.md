# ELEVN — Data Integrity & Consistency Architecture

> **Last Updated:** December 8, 2026 (Prompt 24)

This document defines the validation, normalization, transactional atomicity, optimistic concurrency control, multi-tenant/classification isolation, analytical calculation invariants, and backup/export integrity rules across the ELEVN platform.

---

## 1. Domain Validation & Normalization (`src/lib/validation/schemas.ts`)

All write pathways (Server Actions, REST API routes, and CRUD services) validate and normalize payloads through shared Zod schemas before database mutations occur:

- **Calendar & Age Boundaries:**
  - `isValidCalendarDate` enforces `YYYY-MM-DD`, real calendar day validity (e.g., rejects Feb 30), and calendar years `1900..2100`.
  - `isPlausibleDateOfBirth` rejects future dates and enforces a realistic athlete age range (`5..120` years).
- **Cricket Domain Invariants (`matchInputSchema`, `battingInputSchema`, `bowlingInputSchema`, `fieldingInputSchema`):**
  - Uppercase normalization (`upperEnumPreprocess`) normalizes `format`, `matchEnvironment`, `ballType`, `pitchType`, and `result`.
  - `customBallType` is automatically cleared (`undefined` / `null`) unless `ballType === 'OTHER'`.
  - Base-6 cricket overs validation (`validateOversWithBalls`) accepts `.0`–`.5` ball fractions (`0.1`..`0.5`, rejecting `.6`–`.9`) and caps bowled overs by format limit (`T20 <= 20`, `ODI <= 50`, `LIMITED_OVERS <= matchOvers`).
  - Zero-ball impossible dismissals (`Bowled`, `Caught`, `LBW`, `Stumped`, `Hit Wicket` with `balls === 0`) and boundary runs exceeding total runs (`fours * 4 + sixes * 6 > runs`) are rejected cleanly.
  - Combined fielding dismissals (`catches + runOuts + stumpings`) are bounded (`<= 10` for limited/short formats, `<= 20` for `TEST`).
- **Training, Wellness, Goals & Recommendations:**
  - `trainingInputSchema` validates base-6 `oversBowled`, consistent `avgHeartRateBpm <= maxHeartRateBpm`, integer load bounds (`1..6000`), and `durationMinutes` / `rpe` ranges.
  - `sleepInputSchema` validates `durationHours` (`0.25..24`), sleep stage minutes consistency (`deep + rem + light <= durationMinutes + 15`), and bedtime/wakeTime window plausibility (`durationHours * 60 <= elapsed + 90` and `elapsed - durationHours * 60 <= 180`).
  - `nutritionInputSchema` rejects zero calories paired with `> 50 kcal` macros and rejects reported calories `< 50%` of computed macro calories when macro calories exceed `100 kcal`.
  - `profileInputSchema`, `goalInputSchema`, and `recommendationFeedbackSchema` validate finite bounds, non-negative targets, target date `>=` start date, whitelisted `ALLOWED_MEASUREMENT_UNITS` (including `percent`, `min_per_km`, `km`, `sessions_per_week`, `catches`, `wickets`, `errors`, `balls_per_wicket`), and `expectedUpdatedAt` tokens.

---

## 2. Database Transaction & Write Serialization (`src/lib/db/index.ts`, `src/services/**`)

- **Handle Resolution & Immediate Transactions:**
  - `resolveSqliteClient(db, explicitSqlite)` binds transactions strictly to the underlying `better-sqlite3` handle owning the Drizzle `db` instance (`db.$client` or explicit handle).
  - `runWriteTransaction(sqlite, fn)` uses `sqlite.transaction(fn).immediate()` (`BEGIN IMMEDIATE`) to prevent `SQLITE_BUSY` read-to-write upgrade deadlocks under WAL concurrency, while guarding `sqlite.inTransaction` so nested transactional helpers execute inline safely without throwing.
- **Transactional Write Boundaries:**
  - **Authentication (`src/lib/auth/service.ts`):** `registerUserAccount`, `loginUserAccount`, `requestPasswordReset`, `resetPasswordWithToken`, and `changeUserPassword` use `runWriteTransaction`.
  - **CRUD (`src/services/data/crud-service.ts`):** Athlete initialization (`ensureAthleteParentInScope`) is deferred inside the write transaction post-validation so failed inputs never leave empty athlete shells. `syncMatchSubRecords` updates child batting, bowling, and fielding rows **in place** (preserving row IDs and provenance metadata) and deletes orphaned children only when explicitly cleared. `deleteMatchForScope` and `deleteTrainingSessionForScope` atomically delete children, mark linked `insights` and `recommendations` as `recordStatus = 'superseded'`, and transition `pending`/`failed` rows in `intelligence_jobs` to `'skipped'`.
  - **Goals, Baselines, Triggers & Schedules:** `createAthleteGoal`, `verifyAndUpdateGoalStatus`, `recalculateAffectedBaselines` (read-compute-delete-insert atomic snapshot), `upsertInsightRecord`, `persistValidatedRecommendation`, `updateRecommendationStatusAndFeedback`, `recoverStaleRunningJobs`, and `ensureDefaultSchedules` execute inside `runWriteTransaction`.

---

## 3. Optimistic Concurrency & Partial-Update Preservation

- **Optimistic Concurrency Tokens (`expectedUpdatedAt`):**
  - Supported across Athlete Profile (`updateAthleteProfile`), Matches (`updateMatchForScope`), Training (`updateTrainingSessionForScope`), Sleep/Recovery/Nutrition (`update*RecordForScope`), Goals (`verifyAndUpdateGoalStatus`), Recommendations (`updateRecommendationStatusAndFeedback`, `PATCH /api/intelligence/recommendations`), and wired from Client Components (`MatchForm`, `TrainingForm`, `ProfileForm`, `EditSleepForm`, `EditRecoveryForm`, `EditNutritionForm`, `GoalsWorkspace`, `RecommendationsFeed`).
  - Mismatched tokens fail atomically with `ConflictAppError` (`CONFLICT` / HTTP `409`) without mutating database state, while UI forms preserve all user inputs for retry/refresh.
- **Duplicate Guards & Dedupe Semantics:**
  - Active duplicate Goal creation (`title` + `category` + `targetMetric` within `{ athleteId, dataClass }`) is rejected with `409 Conflict` inside transaction in `createAthleteGoal` (`src/actions/goals.ts`) and `POST /api/goals`.
  - `persistValidatedRecommendation` never overwrites existing `dismissed` or `completed` recommendations via `exactDedupe`.
  - Allowing empty string `""` in `recommendationFeedbackSchema` explicitly clears `userFeedbackNote` to `null` rather than retaining prior feedback text.
- **Partial Update Preservation:**
  - Updates across profile, matches (both parent metadata and omitted sub-records), training, and wellness preserve omitted optional fields via explicit property-presence checks (`Object.prototype.hasOwnProperty.call(...)`) rather than coercing omitted fields to `null`.

---

## 4. Ownership, Tenant & Classification Isolation

- **Active Record Filtering:** Analytical queries, context comparisons, goal monitoring, intelligence context (`src/actions/intelligence.ts`, `src/actions/analysis.ts`, `src/engines/performance-analysis.ts`, `src/engines/contextual-baseline.ts`, `src/actions/environment.ts`), and export queries consistently filter `recordStatus = 'active'` (and exports additionally exclude `superseded` and `deleted`).
- **Tenant Boundary Fix (`src/lib/data-quality/service.ts`):** `auditDataQuality` scopes `classificationBreakdown` cleanly to `(athlete_id = ? OR data_class = 'DEMO') AND record_status = 'active'` so an athlete's quality audit never aggregates another user's private `REAL`, `TEST`, or `UNKNOWN` matches.
- **Safe Exports (`src/services/backup/export-service.ts`):** Strips `userId` and credentials, scopes strictly by `{ athleteId, dataClass }`, attaches read transactions cleanly via `db.$client`, and excludes deleted and superseded rows.

---

## 5. Analytical & Domain Calculation Invariants

- **Base-6 Overs Arithmetic:** Fixed remaining base-10 divisions across `src/engines/contextual-baseline.ts`, `src/actions/intelligence.ts`, and live form previews in `src/components/matches/MatchForm.tsx` to use `oversToBalls(overs) / 6`.
- **Chronological Ordering:** Active matches in `src/actions/analysis.ts` and `src/actions/intelligence.ts` sort chronologically (`date asc`, `recordedAt asc`) before computing rolling windows (`recentAverage5`, `recentSR5`, latest deviations).
- **Null/Zero Integrity:**
  - `batting_average` returns `null` (never substitutes `dismissals = 1`) when `dismissals === 0` (`src/services/goals/goal-monitor.ts`).
  - `bowling_strike_rate` goal point extraction filters out zero-wicket spells (never substituting economy) while preserving cumulative total balls divided by total wickets (`totalBalls / totalWkts`) for career/period aggregate SR.
  - Recovery composites in `src/actions/intelligence.ts` and `src/app/wellness/page.tsx` average only recorded dimensions (returning `null` / `—` if unrated rather than fabricating `5/10`).
  - Caloric baseline filtering in `src/engines/performance-analysis.ts` uses `n.calories != null` rather than truthy filtering so `0 kcal` rows are preserved accurately.
  - Running baseline metrics in `src/services/analytics/personal-baseline-engine.ts` emit canonical units (`km`, `min_per_km`), and `UTC` date helpers (`setUTCDate`) eliminate midnight timezone off-by-one drift.
  - Reactivating a previously `achieved` goal clears `achievedAt` and `achievedEvidenceJson` cleanly.

---

## 6. Backup, Restore & Export Integrity (`src/services/backup/`)

- `verifySqliteBackupFile` validates `PRAGMA integrity_check = 'ok'`, SHA-256 parity, core table completeness, **and `PRAGMA foreign_key_check` (`0` violations)** before backup promotion or restoration.
- `createVerifiedBackup` adds `-wal` file size to live DB byte estimates during disk-space checks, and `ensureScheduledDailyBackup` scopes daily-existence checks by `databaseId`.
- `acquireRestoreLock` uses atomic file creation (`fs.openSync(..., 'wx', 0o600)`) with stale PID / `10m` recovery cleanly, and staging restore cleanup strips orphaned `-wal`/`-shm` sidecars after rename.
- `applyBackupRetentionPolicy` tracks `remainingVerifiedPool` dynamically so at least one verified backup is always retained.
- `rate-limit.ts` and `manifest.ts` atomic temp writes use random hex nonces before `renameSync`.

---

## 7. Schema Changes Requiring Future Approval (Not Auto-Executed)

Per safety constraints preserving live `elevn.db` data compatibility, **no destructive or incompatible DDL rebuilds were executed against `elevn.db`**. The following schema-level hardening items are recommended for a future approved maintenance window using `runProtectedMigration`:

1. **`users.athlete_id` -> `athletes(id)` and `athletes.user_id` -> `users(id)` FK constraints** (requires SQLite table rebuild or trigger enforcement due to cyclical dependency during legacy `athlete-primary` claiming).
2. **`UNIQUE(athlete_id, data_class, date)` on `sleep_records` & `recovery_records`** (for active non-deleted rows) and **`UNIQUE(athlete_id, data_class, date, meal_type)` on `nutrition_records`**, enforced transactionally via `checkIncomingDuplicate` today.
3. **Composite scope checks & deduplication unique indexes scoped with `(athlete_id, data_class)`** on `insights.dedupe_key`, `recommendations.dedupe_key`, and `intelligence_jobs.dedupe_key`.
4. **Database `CHECK` triggers/constraints blocking `DEMO` / `TEST` mutations in `REAL` mode** and tightening `intelligence_jobs.target_entity_id` referential integrity upon entity archival/deletion.
