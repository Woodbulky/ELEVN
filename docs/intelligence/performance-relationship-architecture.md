# ELEVN Contextual Performance Relationship Architecture (`elevn-rel-v2.0.0`)

> **Code Entry Points:** [src/services/relationships/types.ts](../../src/services/relationships/types.ts), [src/services/relationships/engine.ts](../../src/services/relationships/engine.ts), [src/services/relationships/service.ts](../../src/services/relationships/service.ts)  
> **UI Surface:** `<RelationshipExplorerClient />` inside `/performance?view=relationships` ([src/app/performance/page.tsx](../../src/app/performance/page.tsx)), Grounded Conversational Intelligence (`/insights`), Section `G` in `loadWorkspace` ([src/services/reporting/workspace.ts](../../src/services/reporting/workspace.ts))

---

## 1. Purpose & Non-Causal Invariant

Prompt 43 extends ELEVN's deterministic relationship layer (`src/services/analytics/performance-relationships.ts`, Cohort KNN `comparable-sessions.ts`, `statistical-relations.ts`) into a unified **Contextual Performance Relationship Engine** (`src/services/relationships/`).

- **Observational Only:** Every correlation coefficient, grouped contrast, regression slope, and multi-lag comparison describes historical co-variation inside isolated match/training contexts. **Statistical association never implies causation.**
- **Backwards Compatibility:** `GET /api/analytics/relationships` retains V1 `data.relationships` unchanged while exposing `data.contextualIntelligence` (`ContextualRelationshipBundle`).
- **Scope & Isolation:** Every query enforces `(athleteId, dataClass IN ('REAL', 'DEMO'), recordStatus = 'active')`, strictly excludes `TEST` / `UNKNOWN` datasets (`HTTP 403`), and isolates causal prediction time windows via `scopeRecordsToEffectiveDate`.

---

## 2. Analytical Pipeline

```mermaid
flowchart TD
  R["Validated Athlete Records (REAL | DEMO, active)"] --> C["Causal Cutoff: date <= effectiveAt (scopeRecordsToEffectiveDate)"]
  C --> CTX["Context Classification (Format · Ball · Pitch · Environment · Role Evolution)"]
  CTX --> ALIGN["Temporal Alignment (factorDate < outcomeDate; same-day excluded cleanly)"]
  ALIGN --> STAT["Stats Engine: Pearson r, Spearman ρ, Tie-Corrected Kendall τb, Quantiles, OLS"]
  STAT --> ROB["Robustness & Bias Audit: LOO Sensitivity · Simpson's Context Check · Stability · Selection Bias"]
  ROB --> MC["Multiplicity Adjustment (Holm-Bonferroni & Benjamini-Hochberg FDR per family)"]
  MC --> ELIG["5-Tier Eligibility Gate (NOT_EVALUABLE .. ROBUST_HISTORICAL_ASSOCIATION)"]
  ELIG --> EXP["Explorer UI + Prompt 44 Brief + KB Snapshot (intelligence_jobs) + Groq Grounding"]
```

---

## 3. Core Architecture Boundaries

- **Layer Separation (No Circular Imports):** `relationships/engine.ts` reuses `computeSeriesConsistency`, `analyzeRoleEvolution`, and `scopeRecordsToEffectiveDate` from `src/services/longitudinal/`. `src/services/longitudinal/*` never imports `src/services/relationships/*`; both are combined at the orchestration edge (`question-evidence.ts`, `reporting/workspace.ts`).
- **Zero-Schema Knowledge Base Persistence (`TD-11`):** Evaluation snapshots persist safely inside `intelligence_jobs` (`targetDomain = 'relationship_kb'`, `dedupeKey = REL_KB|<athleteId>|<dataClass>|<effectiveAt>|<datasetWatermark>`) without touching the frozen `elevn.db` 26-table schema.
- **Query Budget Efficiency:** Inside Conversational Intelligence (`retrieveFreshQuestionEvidence`), `getContextualRelationshipBundle({ ..., includeHistory: false, datasetCache, db, sqlite })` executes **0** extra SQLite queries by reusing `ScopedDatasetCache`.
- **Prompt 44 Preparation (`Prompt44RecommendationInputBrief`):** Eligible findings generate structured monitoring metrics and non-causal advisory briefs (`bundle.prompt44Inputs`) without prescribing workloads or modifying goals automatically.
