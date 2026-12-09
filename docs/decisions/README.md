# ELEVN — Architecture Decision Records (ADRs)

> **Transparency Note:** Historical decision dates prior to recent phases were not preserved in VCS history (`.git` is uninitialized in the workspace). Where rationale was not captured explicitly in code comments or deployment docs, explanations are labeled clearly as **Inferred Rationale (Pending Project-Owner Confirmation)**.

---

## Index of Key Architectural Decisions

| ID | Decision Title | Status |
|---|---|---|
| ADR-001 | Next.js App Router + React 19 + TypeScript Monolith | Accepted & Active |
| ADR-002 | File-Backed SQLite (`better-sqlite3` WAL) + Drizzle ORM | Accepted & Active |
| ADR-003 | Individual-Athlete-First Ownership Model (`athleteId` + `dataClass`) | Accepted & Active |
| ADR-004 | Manual Structured Entry as Initial Data Acquisition Layer | Accepted & Active |
| ADR-005 | Strictly Deterministic TypeScript Analytics Engine | Accepted & Active |
| ADR-006 | LLMs Restricted to Grounded Explanation Layer Only | Accepted & Active |
| ADR-007 | Groq SDK (`openai/gpt-oss-120b`) + Deterministic Fallback | Accepted & Active |
| ADR-008 | Personal Historical Baselines Over Population Norms | Accepted & Active |
| ADR-009 | 5-Pillar Evidence-Based Recommendations + Cooldown Dedupe | Accepted & Active |
| ADR-010 | PWA With Unauthenticated-Only Service Worker Caching | Accepted & Active |
| ADR-011 | Persistent SQLite Queue + In-Process Node Scheduler Daemon | Accepted & Active |
| ADR-012 | Explicit `REAL` / `DEMO` / `TEST` / `UNKNOWN` Classification Boundary | Accepted & Active |
| ADR-013 | Scrypt Password Auth + HttpOnly HMAC Cookies + SQLite Session Table | Accepted & Active |
| ADR-014 | Fieldbook Paper-and-Ink Light Design System + Native SVG Charts | Accepted & Active |
| ADR-015 | Deferral of External Wearable & Scorecard OAuth Integrations | Deferred / Prepared |
| ADR-016 | Pure TypeScript In-Process ML Foundation & Watermark Registry | Accepted & Active |
| ADR-017 | Longitudinal 8-Dimension Athlete Model & As-Known Snapshots | Accepted & Active |
| ADR-018 | Contextual Performance Relationship Engine & Non-Causal Epistemic Framework | Accepted & Active |
| ADR-019 | Personalized Recommendation Intelligence & Constraint-Aware Decision Support (Layer 4) | Accepted & Active |
| ADR-020 | Closed-Loop Recommendation Outcome Evaluation & Bounded Learning Preferences (Phase 8) | Accepted & Active |

---

### ADR-001: Next.js App Router + React 19 + TypeScript Full-Stack Monolith
- **Status:** Accepted & Active (`next 15.5.26`, `react ^19.0.0`, `typescript ^5.7.0`)
- **Context:** Solo developer requires cohesive UI rendering, authenticated mutations, SSR analytics, and API routes without maintaining separate frontend and backend microservices.
- **Alternatives:** Separate SPA + Express/Fastify backend; Remix/Astro.
- **Rationale:** Co-locates UI pages, Server Actions (`src/actions/`), REST APIs (`src/app/api/`), and shared validation (`src/lib/validation/schemas.ts`) in one type-checked workspace.
- **Trade-offs / Consequences:** Ties Next.js Server Actions + instrumentation lifecycle closely to a persistent Node server.
- **Reconsider If:** Multi-team scaling separates web UI from heavy compute pipelines.

### ADR-002: Local File-Backed SQLite (`better-sqlite3` WAL) + Drizzle ORM
- **Status:** Accepted & Active (`src/lib/db/index.ts`, `schema.ts`, `init.ts`)
- **Context:** Single-node V1 individual-athlete deployment needing ACID relational foreign keys, zero external DB service ops, and fast local queries.
- **Alternatives:** Managed PostgreSQL/Supabase; client-only IndexedDB.
- **Rationale:** WAL mode + `busy_timeout = 5000` + `runProtectedMigrationSync` backup API delivers reliable single-writer persistence cleanly on local disk / Linux VPS volume.
- **Trade-offs / Consequences:** Incompatible with ephemeral serverless platforms; limits concurrency to one active Node writer instance.
- **Reconsider If:** Multi-region concurrent athlete scaling reaches thousands of simultaneous writers.

