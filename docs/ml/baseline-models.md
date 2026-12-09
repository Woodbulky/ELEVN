# ELEVN — Reference Baseline Models

Before any supervised ML algorithm (`ridge_regression`, `weighted_knn`) is considered for limited athlete-facing display, it must consistently outperform **all 6 deterministic baselines** computed strictly on expanding prior training slices `rows[0..i-1]` via `predictWithBaseline` ([../../src/services/ml/models.ts](../../src/services/ml/models.ts)).

---

## Baseline Catalog (`6` Reference Predictors)

| Algorithm ID | Display Name | Formula (`trainRows = rows[0..i-1]`) | When It Typically Wins |
|---|---|---|---|
| `historical_mean` | Historical Mean Baseline | $\bar{y}_{0..i-1} = \frac{1}{i} \sum_{k=0}^{i-1} y_k$ | Stationary noisy series (`stable_noise`) and small cohorts (`n < 12`) |
| `historical_median` | Historical Median Baseline | $50\text{th}$ percentile of sorted $y_{0..i-1}$ | Skewed series with sporadic outliers (`outliers_present` bowling economy) |
| `recent_observation` | Most Recent Match Baseline | $y_{i-1}$ | Stepwise level shifts (`regime_shift`) and strong non-stationary drifts |
| `rolling_5_mean` | Rolling 5-Observation Mean | Mean of last $\min(5, i)$ observations $y_{\max(0,i-5)..i-1}$ | Short-term tactical form windows (`DEMO_1` bowling economy & batting) |
| `ewma_0_3` | EWMA ($\alpha = 0.3$) Baseline | $E_t = 0.3 y_t + 0.7 E_{t-1}$ initialized at $y_0$ | Smoothly evolving workload/form series discounting distant observations |
| `contextual_baseline` | Contextual Historical Mean | Mean over matching `contextSignature` subset of `trainRows` (falling back to overall mean if subset empty) | Primary default comparator across matched Cricket format/ball/pitch cohorts |

---

## Why Baselines Matter in ELEVN

Empirical verification on live `elevn.db` proves that `historical_mean` (`28.867` vs `Ridge 36.431` runs on `REAL` athlete) and `rolling_5_mean` (`1.803` vs `Ridge 3.69` economy on `DEMO` athlete) outperform regularized regression and KNN across small sports cohorts. ELEVN surfaces those baseline errors transparently instead of hiding poor ML performance.
