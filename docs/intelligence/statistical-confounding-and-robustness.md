# Statistical Methods, Confounding & Robustness Audits

> **Source Modules:** [src/services/relationships/stats.ts](../../src/services/relationships/stats.ts), [src/services/relationships/engine.ts](../../src/services/relationships/engine.ts)

---

## 1. Bivariate, Descriptive & Ordinal Correlation Suite

1. **Pearson `r` & Simple OLS:** Computed via existing `computePearsonCorrelationDetailed` and `computeSimpleLinearRegression` (`statistical-relations.ts`). Constant vectors (`sd <= 1e-9`) are rejected cleanly (`NOT_EVALUABLE`, never coerced to `0` or `NaN`).
2. **Spearman Rank `ρ` & Tie-Corrected Kendall `τb` (`computeKendallTauB`):** Captures monotonic nonlinear associations and ordinal `1–10` scales (`morning_energy_1_10`, `next_day_fatigue_1_10`). Kendall's `τb` accounts for X/Y ties in denominator and computes asymptotic variance for normal two-tailed `p`.
3. **Quantile Grouped Comparison (`computeDescriptiveGroupedSummary`):** Splits matched pairs into tertiles (`Q1`/`Q2`/`Q3`, when `n >= 9`) or median halves (`4 <= n < 9`) reporting Mean, Median, MAD, and IQR per bucket. Includes an explicit **40/60 quantile split sensitivity check** so cut-point fragility is disclosed alongside non-monotonic U-shaped patterns.

---

## 2. Multiple Comparisons Control (`applyMultipleComparisonAdjustments`)

Hypotheses are grouped by `analysisFamily` (`planned_primary` vs. `exploratory_lag`) and multi-lag explorations:
- **Holm-Bonferroni Step-Down (`holmAdjustedPValue`):** Controls family-wise error rate conservatively (`min(1, max_prev, (m - i) * p_(i))`).
- **Benjamini-Hochberg Step-Up FDR (`fdrAdjustedPValue`):** Controls false discovery proportion across related hypotheses (`min_after(m / (i + 1) * p_(i))`).

---

## 3. Confounding, Leave-One-Out Robustness & Chronological Stability

- **Cross-Context Confounding Audit (`confoundingAudit`):** Compares the pooled cross-context Pearson `r` (when `>= 6` pooled pairs span multiple incompatible contexts) against the context-stratified estimate (`withinR`). When `|pooledCrossContextR| >= 0.25` flips sign or collapses (`< 0.15`) inside the isolated context (Simpson's paradox), `directionReversedOrCollapsedWhenStratified` flags a **Confounder Alert** and blocks promotion to `SUPPORTED` or `ROBUST`. Also integrates `roleTransitionObserved` from the Longitudinal Athlete Model.
- **Leave-One-Out (LOO) Sensitivity (`computeLeaveOneOutSensitivity`):** Recomputes Pearson `r` after leaving out each aligned observation (`n >= 5`). Marks `outlier_driven` if a single session flips correlation direction or collapses `|r| >= 0.30` to `< 0.15`, and `moderately_sensitive` if `max |Δr| >= 0.20`. **Valid athlete outliers are never deleted silently** to boost correlation metrics.
- **Chronological Stability (`stabilityResults`):** Splits aligned pairs (`n >= 8`) into Early Half vs. Recent Half chronologies, flagging `shifted` if sign flips (`|r| >= 0.25`) or `|r_early - r_recent| >= 0.55`, or `divergent_context` across role transitions.

---

## 4. Constrained Multivariable Analysis (`solveMultivariableRegression`)

Inspects whether sleep duration and pre-match cricket/physical training loads retain partial associations with `batting_strike_rate` or `bowling_economy` inside the dominant context:
- **Strict Sample Suppression:** Automatically suppressed below `max(10, 4 * p)` complete rows or `< 2` non-constant predictors.
- **VIF & Regularization:** Computes per-predictor Variance Inflation Factors (`VIF`). Switches from `ols_standardized` to `ridge_l2_stabilized` (`λ = 0.5`) whenever `maxVif >= 5` or `n < 6 * p`.
- **No Causal Elevation:** Reports standardized `β`, raw slopes, `R²`, `adj. R²`, `RMSE`, and `maxVif` explicitly as observational partial slopes rather than intervention effects.
