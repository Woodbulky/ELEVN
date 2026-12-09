# ELEVN Metric Dictionary (Single Source of Truth)

This is the authoritative metric reference for ELEVN (`src/engines/*`, `src/services/architecture/metric-catalog.ts`, `src/services/analytics/*`, `src/services/reporting/*`, and `/performance`). Core programmatic definitions and `createScopedMetricRegistry()` live in [src/services/architecture/metric-catalog.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/architecture/metric-catalog.ts).

No chart or KPI fabricates values when contributing records are absent, unrated, or below sample thresholds. Undefined denominators strictly return `null` (rendered as `—`).

---

## 1. Cricket Performance Metrics

| Identifier | Display Name | Category | Definition | Formula | Unit | Required Inputs | Data Source (`table.col`) | Aggregation & Filter Behavior | Missing-Data / Zero-Denom Rule | Direction | Min Sample | Limitations | Implementation & Tests |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `cricket.matches_played` | **Matches played** | Cricket | Active matches matching active filters/period | `count(matches)` | `matches` | `matches.date` | `matches.id`, `.date` | Respects date, source, format/ball/pitch/env filters | Empty -> `0` matches | Neutral | `0` | Unlogged friendlies omitted | `cricket()` in `src/services/reporting/performance.ts` · `tests/performance-reporting.test.ts` |
| `cricket.runs_total` | **Runs** | Cricket Batting | Pooled runs scored in batted innings | `sum(runs)` | `runs` | Non-DNB innings | `batting_performances.runs` | Pooled inside context cohort | Excludes DNB & `0(0) Not Out` | Higher | `1` innings | Context isolated | `computeBattingAnalytics` (`src/services/analytics/cricket-performance.ts`) · `tests/domain-analytics.test.ts` |
| `cricket.batting_average` | **Batting average** | Cricket Batting | Pooled runs per dismissal | `sum(runs) / dismissals` | `runs/out` | `dismissals > 0` | `.runs`, `.dismissal` | Not Out & Retired excluded from `dismissals` | Strictly `null` when `dismissals = 0` or unknown dismissal | Higher | `1` dismissal | Unbounded when all not out | `computeBattingAnalytics` · `tests/performance-reporting.test.ts` |
| `cricket.runs_per_innings` | **Runs per innings** | Cricket Batting | Mean runs per batted innings | `sum(runs) / count(innings)` | `runs` | `innings > 0` | `batting_performances.runs` | Mean across context cohort | Strictly `null` when `0` innings | Higher | `1` innings | Treats not-out equally with dismissed | `cricket()` (`src/services/reporting/performance.ts`) · `tests/performance-reporting.test.ts` |
| `cricket.strike_rate` | **Strike rate** | Cricket Batting | Pooled runs scored per 100 balls faced | `(sum(runs) / sum(balls)) * 100` | `runs/100 balls` | `sum(balls) > 0` | `.runs`, `.balls` | Always pooled runs / pooled balls | Strictly `null` when `sum(balls) = 0` | Higher | `1` ball | Dot-ball % unavailable | `computeBattingAnalytics`, `calculateAggregatedBatting` (`src/engines/cricket-metrics.ts`) · `tests/domain-analytics.test.ts` |
| `cricket.recent5_batting` | **Recent batting avg / SR (5)** | Cricket Batting | Batting average & SR over latest `<= 5` innings | Pooled cohort formulas on latest 5 | `runs/out`, `runs/100 balls` | `1..5` batted innings | `batting_performances` | Context-scoped chronological slice | Same zero-denom rules | Higher | `1` innings | Sensitive to outliers | `computeBattingAnalytics` (`recent5Average`, `recent5StrikeRate`) · `tests/performance-reporting.test.ts` |
| `cricket.boundary_pct` | **Boundary share of runs** | Cricket Batting | Percentage of runs via 4s and 6s | `((4*fours + 6*sixes) / runs) * 100` | `%` | `runs > 0` | `.fours`, `.sixes`, `.runs` | Pooled within cohort | Strictly `null` when `runs = 0` | Neutral | `1` run | Assumes complete boundary entry | `computeBattingAnalytics` · `tests/domain-analytics.test.ts` |
| `cricket.balls_per_boundary` | **Balls per boundary** | Cricket Batting | Average balls faced per boundary hit | `sum(balls) / sum(fours + sixes)` | `balls` | `boundaries > 0` | `.balls`, `.fours`, `.sixes` | Pooled within cohort | Strictly `null` when `0` boundaries | Lower | `1` boundary | — | `computeBattingAnalytics` · `tests/domain-analytics.test.ts` |
| `cricket.runs_sd` | **Spread of innings scores** | Cricket Consistency | Dispersion of innings runs | `SD(runs)` | `SD runs` | `innings >= 2` | `batting_performances.runs` | Computed per context cohort | Strictly `null` when `< 2` innings | Neutral | `2` innings | Sensitive at small `n` | `computeMatchConsistency` (`src/services/analytics/cricket-performance.ts`) |
| `cricket.legal_balls` | **Bowling workload** | Cricket Bowling | Legal deliveries converted from base-6 overs | `floor(overs)*6 + round((overs%1)*10)` | `legal balls` | Valid `.0–.5` overs | `bowling_performances.overs` | Base-6 validated by Zod | Invalid `.6–.9` rejected at entry | Neutral | `1` delivery | Requires valid base-6 input | `oversToBalls` (`src/engines/cricket-metrics.ts`) · `tests/validation.test.ts` |
| `cricket.economy` | **Economy** | Cricket Bowling | Runs conceded per 6 legal deliveries | `sum(runsConceded) / (legalBalls / 6)` | `runs/over` | `legalBalls > 0` | `.runsConceded`, `.overs` | Pooled across spells | Strictly `null` when `0` deliveries | Lower | `1` ball | Varies by match format | `computeBowlingAnalytics` (`cricket-performance.ts`) · `tests/performance-reporting.test.ts` |
| `cricket.bowling_avg` | **Bowling average** | Cricket Bowling | Runs conceded per wicket taken | `sum(runsConceded) / sum(wickets)` | `runs/wicket` | `wickets > 0` | `.runsConceded`, `.wickets` | Pooled across spells | Strictly `null` when `wickets = 0` | Lower | `1` wicket | Never displays 0 when wicketless | `computeBowlingAnalytics` · `tests/performance-reporting.test.ts` |
| `cricket.bowling_sr` | **Bowling strike rate** | Cricket Bowling | Legal deliveries per wicket taken | `legalBalls / sum(wickets)` | `balls/wicket` | `wickets > 0` | `.overs`, `.wickets` | Pooled across spells | Strictly `null` when `wickets = 0` | Lower | `1` wicket | — | `computeBowlingAnalytics` · `tests/performance-reporting.test.ts` |
| `cricket.fielding` | **Fielding dismissals** | Cricket Fielding | Combined catches, run-outs, stumpings | `sum(catches + runOuts + stumpings)` | `events` | Fielding row | `fielding_performances` | Context-scoped sums | `null` if no fielding rows | Higher | `1` row | Missed-chance opportunities untracked -> no efficiency % | `computeFieldingAnalytics` (`cricket-performance.ts`) |

