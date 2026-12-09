# ELEVN — Complete System Integration Architecture & Capability Matrix

> **Milestone:** Prompt 48 — Complete System Integration and End-to-End Athlete Intelligence Validation (Phase 9 Opening)  
> **Scope:** Cross-module wiring across all `25` App Router pages, `27` REST `/api/*` routes (+ `/performance/export`), `14` Server Action modules, `26` SQLite tables, deterministic analytics, Layer 2 Longitudinal/Relationship engines, Layer 3 ML gating, Layer 4 Decision Support, Phase 8 Outcome Evaluation & Athlete Personalization, AI Provider abstraction, Background Queue, PWA shell, and full end-to-end validation.

---

## 1. End-to-End Integration Architecture (`COLLECT → ACT → MEASURE AGAIN`)

```mermaid
flowchart TD
    UI["Fieldbook Presentation Layer\n25 Page Routes · UnsavedChanges · Offline Guards\nsrc/app/* & src/components/*"]
    MUT["Boundary & Mutation Layer\n14 Server Actions (src/actions/*)\n27 REST Routes + /performance/export\nZod Validation · Scoped Auth · revalidateAppPaths"]
    CRUD["Transactional Persistence & Cleanup\nsrc/services/data/{crud-service,intelligence-propagation}.ts\nBEGIN IMMEDIATE · Optimistic Locking · Cascade"]
    DB[("Authoritative SQLite Store\nelevn.db (26 Tables)\nStrict (athleteId, dataClass, recordStatus)")]

    ENG["Layer 1 & 2 Deterministic Analytics\nengines/* + services/analytics/*\nScopedDatasetCache · Context Isolation · Baselines"]
    ADV["Phase 7 Longitudinal, Relationships & ML\nlongitudinal/* · relationships/* · ml/*\nPre-Target Cutoffs · Chronological Eval · Gating"]
    DEC["Layer 4 Decisions, Personalization & Outcomes\ndecisions/* · personalization/* · outcomes/*\nSafety Guardrails · Knowledge A-I · Outcome Snapshots"]
    AI["AI Explanation & Guardrails\nAIExplanationProvider (src/lib/ai-provider.ts)\nGroq SDK · Numeric & Non-Causal Validation · Fallback"]
    BG["Durable Background Worker & Scheduler\nsrc/instrumentation.ts -> intelligence/{triggers,scheduler}.ts\nEVENT / DAILY / WEEKLY · Backoff Retries"]

    UI --> MUT --> CRUD <--> DB
    MUT --> BG
    CRUD --> BG
    DB --> ENG --> ADV --> DEC --> UI
    DEC --> AI --> UI
    BG --> ENG & ADV & DEC
```

---

## 2. Authoritative Ownership & Router Cache / Propagation Invariants

| Concern | Authoritative Service / Module | Down-Stream Invalidation & Freshness Behavior |
|---|---|---|
| **Athlete Identity & Preferences** | `athletes` (`src/actions/{profile,onboarding,personalization}.ts`) | Revalidates `/`, `/profile`, `/onboarding`, `/insights`, `/performance`, `/goals`; maintains role history & controlled memory provenance inside `source_metadata.personalization`. |
| **Cricket Matches & Scorecards** | `matches` + child batting/bowling/fielding (`src/services/data/crud-service.ts`, `src/actions/matches.ts`) | Updates recalculated `cricket` baselines, triggers `match.updated` event insight refresh, annotates `sourceRecordRevision` on linked recommendations, and supersedes deleted direct insights/recs + flags `linkedMatchIds` stale via `auditStoredRecommendationsFreshness` & `propagateEntityMutationToRecommendations`. Revalidates all match, timeline, report, goal, insight & dashboard routes. |
| **Training Sessions** | `activity_sessions` + `cricket_skill_training` + `physical_training` (`src/actions/training.ts`) | Re-computes `athletic` baselines & goal progress, updates `training.updated` insights, flags `linkedSessionIds` on edit/delete cleanly, and revalidates dependent routes. |
| **Sleep, Recovery & Nutrition** | `sleep_records`, `recovery_records`, `nutrition_records` (`src/actions/wellness.ts`) | Recalculates `recovery` baselines, supersedes deleted date-scoped `sleep`/`recovery`/`nutrition` insights & dependent recommendations via `propagateWellnessDeletionIntelligence`, and revalidates wellness, dashboard, timeline, report, insights & goals views. |
| **Goals, Decisions & Outcomes** | `athlete_goals`, `recommendations`, `intelligence_jobs` (`actions/{goals,intelligence,outcomes}.ts`) | Preserves frozen baseline `EvaluationPlan` snapshots on acceptance/implementation, separates Process vs Outcome vs Context, tracks 8-dimension success without conflating acceptance with effectiveness, and shields Workload (`D`) & Data Collection (`H`) categories from adaptive suppression. |
| **AI Explanation Boundary** | `src/lib/ai-provider.ts` + `src/services/intelligence/{chat-service,question-evidence}.ts` | Passes deterministic grounded JSON evidence only; dynamically returns `modelUsed` & `providerId`; verifies output numbers/causal claims & falls back seamlessly offline or during upstream failure. |

