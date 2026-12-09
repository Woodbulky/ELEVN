# ELEVN — Chronological Walk-Forward Evaluation Strategy

Implemented by `evaluateTargetChronologically` and `computeRegressionMetrics` in [../../src/services/ml/models.ts](../../src/services/ml/models.ts).

---

## 1. Expanding-Window Walk-Forward Protocol

Random $K$-fold cross-validation leaks future athlete form and wellness state into earlier matches and is **prohibited** in ELEVN.

- **Warm-up Floor:** `minTrain = Math.max(4, Math.min(Math.floor(n * 0.5), 10))`.
- **Iteration `i = minTrain .. n - 1`:**
  1. Fit all 6 baselines on `rows[0..i-1]`, predict `rows[i]`.
  2. Fit `fitNumericPreprocessor(rows[0..i-1], featureKeys, 'zscore')` strictly on past rows.
  3. Transform `rows[0..i-1]` and `[rows[i]]` using the fitted past spec only.
  4. Fit `fitRidgeModel` (`lambda = 1.5`) and `predictWeightedKnn` strictly on `rows[0..i-1]`, score `rows[i]`.
  5. Record out-of-sample residual $r_i = y_i - \hat{y}_i$ and $|r_i|$.
- **Minimum Test Steps:** Targets with `< 3` out-of-sample steps short-circuit cleanly to suppressed baseline summaries.

---

## 2. Multi-Metric Regression Scoring (`MLEvaluationMetrics`)

| Metric | Symbol / Property | Exact Definition Across Out-of-Sample Steps ($m = \text{evaluatedCount}$) |
|---|---|---|
| **MAE** | `mae` | Mean absolute error $\frac{1}{m}\sum |y_i - \hat{y}_i|$ (primary model selection metric) |
| **RMSE** | `rmse` | Root mean squared error $\sqrt{\frac{1}{m}\sum (y_i - \hat{y}_i)^2}$ (penalizes large errors) |
| **MedAE** | `medAe` | Median ($50\text{th}$ percentile) of absolute errors $|r_i|$ |
| **Mean Bias** | `meanBias` | Mean signed prediction offset $\frac{1}{m}\sum (\hat{y}_i - y_i)$ |
| **$R^2$ Out-of-Sample** | `rSquared` | $1 - \frac{\sum (y_i - \hat{y}_i)^2}{\sum (y_i - \bar{y})^2}$ (`null` if total variance $\le 10^{-8}$) |
| **Empirical 80% Width** | `empiricalInterval80Width` | Residual spread $q_{90}(r) - q_{10}(r)$ when `m >= 8` |
| **Empirical 80% Coverage** | `empiricalCoverage80Pct` | Share of out-of-sample actuals inside empirical $[q_{10}, q_{90}]$ residual band |
