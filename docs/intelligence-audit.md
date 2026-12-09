# ELEVN — Intelligence & Analytics Engine Audit (Historical Baseline)

> **Historical Snapshot Notice:** This file preserves an early Dec 7 audit snapshot prior to Analytics, Triggers, Security, and Reporting remediations (`Prompts 20–37`). For the current verified intelligence pipeline, trigger scheduler, and Groq guardrails, see **[intelligence-architecture.md](intelligence-architecture.md)** and **[project/technical-debt-and-known-issues.md](project/technical-debt-and-known-issues.md)**.
>
> **Audit Date:** December 7, 2026  
> **Scope:** `src/engines/*`, `src/actions/analysis.ts`, `src/actions/intelligence.ts`, `src/lib/groq.ts`, `src/components/intelligence/*`.

---

## 1. Engine-by-Engine Audit

### 1.1 Cricket Metrics Engine (`src/engines/cricket-metrics.ts`)
- **Implemented Calculations:**
  - Batting: `strikeRate = (runs / balls) * 100`, `boundaryRuns = fours*4 + sixes*6`, `boundaryPercent`, `boundaryRate`, `ballsPerBoundary`, `battingAverage = totalRuns / dismissals` (excluding `'Did Not Bat'`, treating `'Not Out'` and `'Retired'` as not dismissed), rolling 5 & 10 innings averages/SRs, high score, fifties, hundreds.
  - Bowling: `oversToBalls` / `ballsToOvers`, `economy`, `bowlingSR = totalBalls / wickets`, `wicketsPerMatch`, rolling 5 economy/wickets, `bestFigures`.
  - Fielding: totals and per-match rates for catches, run-outs, stumpings, and errors.
- **Defects Found:**
  1. **Base-6 vs. Base-10 Overs Bug:** Cricket overs use `.1`–`.5` for 1–5 balls (so `4.3` overs = `4.5` true overs). While `oversToBalls()` converts correctly for `bowlingSR`, **all economy and total-overs calculations divide or sum directly in base-10** (`perf.runsConceded / perf.overs`, `performances.reduce((s, p) => s + p.overs, 0)`). Same bug exists in `contextual-baseline.ts`, `intelligence.ts`, `analysis.ts`, `MatchForm.tsx`, and `MatchListClient.tsx`.
  2. **Chronological Order Assumption in `rollingMean()`:** `rollingMean(values, window)` slices `values.slice(0, window)`, assuming newest-first ordering. However, `getDashboardData()` passes `allBatting` / `allBowling` **without an `ORDER BY`** clause (so SQLite returns oldest-first insertion order, meaning `recentAverage5` / `recentSR5` / `recentEconomy5` actually reflect the **oldest** 5 innings, not the most recent 5!).

### 1.2 Training Load Engine (`src/engines/training-load.ts`)
- **Implemented Calculations:**
  - `Session Load = durationMinutes * rpe` (defaults `rpe` to `5` if null).
  - `load7d`, `load14d`, `load28d`, `cricketLoad7d`, `physicalLoad7d`, `recoveryLoad7d`.
  - `ACWR = load7d / (load28d / 4)` classified into `Insufficient data`, `Under-training` (`< 0.8`), `Optimal` (`<= 1.3`), `Elevated` (`<= 1.5`), `High spike` (`> 1.5`).
  - `loadTrend`: compares current 7d load vs. previous 7d load (`> +15%` increasing, `< -15%` decreasing, else stable).
- **Defects Found:**
  1. **Off-by-One Date Window (`calculatePeriodLoad`):** `start.setDate(start.getDate() - days)` with `d >= start && d <= ref` includes `days + 1` calendar days (e.g., `days = 7` spans 8 days, `days = 1` spans 2 days, and `currentWeek` vs. `previousWeek` overlap by 1 boundary day).
  2. **Timezone Parsing Mixing:** `new Date('YYYY-MM-DD')` parses as UTC midnight, while `referenceDate` defaults to `new Date().toISOString().split('T')[0]`.

### 1.3 Personal Baseline Engine (`src/engines/personal-baseline.ts`)
- **Implemented Calculations:**
  - `mean`, `median`, population `stdDev` (`/ n`), linear-interpolated `p25` & `p75`, `ewma`, `computeDeviation` (absolute, percent, z-score), and 5-tier classification (`significantly_above` > 2.0, `above` > 1.0, `within` [-1.0, 1.0], `below` >= -2.0, `significantly_below` < -2.0).
