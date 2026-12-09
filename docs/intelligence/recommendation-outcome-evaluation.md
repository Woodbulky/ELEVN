# ELEVN — Recommendation Outcome Evaluation & Continuous Athlete Learning (Layer 4 Closed-Loop)

> **Module Root:** `src/services/outcomes/`  
> **UI Surface:** `/insights#outcomes-learning` (`src/components/intelligence/OutcomeIntelligencePanel.tsx`), `/goals`, `/timeline`, `/performance?view=reports` (Section K)  
> **API & Server Actions:** `/api/intelligence/outcomes` (`GET`, `POST`), `src/actions/outcomes.ts`  
> **Background Worker:** `outcome_eval` (`src/services/intelligence/triggers.ts`)

---

## 1. Closed-Loop Architecture

Prompt 45 completes ELEVN's closed-loop performance intelligence cycle:

```
ATHLETE DATA -> ANALYTICS & BASELINES -> LONGITUDINAL MODEL & RELATIONSHIPS
  -> EVIDENCE-BASED RECOMMENDATION -> ATHLETE ACCEPTANCE -> FROZEN EVALUATION PLAN
  -> ACTION IMPLEMENTATION TRACKING -> FOLLOW-UP OBSERVATIONS -> BEFORE/AFTER COMPARISON
  -> CONFOUNDER & CONTEXT AUDIT -> OUTCOME CLASSIFICATION -> VOLUNTARY FEEDBACK
  -> ATHLETE-CONFIRMED REVIEW DECISION -> IMMUTABLE SNAPSHOT HISTORY
  -> BOUNDED ADVISORY LEARNING PREFERENCES ([-10, +10])
```

Core invariant: **Observational athlete logs cannot prove causal recommendation effectiveness.** Acceptance, action completion, process changes, observed performance changes, perceived usefulness, evidence quality, and causal attribution are tracked and reported as **8 independent dimensions** and are **never collapsed into an overall effectiveness percentage**.

---

## 2. Independent Dimensions Tracked Per Recommendation (`RecommendationIndependentDimensions`)

| Dimension | Source / Field | Independence Rule |
|---|---|---|
| **A — Relevance** | `dimensionA_relevance` | Derived from athlete goals, declared cricket role, and profile priorities |
| **B — Acceptance** | `dimensionB_acceptance` | Reflects recommendation lifecycle status (`accepted`, `in_progress`, `completed`, `deferred`) |
| **C — Implementation** | `dimensionC_implementation` | Explicit `ActionImplementationStatus`: `not_started`, `in_progress`, `partially_implemented`, `implemented`, `modified`, `paused`, `abandoned`, `unknown`. Acceptance or elapsed days NEVER imply implementation. |
| **D — Process Change** | `processMetricResults` | Separate training frequency / workload / sleep regularity changes (`dimensionD_processChange`) |
| **E — Observed Outcome** | `outcomeMetricResults` | Follow-up vs frozen baseline in comparable contexts (`OutcomeClassification`) |
| **F — Perceived Usefulness** | `perceivedFeedback` | Voluntary feedback across 8 categories (`useful` .. `conflicting_priorities`), distinct from performance metrics |
| **G — Evidence Quality** | `eligibilityStatus` | 7-state gate (`ELIGIBLE_DESCRIPTIVE`, `ELIGIBLE_CONTEXTUAL_COMPARISON`, `ELIGIBLE_LIMITED_STATISTICAL`, `MONITORING_ONLY`, `INSUFFICIENT_DATA`, `NOT_COMPARABLE`, `INVALIDATED`) |
| **H — Causal Attribution** | `dimensionH_causalAttribution` | Strictly `'unestablished_observational'` with explicit non-causal disclosure |

---

## 3. Baseline Preservation & Outcome Evaluation Plans