---

## 2. Training & Athletic Development Metrics

| Identifier | Display Name | Category | Definition | Formula | Unit | Required Inputs | Data Source (`table.col`) | Aggregation & Filter Behavior | Missing-Data Rule | Direction | Implementation & Tests |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `training.duration` | **Recorded duration** | Training | Total logged session minutes | `sum(durationMinutes)` | `min` | `durationMinutes > 0` | `activity_sessions.duration_minutes` | Includes rated & unrated sessions; respects domain/activity/goal filters | `null` when `0` sessions | Neutral | `training()` (`src/services/reporting/performance.ts`) · `tests/performance-reporting.test.ts` |
| `training.domain_mins` | **Cricket / Physical / Recovery min** | Training | Minutes split by domain | `sum(durationMinutes)` per `getTrainingDomainForActivity` | `min` | Activity row | `activity_sessions.activity_type` | Domain stacked & tabular split | `0` when domain has `0` logs | Neutral | `training()` (`performance.ts`) |
| `training.mean_rpe` | **Mean recorded effort** | Training | Mean Session RPE rating | `mean(rpe where rpe != null)` | `RPE` | Rated sessions | `activity_sessions.rpe` | Average over rated subset only | Excludes `null` RPE (never `0`) | Neutral | `training()` · `tests/performance-reporting.test.ts` |
| `training.session_load` | **Session load** | Training | Internal load across RPE-rated logs | `sum(durationMinutes * rpe)` | `AU` | `rpe != null` | `.duration_minutes`, `.rpe` | Excludes unrated sessions explicitly | Strictly `null` if `0` rated sessions | Neutral | `calculateSessionLoad` (`src/engines/training-load.ts`) · `tests/domain-analytics.test.ts` |
| `training.acwr` | **ACWR** | Training | Acute 7d load / Chronic weekly 28d average | `load7d / (load28d / 4)` | `ratio` | `load28d > 0` | `activity_sessions` | Computed in `calculateTrainingLoad` | `null` when `load28d = 0` | Neutral | `calculateTrainingLoad` (`training-load.ts`) — **Not an injury diagnosis** |
| `athletic.run_dist_pace` | **Running distance & Weighted pace** | Athletic | Total km and distance-weighted min/km | `sum(m)/1000`, `sum(pairedMin)/sum(pairedKm)` | `km`, `min/km` | `distanceMeters > 0` | `physical_training.distance_meters` | Weighted ratio across valid runs | `null` if no distanced runs | Faster/Lower (`pace`) | `computeAthleticDevelopmentAnalytics` (`src/services/analytics/athletic-development.ts`) · `tests/performance-reporting.test.ts` |
| `athletic.lift_volume` | **Recorded lifting volume & Sets** | Athletic | Summed lifting tonnage & sets | `sum(totalVolumeKg)`, `sum(setsCompleted)` | `kg`, `sets` | Gym log fields | `physical_training.total_volume_kg`, `.sets_completed` | Direct sums; exercise weight/1RM parsed if explicit sets present | `null` if missing | Neutral/Higher | `computeAthleticDevelopmentAnalytics` (`athletic-development.ts`) |
| `athletic.weight_snapshot` | **Profile body weight** | Athletic | Latest profile weight snapshot | `athletes.weightKg` | `kg` | Saved profile weight | `athletes.weight_kg` | Single current snapshot (`n=1`) | Omitted if null | Neutral | `athletic()` (`src/services/reporting/development.ts`) — No historical weigh-in timeline |

