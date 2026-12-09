# ELEVN — Historical Post-Audit Remediation Plan (Superseded)

> **Archival Notice:** This early Dec 7 plan has been executed across subsequent engineering phases. For the current active roadmap and deferred integration boundaries, see **[project/roadmap.md](project/roadmap.md)** and **[project/implementation-history.md](project/implementation-history.md)**.

> **Audit Baseline:** December 7, 2026 (`v0.1.0` Local SQLite MVP)  
> **Goal:** Stabilize data integrity and analytical correctness first, then complete the deterministic-to-LLM ELEVN intelligence architecture without rewriting working UI/flows unnecessarily.

---

## Phase 1: Critical Data Integrity & Math Fixes (Immediate Priority)

### 1.1 Unify Database Schema Initialization & Repair Live `elevn.db`
- **Problem:** `src/lib/db/index.ts` omits 6 `matches` columns, `src/lib/db/init.ts` is unused dead code, `src/demo/seed.ts` omits FKs and columns, and live `elevn.db` has `0` SQLite foreign-key constraints plus 2 leftover `test-*` athletes.
- **Actions:**
  1. Consolidate DB creation into a single source of truth (`src/lib/db/index.ts` invoking `initializeDatabase()` from `init.ts`) so fresh DB initialization includes all columns and `REFERENCES` / `ON DELETE CASCADE`.
  2. Run a one-time safe migration on `elevn.db` (rebuilding tables with foreign keys preserved) and clean up `test-*` rows if confirmed disposable.
  3. Wrap `createMatch`, `updateMatch`, and `deleteMatch` in `sqlite.transaction(...)` so parent and child records mutate atomically.
  4. Fix `src/demo/seed.ts` to use `ATHLETE_ID = 'athlete-primary'`, include all 19/22 `matches` columns (`ball_type`, `match_environment`, `pitch_type`, etc.), normalize results (`'DRAW'` instead of `'Drawn'`), and update `package.json` `"seed"` script from `src/seed/seed.ts` to `src/demo/seed.ts`.

### 1.2 Fix Analytical & Date-Window Bugs
- **Bowling Overs & Economy (`cricket-metrics.ts`, `contextual-baseline.ts`, `analysis.ts`, `intelligence.ts`, `MatchForm.tsx`, `MatchListClient.tsx`):**
  - Replace `runsConceded / overs` with `runsConceded / (oversToBalls(overs) / 6)` and sum total overs via `ballsToOvers(totalBalls)` across all files.
- **Chronological Ordering & True Time Windows:**
  - Explicitly `orderBy(desc(matches.date))` before computing `rollingMean` (newest-first) and standardize chronological order expected by `computeEWMA()` (oldest-to-newest).
  - Actually filter records by date (`28d`, `90d`, and strictly `<= match.date` / `< match.date` for factor baselines) instead of passing window strings as labels only.
  - Fix `calculatePeriodLoad()` date boundaries so a `7`-day window spans exactly 7 days rather than 8 inclusive days.

### 1.3 Fix UI, Form & CSS Bugs
- Replace undefined CSS variables (`--brand`, `--surface-elevated`, `--border`) and missing utility classes (`.text-success`, `.text-danger`) in `Sparkline.tsx`, `report/page.tsx`, `ProfileForm.tsx`, and `wellness/new/page.tsx`, and remove duplicate `--color-info` in `globals.css`.
- Fix `MatchForm.tsx` so batting isn't saved unless the user actually entered batting data (or explicitly marked a batting state), and fielding saves when `fieldingErrors > 0`.
- Fix falsy `||` coercion on zero ratings (`EditRecoveryForm.tsx`, `matches.ts`), surface error feedback in `TrainingForm.tsx` and `wellness/new/page.tsx`, and default empty user label in `IntelligenceChat.tsx` to `'You'`.

---

## Phase 2: Complete the ELEVN Intelligence Pipeline

### 2.1 Persist Insights & Baselines Automatically
- Trigger deterministic `analyzeMatchPerformance()` when a match is created or updated (or provide an explicit recompute action) and upsert the generated `EvidenceObject` + `ConfidenceResult` into `insights`.
- Persist/update computed rolling baselines in the `baselines` table (`7d`, `14d`, `28d`, `all`) using the existing `UNIQUE(athlete_id, metric, window)` index.
- Persist Groq recommendations generated from `RecommendationPanel` onto the corresponding `insights` row (or a dedicated recommendation field) so they survive page reloads.
- Add UI controls for dismissing/archiving insights (`status`) and deleting matches/training/wellness records with confirmation.

### 2.2 Implement Correlation Engine (`src/engines/correlation.ts`)
- Build Pearson (`r`, `p`-value), Spearman (`rho`), and lagged correlation (`0`, `1`, `3`, `7` days) functions between wellness/load factors (`sleep_duration`, `recovery_score`, `fatigue`, `training_load_7d`, `calories`) and contextual performance outcomes.
- Feed computed `CorrelationEvidence[]` into `assembleEvidence()` and `computeConfidence()`.

### 2.3 Fix Comparable Sessions & Confidence Logic
- Remove the synthetic `0.4` / `0.3` fallback in `performance-analysis.ts` — when fewer than 5 comparable sessions exist, report the real matched count and `insufficient` confidence honestly.
- Fix `similarSessions.avgPerformance` unit mismatch (store both average metric value and average percent deviation cleanly).
- Generalize `computeConfidence()` pattern consistency so it measures agreement with the current match's deviation direction (including inverse direction for `bowling_economy`).
- Align `getIntelligenceContext()` so overall metrics and deviations match sorted recent data, and pass `matchId` to `generateStructuredRecommendation(matchId)` instead of trusting client-passed `analysis` JSON.

### 2.4 Complete Timeline Coverage
- Include `nutrition_records` and `insights` in `getTimelineData()` (`src/actions/analysis.ts`) so `/timeline` renders all 6 documented entry types.

---

## Phase 3: Validation, Security & Automated Testing

1. **Zod Schema Validation:** Use the already-installed `zod` dependency to validate all Server Action inputs (`MatchInput`, `TrainingInput`, `SleepInput`, `RecoveryInput`, `NutritionInput`, `ProfileInput`) and Groq JSON outputs (`generateStructuredRecommendation`).
2. **Ownership Scoping:** Enforce `athleteId === athlete.id` checks inside `getMatch`, `deleteMatch`, `getTrainingSession`, and `deleteTrainingSession`.
3. **ESLint & Test Suite:**
   - Configure ESLint (`eslint.config.mjs`) cleanly.
   - Add **Vitest** unit tests covering all 8 deterministic engines (especially base-6 overs math, ACWR edge cases, EWMA ordering, 5-level contextual matching, correlation math, and confidence scoring).
   - Add integration tests for SQLite schema bootstrap and Server Action CRUD round-trips.

---

## Phase 4: Multi-User Scale & External Integrations (Post-MVP)

- **Authentication & Cloud Database (only when moving beyond local single-user use):** Add user authentication and migrate Drizzle dialect from SQLite to PostgreSQL (Supabase) with RLS policies.
- **Data Source Adapters:** Implement `DataSourceAdapter` connectors for `cricheroes`, `strava`, `apple_health`, `health_connect`, `garmin`, and `whoop` writing normalized records with `source`.
- **Advanced Intelligence:** Context-aware predictive readiness alerts, multi-match trend decomposition, and optional coach view.