- `createOrPreserveEvaluationPlan` (`src/services/outcomes/evaluation-plans.ts`) creates a `RecommendationEvaluationPlan` when a recommendation is accepted or tracked, computing category-specific evaluation windows (`7d`, `14d`, `21–28d`), observation minimums (`minOutcomeObservations`, `minProcessObservations`), context signatures (`buildCricketContextIdentity`), and frozen `baselineValues` (`date <= anchorDate`).
- Once saved inside `recommendations.source_metadata.outcomeTracking.evaluationPlan`, original `baselineValues` are **never overwritten** when earlier records are edited later. Instead, subsequent evaluations attach `retrospectivelyCorrectedBaseline` alongside the preserved original baseline (`Scenario N`).
- Every evaluation checks `effectiveAt` bounds to guarantee **zero future-data leakage** (`Scenario Q`).

---

## 4. Classifications, Confounders & Practical Significance

1. **9-State `OutcomeClassification`:**
   - `NOT_YET_EVALUABLE`: Within initial monitoring horizon with incomplete observations.
   - `INSUFFICIENT_EVIDENCE`: Insufficient follow-up sample (also applied when legacy `'completed'` lacks implementation confirmation `'unknown'`, never implying failure).
   - `NOT_IMPLEMENTED`: `not_started` or `abandoned` action — prevents attributing subsequent natural gains to an unimplemented recommendation (`Scenario A`).
   - `OBSERVED_FAVOURABLE_CHANGE`: Primary metric changed favourably AND exceeded practical significance threshold (`max(minPracticalDelta, 0.5 * baselineSD)`) in matched context.
   - `NO_CLEAR_CHANGE`: Follow-up stayed below practical threshold (`Scenario D`).
   - `OBSERVED_UNFAVOURABLE_CHANGE`: Metric shifted unfavourably beyond practical threshold -> suggests `review_action`.
   - `MIXED_OUTCOME`: Outcome metrics or process vs outcome metrics diverged meaningfully (`Scenario F`).
   - `NOT_COMPARABLE`: Context changed incompatibly (e.g., Leather/Ground vs Tennis/Box Turf, `Scenario G`).
   - `INVALIDATED`: Linked source match/session deleted/archived, or declared cricket role transitioned incompatibly (`Scenario J`).
2. **Confounder & Safety Audits (`OutcomeConfounderAudit`):**
   - Overlapping active recommendations sharing follow-up days (`Scenario H`).
   - Regression-toward-the-mean detector when pre-plan recent strike rate dipped well below longer-term historical mean (`Scenario I`).
   - Zero-safe `%` change calculation (`relativeDiffPct = null` when baseline is `0` or `null`).

---

## 5. Learning Safeguards & History Persistence

- **Zero Schema Destruction:** Keeps all `26` SQLite tables intact. Tracking records live in `recommendations.source_metadata.outcomeTracking`; versioned evaluation snapshots persist in `intelligence_jobs` (`targetDomain = 'outcome_eval'`, incrementing `version`); learning preference reset state persists in `intelligence_jobs` (`targetDomain = 'learning_preferences'`).
- **Bounded Advisory Learning (`learning.ts`):** `computeAthleteLearningProfile` summarizes accepted/implemented/useful patterns and practical barriers into strictly bounded `[-10, +10]` advisory weights passed into `computePriorityBreakdown` (`src/services/decisions/engine.ts`).
- **Hard Guardrails:**
  - Learned weights NEVER alter statistical calculations, confidence ratings, sample requirements, or ML eligibility.
  - Categories **D (Workload Management)** and **H (Data Collection)** are shielded (`relevanceAdjustment >= -2`) and cannot be suppressed.
  - `SUPPRESSED` and `EXPERIMENTAL` items never receive positive priority boosts.
  - Zero reinforcement-learning bandits, autonomous goal edits, or autonomous model retraining.
  - Resettable anytime via `resetAthleteLearningPreferencesAction` / `POST /api/intelligence/outcomes { action: 'reset_learning', confirmReset: true }` without deleting historical evaluation snapshots.