---

## 3. Recovery, Sleep & Nutrition Metrics

| Identifier | Display Name | Category | Definition | Formula | Unit | Required Inputs | Data Source (`table.col`) | Aggregation & Missing-Data Behavior | Direction | Implementation & Tests |
|---|---|---|---|---|---|---|---|---|---|---|
| `recovery.sleep_mean` | **Mean sleep / Variability** | Recovery | Mean & SD of logged sleep duration | `mean(durationHours)`, `SD(durationHours)` | `h`, `SD h` | Sleep log rows | `sleep_records.duration_hours` | Gaps indicate unlogged days, never zero sleep | Higher (`mean`) / Lower (`SD`) | `computeSharedWellnessAnalytics` (`shared-wellness.ts`) · `tests/domain-analytics.test.ts` |
| `recovery.clock_sd` | **Bedtime / Wake time variability** | Recovery | Clock spread in minutes around noon (bed) or midnight (wake) | `SD(minutesPastAnchor)` | `SD min` | Valid `HH:MM`, `n>=2` | `.bedtime`, `.wake_time` | Overnight shift wrap boundary noted cleanly | Lower | `wellness()` (`src/services/reporting/development.ts`) · `tests/performance-reporting.test.ts` |
| `recovery.scales` | **Mean energy / fatigue / soreness / stress** | Recovery | Separate 1–10 subjective means | `mean(field where field != null)` | `rating / 10` | Non-null ratings | `recovery_records` | Strictly uncombined; missing != poor recovery | Higher (`energy`) / Lower (`fatigue`) | `computeSharedWellnessAnalytics` · `tests/domain-analytics.test.ts` |
| `nutrition.intake` | **Mean recorded calories / macros / water** | Nutrition | Daily summed logged intake divided by days that nutrient was logged | `sum(dayTotal) / daysWithNutrient` | `unit/logged day` | Unambiguous logs | `nutrition_records` | Excludes dates combining `'daily_total'` + meals to avoid double-counting | Neutral | `aggregateRecordedNutrition` (`shared-wellness.ts`) · `tests/performance-reporting.test.ts` |
| `wellness.coverage` | **Logging frequency** | Nutrition / Recovery | % of reporting days with `>= 1` entry | `(distinctLoggedDates / periodDays) * 100` | `% of days` | Active period | `nutrition_records` / `recovery_records` | Period denominator always `>= 1` | Higher | `wellness()` (`development.ts`) |

