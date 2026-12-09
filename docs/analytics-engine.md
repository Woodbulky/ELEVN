# ELEVN — Analytics Engines & Statistical Specification

> **Invariant:** All quantitative metrics, rolling averages, baselines, statistical tests, and confidence evaluations execute deterministically in TypeScript (`src/engines/*` & `src/services/analytics/*`). Groq LLMs NEVER calculate statistics or override numeric outputs.

---

## 1. Analytics Computation Workflow

```mermaid
flowchart TD
    DB[("SQLite Active Scoped Records\n(athleteId, dataClass, recordStatus = 'active')")] --> CACHE["ScopedDatasetCache\n(Per-Request In-Memory Memoizer)"]
    CACHE --> ENG_C["Cricket Engine & Service\ncricket-metrics.ts · cricket-performance.ts\nStrict Context Isolation (Ball/Env/Format/Pitch)"]
    CACHE --> ENG_A["Athletic & Training Service\ntraining-load.ts · athletic-development.ts\nDuration x RPE (AU) · ACWR · Pace · 1RM"]
    CACHE --> ENG_W["Shared Wellness Service\nshared-wellness.ts\nSleep · Recovery Scales · Daily Nutrition"]
    ENG_C & ENG_A & ENG_W --> BASE["Personal Baseline Engine\npersonal-baseline.ts · personal-baseline-engine.ts\n7d/14d/28d Mean, Median, SD, P25/P75, EWMA, Slope"]
    ENG_C & ENG_A & ENG_W --> COMP["Comparable Sessions & Stats\ncomparable-sessions.ts · statistical-relations.ts\nZ-Score KNN · Pearson r · Spearman rho · OLS"]
    BASE & COMP --> EVID["Evidence & Confidence Engine\nevidence-confidence-engine.ts · confidence-rubric.ts\n10-Section Evidence · 5-Pillar Rubric (0-100)"]
    EVID --> UI["UI & API Outputs\n/matches/[id] · /performance · /insights · /goals"]
```

---

## A. Cricket Performance Analytics (`src/engines/cricket-metrics.ts`, `src/services/analytics/cricket-performance.ts`)

1. **Strict Context Isolation (`buildCricketContextIdentity`):**
   - Groups matches strictly by `(ballType, matchEnvironment, format, pitchType, matchOvers)` -> `contextSignature`.
   - When multiple incompatible contexts exist in an unfiltered view, mixed averages/strike rates/economies return `null` with `incompatibleContextsDetected = true` to prevent skewing leather turf statistics with tennis box-cricket stats.
2. **Cricket-Specific Calculation Rules:**
   - **Base-6 Legal Deliveries (`oversToBalls`):** Fractional digit constrained to `.0`–`.5` (`6.5` overs = `41` legal deliveries). Invalid base-10 decimals (`3.7`) fail Zod validation at entry (`oversDecimalSchema`).
   - **Not-Out & Did-Not-Bat Rules:** `'Did Not Bat'` and `(runs = 0, balls = 0, dismissal = 'Not Out')` placeholders are excluded from innings counts; `'Not Out'` / `'Retired'` contribute runs and balls without incrementing dismissals.
   - **Zero Denominators:** `0` dismissals returns `battingAverage = null`; `0` wickets returns `bowlingAverage = null` and `bowlingStrikeRate = null`; `0` balls returns `strikeRate = null` and `economy = null`.
   - **Pooled Aggregate Rates:** Strike rate (`(sumRuns / sumBalls) * 100`) and Economy (`sumRunsConceded / (sumLegalBalls / 6)`) always pool numerators and denominators prior to dividing — never taking unweighted arithmetic averages of per-match ratios.
   - **Fielding:** Aggregates `catches`, `runOuts`, and `stumpings`. Opportunity counts (missed chances) are not recorded in the scorecard schema, so fielding efficiency % is never calculated.
   - **Ball-by-Ball Fields (`Dot-ball %`, `Boundary conceded %`):** Explicitly unavailable in current schema (documented transparently in the UI and metric dictionary).

---

## B. Training & Athletic Development Analytics (`src/engines/training-load.ts`, `src/services/analytics/athletic-development.ts`)

1. **Cricket vs Physical Separation:** Sessions in `CRICKET_SKILL` (`batting`, `bowling`, `fielding`, `wicket_keeping`, `all_round`) route cleanly to Cricket training summaries; physical modalities (`gym`, `running`, `cycling`, `conditioning`, `mobility`) remain separate under Physical/Athletic metrics.
2. **Session Load & Unrated Sessions (`calculateSessionLoad`):**
   - $\text{Session Load} = \text{durationMinutes} \times \text{rpe}$ (`AU`).
   - Sessions missing `rpe` (`null`) contribute cleanly to Duration, Frequency, and `Missing RPE` count — **never treated as `0` or imputed**.