### ADR-003: Individual-Athlete-First Ownership Model
- **Status:** Accepted & Active (`athleteId` FK across 21+ domain tables)
- **Context:** Product centers on a single athlete managing cross-domain performance data.
- **Alternatives:** Coach-first multi-tenant org charts & team rosters.
- **Rationale:** Simplifies permissions (`user.athleteId`) and enforces strict private ownership.
- **Reconsider If:** Approved coach/academy view introduces explicit multi-athlete sharing permissions.

### ADR-004: Manual Structured Entry as V1 Data Acquisition Layer
- **Status:** Accepted & Active
- **Context:** External scorecard/wearable APIs have fragile OAuth, review delays, and inconsistent formats.
- **Rationale:** *(Inferred Rationale — Pending Project-Owner Confirmation)* Ensures complete control over cricket context (`ballType`, `pitchType`, `matchEnvironment`, base-6 overs) and Session RPE quality before integrating external feeds.
- **Consequences:** Athlete logging cadence dictates data completeness (surfaced transparently in UI).

### ADR-005: Strictly Deterministic TypeScript Analytics Engine
- **Status:** Accepted & Active (`src/engines/*`, `src/services/analytics/*`)
- **Context:** Cricket averages, base-6 economy, `AU` loads, baselines, and correlations cannot tolerate floating hallucination or LLM arithmetic errors.
- **Rationale:** Guarantees repeatable, testable mathematics (`81` unit tests pass deterministically).
- **Consequences:** Zero tolerance for missing-data guesswork (`null` returned on undefined denominators).

### ADR-006: LLMs Restricted to Grounded Explanation Layer Only
- **Status:** Accepted & Active (`question-evidence.ts`, `narrative.ts`)
- **Rationale:** Eliminates hallucinated sports advice, invented numbers, and causal hallucinations via static/runtime checks (`enforceRecommendationNonCausation`, `collectGroundedNumbers`).

### ADR-007: Groq SDK (`openai/gpt-oss-120b`) + Automatic Deterministic Fallback
- **Status:** Accepted & Active (`src/lib/groq.ts`)
- **Context:** Needs low-latency inference when available without breaking core platform reliability offline or during provider rate limits.
- **Alternatives:** OpenAI/Anthropic SDKs; local quantized LLM weights.
- **Rationale:** Uses fast structured JSON Groq completions (`18s` timeout) while failing safely back to deterministic answers (`deterministicFallbackAnswer`, `buildDeterministicReportNarrative`).

### ADR-008: Personal Historical Baselines Over Population Norms
- **Status:** Accepted & Active (`personal-baseline.ts`, `personal-baseline-engine.ts`)
- **Rationale:** Individual context (cricket format, turf vs box, amateur vs club) renders generic population norms misleading; athlete's `7d`/`14d`/`28d`/`all` EWMA and SD yield valid comparisons.

### ADR-009: 5-Pillar Evidence-Based Recommendations + Topic Cooldown
- **Status:** Accepted & Active (`confidence-rubric.ts`, `recommendation-engine.ts`)
- **Rationale:** Suppresses suggestions below data sufficiency (`insufficient`) and applies `7d`/`14d` cooldown windows so athletes are not spammed by repetitive nudges.

### ADR-010: PWA With Unauthenticated-Only Service Worker Caching
- **Status:** Accepted & Active (`src/app/manifest.ts`, `public/sw.js`)
- **Rationale:** Enables standalone installability and `/offline` fallback while explicitly blocking SW caching of authenticated SSR pages and `/api/*` data (`Cache-Control: private, no-store`).

### ADR-011: Persistent SQLite Job Queue + In-Process Node Scheduler Daemon
- **Status:** Accepted & Active (`src/instrumentation.ts`, `scheduler.ts`, `triggers.ts`)
- **Rationale:** Keeps event/daily/weekly analysis, exponential retry backoff, and daily backups zero-dependency (`no Redis/BullMQ`) while surviving restarts via SQLite `intelligence_jobs`.
- **Reconsider If:** Horizontal scaling requires distributed worker queues outside one Node process.

### ADR-012: Explicit `REAL` / `DEMO` / `TEST` / `UNKNOWN` Classification Boundary
- **Status:** Accepted & Active (`src/lib/environment.ts`)
- **Rationale:** Allows safe local demo exploration (`demo-athlete-001`) and testing without polluting real athlete metrics (`assertAnalyticsDataClass` returns `HTTP 403` on `TEST`/`UNKNOWN`).

