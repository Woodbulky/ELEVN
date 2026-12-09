# ELEVN — Machine Learning Strategy & Layer 3 Architecture

> **Status:** Operational Layer 3 ML Foundation (`src/services/ml/`), integrated read-only with SSR `/insights`, authenticated `/api/ml`, and Groq conversational grounding (`src/services/intelligence/question-evidence.ts`). Real-athlete forecasts remain conservatively suppressed (`BASELINE_ONLY` / `INSUFFICIENT_DATA`) until per-context sample thresholds (`n >= 18`) and out-of-sample walk-forward superiority gates pass.

---

## 1. Position Inside ELEVN's 4-Layer Intelligence Stack

| Layer | Question Answered | Core Implementation | Key Principle |
|---|---|---|---|
| **Layer 1 · Descriptive** | What happened? | `src/engines/*`, `src/services/reporting/*` | Exact historical counts, averages, base-6 overs, `AU` loads |
| **Layer 2 · Diagnostic & Exploratory** | What baselines, patterns, and correlations exist? | `personal-baseline-engine.ts`, `performance-relationships.ts`, `comparable-sessions.ts` | Personal `7d`/`14d`/`28d` EWMA baselines + non-causal $r$/$\rho$ |
| **Layer 3 · Machine Learning & Predictive** | What future outcomes or unusual deviations can be supported out-of-sample? | `src/services/ml/*` | Strictly causal `date < T` datasets, baseline competition, conservative eligibility suppression |
| **Layer 4 · Decision Support & Explanation** | What should the athlete review or prioritize next? | `recommendation-engine.ts`, `question-evidence.ts`, `chat-service.ts` (`openai/gpt-oss-120b`) | Groq narrates only deterministic/validated metrics; never estimates statistics itself |

---

## 2. Technology Selection (`ADR-016` — Pure TypeScript In-Process Engine)

- **Chosen Architecture:** Pure deterministic TypeScript in-process under `src/services/ml/` (`dataset-builder.ts`, `preprocessing.ts`, `models.ts`, `anomaly-detector.ts`, `registry-and-monitoring.ts`, `synthetic.ts`) with **zero external runtime dependencies** (no Python microservice, TensorFlow, PyTorch, MLflow server, or Redis).
- **Selected Algorithms:**
  - `fitRidgeModel` (`L2` regularized multivariate OLS via Gaussian elimination, penalty `lambda = 1.5` on standardized predictors, intercept unpenalized)
  - `predictWeightedKnn` (Distance-weighted $K$-nearest neighbors on train-only standardized vectors)
  - **6 Reference Baselines:** `historical_mean`, `historical_median`, `recent_observation`, `rolling_5_mean`, `ewma_0_3`, `contextual_baseline`
  - **Anomaly Detection:** Chronological robust bounds (`MAD * 1.4826` + `IQR` gating requiring `n >= 5` prior observations)
- **Rejected Algorithms for V1 Data Volumes:** Deep neural networks / Transformers and Gradient Boosted Decision Trees (variance explosion and severe overfitting risk on single-athlete match cohorts with `< 50` observations).

---

## 3. Use Case Evaluation Classification

| Use Case | Athlete Problem | Target / Scope | Min Data Practical Floor | Classification Status |
|---|---|---|---|---|
| **A. Short-Term Performance Estimation** | Expected next-innings runs, batting SR, bowling economy inside matched context | `batting_runs_next_innings`, `batting_sr_next_innings`, `bowling_economy_next_match` | `n >= 18` in 1 homogeneous context + `>= 8` walk-forward steps | **Operational (`VALIDATED` only when proven out-of-sample; currently `BASELINE_ONLY` on sparse real data)** |
| **B. Training Workload Forecasting** | Weekly `AU` workload consistency estimation | `training_weekly_load_au` | `n >= 18` rated 7-day blocks | **Operational (Suppressed `INSUFFICIENT_DATA` / `BASELINE_ONLY` until >=18 blocks)** |
| **C. Similarity-Based Nearest Analogues** | Find past matches with closest pre-match load/sleep/form state | Top-3 weighted KNN neighbors (`supportingNeighbors`) | `n >= 6` comparable prior observations | **Operational inside Registry & Qualified Output** |
| **D. Robust Personal Anomaly Detection** | Highlight unusual matches, workload spikes, or short/long sleep nights neutrally | Batting runs, bowling economy, rated session `AU`, sleep duration | `n >= 5` strictly prior chronological rows | **Operational (`detectPersonalAnomalies`)** |
| **E. Longitudinal Athlete Trajectory Modeling** | Multi-season developmental curve & readiness transitions | Multi-season longitudinal trajectories | Multi-month complete cross-domain series | **Deferred to Prompt 42** |

---

## 4. Related References
- [data-readiness.md](./data-readiness.md) · [dataset-architecture.md](./dataset-architecture.md) · [feature-dictionary.md](./feature-dictionary.md) · [model-eligibility.md](./model-eligibility.md) · [../decisions/README.md](../decisions/README.md) (`ADR-016`)
