# ELEVN — ML Synthetic Experimentation & Benchmark Results

All experimentation uses the deterministic seeded generator `generateSyntheticMLScenario` ([../../src/services/ml/synthetic.ts](../../src/services/ml/synthetic.ts), `seed = 2026`, `n = 26` matches or `4` for `insufficient_data`, isolated strictly in `DEMO`/memory scope and never written to live `REAL` athlete storage).

---

## Observed 12-Scenario Walk-Forward Benchmark Results

Verified verbatim across `batting_runs_next_innings`, `bowling_economy_next_match`, and `training_weekly_load_au` (`16` out-of-sample steps for `n=26`; `6` steps for weekly workload `n=11`):

| Synthetic Scenario | Target (`batting_runs` / `bowling_econ`) | Eligibility (`Runs` / `Econ`) | Best Baseline MAE (`Runs` / `Econ`) | Ridge MAE (`Runs` / `Econ`) | KNN MAE (`Runs` / `Econ`) | Empirical Observation & Validation Purpose |
|---|---|---|---|---|---|---|
| **`stable_noise`** | Runs / Econ | `BASELINE_ONLY` / `EXPERIMENTAL_MODEL` | `2.334` / `0.211` | `2.482` ($R^2=-0.27$) / `0.191` | `2.676` / `0.186` ($R^2=0.069$) | Rejects noise-chasing; bowling KNN stays `suppressed=true` (`R² < 0.15`) |
| **`improving_trend`** | Runs / Econ | **`VALIDATED`** / `BASELINE_ONLY` | `1.875` / `0.141` | **`1.781` ($R^2=0.925$)** / `0.150` | `3.652` / `0.279` | Ridge validates strong linear batting trajectory (`75%` 80%-coverage) |
| **`declining_trend`** | Runs / Econ | **`VALIDATED`** / `BASELINE_ONLY` | `1.438` / `0.125` | **`1.142` ($R^2=0.959$)** / `0.156` | `3.284` / `0.291` | Ridge tracks downward runs trajectory cleanly; `recent_observation` stays best for econ |
| **`known_linear_relationship`** | Runs / Econ | **`VALIDATED`** / **`VALIDATED`** | `5.438` / `0.609` | `2.788` ($R^2=0.645$) / `0.429` | **`1.782` ($R^2=0.836$)** / **`0.272` ($R^2=0.767$)** | Validates genuine sleep-to-performance linear dependence across both targets (`75%`/`75%` coverage) |
| **`known_nonlinear_relationship`** | Runs / Econ | `BASELINE_ONLY` / `BASELINE_ONLY` | `8.188` / `0.906` | `8.984` / `0.971` | `9.741` / `1.049` | Demonstrates honest limitation: uniform distance across 6 features misses 1D U-curve (`weekly_load` KNN got `MAE=105.3` vs `180` baseline at `n=11`) |
| **`missing_observations`** | Runs / Econ | `BASELINE_ONLY` / `BASELINE_ONLY` | `2.028` / `0.172` | `2.148` / `0.189` | `2.094` / `0.188` | Preserves `null` indicators safely without fabricating `0` metrics |
| **`outliers_present`** | Runs / Econ | **`DISABLED`** / **`DISABLED`** | `6.500` / `0.563` | `6.192` / `0.380` | `6.313` / `0.439` | Detects `3` MAD/IQR anomalies + sets `driftDetected=true`, automatically suppressing forecast |
| **`regime_shift`** | Runs / Econ | `BASELINE_ONLY` / `BASELINE_ONLY` | `3.688` / `0.219` | `9.041` / `0.907` | `5.908` / `0.662` | `recent_observation` adapts immediately after structural step while global OLS lags |
| **`mixed_contexts`** | Runs / Econ (`n=17`) | `BASELINE_ONLY` / `EXPERIMENTAL_MODEL` | `2.444` / `0.181` | `2.364` / `0.167` | `2.715` / `0.213` | Isolates `n=17` dominant cohort (`9` ODI/Tennis rows never mixed into Leather/T20) |
| **`insufficient_data`** | Runs (`n=4`) | **`INSUFFICIENT_DATA`** | `null` | `null` | `null` | Suppresses all evaluation/anomaly computation cleanly (`anomalies=0`) |
| **`constant_target`** | Runs / Econ | `BASELINE_ONLY` | `null` | `null` | `null` | Zero variance (`tVariance < 1e-8`) handled safely without matrix singularity |
| **`deliberate_future_leakage_probe`** | Runs / Econ | **`VALIDATED`** / **`VALIDATED`** | `2.329` / `0.244` | **`1.753` ($R^2=0.230$)** / **`0.188` ($R^2=0.246$)** | `2.067` / `0.230` | Poisoning tail matches/sleep/load yields bit-for-bit identical prior rows & predictions |