---

## 4. Baselines, Relationships & Goals

| Identifier | Display Name | Definition | Formula / Algorithm | Unit | Missing-Data / Guardrail | Implementation & Tests |
|---|---|---|---|---|---|---|
| `baseline.stats` | **Mean / Median / SD / P25 / P75 / EWMA** | Personal historical baseline stats (`7d`/`14d`/`28d`/`all`) | Interpolated quantiles + chronological `EWMA` | Metric unit | Marked insufficient below `minSamples` (`3`) | `computeBaseline` (`src/engines/personal-baseline.ts`) & `personal-baseline-engine.ts` · `tests/personal-baselines.test.ts` |
| `relationships.bivariate` | **Pearson `r`, `pValue`, Spearman `ρ`, `R²`** | Exploratory associative correlation on matched dates/lags | Exact covariance / incomplete beta `pValue` + tied rank correlation | `r`, `p`, `ρ`, `R²` | Returns `null` if `pairedCount < minRequired` (`5` engine / `3+` guard) or zero variance | `statistical-relations.ts` & `performance-relationships.ts` · `tests/performance-relationships.test.ts` |
| `goals.progress_pct` | **Verified progress (%)** | Directional movement from pre-start baseline toward numeric target | Direction-aware `(current - baseline) / (target - baseline) * 100` | `%` | Strictly `null` (`measurableBasis = false`) without valid pre/post records | `evaluateAllGoalsProgress` (`src/services/goals/goal-monitor.ts`) · `tests/athlete-goals.test.ts` |

---

## 5. Implementation Discrepancy Log (Audited — No Silent Formula Changes Made)

Per Documentation Audit rules, observed differences between implementation modules are recorded transparently below rather than silently altered:

1. **Period Lookback Boundary (`calculatePeriodLoad` vs `training()`):**
   - `calculatePeriodLoad` in `src/engines/training-load.ts` computes `start.setDate(start.getDate() - days)` with `d >= start && d <= ref` (spanning `days + 1` inclusive dates when comparing `YYYY-MM-DD` strings — e.g., `8` calendar dates for `days = 7`).
   - Meanwhile, `training()` trailing `7d/14d/28d` series in `src/services/reporting/performance.ts` uses `shift(date, 1 - days)` (spanning strictly `days` inclusive dates — e.g., `7` calendar dates).
2. **`Not Out` Case Normalization (`cricket-metrics.ts` & `cricket-performance.ts` — Aligned in Prompt 47):**
   - Both `calculateAggregatedBatting` and `computeBattingAnalytics` now share `isNotOutDismissal` and `isDidNotBatDismissal` from `src/services/architecture/normalization.ts` (`'Not Out' | 'not_out' | 'Retired'`) while keeping all base-6 arithmetic unchanged.
