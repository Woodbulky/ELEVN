# ELEVN — Model Registry, Versioning & Proposed Future Schema

Implemented in [../../src/services/ml/registry-and-monitoring.ts](../../src/services/ml/registry-and-monitoring.ts) and exposed through [../../src/app/api/ml/route.ts](../../src/app/api/ml/route.ts).

---

## 1. Active V1 Persistence Strategy (Zero Destructive Migrations)

In compliance with schema-preservation invariants (`elevn.db` remains cleanly at **26 tables**), versioned ML evaluation snapshots currently persist inside the existing SQLite `intelligence_jobs` table using strict athlete scoping and SHA-256 dataset watermarking:

- **`targetDomain`:** `'ml_foundation'`
- **`eventName`:** `'ml.evaluate'`
- **`triggerType`:** `'EVENT'`
- **`targetEntityId`:** `watermark` (`sha256` over scoped `matches`, `activity_sessions`, `sleep_records` IDs and `updatedAt` timestamps)
- **`dedupeKey`:** `'ML_EVAL|<athleteId>|<dataClass>|<watermark>'` (guarantees identical datasets return cached snapshot cleanly with `deduped: true` and `cacheStatus: 'loaded_from_registry'`)
- **`payloadJson` / `resultSummaryJson`:** Stores bounded metadata and full `MLFoundationBundle` (feature set version `ml-features-v1.0.0`, code version `elevn-ml-v1.0.0`, per-target `MLModelRegistryEntry` metrics, `MLQualifiedPrediction` states, and `MLAnomalyObservation` rows).
- **Read-Only SSR Safety (`getAthleteMLFoundationBundle`):** Never mutates SQLite during SSR page loads (`/insights`). Compares live `datasetWatermark` against the latest completed `'ml_foundation'` job: if unchanged, returns `loaded_from_registry`; if underlying records changed, recomputes fresh deterministically in memory and labels `cacheStatus: 'recomputed_after_invalidation'`.

---

## 2. Registry Entry Metadata (`MLModelRegistryEntry`)

Every persisted evaluation captures:
`modelId`, `athleteId`, `dataClass`, `targetId`, `selectedAlgorithm`, `candidateEvaluatedAlgorithm`, `modelVersion` (`elevn-ml-v1.0.0`), `featureSetVersion` (`ml-features-v1.0.0`), `datasetFingerprint`, `contextSignature`, `trainingPeriod`, `evaluationPeriod`, `sampleSize`, `evaluatedSteps`, `featureCount`, `preprocessingMethod`, `eligibilityStatus`, `lifecycleStatus`, `bestBaselineId`, `bestBaselineMae`, `selectedModelMae`, `candidateEvaluations`, `driftDetected`, `driftDetail`, `limitations`, and `explainabilityNotes`.

---

## 3. Proposed Future Additive Tables (Pending Project-Owner Approval)

When longitudinal trajectory modeling (Prompt 42+) or cross-season reporting warrants indexed SQL queries over individual prediction steps, apply this **additive-only** migration schema via `runProtectedMigrationSync` inside `src/lib/db/init.ts` (**not applied yet without explicit approval**):

```sql
-- PROPOSED ONLY — PENDING PROJECT-OWNER APPROVAL
CREATE TABLE IF NOT EXISTS ml_model_registry (
  id TEXT PRIMARY KEY,
  athlete_id TEXT NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  data_class TEXT NOT NULL CHECK (data_class IN ('REAL', 'DEMO')),
  target_id TEXT NOT NULL,
  algorithm_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  feature_set_version TEXT NOT NULL,
  dataset_fingerprint TEXT NOT NULL,
  context_signature TEXT NOT NULL,
  eligibility_status TEXT NOT NULL,
  lifecycle_status TEXT NOT NULL,
  sample_size INTEGER NOT NULL,
  evaluated_steps INTEGER NOT NULL,
  best_baseline_mae REAL,
  selected_model_mae REAL,
  artifact_json TEXT NOT NULL,
  trained_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ml_evaluations (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES ml_model_registry(id) ON DELETE CASCADE,
  athlete_id TEXT NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  data_class TEXT NOT NULL CHECK (data_class IN ('REAL', 'DEMO')),
  algorithm_id TEXT NOT NULL,
  mae REAL,
  rmse REAL,
  med_ae REAL,
  mean_bias REAL,
  r_squared REAL,
  coverage_80_pct REAL,
  recent5_mae REAL,
  evaluated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ml_prediction_logs (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES ml_model_registry(id) ON DELETE CASCADE,
  athlete_id TEXT NOT NULL REFERENCES athletes(id) ON DELETE CASCADE,
  data_class TEXT NOT NULL CHECK (data_class IN ('REAL', 'DEMO')),
  target_id TEXT NOT NULL,
  prediction_date TEXT NOT NULL,
  estimated_value REAL,
  range_low REAL,
  range_high REAL,
  suppressed INTEGER NOT NULL DEFAULT 1,
  actual_value REAL,
  resolved_at TEXT,
  created_at TEXT NOT NULL
);
```
