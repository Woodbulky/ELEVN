# ELEVN — ML Drift Detection, Invalidation & Monitoring

Implemented in [../../src/services/ml/registry-and-monitoring.ts](../../src/services/ml/registry-and-monitoring.ts), [../../src/services/ml/models.ts](../../src/services/ml/models.ts), and [../../src/services/ml/anomaly-detector.ts](../../src/services/ml/anomaly-detector.ts).

---

## 1. Watermark-Driven Invalidation & Deduplication

1. Every bundle computes a deterministic SHA-256 `datasetWatermark` from scoped active `matches`, `batting_performances`, `bowling_performances`, `activity_sessions`, and `sleep_records` IDs plus timestamps/metrics.
2. Persisted snapshots store `dedupeKey = ML_EVAL|<athleteId>|<dataClass>|<watermark>` inside `intelligence_jobs`.
3. Repeating an evaluation when records are unchanged skips redundant writes cleanly (`deduped: true`, `cacheStatus: 'loaded_from_registry'`).
4. Adding, editing, or archiving any match/batting/bowling/training/sleep row changes the watermark, automatically marking stale snapshots obsolete cleanly on next SSR read (`cacheStatus: 'recomputed_after_invalidation'`) and queuing/storing a fresh version via `POST /api/ml` (sync or `{ async: true }` queued `ml_eval` background job with exponential retry backoff).

---

## 2. Error Degradation & Automatic Drift Downgrade

During chronological walk-forward scoring, if `evaluatedCount >= 8` and candidate ML's most recent 5 out-of-sample errors (`recent5Mae`) degrade markedly beyond both relative and scale-adjusted floors:

$$\text{recent5Mae} > \max(\text{candidateMae} \times 1.45,\; \text{candidateMae} + 0.35 \cdot \sigma_y)$$

the model is flagged automatically:
- `driftDetected = true`
- `eligibilityStatus = 'DISABLED'`
- `lifecycleStatus = 'disabled'`
- `selectedAlgorithm` falls back safely to `bestBaselineId`, and `prediction.suppressed = true`.

---

## 3. Chronological Robust Anomaly Monitoring (`detectPersonalAnomalies`)

Scans recent active observations (`batting_runs`, `bowling_economy`, rated `training_load` `AU`, `sleep_duration`) strictly against **prior** chronological observations (`validPrior.length >= 5`, `date < observationDate`) using hybrid bounds:

- $\text{scaledMAD} = 1.4826 \times \text{median}(|x_j - \text{median}(x)|)$
- Flags only if outside `[min(P25 - 1.5·IQR, median - 2.5·scaledMAD), max(P75 + 1.5·IQR, median + 2.5·scaledMAD)]` **and** $|\text{robustZ}| \ge 2.2$.
- Categorizes anomalies strictly as `'higher_than_usual'` or `'lower_than_usual'` for contextual athlete reflection without clinical claims.

---

## 4. Per-Target Monitoring Summary (`MLModelMonitoringSummary`)

`evaluateTargetChronologically` attaches a bounded `monitoring` summary to each `MLModelRegistryEntry` capturing:
- **`recentEvaluations`:** Up to the last `5` out-of-sample walk-forward records (`predictionDate`, `sourceRecordId`, `predictedValue`, `actualValue`, `absError`, `residual`, paired `baselinePredictedValue`/`baselineAbsError`, `modelVersion`, `contextLabel`).
- **`errorTrend` & Half-Split MAE:** `'improving' | 'stable' | 'worsening' | 'insufficient_steps'` comparing `earlyHalfMae` vs `recentHalfMae` when `evaluatedCount >= 6`.
- **`featureAvailabilityDeltaPct` & `targetDistributionShift`:** Tracks changes in non-null predictor completeness and target mean/SD between the early half and recent half of historical rows.
