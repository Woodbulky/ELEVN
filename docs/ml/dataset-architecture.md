# ELEVN — ML Dataset Construction & Anti-Leakage Architecture

Implemented in [../../src/services/ml/dataset-builder.ts](../../src/services/ml/dataset-builder.ts) and [../../src/services/ml/preprocessing.ts](../../src/services/ml/preprocessing.ts).

---

## 1. End-to-End Dataset Pipeline

```mermaid
flowchart TD
    RAW["Scoped SQLite Read (athleteId + dataClass IN REAL|DEMO + recordStatus='active')"]
    FILT["Context Filtering & Domain Exclusions (DNB, <5 balls batting, <1.0 ov bowling, null RPE for AU)"]
    SORT["Chronological Ascending Sort (date ASC, id ASC)"]
    CUTOFF["Strict Pre-Target Cutoff: Features computed ONLY from date < targetDate"]
    WATER["SHA-256 Dataset Watermark Fingerprint"]
    SPLIT["Expanding-Window Chronological Split (train = 0..i-1, eval = i)"]
    PREP["Train-Slice-Only fitNumericPreprocessor (Drop >65% Missing / Zero-Var, Impute Train Median)"]
    MODEL["Evaluate 6 Baselines + Ridge (L2) + Weighted KNN Strictly Out-of-Sample"]
    RAW --> FILT --> SORT --> CUTOFF --> WATER --> SPLIT --> PREP --> MODEL
```

---

## 2. Strict Leakage Prevention Rules

1. **Temporal Boundary (`date < targetDate`):** Match feature helpers (`computePreDateWindowLoad`, `computePreDateSleepFeatures`, `priorMatchesAny`) inspect strictly earlier calendar dates (`date <= T-1`). Matches occurring on the same date $T$ or any future date $> T$ cannot leak runs, strike rate, sleep, or load into row $T$'s features. Upcoming forecasts use `buildNextHorizonQueryRow`, computing features over completed records $\le \text{referenceDate}$ without self-matching historical target rows.
2. **Weekly Training Block Alignment (`training_weekly_load_au`):** Partitions active sessions into consecutive non-overlapping 7-day blocks anchored chronologically (`[endDate-6 .. endDate]`), with prior features (`pre_week_load_au`, `pre_week_session_count`, `pre_week_sleep_mean`) computed strictly over the exact preceding 7-day calendar window (`[blk.start - 7 .. blk.start - 1]`) so gap weeks never borrow stale blocks from 2+ weeks prior.
3. **Train-Slice-Only Preprocessing (`fitNumericPreprocessor`):** Mean, standard deviation, median, IQR, min, max, and missing rates are fitted **only on `rows[0..i-1]`** inside each walk-forward iteration $i$ before calling `transformWithPreprocessor([rows[i]], spec)`. Evaluation and future rows never influence scaling parameters or medians.
4. **No Silent Zero Replacement:** Unrecorded sleep (`pre_match_sleep_7d_mean = null`), unrated session load (`pre_match_load_7d = null`), and missing prior form remain `null` with explicit binary `missingIndicators[key] = 1`.
5. **Automatic Sparse & Zero-Variance Pruning:** `transformWithPreprocessor` drops any feature whose `missingRateTrain > 0.65` (missing in $> 65\%$ of training slice) or whose variance is $\le 10^{-6}$ (`stdDev <= 1e-6`), preventing rank-deficient linear fits without leaking test distribution structure.

---

## 3. Classification & Ownership Isolation

- `buildTemporalTargetDataset` invokes `assertAnalyticsDataClass(source.dataClass)`, throwing immediately on `'TEST'` or `'UNKNOWN'`.
- All input collections (`matches`, `battingPerformances`, `bowlingPerformances`, `activitySessions`, `sleepRecords`) filter strictly by `record.athleteId === source.athleteId && record.dataClass === source.dataClass && record.recordStatus === 'active'`.
- Every `MLDatasetRow` carries `sourceRecordId`, `sourceTable`, `contextSignature`, and `provenanceNote` for full audit traceability.
