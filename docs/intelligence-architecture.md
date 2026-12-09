# ELEVN — Intelligence Pipeline, Recommendations & Groq Architecture

> **Core Invariant:** Deterministic TypeScript computes every statistic, baseline deviation, correlation, and confidence pillar BEFORE an LLM ever generates natural-language explanations. Groq receives ONLY validated grounded JSON payloads and never replaces deterministic calculations.

---

## 1. End-to-End Intelligence Pipeline

```mermaid
flowchart TD
    A["1. Athlete Records Created/Updated\n(Match · Training · Sleep · Recovery · Nutrition)"] --> B["2. Zod Normalization & Scope Check\n(src/lib/validation/schemas.ts · environment.ts)"]
    B --> C["3. Background / Immediate Trigger\n(src/services/intelligence/triggers.ts · scheduler.ts)\nEVENT (Targeted Record Only) | DAILY | WEEKLY"]
    C --> D["4. Deterministic Domain Analytics\n(cricket-performance.ts · athletic-development.ts · shared-wellness.ts)"]
    D --> E["5. Personal Baselines & Relationships\n(personal-baseline-engine.ts · performance-relationships.ts)"]
    E --> F["6. 10-Section Evidence Generation\n(evidence-confidence-engine.ts)"]
    F --> G["7. 5-Pillar Confidence Evaluation (0-100)\n(confidence-rubric.ts: high/moderate/low/insufficient)"]
    G --> H{"Confidence Sufficient?"}
    H -- "insufficient" --> SUPPRESS["Suppress Unfounded Insights & Recommendations"]
    H -- "low / moderate / high" --> I["8. Persisted Insight & Deduplicated Recommendation\n(recommendation-engine.ts · topicKey + Cooldown)"]
    I --> J["9. AI-Assisted Explanation\n(src/lib/groq.ts -> openai/gpt-oss-120b)\nFallback to Deterministic Text if Unconfigured/Failed"]
    J --> K["10. Athlete Action & Feedback\n(Accept / Start / Complete / Dismiss + Note)"]
    K --> L["11. Subsequent Outcome Monitoring\n& Goal Diagnostics (goal-monitor.ts)"]
```

---

## 2. Triggers, Scheduling & Background Processing

Implemented in [src/services/intelligence/triggers.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/triggers.ts) and [src/services/intelligence/scheduler.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/scheduler.ts):

- **Execution Modes:**
  - `EVENT`: Triggered automatically (`match.created`, `match.updated`, `training.created`, `training.updated`, `sleep.upserted`, `recovery.upserted`, `nutrition.upserted`) — analyzes strictly the affected record + domain context (`targeted_record_only`), never rescanning unrelated historical tables.
  - `DAILY` / `WEEKLY`: Periodic summary sweeps keyed by athlete calendar day / ISO week (`getIsoWeekKey`).
  - **Queue Kinds:** `event`, `daily`, `weekly`, `baseline_recalc`, `ai_report`, `ml_eval`, `longitudinal_refresh`, `relationship_eval`, `outcome_eval`, `personalization_refresh`.
- **In-Process Node Daemon:** Starts automatically via [src/instrumentation.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/instrumentation.ts) (`setInterval(..., 60_000)` in `NEXT_RUNTIME === 'nodejs'`), recovers stale `RUNNING` locks from crashes, retries failed jobs cleanly up to `maxAttempts = 3`, runs scheduled backups (`ensureScheduledDailyBackup`), and shuts down gracefully on `SIGTERM`/`SIGINT`.
- **Idempotency:** Computes SHA-256 `dedupeKey` across trigger parameters; partial unique index `idx_intelligence_jobs_active_dedupe` blocks duplicate active/completed executions.

---

## 3. Recommendation Lifecycle & Layer 4 Decision Support

Implemented in [src/services/intelligence/recommendation-engine.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/recommendation-engine.ts) and extended with contextual decision support in [src/services/decisions/](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/decisions/index.ts) (see [decision-support-and-recommendations.md](intelligence/decision-support-and-recommendations.md)):

```mermaid
stateDiagram-v2
    [*] --> new: Validated Evidence & Eligibility != SUPPRESSED/EXPERIMENTAL\nPasses topicKey Deduplication & Cooldown Check
    new --> accepted: Athlete clicks Accept (+ optional Alternative Option & Feedback Category)
    new --> deferred: Athlete clicks Deferred (+ deferredUntil reconsider date)
    new --> dismissed: Athlete clicks Dismiss\n(Starts 7d immediate / 14d daily-weekly/not_practical cooldown)
    deferred --> new: Reconsideration checkpoint date reached (review_required)
    accepted --> in_progress: Athlete clicks Start / In Progress
    accepted --> completed: Athlete marks Completed (+ non-causal outcome note)
    in_progress --> completed: Athlete marks Completed (+ non-causal outcome note)
    accepted --> dismissed: Athlete dismisses with structured feedback category/note
```