---

## 3. Prompt 48 Integration Defect Register

| ID | Priority | Defect Observed During Audit | Root Cause | Remediated Fix & Verification |
|---|---|---|---|---|
| **INT-001** | `P1` | Match, Training, Wellness, Profile, Outcome, Personalization, Intelligence & Trigger Server Actions did not call `revalidatePath`, risking stale Next.js Router Cache after App Router client navigations. | Only `goals.ts`, `onboarding.ts`, and `environment.ts` called `revalidatePath`. | Added safe request-tolerant helper [revalidate.ts](../../src/lib/navigation/revalidate.ts) (`revalidateAppPaths`) wired across all mutation Server Actions (`matches.ts`, `training.ts`, `wellness.ts`, `profile.ts`, `outcomes.ts`, `personalization.ts`, `intelligence.ts`, `triggers.ts`). Verified in CI + live Chrome navigation. |
| **INT-002** | `P1` | Deleting sleep/recovery/nutrition records did not supersede date-scoped wellness insights/recs, and deleting/editing a match/session inside `linkedMatchIds` / `linkedSessionIds` metadata wasn't marked stale/invalidated consistently. | `supersedeEntityIntelligence` only queried direct `matchId`/`sessionId` FK columns, and wellness deletes lacked insight supersession or nutrition cleanup. | Added [intelligence-propagation.ts](../../src/services/data/intelligence-propagation.ts) (`propagateEntityMutationToRecommendations`, `propagateWellnessDeletionIntelligence`) hooked into `crud-service.ts`, `actions/{matches,training}.ts`, plus enhanced `auditStoredRecommendationsFreshness` (`decisions/{context,engine,types}.ts`) to inspect `linkedMatchIds` / `linkedSessionIds`. Verified in [system-integration.test.ts](../../tests/system-integration.test.ts). |
| **INT-003** | `P2` | `src/app/insights/page.tsx` directly called `isGroqConfigured()` instead of `getDefaultAIProvider()`, and `IntelligenceWorkspace.tsx` hardcoded `'openai/gpt-oss-120b'` in client chat messages. | Leftover pre-Prompt-47 direct Groq reference and omitted metadata on `ChatTurnResponse`. | Switched `/insights` page SSR to `getDefaultAIProvider().isConfigured()` and added dynamic `modelUsed` & `providerId` fields to `ChatTurnResponse` (`chat-service.ts` -> `IntelligenceWorkspace.tsx`). |
| **INT-004** | `P2` | Dashboard (`/`) aggregated batting & bowling metrics across heterogeneous contexts (`Leather/Ground` + `Tennis/Turf`) without surfacing a mixed-context warning strip. | `DashboardData` returned combined `battingStats`/`bowlingStats` with no context breakdown metadata. | Added `distinctCricketContexts` & `hasMixedCricketContexts` (`actions/analysis.ts`) + Fieldbook `Context notice` strip on `/` (`src/app/page.tsx`) linking to `/performance?view=cricket` cohorts without breaking existing math/baseline tests. Live verified on Demo Dashboard in Chrome CDP. |
| **TD-05** *(Carry-forward)* | `P2` | `calculatePeriodLoad` in `src/engines/training-load.ts` includes `days+1` boundary (`d >= start` from `ref - days`), differing by 1 day from `training()` `shift(days - 1)` window (`DEF-001`). | Pre-existing documented baseline invariant (`tests/e2e-demo-workflow.test.ts` & acceptance checks depend on current fixture). | Preserved consciously with transparent documentation in `docs/metric-dictionary.md` and `docs/project/technical-debt-and-known-issues.md`; requires explicit project-owner approval prior to window shift. |