- **Defects Found:**
  1. **Inverted `EWMA` Direction Across Callers:** `computeEWMA()` iterates from `values.length - 1` down to `0` (assuming newest-first arrays). `performance-analysis.ts` queries sleep/recovery newest-first (`desc(date)`), whereas `contextual-baseline.ts` and `intelligence.ts` query batting/bowling in oldest-first insertion order—causing `computeEWMA()` to weight the **oldest** match most heavily!
  2. **Cosmetic Window Parameter:** `computeBaseline(values, metric, window)` uses `window` only to pick `EWMA_ALPHA` and store a label; it does **not** filter `values` by date.

### 1.4 Contextual Baseline Engine (`src/engines/contextual-baseline.ts`)
- **Implemented Logic:**
  - 5-level hierarchical fallback for batting SR and bowling economy: `L1_exact` (`ball + env + format + pitch`) → `L2_ball_env_format` → `L3_ball_format` → `L4_ball` → `L5_overall`.
  - Sufficiency labels (`none`, `limited` 1–4, `early` 5–9, `established` 10+).
  - `getContextGroupStats` aggregates match count, batting avg SR/runs, and bowling avg econ/wickets grouped by `ball|env|format`.
- **Defects Found:**
  1. **No Time Window Filtering:** Passes `'90d'` to `computeBaseline()`, yet uses all historical matches regardless of date.
  2. **Bowling Economy Uses Base-10 `overs`:** Uses `b.runsConceded / b.overs` instead of `oversToBalls(b.overs) / 6`.
  3. **Level Label Redundancy:** Sets `levelLabel: selectedLevel` (raw enum string) instead of human-readable label.

### 1.5 Evidence, Similar Sessions & Confidence (`evidence.ts`, `similar-sessions.ts`, `confidence.ts`, `performance-analysis.ts`)
- **Implemented Logic:**
  - `analyzeMatchPerformance()` examines 5 factors around the match: `sleep_duration` (most recent record `<= match.date`), `recovery_score`, `fatigue`, `training_load_7d`, and `calories`.
  - `findSimilarSessions()` computes normalized Euclidean distance over available `FactorEvidence.deviationPercent` values against stored `insights.evidence` JSON (`K = 5`, requiring `>= ceil(factors / 2)` matched factors).
  - `computeConfidence()` scores 0–100: Sample Size (0–30, `<5` returns `insufficient`), Pattern Consistency (0–40), Correlation Strength (0–30), minus `5 * missingData.length`.
- **Critical Defects Found:**
  1. **Broken Comparable Sessions Data Dependency:** Since `insights` has `0` rows in real usage, `similarSessions.total === 0` always triggers the synthetic fallback in `performance-analysis.ts` lines 239–251 (`belowBaseline = Math.round(totalComparable * 0.4)`, `aboveBaseline = Math.round(totalComparable * 0.3)`), fabricating session breakdown counts!
  2. **Unit Mismatch in `avgPerformance`:** `findSimilarSessions()` sets `avgPerformance = totalPerfDev / topK.length` (a **percent deviation**), whereas the fallback sets `avgPerformance = primaryBaseline.mean` (an **absolute SR/economy**).
  3. **Directional Bug in `computeConfidence()`:** Line 63 hardcodes `consistencyRatio = belowBaseline / total` even when the current match was `above` baseline or when the metric is `bowling_economy` (where lower is better!).
  4. **Data Leakage in Factor Baselines:** `performance-analysis.ts` builds `sleepBaseline`, `recoveryBaseline`, `fatigueBaseline`, and `calorieBaseline` from **all dates** (including dates *after* `match.date`), rather than historical records prior to the match.
  5. **Primary Metric Selection Bias:** If a match has both batting and bowling, `primaryBaseline` is always set to batting; bowling-only context deviations are never passed into `EvidenceObject` or `ConfidenceResult` when the athlete batted!
  6. **Missing Correlation Engine:** `correlations` is always `[]`, capping real confidence at `70` (or lower once missing-data penalties apply).

---

## 2. Groq Integration & Recommendation Audit (`groq.ts`, `intelligence.ts`, `IntelligenceChat.tsx`, `RecommendationPanel.tsx`)