### ADR-013: Scrypt Auth + HttpOnly HMAC Cookies + SQLite Session Table
- **Status:** Accepted & Active (`src/lib/auth/*`, `middleware.ts`)
- **Rationale:** Password hashing uses Node built-in `crypto.scryptSync` (no native bcrypt rebuild issues); `elevn_session` HMAC tokens paired with SQLite `user_sessions` grant stateless Edge hints plus instant server-side revocation on logout/password reset.

### ADR-014: Fieldbook Paper-and-Ink Light Design System + Native SVG Charts
- **Status:** Accepted & Active (`globals.css`, `Sparkline.tsx`, `RecordBars.tsx`, `ReportChart.tsx`, `Pavilion.tsx`)
- **Context:** *(Updated prior to Prompt 37; earlier design system used monochrome dark tokens before transitioning to warm Fieldbook styling and removing Recharts.)*
- **Benefits:** Cut ~101 kB client JS overhead by removing charting bundle dependencies, ensuring crisp accessible SVG rendering (`line`, `bar`, `stacked`, `scatter`, `distribution`, `calendar`) in matching Fieldbook palette.

### ADR-015: Deferral of External Wearable & Scorecard Integrations
- **Status:** Deferred (`integration_connections` & external sync indexes preserved in `schema.ts`)
- **Rationale:** Zero external OAuth/webhooks introduced before manual workflows, analytics, backups, and security baselines stabilized cleanly; adapter metadata columns prevent destructive future schema overhauls.

### ADR-016: Pure TypeScript In-Process ML Foundation & Watermark Registry
- **Status:** Accepted & Active (`src/services/ml/`, `/api/ml`, `MLFoundationPanel.tsx`)
- **Context:** Solo developer requires leak-free chronological baseline comparison, regularized linear regression (`Ridge`), weighted KNN, and MAD/IQR anomaly detection without spinning up a Python microservice, GPU stack, or breaking `elevn.db`'s 26-table stability.
- **Alternatives:** Python/FastAPI ML sidecar with Redis queue; browser client-side TF.js models; modifying SQLite schema prematurely.
- **Rationale:** Keeps ML deterministic, zero-dependency, single-process, and athlete-scoped; reuses `intelligence_jobs` (`targetDomain = 'ml_foundation'`) keyed by SHA-256 dataset watermark (`ML_EVAL|...`) and suppresses unvalidated forecasts (`suppressed = true`) until cohorts exceed `n >= 18`, `8` out-of-sample steps, `>= 5%` MAE improvement over all 6 reference baselines, and $R^2 \ge 0.15$.
- **Trade-offs / Consequences:** Excludes heavy non-linear ensembles until multi-month datasets exist cleanly; additive SQL tables (`ml_model_registry`, `ml_evaluations`, `ml_prediction_logs`) are documented in `docs/ml/model-registry.md` pending explicit owner approval.

### ADR-017: Longitudinal 8-Dimension Athlete Model & As-Known Snapshots
- **Status:** Accepted & Active (`src/services/longitudinal/`, `/api/longitudinal`, `AthleteDevelopmentPanel.tsx`)
- **Context:** Athlete development spans 8 heterogeneous domains and multiple timescales (`7d`..`all`), requiring clear historical baseline reconstruction, role separation, goal alignment checks, and distinction between original historical state vs. edited retrospective reconstruction without polluting `elevn.db` schemas or introducing synthetic overall ability scores.
- **Alternatives:** Merging domains into one readiness/ability rating (rejected: scientifically invalid across missing-data/role transitions); adding unapproved new snapshot SQLite tables immediately.
- **Rationale:** Keeps all 8 dimensions independent, enforces strict causal `date <= effectiveAt` boundaries, separates athlete-declared profile roles from analytically inferred participation, guards personal bests with workload minimums (`>= 15` balls for SR, `>= 2.0` overs for economy, `>= 500m` running), and stores watermarked as-known snapshots (`targetDomain = 'longitudinal_snapshot'`) and phase notes inside `intelligence_jobs`.
- **Trade-offs / Consequences:** Dedicated snapshot tables (`athlete_longitudinal_snapshots`) remain a deferred additive migration option if per-athlete snapshot volume grows substantially.

