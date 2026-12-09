# ELEVN — Athlete Intelligence Personalization & Adaptive Decision Support

> **Authoritative Codebase Sources:** [src/services/personalization/](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/services/personalization/index.ts) (`types.ts`, `storage.ts`, `context.ts`, `decision.ts`, `synthetic.ts`), [src/app/api/personalization/route.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/app/api/personalization/route.ts), [src/actions/personalization.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/actions/personalization.ts), [PersonalizationProfilePanel.tsx](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/components/personalization/PersonalizationProfilePanel.tsx)
> **Core Invariant:** Personalization improves relevance, dashboard emphasis, default report windows, and explanation framing **strictly without altering deterministic metrics, confidence levels, statistical significance, ML eligibility, or safety boundaries**.

---

## 1. Unified Architecture & Non-Destructive Storage

Rather than duplicating athlete records or executing destructive schema migrations on `elevn.db`, ELEVN builds an ephemeral, time-aware `AthleteIntelligenceProfile` on demand using `ScopedDatasetCache` across authoritative SQLite tables and persists only lightweight user-controlled personalization state inside existing columns:

- **`athletes.source_metadata` (`personalization` namespace):** Stores `StoredAthletePersonalizationState` (`version`, `explicitPreferences`, versioned `roleHistory`, controlled `memories`, `inferredDecisions`, `lastResetAt`, `updatedAt`) strictly scoped by `(athleteId, dataClass, recordStatus = 'active')`.
- **`intelligence_jobs` (`targetDomain = 'personalization_profile'`):** Supports async/deduplicated `'personalization_refresh'` worker execution (`runPersonalizationRefreshWorker`) via `/api/intelligence/triggers` cleanly inside the existing `26`-table schema (`TD-13`).

```mermaid
flowchart TD
    A["Authoritative Records\n(athletes · matches · training · wellness · goals)"] --> B["Longitudinal + Decision + Outcome Bundles\n(ScopedDatasetCache · No Duplicate Math)"]
    M["athletes.source_metadata.personalization\n(Explicit Prefs · Role Timeline · Controlled Memory)"] --> P["buildUnifiedAthleteIntelligenceProfile\n(9 Categories A–I · Provenance · Conflicts · Maturity 1–5)"]
    B --> P
    P --> D["10-Tier Priority Hierarchy\n(applyPersonalizationHierarchyToDecisions)"]
    P --> R["Domain-Relevant Slice\n(retrieveRelevantPersonalizationSlice -> Groq / Reports / Dashboard)"]
    D --> UI["Recommendation Ranking, Explanations & Alternatives\n(Eligibility & Safety Immutable)"]
```

---

## 2. Knowledge Classification (`A–I`) & Provenance

Every meaningful personalization datum carries traceable `AthleteKnowledgeItem` provenance (`sourceType`, `sourceReference`, `effectiveFrom`, `effectiveUntil`, `observedAt`, `confidence`, `confirmationStatus`, `version`, `limitations`):

| Knowledge Type | Category Meaning | Confirmation Statuses | Example |
|---|---|---|---|
| `declared_fact` | **A — Athlete-Declared Facts** | `confirmed`, `superseded` | Primary role, declared target role (`Complete All-Rounder`), training availability |
| `recorded_observation` | **B — Directly Recorded Observations** | `observed` | Match runs/overs, training duration/RPE, logged sleep/nutrition counts |
| `derived_finding` | **C — Derived Analytical Findings** | `derived` | Matched-context SR/Avg/Economy, longitudinal trends & variability |
| `statistical_association` | **D — Statistical Associations** | `derived` | Eligible Layer 2 / Contextual Relationship findings (`r`, `τb`) |
| `validated_model_estimate` | **E — Validated Model Estimates** | `derived` | Strictly `VALIDATED_FOR_LIMITED_USE` estimates (never suppressed models) |
| `explicit_preference` | **F — Explicit Athlete Preferences** | `confirmed` | Explanation detail (`concise \| practical \| detailed \| technical`), dashboard emphasis, report window |
| `historical_decision` | **G — Historical Decisions & Outcomes** | `observed` | Accepted/deferred/dismissed recommendations, practical implementation barriers |
| `unconfirmed_inference` | **H — Unconfirmed Inferences** | `inferred` / `confirmed` / `rejected` | Frequent T20 match context, repeated time constraint (requires athlete approval) |
| `unknown_information` | **I — Unknown Information** | `unconfirmed` | Unconfigured target role, sparse nutrition/sleep logging, unavailable facility details |

---

## 3. Identity Continuity, Controlled Memory & Conflict Resolution