---

## 4. Product Capability Integration Matrix (`35` Capabilities Audited)

| Domain Group | Integrated Capabilities Verified | Entry Points (UI / API / Actions) | Integration Status |
|---|---|---|---|
| **Auth, Scope & Isolation** | Registration, Scrypt Login, Session Revocation, Password Reset (`local`), Multi-User Scope Isolation (`REAL`/`DEMO`, blocks `TEST`/`UNKNOWN`), CSRF Origin & Rate Limits | `/login`, `/register`, `/recover`, `/api/auth/*`, `src/middleware.ts`, `getActiveScope`, `resolveAuthenticatedApiScope` | **Fully Connected** *(Local recovery token flow — `TD-03`)* |
| **Identity & Onboarding** | 6-Step Onboarding Wizard, FTUE Guidance Card, Personal Profile, Role Transition Timeline, Controlled Preferences & Expiring Memory | `/onboarding`, `/profile`, `/api/onboarding`, `/api/personalization`, `actions/{onboarding,profile,personalization}.ts` | **Fully Connected** |
| **Data Collection & Hygiene** | Cricket Match Scorecard CRUD (`Leather`/`Tennis`, Base-6 Overs), Skill & Physical Training (`RPE` optional/unpadded), Sleep/Recovery/Nutrition Logs, Duplicate & Unit Validation | `/matches/*`, `/training/*`, `/wellness/*`, `/timeline`, `actions/{matches,training,wellness}.ts`, `crud-service.ts` | **Fully Connected** |
| **Layer 1 & 2 Deterministic Analytics** | Pooled & Cohort Cricket Metrics, Session RPE Load & ACWR, Physical Volume/Pace, Unpadded Wellness, Multi-Window `7d..all` Baselines & Z-Scores, Pre-Match Lagged Relationships (`12` hypotheses, Kendall/Holm/BH-FDR/VIF) | `/`, `/performance` (`Overview`, `Cricket`, `Training`, `Athletic`, `Recovery`, `Nutrition`, `Relationships`), `/api/analytics/*`, `actions/{analysis,domain-analytics}.ts` | **Fully Connected** |
| **Layer 2 Longitudinal & Reporting** | 8-Dimension Point-in-Time State (`effectiveAt`), Timeline Milestones, Goals & Progress Links (`23` categories), Sections `A–L` Printable Reports, Auth-Gated CSV & Narrative Export | `/goals`, `/goals/[id]`, `/report`, `/performance?view=reports`, `/performance/export`, `/api/goals/*`, `/api/longitudinal`, `/api/performance/summary` | **Fully Connected** |
| **Layer 3 Machine Learning Foundation** | Causal Pre-Target Feature Engineering (`date < T`), `6` Baselines + Ridge + KNN Walk-Forward Eval, Conservative `5`-State Gating, MAD/IQR Anomalies, Watermarked Registry | `/insights`, `/api/ml`, `services/ml/*` | **Connected with Limitations** *(Conservative gating keeps small `REAL`/`DEMO` cohorts at `BASELINE_ONLY` until `n >= 18`)* |
| **Layer 4 Decisions, Outcomes & Chat** | Category `A–H` Registry, Conflict Resolution, Deferred/Feedback Lifecycle, Frozen Evaluation Plans, 8-Dimension Outcome Classification, Resettable `[-10,+10]` Weights, Grounded Groq Q&A + Deterministic Fallback, Background `EVENT`/`DAILY`/`WEEKLY` Worker | `/insights`, `/api/intelligence/{recommendations,outcomes,triggers}`, `actions/{intelligence,outcomes,triggers}.ts`, `src/lib/ai-provider.ts` | **Fully Connected** |
| **Infrastructure, Security, PWA & Architecture** | Online SQLite `.backup()` & CLI Recovery, Structured Logging (`/api/health`), Web Manifest, Privacy-Isolated `sw.js`, `/offline` Shell, Extensible Architecture (`SportDefinition`, `MetricRegistry`, `ExternalSourceAdapterContract`) | `/api/admin/backups/*`, `/api/export`, `/api/health`, `/offline`, `/manifest.webmanifest`, `/sw.js`, `src/scripts/ci-runner.ts` | **Fully Connected** *(Live TLS domain & remote GitHub Actions pending host/repo setup)* |

