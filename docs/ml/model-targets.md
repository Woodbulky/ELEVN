# ELEVN — ML Prediction Targets & Context Rules

Canonical registry exported by `ML_TARGET_DEFINITIONS` in [../../src/services/ml/dataset-builder.ts](../../src/services/ml/dataset-builder.ts). All 4 targets operate inside one homogeneous dominant context cohort unless explicitly grouped for side-by-side comparison.

---

## Supported V1 Targets

| Target ID | Label & Unit | Valid Observation Rule & Exclusions | Predictor Feature Subset | Min Thresholds (`Base / Exp / Val / Steps`) | Known Domain Limitations |
|---|---|---|---|---|---|
| `batting_runs_next_innings` | **Runs Scored (Comparable Next Innings)** (`runs`) | Active batting row inside dominant `buildCricketContextIdentity` cohort; excludes `Did Not Bat`, zero-ball retirements, and cross-context formats/ball types | `pre_match_recent3_runs_mean`, `pre_match_recent3_sr_mean`, `pre_match_hist_runs_ewma`, `pre_match_load_7d`, `pre_match_sleep_7d_mean`, `pre_match_days_since_last` | `6` / `12` / `18` / `8` | Excludes match entry situation, pitch wear, and opposition bowling strength |
| `batting_sr_next_innings` | **Batting Strike Rate (Comparable Next Innings)** (`runs_per_100_balls`) | Active batting row inside dominant cohort with `balls >= 5`; excludes `Did Not Bat` & `< 5` ball cameos | `pre_match_recent3_sr_mean`, `pre_match_hist_sr_ewma`, `pre_match_load_7d`, `pre_match_cricket_freq_14d`, `pre_match_sleep_7d_mean`, `pre_match_days_since_last` | `6` / `12` / `18` / `8` | Excludes tactical match phase (powerplay vs chase requirement) |
| `bowling_economy_next_match` | **Bowling Economy (Comparable Next Spell)** (`runs_per_over`) | Active bowling spell inside dominant cohort with `oversToBalls(overs) >= 6` (`>= 1.0` over); base-6 deliveries only | `pre_match_recent3_econ`, `pre_match_hist_econ_ewma`, `pre_match_load_7d`, `pre_match_cricket_freq_14d`, `pre_match_sleep_7d_mean`, `pre_match_days_since_last` | `6` / `12` / `18` / `8` | Unmodeled fielding drop catches, dew, and boundary dimensions |
| `training_weekly_load_au` | **Weekly Training Workload Consistency** (`AU`) | Non-overlapping chronological 7-day blocks with `>= 1` rated session (`rpe != null`); excludes unrated sessions cleanly | `pre_week_load_au`, `pre_week_session_count`, `pre_week_sleep_mean` | `6` / `12` / `18` / `8` | Descriptive workload consistency estimate only — never an injury-risk forecast |

---

## Improvement Gate Requirement
Every target currently enforces `requiredMaeImprovementRatio: 0.05` (`>= 5%` lower out-of-sample MAE than the best simple chronological baseline) plus out-of-sample $R^2 \ge 0.15$ before receiving `VALIDATED_FOR_LIMITED_USE`.