- **Historical Role Separation:** `confirmAthleteRoleTransition` appends a time-bounded `RoleTimelineEntry` (`effectiveFrom` -> `effectiveUntil`) while closing prior periods (`getAthleteRoleAtDate`). Historical matches/baselines never rewrite past formats or styles to match a newer role.
- **Controlled Athlete Memory:** Conversational prompts **never** silently overwrite match scorecards, roles, goals, or training logs. Memory notes (`development_priority`, `preference`, `practical_constraint`, `development_decision`, `role_context`) start `pending_confirmation` (`propose`) until confirmed, support temporary expiry dates (`current | expired | unknown`), and can be edited or removed cleanly at any time (`manageAthleteMemoryItem`).
- **Explicit Conflict Detection (`KnowledgeConflictItem`):**
  - *Conversation vs Recorded Match Score (`conf-score-*`):* Flags unconfirmed chat claims contradicting recorded scorecard totals while holding authoritative SQLite `batting_performances` as ground truth.
  - *Historical Role Shift (`conf-role-transition`):* Flags incompatible cross-role metric comparisons.
  - *Category Preference vs Active Goal Trade-off:* Explains emphasis vs stated development goal conflicts transparently.
  - *Recurring Outcome Barriers vs Candidate Priorities:* Surfaces previous implementation barriers alongside Category `A–H` alternatives.

---

## 4. 10-Tier Priority Hierarchy & Safety Safeguards

`PERSONALIZATION_PRIORITY_HIERARCHY` resolves ranking conflicts strictly top-down (`applyPersonalizationHierarchyToDecisions`):

1. **Security & Athlete Ownership** (`athleteId`, `dataClass` isolation, `TEST`/`UNKNOWN` `HTTP 403`)
2. **Safety & Clinician / Professional Restrictions** (medical/injury/rehab/prescription block)
3. **Validated Evidence & Statistical Eligibility** (`SUPPRESSED`/`EXPERIMENTAL` cannot be overridden by preferences)
4. **Current Athlete-Confirmed Goals & Competitive Role**
5. **Practical Constraints** (active facility, availability, schedule barriers -> priority boost to safer/alternative actions)
6. **Explicit Athlete Preferences** (preferred categories, explanation depth, dashboard emphasis, report range)
7. **Historical Recommendation & Outcome Context**
8. **Confirmed Behavioural Preferences**
9. **Unconfirmed Inferred Preferences** (optional & disabled cleanly via `disableInferredPersonalization`)
10. **Default Product Behaviour**

**Prohibited Adaptations (`validatePersonalizationSafetyBoundary`):** Personalization never alters metric formulas, never boosts confidence from feedback, never auto-modifies goals/roles/training loads, never assigns arbitrary overall scores, never runs bandits/RL engagement optimizers, and never infers psychological flaws. Prompt-injection strings (`ignore previous instructions`, `override safety`, etc.) are rejected cleanly (`400`) and stripped (`sanitizePersonalizationText`).

---

## 5. Personalization Maturity Model (`Levels 1–5`)

`evaluatePersonalizationMaturity` classifies each athlete profile strictly by real available evidence (never calendar age alone):
1. **Level 1 (`BASIC_PROFILE`):** Sparse/new profile context; defaults safely without fabricated statistics.
2. **Level 2 (`GOAL_AWARE`):** Active athlete goals and declared development priorities guide context.
3. **Level 3 (`PERFORMANCE_HISTORY`):** Sufficient comparable match/training observations support context-isolated baseline characteristics.
4. **Level 4 (`LONGITUDINAL`):** Multi-week history and longitudinal trajectories/phases are evaluable.
5. **Level 5 (`OUTCOME_INFORMED`):** Outcome evaluations and confirmed feedback/constraints inform future decision relevance cleanly.

---

## 6. Product Surfaces, Groq Slicing & Verification

- **Profile & Governance (`/profile#intelligence-profile`):** `<PersonalizationProfilePanel />` with 4 WAI-ARIA tabs (`Identity & Role History`, `Intelligence Preferences`, `Controlled Memory`, `Knowledge Provenance`), inferred approval buttons, role transition form, and `Reset Personalization Defaults` (`resetAthletePersonalizationPreferences` — preserves matches/sessions/goals).
- **Dashboard (`/`), Performance Reports (`/performance?view=reports`), Workspace (`/insights`):** Target Role & Focus emphasis chips on `/`, default report window & Section `L` (`Athlete development context & personalization`) inside reports, and hierarchy-ordered recommendations across `/insights`.
- **Groq Slicing (`question-evidence.ts` & `chat-service.ts`):** `personalization_context` and `memory_review` intents supply bounded `RetrievalContextSlice` JSON without breaching the `<= 17` SQLite query budget on generic prompts, while `validateAndSanitizeGroqReply` rejects psychological labeling (`"mentally weak"`) and silent overwrite assertions cleanly.
- **Verification:** `18` isolated synthetic scenarios (`A_NEW_ATHLETE` .. `R_HISTORICAL_RECORD_CORRECTION`) + `22`-step `runCompletePersonalizedJourneyValidation()` in [tests/personalization-intelligence.test.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/tests/personalization-intelligence.test.ts).