- **Tiers & Audits:** `immediate`, `daily`, `weekly`, plus Layer 4 `decision_audit` multi-domain synthesis (`Categories A–H`) and Phase 8 Closed-Loop Outcome Evaluation (`src/services/outcomes/`, `/api/intelligence/outcomes`, [recommendation-outcome-evaluation.md](intelligence/recommendation-outcome-evaluation.md)).
- **Anti-Noise, Safety & Validity Rules:** Enforces `ACTIVE_DEDUPE_WINDOW_DAYS` per `topicKey`, dismissal and deferral cooldown suppression, `validateRecommendationSafetyAndScope` (blocking medical diagnoses, injury predictions, rehab/supplement/diet prescriptions, and autonomous load mandates), conflict detection/resolution, and `auditStoredRecommendationsFreshness` (`current`, `review_required`, `outdated`, `superseded`, `invalidated`).

---

## 4. Groq AI Integration & Safeguards

Implemented across [src/lib/groq.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/lib/groq.ts), [src/services/intelligence/chat-service.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/chat-service.ts), [src/services/intelligence/question-evidence.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/question-evidence.ts), and [src/services/reporting/narrative.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/reporting/narrative.ts):

| Safeguard | Implementation Detail |
|---|---|
| **Server-Only Client** | `getGroqClient()` runs exclusively in Node (`GROQ_API_KEY`); CSP enforces `connect-src 'self'`. |
| **Model & Parameters** | `openai/gpt-oss-120b` (`temperature: 0.1–0.2`), JSON-mode structured outputs where parsed (`groqStructuredRecSchema`, `groqNarrativeSchema`). |
| **Timeout & Resilience** | `runWithGroqTimeout` enforces `GROQ_DEFAULT_TIMEOUT_MS = 18_000`; `maxRetries: 1`; `classifyGroqError` maps `401`, `429`, `TIMEOUT`, `NETWORK_ERROR`, `UNCONFIGURED`, etc. without leaking raw API keys. |
| **Context Grounding** | Chat (`executeIntelligenceChatTurn`) retrieves fresh question-specific SQLite evidence (`retrieveFreshQuestionEvidence` across 10 `QuestionIntent` patterns + bounded `mlFoundationSummary` + `longitudinalSummary` trajectory/role/PB/goal-alignment evidence) rather than letting the LLM query SQLite or assume stale numbers. |
| **Post-Generation Validation** | `validateAndSanitizeGroqReply` strips unsafe URIs (`javascript:`, `data:`), neutralizes causal language via `enforceRecommendationNonCausation`, scans output numbers against `collectGroundedNumbers`, and falls back to `deterministicFallbackAnswer` (or `buildDeterministicReportNarrative`) on hallucinated stats (`hallucinationGuarded = true`). |
| **Rate Limiting & Privacy** | Persisted file-backed rate limits (`chat: 30 / 5m`, `recommendation: 25 / 5m`) protect quota; logs redact keys/tokens; report CSV/prompts never emit raw credentials or passwords. |

---

## 5. Layer 3 ML Foundation Integration (`src/services/ml/` & `/insights`)

- **`MLFoundationPanel` on `/insights` (`src/app/insights/page.tsx`):** Computes strictly read-only on initial SSR via `getAthleteMLFoundationBundle` (reusing completed `'ml_foundation'` job if dataset watermark matches, or recomputing safely in-memory after edits with `recomputed_after_invalidation`), plus expandable diagnostics (standardized weights, nearest historical analogues, recent walk-forward checks, and registry snapshot history).
- **On-Demand & Queued Evaluation (`POST /api/ml` & `ml_eval` worker):** Evaluates all 4 targets chronologically against 6 baselines and persists deduplicated snapshots inside `intelligence_jobs` synchronously (`200`) or asynchronously via `enqueueBackgroundJob({ jobKind: 'ml_eval' })` (`202`) with full retry/backoff support.
- **Groq Grounding & Suppression Safeguard:** `executeIntelligenceChatTurn` passes `mlFoundation: evidenceBundle.mlFoundationSummary` inside the grounded prompt and `validateAndSanitizeGroqReply` blocks fabricated model accuracy or unvalidated forecast claims whenever eligibility is suppressed.
- **Full Technical Specification:** See [ml/machine-learning-strategy.md](ml/machine-learning-strategy.md) and sibling files under `docs/ml/`.