### ADR-018: Contextual Performance Relationship Engine & Non-Causal Epistemic Framework
- **Status:** Accepted & Active (`src/services/relationships/`, `/api/analytics/relationships`, `<RelationshipExplorerClient />`)
- **Context:** Athlete questions connecting sleep, workload, training consistency, nutrition completeness, and recovery to batting/bowling/running performance are vulnerable to Simpson's paradox confounding, unsequenced same-day session contamination, single-outlier distortion, near-zero variance division, and multiple-comparison false discovery across lags/metrics.
- **Alternatives:** Auto-mining all pairwise feature combinations unadjusted or deploying causal-graph inference without experimental controls (both rejected: high false-discovery rate and scientifically invalid causal claims).
- **Rationale:** Curates a centralized 12-hypothesis Category `A–G` registry; enforces strict `factorDate < outcomeDate` pre-match windows (excluding ambiguous same-day training sessions transparently), `>= 50%` nutrition completeness gating, non-zero-filled unrated RPE, tie-corrected Kendall `τb`, quantile 40/60 sensitivity checks, Holm & BH-FDR adjustments, Leave-One-Out (`LOO`) outlier audits, Simpson's cross-context confounding detection, chronological early-vs-recent stability splits, constrained OLS/Ridge (`VIF >= 5`, suppressed below `max(10, 4*p)`), 5-tier eligibility, and KB snapshot persistence in `intelligence_jobs` (`targetDomain = 'relationship_kb'`).
- **Trade-offs / Consequences:** Reuses `intelligence_jobs` pending owner approval of a dedicated normalized relationship KB snapshot table (`TD-11`); excludes automated lag cherry-picking and causal intervention prescriptions in favor of `Prompt44RecommendationInputBrief` inputs.

### ADR-019: Personalized Recommendation Intelligence & Constraint-Aware Decision Support (Layer 4)
- **Status:** Accepted & Active (`src/services/decisions/`, `recommendation-engine.ts`, `/api/intelligence/recommendations`, `IntelligenceWorkspace.tsx`)
- **Context:** Turning deterministic analytics, longitudinal trends (`LongitudinalAthleteState`), contextual relationships (`Prompt44RecommendationInputBrief`), and strictly `VALIDATED_FOR_LIMITED_USE` ML forecasts into practical athlete decisions requires safety boundaries, role/goal/constraint awareness, conflict resolution, alternative options with trade-offs, process-vs-outcome monitoring plans, and deferral without breaking `elevn.db`'s 26-table stability or executing `DROP TABLE` migrations on `recommendations`.
- **Alternatives:** Spinning up a separate parallel recommendation table/service or adding hard-coded UI nudges bypassing eligibility & cooldowns (rejected: duplicates truth, increases maintenance cost, and risks unsafe medical/load prescriptions).
- **Rationale:** Extends existing `recommendation-engine.ts` cleanly with `src/services/decisions/` (`AthleteDecisionContext`, `Category A–H` definition registry, safety validator blocks for medical/injury/rehab/supplement/prescription claims, `6`-state eligibility gate, weighted 0–100 priority breakdown, conflict resolution, freshness/invalidation audits, and 14 synthetic scenarios), persists `deferred` lifecycle + `feedbackCategory` + `selectedAlternativeId` + decision metadata inside existing `recommendations.source_metadata` and `status_history_json` (`DROP TABLE`-free), integrates into `/insights`, `/`, `/goals`, and Section `H` of Performance Reports, and feeds Groq bounded `decisionSupportSummary` (`<= 17` SQLite query budget).
- **Trade-offs / Consequences:** Dedicated normalized feedback/conflict history columns remain an additive migration candidate (`TD-12`) if cross-recommendation retrospective RL learning (Prompt 45) later requires SQL indexing on `feedback_category`.

