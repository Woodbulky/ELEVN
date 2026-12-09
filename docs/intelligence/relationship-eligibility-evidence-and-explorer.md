# Relationship Eligibility, Prioritization, Evidence Schema & Explorer UI

> **Source Modules:** [src/services/relationships/engine.ts](../../src/services/relationships/engine.ts), [src/services/relationships/service.ts](../../src/services/relationships/service.ts), [src/app/api/analytics/relationships/route.ts](../../src/app/api/analytics/relationships/route.ts), [src/components/relationships/RelationshipExplorerClient.tsx](../../src/components/relationships/RelationshipExplorerClient.tsx)

---

## 1. Five-Tier Relationship Eligibility Framework

Distinct from product confidence scores and ML model eligibility (`src/services/ml/`), contextual relationship evidence uses 5 transparent historical tiers:

| Status | Eligibility Gates | Product Treatment |
|---|---|---|
| **`NOT_EVALUABLE`** | Blocked prerequisite (e.g., `< 50%` nutrition completeness), `0` candidate events, or constant zero-variance vector | Suppressed with exact blocking rationale |
| **`INSUFFICIENT_EVIDENCE`** | Paired sample `n < minPairedObservations` (`< 5`) | Displayed in readiness audit only; coefficients `null` |
| **`EXPLORATORY_PATTERN`** | Evaluated (`n >= 5`), but fails `n >= 8`, practical significance, FDR bound (`<= 0.25`), or flagged `outlier_driven` / Simpson-confounded / `exploratory_lag` | Labeled explicitly exploratory; **linear fit line hidden** in scatter plot |
| **`SUPPORTED_HISTORICAL_ASSOCIATION`** | `n >= 8`, meets practical significance (`|r| >= minAbsEffectR` or extreme quantile delta), FDR `<= 0.25`, not `outlier_driven`, not Simpson-confounded, `planned_primary` | Athlete-facing supported association (`low`/`moderate` confidence) |
| **`ROBUST_HISTORICAL_ASSOCIATION`** | `n >= 12`, `|r| >= 0.35`, FDR `<= 0.10`, Pearson/Spearman directional agreement, LOO `robust`, `consistent` stability across early vs. recent halves, low/moderate selection bias | Highest-priority historical association (`high` confidence); still non-causal |

---

## 2. Prioritization & Prompt 44 Input Briefs

Prioritization scores rank hypotheses by **evidence strength + practical significance + athlete development priority alignment + active goal alignment + factor completeness** — never sorting naively by raw `|r|`. Eligible findings emit compact `Prompt44RecommendationInputBrief` objects mapping context, observation summary, aligned goal ID, monitoring metric, and mandatory non-causation caveats for future recommendation orchestration.

---

## 3. Explorer UI, API & Knowledge Base History

- **Explorer UI (`/performance?view=relationships`):** `<RelationshipExplorerClient />` embeds cleanly inside the existing `/performance` tabbed workspace (zero top-level navigation bloat) with Category `A–G` / Predictor / Outcome / Eligibility filters, Exploratory Multi-Lag runner, custom Fieldbook SVG Scatter Plot (with automatic OLS trend-line suppression below `SUPPORTED`), Quantile Group bars, LOO/Confounding/Stability/Same-Day audit cards, Category `F` Context Stratification tables, Multivariable OLS/Ridge cards, and Watermark KB Snapshots history.
- **API & Queue:** `GET /api/analytics/relationships` filters by cricket context, `categoryCode`, `effectiveAt`, `includeExploratoryLags`, and `includeMultivariable`; `POST /api/analytics/relationships` evaluates & persists watermarked KB runs synchronously (`200`) or queues `relationship_eval` (`202`) via `triggers.ts`.

---

## 4. Synthetic Verification Matrix (`synthetic.ts` & `contextual-relationships.test.ts`)

Verified across **14 deterministic fixed-seed scenarios** (`generateSyntheticRelationshipScenario`): `positive_linear`, `negative_linear`, `no_relationship`, `nonlinear_u_curve`, `confounded_context_simpson`, `outlier_driven`, `lagged_7d_response`, `regime_changing_relationship`, `missing_selection_bias`, `insufficient_data`, `constant_variables`, `multiple_comparisons_noise`, `temporal_leakage_probe`, and `role_transition_incompatible`. Synthetic records remain isolated strictly in unit/integration tests and never enter production athlete analytics.
