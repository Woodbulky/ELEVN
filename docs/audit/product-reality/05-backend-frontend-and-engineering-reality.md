# 05 — Backend-Frontend Mapping, Engineering Complexity, Security & Deployment Reality (`Phases 34–40`)

---

## 1. Data Quality, Validation & Integrity Reality (`Phase 34`)

- **Strong Guarantees Verified (`elevn.db` + `src/lib/db/` + `src/lib/validation/schemas.ts`):**
  - `26` normalized relational SQLite tables (`PRAGMA foreign_keys = ON`, `PRAGMA integrity_check = ok`, `0` FK errors verified via `db-verify`).
  - Zod schema validation enforces strict bounds across matches (runs, balls, legal deliveries, base-6 `.0–.5` overs), training, sleep, recovery, nutrition, and goals.
  - Strict multi-tenant & scope isolation via `(athleteId, dataClass, recordStatus = 'active')` blocks `TEST`/`UNKNOWN` leakage into `REAL` (`ACC-01`, `ACC-08`).
- **Two Concrete Data-Integrity Exceptions Found in Audit:**
  1. `MatchForm.tsx:269–272` initializes `energyRating`, `fatigueRating`, `confidenceRating`, and `matchIntensity` at `5/10` and submits them unconditionally even when the athlete never opens Tab 5 (`Experience`) — introducing fabricated middle-ground subjectivity into SQLite!
  2. `TrainingForm.tsx` requires `rpe` (`1–10`, default `5`) with no `"Unrated / Skip RPE"` option, preventing athletes from logging valid `rpe = null` sessions even though backend `training-load.ts` computes missing-RPE honesty cleanly.

---

## 2. Backend-to-Frontend Capability Mapping Matrix (`Phase 35`)