3. **Rolling Load & ACWR:** Acute `7d`, rolling `14d`, `28d` loads, plus $\text{ACWR} = \text{load7d} / (\text{load28d} / 4)$ (`null` if chronic is 0). ACWR classification is observational workload balance, never presented as a validated injury prediction.
4. **Running & Gym Progression (`extractExerciseEntries`):**
   - Distance-weighted pace (`totalMinutesWithDistance / totalKm`, formatted `m:ss /km`).
   - Gym exercise progression parses structured `sourceMetadata.exercises` JSON or explicit text patterns (`"Squat 4x6 @ 85kg"`), computing volume (`sets * reps * weightKg`) and Epley estimated 1RM only when real exercise weights and reps are recorded.

---

## C. Recovery, Sleep & Nutrition (`src/services/analytics/shared-wellness.ts`)

1. **Sleep Timing & Variability:** Duration mean/SD across logged nights; bedtime variability centers around noon (`12:00` boundary), wake-time around midnight (`00:00` boundary) so late nights straddling midnight compute minimal true variance (`src/services/reporting/development.ts`).
2. **Independent Recovery Scales:** `energy`, `fatigue`, `soreness`, `stress` (`1–10`), `restingHrBpm`, `hrvMs`, `spo2Pct` remain independent metrics — **no arbitrary composite readiness score is ever generated**.
3. **Recorded Nutrition & Coverage:** Sums nutrients across meal rows per date (`aggregateRecordedNutrition`), excluding ambiguous dates that mix `'daily_total'` alongside individual meal logs to avoid double-counting. Unlogged days indicate missing data, never `0` calorie intake.

---

## D. Personal Baselines Engine (`src/engines/personal-baseline.ts`, `src/services/analytics/personal-baseline-engine.ts`)

Computes `mean`, `median`, `stdDev`, interpolated `p25` / `p75`, exponential weighted moving average (`EWMA`, configured $\alpha$: `7d=0.30`, `14d=0.15`, `28d=0.07`, `all=0.05`), percentage deviation, z-score (`computeDeviation`), and trend slopes across windows (`7d`, `14d`, `28d`, `all`) respecting metric polarity (`higher_is_better` vs `lower_is_better`) and recalculating persisted rows (`baselines` table) on edits/deletes via `recalculateAffectedBaselines`.

---

## E. Comparable Sessions & Statistical Relationships

1. **Comparable Sessions & Z-Score KNN (`src/services/analytics/comparable-sessions.ts`):**
   - Applies strict context cohort matching (`L1_exact_context` -> `L2_ball_env_format` -> `L3_ball_env`).
   - Scales non-null pre-session features (`sleepHours`, `recoveryEnergy`, `fatigue`, `soreness`, `previousTrainingLoad`, `sessionIntensity`, `durationMinutes`) via z-scores where cohort variance $\sigma > 0$. Blocks KNN with explicit `knnBlockedReason` if variance or feature overlap is insufficient (never zero-imputing missing features).
2. **Bivariate Statistics (`src/services/analytics/statistical-relations.ts`, `performance-relationships.ts`):**
   - **Pearson Correlation ($r$)** with exact two-tailed Student-t $p$-value using regularized incomplete beta function (`regularizedIncompleteBeta`).
   - **Spearman Rank Correlation ($\rho$)** using average tie ranks (`rankWithTies`).
   - **Simple Linear Regression (OLS):** Slope, intercept, $R^2$, residual standard error.
   - **Lagged Window Pairing:** Compares prior-night sleep (`t-1` / same morning) and `1d`/`7d` training loads against subsequent comparable match outcomes, strictly isolated by cricket context and suppressed (`adequateSample: false`, coefficients `null`) below `minRequiredSampleSize` (`default 5`, report matrix minimum `3–6`).

---

## F. Evidence Generation & 5-Pillar Confidence Rubric

Implemented in `src/services/analytics/evidence-confidence-engine.ts` and `src/services/analytics/confidence-rubric.ts`:
- Assembles a **10-Section `StructuredFindingEvidence`** object (`observation`, `currentMetric`, `personalBaseline`, `deviation`, `historicalComparisons`, `sampleSizeAndCoverage`, `statisticalFindings`, `candidateContributingFactors`, `dataQuality`, `limitations`) plus **5 Communication Answers** (`whatHappened`, `whatChanged`, `supportingEvidence`, `whatRemainsUnknown`, `confidenceAssessment`).
- Scores **Confidence (`0–100` across five `0–20` pillars)**: Sample Size, Data Quality, Consistency, Relevance, Statistical Uncertainty — mapping to `'high'`, `'moderate'`, `'low'`, or `'insufficient'` (a product-specific evidence rubric, distinct from classical frequentist $p$-values). All generated narrative text passes non-causation neutralization (`sanitizeAssociativeLanguage` / `enforceRecommendationNonCausation`).
