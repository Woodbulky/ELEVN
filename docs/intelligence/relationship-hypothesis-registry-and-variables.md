# Relationship Hypothesis Registry & Variable Dictionary (`registry.ts`)

> **Source Module:** [src/services/relationships/registry.ts](../../src/services/relationships/registry.ts)  
> **Calculation Version:** `RELATIONSHIP_CALCULATION_VERSION = 'elevn-rel-v2.0.0'`

---

## 1. Centralized Variable Dictionary (`RELATIONSHIP_VARIABLE_DICTIONARY`)

All relationship variables inherit exact units and denominator protections from [docs/metric-dictionary.md](../metric-dictionary.md):

- **Pre-Event Predictors:** `previous_night_sleep_hours` (`hours`), `sleep_schedule_sd_7d` (`hours SD`, requires `>= 4` sleep logs over `[T-7..T-1]`), `morning_energy_1_10` (`1-10` subjective check-in), `rolling_7d_batting_duration_min` (`min`), `rolling_7d_cricket_load_au` (`AU = min * RPE`), `rolling_14d_cricket_sessions_count` (`sessions`), `rolling_7d_physical_load_au` (`AU`), `daily_physical_load_au` (`AU`), `daily_recorded_protein_g` (`g/day`, **gated by `>= 50%` nutrition logging completeness**), `training_consistency_14d_days` (`active days`), `prev_day_training_load_au` (`AU`).
- **Measured Outcomes:** `batting_strike_rate` (`Runs / Balls * 100`, non-zero balls faced), `batting_runs` (`runs`), `bowling_economy` (`RunsConceded / (LegalBalls / 6)`, cricket base-6 via `oversToBalls`, minimum `1.0` over), `running_pace_min_km` (`min/km`, requires `>= 500m`), `training_session_rpe` (`1-10` on rated sessions), `next_day_fatigue_1_10` (`1-10` at `D + 1`).

**Missing Data Invariants:**
1. Unlogged sleep, nutrition, or morning recovery records remain missing (`excludedMissingFactorCount`) — **never zero-filled**.
2. Unrated training sessions (`rpe = null`) count toward duration/consistency, remain excluded from RPE-weighted AU load (`excludedUnratedLoadCount`), and are never treated as `0 AU`.

---

## 2. Supported Hypothesis Categories (`A–G`) & Catalog (`RELATIONSHIP_HYPOTHESIS_REGISTRY`)

| Category | Code | Hypotheses Implemented in Registry |
|---|---|---|
| **Cricket Training & Performance** | `A` | `hyp_batting_training_dur_vs_sr` (7d batting min -> SR), `hyp_cricket_load_vs_bowling_econ` (7d cricket load -> Econ), `hyp_cricket_freq_vs_batting_runs` (14d sessions -> Runs) |
| **Physical Training & Cricket** | `B` | `hyp_phys_load_vs_batting_sr` (7d physical load -> SR), `hyp_phys_load_vs_bowling_econ` (7d physical load -> Econ) |
| **Recovery & Performance** | `C` | `hyp_sleep_batting_sr` (sleep -> SR), `hyp_sleep_batting_runs` (sleep -> Runs), `hyp_sleep_bowling_econ` (sleep -> Econ), `hyp_sleep_consistency_running_pace` (7d sleep timing SD -> Pace), `hyp_morning_energy_rpe` (energy -> SRPE), `hyp_phys_load_next_day_fatigue` (daily load D -> D+1 fatigue) |
| **Nutrition & Performance** | `D` | `hyp_protein_vs_running_pace` (prior-day protein -> running pace, strictly blocked `< 50%` completeness) |
| **Training Consistency & Load** | `E` | `hyp_training_consistency_vs_batting_runs` (14d active days -> Runs) |
| **Athlete Context Stratification** | `F` | Evaluated across isolated cricket context signatures (`bundle.contextStratifications.battingByContext`, `bowlingByContext`) |
| **Development & Preparation** | `G` | `hyp_goal_training_vs_progress` (`exploratory_lag`: pre-match lag load -> SR) |