3. **Zero-Ball / Zero-Run Placeholders:**
   - `cricket()` (`src/services/reporting/performance.ts`) explicitly excludes placeholder rows matching `(runs === 0 && balls === 0 && dismissal === 'Not Out')`, whereas `calculateAggregatedBatting` (`cricket-metrics.ts`) filters solely on `dismissal !== 'Did Not Bat'`.
4. **Minimum Correlation Threshold Defaults:**
   - `statistical-relations.ts` / `performance-relationships.ts` defaults `minRequiredSampleSize` to `5` pairs (`>= 3` floor if overridden cleanly in API), while `workspace.ts` surfaces the engine's exact active `r.minRequiredSampleSize` (`5`).

---

## 6. Longitudinal Metrics & Guardrails (`src/services/longitudinal/`)

| Identifier | Display Name | Definition & Guardrail | Source Module |
|---|---|---|---|
| `longitudinal.consistency` | **SD, MAD, IQR, Guarded CV%** | Sample SD, Median Absolute Deviation, and IQR across chronological observations (`cvPct` suppressed to `null` whenever `n < 3`, negative values exist, or `mean < 0.5`) | `computeSeriesConsistency` (`longitudinal/analytics.ts`) |
| `longitudinal.trend` | **Polarity-Aware Trend Classification** | `'improving' \| 'declining' \| 'relatively_stable' \| 'highly_variable' \| 'insufficient_evidence' \| 'not_comparable'`; requires `n >= 3` and respects metric polarity (`lower_is_better` for bowling econ / sprint time; neutral load never labeled improving) | `classifyLongitudinalTrend` (`longitudinal/analytics.ts`) |
| `longitudinal.baseline_evolution` | **Epoch Baseline Evolution** | 2-to-3 chronological epochs (`>= 6` obs) within matched `contextSignature` reporting mean, median, and EWMA (`alpha=0.3`); flags `meaningfulShift` when both halves have `n >= 3` and shift clears variability floor | `computeBaselineEvolution` (`longitudinal/analytics.ts`) |
| `longitudinal.personal_bests` | **Workload-Guarded Personal Bests** | Batting SR requires `>= 15` balls; Bowling economy requires `>= 2.0` legal overs (`12` balls); Bowling figures require `>= 1.0` over; Running pace requires `>= 500m` | `extractPersonalBests` (`longitudinal/analytics.ts`) |

---

## 7. Contextual Relationship Metrics (`src/services/relationships/`)

| Identifier | Display Name | Definition & Guardrail | Source Module |
|---|---|---|---|
| `relationships.kendall_tau_b` | **Kendall Rank Correlation (`τb`)** | Tie-corrected concordance coefficient + two-tailed asymptotic normal `p`; returns `null` below `minSampleSize` (`5`) or zero denominator variance | `computeKendallTauB` (`relationships/stats.ts`) |
| `relationships.multiple_comparisons` | **Holm & Benjamini-Hochberg FDR** | Step-down Holm adjusted `p` and step-up BH `q` across comparison families (`planned_primary`, `exploratory_lag`) and multi-lag explorations | `applyMultipleComparisonAdjustments` (`relationships/stats.ts`) |
| `relationships.loo_sensitivity` | **Leave-One-Out Influence** | Full Pearson `r` vs. `min/max` LOO `r`; flags `outlier_driven` when omitting one record flips direction (`|r| >= 0.25`) or collapses `|r| >= 0.30` to `< 0.15` | `computeLeaveOneOutSensitivity` (`relationships/stats.ts`) |
| `relationships.multivariable` | **Constrained OLS / L2 Ridge (`VIF >= 5`)** | Partial standardized slopes suppressed cleanly below `max(10, 4 * p)`; automatically applies L2 Ridge (`λ = 0.5`) when `maxVif >= 5` or `n < 6 * p` | `solveMultivariableRegression` (`relationships/stats.ts`) |
| `relationships.nutrition_gate` | **Completeness-Gated Nutrition Predictor** | `daily_recorded_protein_g` blocked (`NOT_EVALUABLE`) whenever logging completeness `< 50%`; missing days remain excluded rather than zero-filled | `evaluateContextualRelationships` (`relationships/engine.ts`) |