| Backend Capability / Module | Implemented In (`src/`) | API / Action Surface | Frontend UI Reachability & UX Quality | Classification |
|---|---|---|---|---|
| **Auth (`login`, `register`, `logout`, `password`)** | `src/lib/auth/service.ts` | `/api/auth/{login,register,logout,password}` | `AuthCardForm.tsx`, `AccountSecurityPanel.tsx`, `Sidebar.tsx` — clean Fieldbook auth UI | **B (`Functional & Helpful`)** |
| **Password Recovery (`/recover`)** | `src/lib/auth/service.ts` (`password_reset_tokens`) | `/api/auth/recover`, `AuthCardForm.tsx` | Honest copy explaining email is unconfigured (`DEF-008`); token requires CLI/admin delivery (`TD-03`) | **E (`Partial / Blocked Publicly`)** |
| **Session Metadata Probe (`/api/auth/session`)** | `src/app/api/auth/session/route.ts` | `GET /api/auth/session` | **0** direct `src/components` callers (SSR auth reads cookie directly) | **H (`Orphan / API-Only`)** |
| **6-Step Onboarding Wizard** | `src/services/onboarding/onboarding-service.ts` | `/api/onboarding`, `actions/onboarding.ts` | `/onboarding` (`OnboardingWizard.tsx`), `/` (`FirstTimeGuidanceCard.tsx`) | **B (`Functional & Helpful`)** |
| **Cricket Match Scorecard CRUD** | `src/services/data/crud-service.ts` | `actions/matches.ts` | `/matches`, `/matches/new`, `/matches/[id]`, `/matches/[id]/edit` (`547ms` save verified) | **B** *(silent `5/10` Experience slider quirk -> **C** for tab 5)* |
| **Training Sessions & Physical Extraction** | `src/services/data/crud-service.ts`, `athletic-development.ts` | `actions/training.ts` | `/training`, `/training/new`, `/training/[id]/edit` — omits `distanceMeters`, `ballsFaced`, `oversBowled`, `setsCompleted`, `rpe = null` | **C / E (`Backend Richer Than UI`)** |
| **Sleep, Recovery & Nutrition Logging** | `src/services/data/crud-service.ts`, `shared-wellness.ts` | `actions/wellness.ts` | `/wellness`, `/wellness/new`, `/wellness/*/edit` — functional **but displays banned synthetic `Recovery Score %`** | **D (`Functional With Rule Contradiction`)** |
| **Unified Timeline Archive** | `src/actions/analysis.ts`, `longitudinal/service.ts` | SSR in `/timeline` | `/timeline` — shows `138` DEMO items cleanly, leaks `Level: improve_batting...` enum & `60%` recovery score | **C (`Helpful With Minor Leaks`)** |
| **Goals & Progress Tracking** | `src/services/goals/goal-monitor.ts` | `actions/goals.ts` (`/api/goals*` unused by UI!) | `/goals`, `/goals/[id]`, AND duplicated inside `/profile#goals-section` | **C / F (`Connected via Actions, `/api/goals*` unused by UI + page duplication`)** |
| **Layer 1 & 2 Analytics Engines** | `src/engines/*`, `src/services/analytics/*` | `actions/{analysis,domain-analytics}.ts` (`6` `/api/analytics/*` routes unused by UI!) | `/`, `/matches/[id]`, `/performance?view={overview,cricket,training,athletic,recovery,nutrition}` | **B** *(clean SSR Actions; 6 `/api/analytics/{athletic,baselines,comparable-sessions,cricket,evidence,wellness}` endpoints are API-only / test-only!)* |
| **Contextual Relationships Explorer** | `src/services/relationships/*` (`14` hypotheses) | `/api/analytics/relationships` | `/performance?view=relationships` (`RelationshipExplorerClient.tsx`) — works end-to-end, heavy academic/research UI (`ELEVN-REL-V2.0.0`, `WATERMARK`) | **C (`Valid Engine, Over-Technical UI`)** |
| **Longitudinal Athlete Model** | `src/services/longitudinal/*` | `/api/longitudinal` (`+ SSR on /goals & /timeline`) | `AthleteDevelopmentPanel.tsx` embedded inside `/goals` | **C (`Valid Engine, Misplaced Home & Jargon`)** |
| **Layer 3 ML Foundation** | `src/services/ml/*` (`L2`, `KNN`, `MAD/IQR`) | `/api/ml` | `MLFoundationPanel.tsx` on `/insights` — conservatively locked to `BASELINE_ONLY` (`< 18` matched rows) | **E (`Research Foundation / Suppressed in Practice`)** |
| **Layer 4 Recommendations & Queue** | `src/services/decisions/*`, `intelligence/{recommendation-engine,triggers,scheduler}.ts` | `actions/{intelligence,triggers}.ts` (`/api/intelligence/{recommendations,triggers}` unused by UI!) | `IntelligenceWorkspace.tsx` (`/insights`) — mixes coaching guidance with dev job retry/cancel controls + `ELIGIBLE_WITH_LIMITATIONS` enums | **D (`Overwhelming UI & Technical Exposure`)** |
| **Outcome Evaluation & Learning** | `src/services/outcomes/*` | `actions/outcomes.ts` (`/api/intelligence/outcomes` unused by UI!) | `OutcomeIntelligencePanel.tsx` bottom of `/insights` — heavy tables/cards | **D (`Functional, Heavy Friction`)** |
| **Athlete Personalization & Memory** | `src/services/personalization/*` | `actions/personalization.ts` (`/api/personalization` unused by UI!) | `PersonalizationProfilePanel.tsx` nested inside `/profile` mega-page | **C (`Rich Provenance, Hidden Inside Mega-Page`)** |
| **Conversational Q&A & Groq Guardrails** | `src/services/intelligence/{chat-service,question-evidence}.ts`, `src/lib/{ai-provider,groq}.ts` | `actions/intelligence.ts` | Right pane of `/insights` — `9/14` offline prompts fell back cleanly to generic load text; `focusRecommendationId` hijacks follow-up turns | **E (`Partial Offline, Needs Routing Fix + Live Groq Check`)** |
| **Sections A–I Reporting & CSV Export** | `src/services/reporting/*` | `/api/performance/summary`, `/performance/export` | `/performance?view=reports` (`39.7k` chars) + redundant `/report` (`TD-08`) | **B** *(on `/performance`)* / **F** *(`/report` duplication)* |
| **Backups, WAL Restore & Export** | `src/services/backup/*` | `/api/admin/backups/*`, `/api/export` | `DataProtectionPanel.tsx` buried inside `/profile` | **B (`Verified Reliable`)** |
| **Multi-Sport & Integration Contracts** | `src/services/architecture/*`, `integration_connections` table | Internal contract exports only (`0` UI routes) | Zero athlete-facing UI (explicitly deferred architecture prep) | **G (`Future Extensibility Skeleton`)** |

---

## 3. Frontend-to-Backend Wiring Observations (`Phase 36`)

- **Dual Mutation Pattern Split (`28` HTTP Route Handlers vs `14` Server Actions):**
  - Actual grep across `src/components` and `src/app` (`non-API files`) confirms client code **only calls `12` unique API paths directly**: `/api/auth/{login,register,logout,password,recover}`, `/api/onboarding`, `/api/ml`, `/api/longitudinal`, `/api/analytics/relationships`, `/api/performance/summary`, `/performance/export`, `/api/admin/backups*`, `/api/export`.
  - Meanwhile, **`14` REST endpoints** (`/api/auth/session`, `/api/health` *[monitoring only]*, `/api/analytics/{athletic,baselines,comparable-sessions,cricket,evidence,wellness}`, `/api/goals`, `/api/goals/[id]`, `/api/intelligence/{recommendations,outcomes,triggers}`, `/api/personalization`) have **zero frontend callers** today (Pages/Components invoke Next.js Server Actions directly instead, leaving the REST API layer primarily for automated tests or future mobile clients).