### What Works Well
- `GROQ_API_KEY` stays strictly server-side (`src/lib/groq.ts`).
- Both `chatWithElevn` and `generateStructuredRecommendation` degrade gracefully when `GROQ_API_KEY` is missing (`isGroqConfigured()` checks + UI warning banner on `/insights`).
- `buildSystemPrompt()` explicitly forbids inventing statistics, claiming causation, or mixing incompatible match contexts (`Ball × Environment × Format × Pitch`), and injects `contextGroups` alongside recent matches.
- `generateStructuredRecommendation()` enforces `response_format: { type: 'json_object' }` and low temperature (`0.1`) for structured JSON output.

### Gaps vs. Target ELEVN Intelligence Architecture
1. **Chat Bypasses Match `EvidenceObject`:** `chatWithElevn` uses `IntelligenceContext` (overall career stats + `contextGroups` + 5 recent matches + 5 recent insights) rather than full `EvidenceObject` / `FactorEvidence` / `ConfidenceResult` payloads. Moreover, `getIntelligenceContext()` mixes `batStats.overallStrikeRate` with `lastBattingSR`'s deviation (from unsorted `allBatting`!), and labels all-time stats `'28d'`.
2. **Client-Trusted Recommendation Payload:** `RecommendationPanel` sends the full `analysis` and `insight` objects (`any`) from client memory back to `generateStructuredRecommendation(analysisData, insightData)` instead of passing `matchId` and recomputing/validating server-side.
3. **Ephemeral Recommendations:** Recommendations generated on `/matches/[id]` are held only in React `useState` and vanish on reload; they are never persisted to `insights`.
4. **No Statistical Correlation Evidence:** Neither the chat prompt nor match recommendations receive Pearson/Spearman/lagged correlations between wellness/load and match performance.
5. **Unverified JSON Parsing:** `generateStructuredRecommendation()` calls `JSON.parse(reply)` without Zod schema validation.

---

## 3. Target vs. Current Architecture Gap Matrix

| Capability | Target ELEVN Intelligence Architecture | Current Implementation | Gap |
|---|---|---|---|
| **Deterministic Metrics & Loads** | Exact cricket & workload formulas | Implemented, except base-10 overs division & 8-day period window | Fix overs/economy & date bounds |
| **Contextual Baselines** | Context-isolated historical windows | 5-level matching implemented; ignores actual `'90d'`/`'28d'` date bounds | Filter by date window & match date |
| **Correlation Engine** | Pearson, Spearman, lagged (0/1/3/7d) | Not implemented (`correlations = []`) | Build `src/engines/correlation.ts` |
| **Comparable Sessions (KNN)** | Real similarity over historical feature vectors | Queries empty `insights` table; uses synthetic 40%/30% fallback | Compute vectors over historical matches or persisted insights |
| **Evidence & Confidence** | Audited `EvidenceObject` persisted in `insights` | Computed transiently on `/matches/[id]`; confidence assumes `belowBaseline` | Fix directional consistency & persist insights |
| **LLM Explanation Layer** | Server-verified `EvidenceObject` → Groq narration + fallback | Chat & match recs call `openai/gpt-oss-120b`; recs ephemeral & client-passed | Pass `matchId` server-side, Zod-validate output, persist insights |

---

## 4. Background Job Execution & Queue Remediation (Prompt 32)

All background intelligence triggers, baseline recalculations, AI brief generations, and scheduled sweeps now run through the unified queue engine in [triggers.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/services/intelligence/triggers.ts) and [scheduler.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/services/intelligence/scheduler.ts):

- **Non-Blocking Mutation Saves:** CRUD Server Actions (`matches.ts`, `training.ts`, `wellness.ts`) pass `asyncBackground: true` so record persistence returns immediately while event triggers and `baselines.recalculate` enqueue as SQLite background jobs (`scheduleBackgroundWorkerDrain()`).
- **Grounded Background AI Reports (`ai_report`):** Executes deterministic insight compilation + optional Groq (`openai/gpt-oss-120b`) narrative refinement inside a `45_000ms` execution timeout (`ERR_JOB_TIMEOUT`), strictly omitting credentials and falling back cleanly when Groq is unavailable.
- **Schedule Efficiency & Auditability:** `runDueIntelligenceSchedules()` skips unchanged periodic datasets using `computeAthleteDataWatermark()`, while `IntelligenceWorkspace` displays restrained inline queue status, queued cancellation, and failed-job retry controls without polling when idle.