---

## 6. Longitudinal Athlete Model Integration (`src/services/longitudinal/` & `/goals`)

- **`<AthleteDevelopmentPanel />` on `/goals#athlete-development` (`src/app/goals/page.tsx`):** Loads deterministic longitudinal state via `getLongitudinalAthleteModel` across 8 independent dimensions and 8 timescale windows (`7d`..`all`), surfacing identity/role separation, baseline evolution, strengths & opportunities, review-only goal alignment, eligible personal bests, analytical capability tiers, and snapshot inspection.
- **Unified Milestones (`/timeline`) & Section J Reports (`/performance?view=reports`):** Merges curated milestone provenance tags (`Athlete Recorded`, `System Calculated`, `Athlete Confirmed`, `Analytically Inferred`) into `/timeline` and appends Section `J` (`Longitudinal athlete development`) to quarterly/6-month/annual report workspaces.
- **Queue & Groq Safeguards:** Supports `longitudinal_refresh` queued snapshot refreshes, supplies `longitudinal` JSON + `**Longitudinal Development & Trajectory:**` deterministic fallback blocks for development queries, and validates Groq outputs to reject synthetic overall ability scores (`85/100`), selection probability claims, or causal drift.
- **Full Technical Specification:** See [intelligence/longitudinal-athlete-model.md](intelligence/longitudinal-athlete-model.md) and sibling files under `docs/intelligence/`.

---

## 7. Contextual Relationship Intelligence (`src/services/relationships/` & `/performance?view=relationships`)

- **`<RelationshipExplorerClient />` inside `/performance?view=relationships`:** Exposes curated Category `A–G` hypotheses, custom SVG scatter plots (trend lines hidden automatically below `SUPPORTED_HISTORICAL_ASSOCIATION`), quantile distribution checks (`40/60` sensitivity), tie-corrected Kendall `τb`, Holm/BH-FDR adjustments, Leave-One-Out outlier robustness, Simpson's confounding alerts, early-vs-recent chronological stability, Category `F` context stratification tables, constrained OLS/Ridge models (`VIF >= 5`), comparable historical peers (`findComparableMatches`), and watermark-gated KB snapshots (`targetDomain = 'relationship_kb'`, queued via `relationship_eval`).
- **Groq Q&A Grounding (`0` Extra Queries):** Inside `retrieveFreshQuestionEvidence`, `getContextualRelationshipBundle({ ..., includeHistory: false, datasetCache, db, sqlite })` injects `contextualRelationshipsSummary` and the `Contextual & Confounding Relationship Audit` block while preserving `<= 17` SQLite queries per turn.
- **Full Technical Specification:** See [intelligence/performance-relationship-architecture.md](intelligence/performance-relationship-architecture.md) and sibling files under `docs/intelligence/`.

---

## 8. Athlete Personalization, Memory & Adaptive Decision Support (`src/services/personalization/` & `/profile#intelligence-profile`)

- **Unified Athlete Intelligence Profile (`buildUnifiedAthleteIntelligenceProfile`):** Combines authoritative SQLite analytics, longitudinal trajectories, decision priorities, outcome learning signals, and persisted `athletes.source_metadata.personalization` (`explicitPreferences`, `roleHistory`, controlled `memories`, `inferredDecisions`) across Categories `A–I`, `KnowledgeConflictItem` alerts, `5` maturity levels (`BASIC_PROFILE` .. `OUTCOME_INFORMED`), and strict privacy/reset controls.
- **10-Tier Priority Hierarchy (`applyPersonalizationHierarchyToDecisions`):** Tunes ranking and explanation depth strictly within eligible candidates while guaranteeing that Security/Ownership, Safety, and Validated Evidence eligibility never bend to preferences.
- **Groq & Product Integration:** Chat (`personalization_context`, `memory_review`), Dashboard emphasis & Target Role indicators (`/`), Performance Reports default window + Section `L` (`Athlete development context & personalization`), `personalization_refresh` background snapshots, and psychological-label/silent-overwrite output guards (`validateAndSanitizeGroqReply`).
- **Full Technical Specification:** See [intelligence/athlete-personalization-and-context.md](intelligence/athlete-personalization-and-context.md).