- **Visible Form Field Misalignments:**
  - `NewWellnessClient` / `EditRecoveryForm` compute and display `Recovery Score %` client-side while reporting layer prohibits it.
  - `MatchForm` Tab 5 forces default `5/10` sliders into `createMatch`/`updateMatch` even if untouched.
  - `TrainingForm` hides structured numeric fields (`ballsFaced`, `oversBowled`, `distanceMeters`, `setsCompleted`, `totalVolumeKg`) and denies `rpe: null`.
- **Developer Controls Left Live in Athlete UI:** `MLFoundationPanel` diagnostic benchmark table (`/insights`), `enqueueBackgroundJobAction` / `Retry` / `Cancel` queue table (`/insights`), `RUN EXPLORATORY MULTI-LAG` & `EVALUATE & SAVE KB SNAPSHOT` buttons (`/performance?view=relationships`), and `ExportControls` / `Reports` `Legacy weekly summary` cross-links.

---

## 4. Engineering Complexity, Maintainability & Code Quality (`Phase 37`)

| Signal Measured | Verdict | Evidence |
|---|---|---|
| **Component / File Size Hotspots** | **Medium–High Refactor Debt** | [IntelligenceWorkspace.tsx](../../../src/components/intelligence/IntelligenceWorkspace.tsx) spans `2,101` lines and [question-evidence.ts](../../../src/services/intelligence/question-evidence.ts) spans `1,745` lines (`actions/analysis.ts`: `919` lines, `MatchForm.tsx`: `~645+` lines). Harder for a solo maintainer to modify safely without regressions. |
| **Duplicated Surface / Analytics Paths** | **Confirmed (`3` areas)** | (1) `src/engines/` (`DEF-001` `calculatePeriodLoad`) alongside `src/services/reporting/performance.ts` (`DEF-001` deferred); (2) `/report` (`325` lines) duplicating `/performance?view=reports`; (3) `/goals` (`GoalsWorkspace`) duplicated on `/profile`. |
| **Pragmatic vs Speculative Abstraction** | **Mostly Pragmatic, Partially Premature** | `AIExplanationProvider` (`src/lib/ai-provider.ts`) cleanly isolates `groq-sdk` (`194` lines). Conversely, serializing longitudinal snapshots, relationship KBs, outcome evaluations, and personalization memory into `intelligence_jobs` & `athletes.source_metadata` JSON (`TD-10..TD-13`) + maintaining `14` UI-unused REST routes + `src/services/architecture/*` contracts adds maintenance surface ahead of daily athlete traffic. |

---

## 5. Security, Privacy, Performance & Deployment Reality (`Phases 38–40`)

- **Security & Ownership Verified:** Zero secrets leaked in `364` scanned files (`secret-scan` clean); HMAC `HttpOnly` sessions, `scrypt` password hashing, CSRF Origin check (`403`), login throttling (`429`), strict `REAL`/`DEMO` DB scoping (`404` cross-athlete ownership block verified in `ACC-08`), zero sensitive internals in `/api/health` or error boundaries.
  - *Caveats:* No `.git` history (`TD-01`), no outbound SMTP for `/recover` (`TD-03`), Edge middleware delegates cookie HMAC verification to Node runtime if `ELEVN_AUTH_SECRET` is stored solely inside `.elevn-auth-secret` rather than env (`TD-04`, `src/middleware.ts:24-27`), and rate limiting uses file-backed `.elevn-rate-limit.json` (`TD-02` single-node constraint).
- **Measured Performance (`task-3048` + `task-3031`):**
  - Production build bundle stays lean (`103 kB` shared, `114–138 kB` route First Load JS).
  - Live Chrome CDP route transitions (`next start`): `415–784.8 ms` across all desktop routes, `591–699.2 ms` on mobile `390x844`, `547.1 ms` full post-match save, and `0` console/page runtime errors.
  - Background worker runs in-process (`src/instrumentation.ts` `setInterval`), so scaling across serverless or multi-worker containers without a persistent Node disk process is unsupported (`TD-02`).
- **PWA & Hosting Classification (`Honest Tiers`):**
  - **Local Single-User Workstation:** **Ready Now** (`localhost` PWA manifest, `public/sw.js` public-only asset cache isolation, `/offline` shell verified).
  - **Controlled VPS Beta / Public Launch:** **Blocked Pending Prerequisites** — requires HTTPS TLS reverse proxy (`Nginx`/`Caddy`) for live mobile iOS/Android PWA install prompts & `Secure` cookies (`TD-07`), transactional email adapter for `/recover` (`TD-03`), `.git` remote CI execution (`TD-01`), and persistent disk volume for WAL SQLite backups.