---

## 5. Reference Math & Journey Validation Summary (Prompt 48 Suite)

Verified cleanly in [system-integration.test.ts](../../tests/system-integration.test.ts) against isolated `:memory:` / `os.tmpdir()` databases (`elevn.db` 100% preserved) plus live production Next.js Chrome CDP execution:

1. **Reference Math Fixtures (Zero Divergence):**
   - Batting (`40/30 out`, `60/40 not out`, `20/25 out`) → `120` runs, `95` balls, `3` innings, `2` dismissals, Avg `60.0`, SR `126.32`, RPI `40.0`, HS `60`.
   - Bowling (`4.0` ov `24r/2w` + `3.2` ov `20r/1w`) → `44` legal balls (`7.2` ov), `44` runs, `3` wkts, Econ `6.00`, Avg `14.67`, SR `14.7`.
   - Training Load (`60m×7 + 90m×6 + 45m×null`) → `960 AU` load, `3` total sessions, `2` rated (`avgRPE 6.5`), unrated excluded from load.
   - Sleep (`7, 8, missing, 6, 9`) → `4` logged nights, Mean `7.5h` (missing day unpadded).
2. **8 End-to-End Athlete Journeys (`A–H`):** New Athlete Onboarding (`A`), Developing Athlete Multi-Domain (`B`), Longitudinal Development (`C`), Closed-Loop Outcome Learning (`D`), Role Transition (`E`), Personalization & Prompt Injection (`F`), Sparse/Empty Honesty (`G`), Duplicate/Groq-Outage/Causal-Hallucination Failure Recovery (`H`), plus **Record Correction (`40 → 55` runs)**, **Deletion Propagation (Match, Session, Sleep, Recovery, Nutrition)**, **Cross-Athlete `401`/`403`/`404` Isolation**, **Scheduled Daily/Weekly Queue Drain**, and **Measured Pipeline Latency**.
3. **Browser CDP & Responsive Audit:** Verified `7` viewports (`360px`..`1920px`) with `0px` horizontal overflow, `0` JS runtime exceptions, `0` HTTP 500s, activated Service Worker & `/offline` shell, and visual PNG checks across Dashboard, Analytics, Intelligence, Profile, and Mobile views.

---

## 6. Readiness Inputs Prepared for Prompt 49 (Comprehensive Reality Audit)

1. Verified integration test baseline (`tests/system-integration.test.ts` integrated cleanly into `npm run test:integration` & `npm run test`).
2. Complete CI stage telemetry (`212/212` tests across `40` test files / `55` suites, TypeScript `0`, ESLint `0`, Secret Scan `363` files / `0` findings, Production Build exit `0`).
3. Live `elevn.db` integrity & zero-contamination proof (`26` tables, `integrity: ok`, `0` FK errors, `DEMO: 15`, `REAL: 19`, `TEST: 2`).
4. Explicit open limitations vs future scope register (`TD-01`..`TD-13`) ready for Prompt 49 verification and Prompt 50 final evaluation.
