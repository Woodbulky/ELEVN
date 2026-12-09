# Baseline Evolution, Trends & Performance Consistency

> **Implementation:** [src/services/longitudinal/analytics.ts](../../src/services/longitudinal/analytics.ts) (`computeBaselineEvolution`, `classifyLongitudinalTrend`, `computeSeriesConsistency`, `identifyDevelopmentPhases`)

---

## 1. Chronological Baseline Evolution

`computeBaselineEvolution` avoids recalculating static career averages over mixed contexts or leaking future records into earlier periods:

- **Context Isolation:** Operates strictly inside the athlete's dominant matched context (`contextSignature = format|ballType|environment|pitchType`).
- **Epoch Partitioning:** Requires `n >= 6` valid observations (`6–11` -> 2 non-overlapping chronological halves; `>= 12` -> 3 chronological epochs).
- **Per-Epoch Metrics:** Computes mean, median, sample SD, and EWMA ($\alpha = 0.3$) strictly inside each epoch's bounded observations.
- **Meaningful Shift Rule:** Sets `meaningfulShift = true` only when both earliest and latest epochs have `sampleSize >= 3` and $|\Delta| \ge \max(0.5 \cdot \max(\text{SD}_{\text{early}}, \text{SD}_{\text{recent}}), \tau_{\text{floor}})$ (`4` runs for batting score, `10` SR points, `0.75` runs/over for bowling economy).

---

## 2. Polarity-Aware Trend Classification (`classifyLongitudinalTrend`)

Trends require `n >= 3` comparable observations (never labeling 2 points as an established trend; returns `'insufficient_evidence'` for `n < 3`):

1. **Context Guard:** Incompatible contexts return `'not_comparable'`.
2. **Neutral Metrics (`higherIsBetter === null`):** Increasing training load or body weight is classified as `'relatively_stable'` or `'highly_variable'` — never automatically `'improving'` or `'declining'`.
3. **Directional Metrics:** Compares half-split mean shift against practical threshold $\max(0.28 \cdot \text{robustSpread}, 0.05 \cdot |\mu_{\text{early}}|)$ combined with OLS slope sign agreement:
   - `higherIsBetter = true` (runs, strike rate): positive shift + slope -> `'improving'`.
   - `higherIsBetter = false` (bowling economy, running pace min/km, sprint duration): negative shift + slope -> `'improving'`; upward shift -> `'declining'`.
   - Disagreement or high spread ($\text{CV}_{\text{robust}} > 50\%$, $n \ge 4$) -> `'highly_variable'`.

---

## 3. Consistency Modeling (`computeSeriesConsistency`)

Tracks dispersion independently of quality using chronological observations:

- **Dispersion Statistics:** Mean, Median, Sample SD, Median Absolute Deviation (`MAD`), and Interquartile Range (`IQR = P75 - P25`).
- **Guarded Coefficient of Variation (`cvPct`):** Calculated strictly when `allowCv !== false`, `n >= 3`, no negative values exist, and `mean >= 0.5`. Near-zero or signed metrics always set `cvPct = null` with explicit limitation disclosure.
- **Spread Shift (`n >= 6`):** Early vs. recent half SD comparison classifies `'more_consistent'` ($r_{\text{sd}} < 0.78 \cdot e_{\text{sd}}$), `'less_consistent'` ($r_{\text{sd}} > 1.25 \cdot e_{\text{sd}}$), or `'stable'`.

---

## 4. Development Phase Segmentation (`identifyDevelopmentPhases`)

Partitions athlete history cleanly into interpretable chronological periods (`initial_collection`, `stable_performance`, `improving_performance`, `declining_performance`, `high_variability`, `increased_training`, `reduced_training`, `role_transition`) based purely on observed match/training counts and delta rules. Phases describe **what changed**, never causal claims (such as assuming reduced volume implies injury or burnout), and allow athletes to attach optional persisted context notes (`athleteContextNote`).