### ADR-020: Closed-Loop Recommendation Outcome Evaluation & Bounded Learning Preferences (Phase 8)
- **Status:** Accepted & Active (`src/services/outcomes/`, `/api/intelligence/outcomes`, `src/actions/outcomes.ts`, `OutcomeIntelligencePanel.tsx`)
- **Context:** Completing ELEVN's closed-loop cycle requires monitoring accepted recommendations over time without confusing acceptance with implementation, over-claiming causal effectiveness from observational logs, silently overwriting historical baselines when old logs are edited, or mutating `elevn.db` destructively.
- **Alternatives:** Auto-marking accepted recommendations as implemented after 7–14 days, fitting contextual bandits / automated RL optimization policies directly on outcome feedback, or executing risky `DROP TABLE` / schema migrations across existing SQLite tables.
- **Rationale:** Tracks 8 independent outcome dimensions (`Relevance`, `Acceptance`, `Action Implementation`, `Process Change`, `Observed Outcome`, `Perceived Usefulness`, `Evidence Quality`, `Unestablished Observational Causal Attribution`), freezes original baseline values inside `recommendations.source_metadata.outcomeTracking` prior to follow-up comparison while displaying `retrospectivelyCorrectedBaseline` if history is edited later, separates `processMetricResults` from `outcomeMetricResults` with practical change & confounder audits (overlap, context shifts, role transitions, regression toward mean), archives immutable evaluation snapshots in `intelligence_jobs` (`targetDomain = 'outcome_eval'`), and bounds deterministic advisory preference nudges strictly to `[-10, +10]` while protecting Category `D` (Workload) and `H` (Data Collection) from suppression and offering instant athlete preference reset (`targetDomain = 'learning_preferences'`).
- **Trade-offs / Consequences:** Preserves all `26` SQLite tables untouched (`TD-12` notes optional normalized outcome tables as additive future scaling work). Zero causal claims, autonomous goal edits, or ungrounded effectiveness percentages.

### ADR-021: Unified Athlete Intelligence Personalization, Controlled Memory & 10-Tier Priority Hierarchy
- **Status:** Accepted & Active (`src/services/personalization/`, `/api/personalization`, `src/actions/personalization.ts`, `PersonalizationProfilePanel.tsx`)
- **Context:** Providing tailored athlete guidance across profile role shifts, temporary facility constraints, explanation preferences, and conversational memory notes without altering deterministic sport metric math, inflating evidence confidence, bypassing safety/eligibility gates, executing destructive DB migrations, or feeding bloated entire-history dumps to Groq.
- **Alternatives:** Maintaining a duplicate cached athlete document in a separate table or deploying autonomous bandit/RL policies over clicks and feedback.
- **Rationale:** Constructs `AthleteIntelligenceProfile` ephemerally via `ScopedDatasetCache`, persists explicit preferences, versioned `roleHistory`, controlled pending/confirmed/expired memory items, and `inferredDecisions` inside `athletes.source_metadata.personalization` (`26` tables preserved cleanly), snapshots via `intelligence_jobs` (`targetDomain = 'personalization_profile'`, `personalization_refresh` queue kind), classifies all athlete knowledge across Categories `A–I` with provenance & conflict checks, enforces the `10`-tier priority hierarchy and prompt-injection guards, supports instant `Reset Personalization Defaults`, and injects domain-relevant `RetrievalContextSlice` context into Groq chat & Section `L` reports.
- **Trade-offs / Consequences:** Dedicated normalized preference/memory tables (`TD-13`) remain an optional future additive migration if cross-athlete SQL queries on preference/memory columns become needed later.

### ADR-022: Modular Monolith Consolidation, AIProvider Isolation & Expansion Contracts
- **Status:** Accepted (`P0`/`P1` active); `P3` expansion blueprints (`EXP-06`..`EXP-19`) Deferred / Proposed Pending Approval
- **Context:** After Phases 7–8 (ML, Longitudinal, Relationships, Decisions, Outcomes, Personalization), all domain calculations lived purely inside `engines/` and `services/`, yet 4 server modules still invoked `groq.chat.completions.create` directly, metrics lacked a consolidated TypeScript registry mirroring `metric-dictionary.md`, and `Not Out` vs `not_out` dismissal normalization (`TD-05` item 2) had minor engine vs service drift.
- **Alternatives:** Rewriting into microservices or migrating SQLite to PostgreSQL preemptively (rejected per `AGENTS.md` solo-developer maintainability and zero destructive schema rules).
- **Rationale:** Preserves the SQLite modular monolith while isolating AI calls behind `AIExplanationProvider` (`src/lib/ai-provider.ts`), introducing `CORE_METRIC_DEFINITIONS` + `createScopedMetricRegistry`, `UnifiedEvidenceEnvelope`, `SportDefinition`, `CanonicalRecordProvenance` + `ExternalSourceAdapterContract`, shared dismissal/overs normalization helpers (`src/services/architecture/`), `ReportSectionExtension` (`reporting/model.ts`), and test-only extensible job hooks (`triggers.ts`), with all `6` Extension POCs (`A–F`) and architecture boundary rules enforced in `tests/extensible-architecture.test.ts`.
- **Trade-offs / Consequences:** Keeps `calculatePeriodLoad` (`days + 1`, `TD-05` item 1) preserved intentionally until explicit approval; zero unapproved `P3` coach, team, video, wearable, or extra-sport implementations added.
