# ELEVN — ML Feature Dictionary (`ml-features-v1.0.0`)

Canonical registry exported by `ML_FEATURE_DICTIONARY` in [../../src/services/ml/dataset-builder.ts](../../src/services/ml/dataset-builder.ts). Every predictor obeys strict pre-target causality (`date < targetDate` or preceding 7-day window `[endDate-13 .. endDate-7]`).

---

## Feature Specification Table (`14` Features)

| Feature ID | Group | Exact Formula & Temporal Window | Source Table(s) | Unit | Missing Behavior & Limitations |
|---|---|---|---|---|---|
| `pre_match_recent3_runs_mean` | `recent_performance` | `mean(runs[i-3 .. i-1])` strictly for `date < T` inside dominant context | `batting_performances`, `matches` | `runs` | `null` if `< 1` prior innings; never zero-imputed |
| `pre_match_recent3_sr_mean` | `recent_performance` | `(sum(runs[i-3..i-1]) / sum(balls[i-3..i-1])) * 100` for `date < T` | `batting_performances`, `matches` | `runs_per_100_balls` | `null` if prior balls sum to `0`; high variance on tiny cameos |
| `pre_match_hist_runs_ewma` | `personal_baseline` | Expanding `EWMA_t = 0.3 * y_{t-1} + 0.7 * EWMA_{t-1}` across `j < i` | `batting_performances` | `runs` | `null` when `0` prior comparable active innings exist |
| `pre_match_hist_sr_ewma` | `personal_baseline` | Expanding `EWMA_t = 0.3 * SR_{t-1} + 0.7 * EWMA_{t-1}` across `j < i` | `batting_performances` | `runs_per_100_balls` | `null` when `0` prior active innings with `balls > 0` exist |
| `pre_match_recent3_econ` | `recent_performance` | `sum(runs_conceded) / (sum(oversToBalls(overs)) / 6)` over last 3 spells `< T` | `bowling_performances` | `runs_per_over` | `null` when prior legal deliveries equal `0`; base-6 conversion |
| `pre_match_hist_econ_ewma` | `personal_baseline` | Expanding `EWMA_t = 0.3 * econ_{t-1} + 0.7 * EWMA_{t-1}` across `date < T` | `bowling_performances` | `runs_per_over` | `null` when `0` prior spells exist; sensitive to 1-over spells |
| `pre_match_load_7d` | `training` | `sum(duration_minutes * rpe)` for rated sessions in `[T-7 .. T-1]` | `activity_sessions` | `AU` | `null` when `0` rated sessions in `[T-7 .. T-1]`; excludes unrated (`rpe = null`) sessions |
| `pre_match_cricket_freq_14d` | `training` | `count(CRICKET_SKILL sessions)` with `date` in `[T-14 .. T-1]` | `activity_sessions` | `sessions` | `null` if athlete has `0` prior training history; else integer `>= 0` |
| `pre_match_sleep_prev_night` | `recovery` | `sleep_records.duration_hours` at `date = T-1` | `sleep_records` | `hours` | `null` when sleep on `T-1` unrecorded; never substituted with `0` |
| `pre_match_sleep_7d_mean` | `recovery` | `mean(duration_hours)` across `sleep_records.date` in `[T-7 .. T-1]` | `sleep_records` | `hours` | `null` when `0` sleep entries exist in `[T-7 .. T-1]` |
| `pre_match_days_since_last` | `temporal` | Calendar days `(T - max(match_date < T))` | `matches` | `days` | `null` on athlete's first chronological match |
| `pre_week_load_au` | `training` | `sum(duration_minutes * rpe)` in preceding block `[endDate-13 .. endDate-7]` | `activity_sessions` | `AU` | `null` when `0` rated sessions occurred inside prior 7d block |
| `pre_week_session_count` | `training` | `count(activity_sessions)` in `[endDate-13 .. endDate-7]` | `activity_sessions` | `sessions` | `null` before athlete first active session week; integer `>= 0` inside active tracking history |
| `pre_week_sleep_mean` | `recovery` | `mean(duration_hours)` in `[endDate-13 .. endDate-7]` | `sleep_records` | `hours` | `null` when zero sleep logs exist in prior block |
