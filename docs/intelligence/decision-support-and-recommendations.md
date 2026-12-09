# ELEVN Personalized Recommendation Intelligence & Decision Support (Layer 4)

> Consolidated technical reference for **Prompt 44** extending Layer 1 Descriptive, Layer 2 Longitudinal/Relationship, and Layer 3 ML Foundation analytics into evidence-backed, constraint-aware athlete decision support.

---

## 1. End-to-End Decision-Support Pipeline

```mermaid
flowchart LR
  Data["Athlete Records + Profile Constraints"] --> Context["buildAthleteDecisionContext (ScopedDatasetCache)"]
  Context --> Opportunities["detectDevelopmentOpportunities (Categories A-H)"]
  Opportunities --> Safety["Safety & Non-Causation Sanitizer"]
  Safety --> Personalize["Role / Goal / Constraint Personalization"]
  Personalize --> Eligibility["6-State Eligibility Gate"]
  Eligibility --> Conflict["Conflict Detection & Resolution"]
  Conflict --> Priority["Multi-Factor Priority Ranking (0-100)"]
  Priority --> Persistence["SQLite recommendations (source_metadata + status_history_json)"]
  Priority --> Groq["Grounded Groq Q&A + Deterministic Fallback"]
```

Implementation directory: [`src/services/decisions/`](../../src/services/decisions/index.ts), integrating directly with [`src/services/intelligence/recommendation-engine.ts`](../../src/services/intelligence/recommendation-engine.ts).

---

## 2. Information Provenance & Explicit Decision Context

Every item assembled inside `buildAthleteDecisionContext` carries explicit provenance (`InformationProvenanceTag`):
- `athlete_declared`: Role, playing level, availability, clinician/schedule notes (`trainingAvailability`, `trainingLimitationNote`, `preferredTrainingDaysJson`).
- `directly_measured`: Active match counts, valid innings, legal bowling spells, sleep logs.
- `system_calculated`: EWMA/ACWR training load, goal evaluations (`needs_attention`), longitudinal trends.
- `statistical_association`: Only `SUPPORTED_HISTORICAL_ASSOCIATION` or `ROBUST_HISTORICAL_ASSOCIATION` outputs from `getContextualRelationshipBundle`.
- `validated_model_estimate`: Strictly `MLQualifiedPrediction` rows where `!suppressed && eligibilityStatus === 'VALIDATED_FOR_LIMITED_USE'`. Unvalidated `EXPERIMENTAL_MODEL` targets are isolated in `blockedExperimentalModels` and never promoted as actionable guidance.
- `data_quality_gap`: Unrated training sessions (`rpe = null`), missing sleep logs, sparse nutrition coverage, unclassified match context metadata.

---

## 3. Centralized Recommendation Knowledge Registry (Categories A–H)

| Code | Category | Registry IDs | Default Status |
|---|---|---|---|
| **A** | Cricket Performance | `A1_BATTING_CONTEXT_REVIEW`, `A2_BOWLING_CONSISTENCY_REVIEW`, `EXP1_VALIDATED_ML_HORIZON_NOTE` | `active` / `experimental` |
| **B** | Cricket Skill Development | `B1_SKILL_TRAINING_ALLOCATION`, `DEF1_VIDEO_BIOMECHANICS_CHECK` | `active` / `deferred` |
| **C** | Athletic Development | `C1_ATHLETIC_DEVELOPMENT_REVIEW` | `active` |
| **D** | Training Management | `D1_WORKLOAD_DISTRIBUTION_REVIEW`, `D2_WORKLOAD_CONSTRAINED_RETURN` | `active` |
| **E** | Recovery Behaviour | `E1_SLEEP_CONSISTENCY_MONITORING` | `active` |
| **F** | Nutrition Behaviour | `F1_NUTRITION_LOGGING_CONSISTENCY` | `active` |
| **G** | Goal Management | `G1_GOAL_ALIGNMENT_REVIEW` | `active` |
| **H** | Data Collection | `H1_TRAINING_RPE_COMPLETENESS`, `H2_RECOVERY_SLEEP_LOGGING`, `H3_MATCH_CONTEXT_COMPLETENESS` | `active` |

Each definition specifies required/optional evidence, contraindications, candidate action, `AlternativeActionOption[]` (`Option A / Option B / Option C` with trade-offs and `constraintFit`), split **Process vs. Outcome** monitoring metrics, review horizons, and limitations.

---

## 4. Safety, 6-State Eligibility, Conflicts & Prioritization

1. **Safety & Epistemic Validator (`validateRecommendationSafetyAndScope`):** Blocks medical/injury diagnoses (`tendonitis`, `stress fracture`, sleep disorders), injury probability predictions, autonomous load/workout prescriptions, supplement/extreme-diet advice, career/selection guarantees, and attempts to override athlete-declared clinician restrictions.
2. **6-State Eligibility Classification:** `ELIGIBLE`, `ELIGIBLE_WITH_LIMITATIONS`, `MONITORING_ONLY`, `DATA_COLLECTION_REQUIRED`, `EXPERIMENTAL`, `SUPPRESSED`.
3. **Personalization Rules:** Respects role-specific emphasis while honoring explicit goal overrides and role-transition separation (e.g., pace-to-spin transitions invalidate stale legacy bowling recommendations). Respects declared constraints (`Limited availability` reorders `low_time` options first; `Returning from break` or physio restrictions suppress volume expansion). Never fabricates unrecorded constraints or auto-edits athlete goals.
4. **Conflict Resolution:** Detects and reconciles competing candidates (e.g., high ACWR / clinician return vs skill-volume increase; competing batting vs bowling focus under limited weekly days) via suppression or `merged_tradeoff_note` / `deferred_secondary`.
5. **Transparent Priority Ranking (0–100):** Weighted components — Evidence (`25`) + Goal Relevance (`20`) + Practical Importance (`15`) + Timeliness (`10`) + Actionability (`10`) + Feasibility (`10`) + Novelty (`10`) − Conflict Penalty (`0..25`), mapped cleanly to `high | medium | low | monitoring | informational` (never medical urgency).

---

## 5. Lifecycle, Structured Feedback, Cooldown & Freshness Audit

- **Statuses:** `new`, `accepted`, `in_progress`, `completed`, `deferred`, `dismissed`. `deferred` states, `deferredUntil` dates, `selectedAlternativeId`, and `feedbackCategory` (`relevant`, `not_relevant`, `already_doing`, `not_practical`, `insufficient_evidence`, `conflicts_goals`, `conflicts_coach`, `prefer_alternative`, `reconsider_later`, `other`) persist cleanly inside existing `recommendations.source_metadata` and `status_history_json` with zero SQLite table count or destructive schema changes.
- **Dismissal & Deferral Cooldowns:** `dismissed` items honor 7-day (`immediate`) or 14-day (`daily`/`weekly`/`not_practical`/`conflicts_coach`) cooldowns; `deferred` items remain held until `deferredUntil`.
- **Freshness / Invalidation (`auditStoredRecommendationsFreshness`):** Flags prior recommendations as `current`, `review_required`, `outdated`, `superseded` (closed goals), or `invalidated` (soft-deleted linked match/session records or athlete role transitions).
