# ELEVN — Developer & AI Agent Handover Document

This self-contained handover provides everything a new engineer or AI coding agent needs to run, audit, extend, test, and operate **ELEVN** safely without needing prior chat history.

---

## 1. Project Summary
- **What ELEVN Is:** Personal athlete performance intelligence platform connecting Cricket match scorecards, cricket skill training, physical development, sleep, recovery, nutrition, development goals, analytics visualizations, and grounded AI insights.
- **Primary User:** Individual cricket athlete (single-owner scoped architecture extensible to other sports).
- **Central Loop:** `COLLECT → NORMALIZE → ANALYZE → LEARN → EXPLAIN → ACT → MEASURE AGAIN`
- **Current Stage:** Verified single-node V1 release candidate (`v1.0.0-rc.1`) + complete Phases 7 & 8 intelligence & extensible architecture + Phase 9 end-to-end system integration across `src/services/{ml,longitudinal,relationships,decisions,outcomes,personalization,architecture,data}/*`, SQLite persistence (`26` tables untouched), `AIExplanationProvider` isolation (`src/lib/ai-provider.ts`), background worker daemon, backups, security, CI/CD, onboarding, goals, performance reports (`Sections A–L`), and centralized documentation (`212/212` CI tests passing across `40` test files / `55` suites).

---

## 2. Technology Stack
- **Framework:** Next.js `15.5.26` (`^15.1.0` App Router), React `^19.0.0`, TypeScript `^5.7.0`
- **Database:** SQLite (`better-sqlite3 ^11.7.0`, WAL mode, `foreign_keys = ON`) + Drizzle ORM `^0.38.0` (`26` tables)
- **Validation:** Zod `^3.24.0`
- **AI Provider:** Groq SDK `^1.6.0` (`openai/gpt-oss-120b`) — strictly explanation-only with deterministic fallback
- **Testing:** Built-in `node:test` + `tsx ^4.19.0` + headless Chrome CDP verification scripts (`scripts/*.mjs`)
- **Deployment Target:** Persistent single-node Node.js `22` host bound cleanly (`127.0.0.1:3000`) behind a TLS reverse proxy with persistent off-tree disk volume (`ELEVN_DB_PATH` & `ELEVN_BACKUP_DIR`)

---

## 3. Current Architecture Summary
- **Presentation (`src/app/`, `src/components/`):** Fieldbook light UI (`#f8f7ef` paper, `#193e32` ink, `Host Grotesk`) spanning `25` App Router page routes, custom responsive SVG charts (`Sparkline`, `RecordBars`, `ReportChart`), and PWA offline fallback.
- **Boundary Layer (`src/middleware.ts`, `src/lib/auth/*`, `src/lib/environment.ts`, `src/lib/security/*`):** `elevn_session` HMAC-SHA256 cookies, SQLite `user_sessions`, same-origin mutation CSRF guards, persistent rate limits, and `(athleteId, dataClass, recordStatus='active')` scoping.
- **Core Calculation Layer (`src/engines/*`, `src/services/analytics/*`):** Pure math for Cricket cohorts, base-6 overs, `AU` training load, running pace, gym exercise loads, `7d`/`14d`/`28d`/`all` EWMA baselines, Z-score KNN, Pearson/Spearman/OLS relationships, 10-section Evidence, and 5-pillar Confidence rubric.
- **Domain Orchestration (`src/services/{goals,intelligence,reporting,onboarding,backup,data,ml,longitudinal,relationships,decisions,outcomes,personalization,architecture}/*`, `src/actions/*.ts`):** Transactionally safe Server Actions (`14` modules with `revalidateAppPaths`), `27` REST handlers + `/performance/export`, downstream propagation (`intelligence-propagation.ts`), and Node instrumentation 60s scheduler daemon (`src/instrumentation.ts` -> `src/services/intelligence/scheduler.ts`).

---

## 4. Implemented Features (Verified)
- Multi-user authentication & `user_sessions` revocation (`/login`, `/register`, `/recover`, `/profile`)
- 6-step persisted Onboarding wizard (`/onboarding`) & Personalized Dashboard (`/`)
- Match Centre (`/matches/*`), Training Tracker (`/training/*`), Sleep/Recovery/Nutrition (`/wellness/*`), Timeline (`/timeline`)
- Goals & Development Hub (`/goals`, `/goals/[id]`) with measurable targets + separated training volume
- 9-tab Performance Analytics Workspace & Section `A–I` Reports (`/performance`, Print/PDF, `/performance/export` CSV, `/api/performance/summary`)
- Intelligence Workspace (`/insights`), background `EVENT`/`DAILY`/`WEEKLY` queue with backoff retries, online SQLite backups & CLI recovery, structured logging (`/api/health`), and 10-stage local CI runner (`npm run ci`)

---

## 5. Incomplete / Deferred Items & Boundaries
1. **Email Password Recovery Transport (`Partially Implemented`):** Recovery tokens are issued/validated locally without external SMTP dispatch.
2. **Extended Telemetry (`Partially Implemented`):** Ball-by-ball dot-ball % and longitudinal multi-date weigh-in series tables do not exist yet.
3. **External Hosting / Mobile TLS (`Implemented, Host Pending`):** All security/PWA/backup checks pass on local Node builds & isolated Chrome CDP runs; public domain HTTPS & live remote GitHub Actions require external host/repo provisioning.
4. **External Integrations (`Deferred`):** `integration_connections` schema is ready, but CricHeroes, Strava, Garmin, WHOOP, Apple Health, and Health Connect OAuth/sync adapters are intentionally unimplemented.

---

## 6. Critical Architectural & Safety Rules
1. **Never overwrite or delete `elevn.db` athlete data** (`REAL` vs `DEMO` vs `TEST` strictly isolated).
2. **Never run destructive schema drops**; add non-destructive migrations in `src/lib/db/init.ts` protected by `runProtectedMigrationSync`.
3. **Never fabricate metrics (`null` stays `—`, unrated RPE omitted from AU)**, never build arbitrary overall wellness scores, and never state observational causation.
4. **Never pass ungrounded claims or raw secrets** into Groq prompts, logs, or docs.

---

## 7. Key Source Files Reference

| Responsibility | Canonical Path |
|---|---|
| Environment Validation | `src/lib/env.ts` |
| SQLite Connection, WAL & Transactions | `src/lib/db/index.ts`, `src/lib/db/init.ts`, `src/lib/db/schema.ts` |
| Authentication, Scrypt & Sessions | `src/lib/auth/crypto.ts`, `src/lib/auth/service.ts`, `src/lib/auth/session.ts`, `src/lib/auth/api-scope.ts`, `src/middleware.ts` |
| Core Pure Math Engines | `src/engines/{cricket-metrics,training-load,personal-baseline,contextual-baseline,similar-sessions,evidence,confidence}.ts` |
| Analytics, Goals & Reporting | `src/services/analytics/*.ts`, `src/services/goals/goal-monitor.ts`, `src/services/reporting/{model,performance,development,workspace,narrative,csv}.ts` |
| Intelligence, Scheduler & Groq | `src/services/intelligence/{triggers,scheduler,recommendation-engine,question-evidence,chat-service}.ts`, `src/lib/groq.ts` |
| Layer 3 ML Foundation & Registry | `src/services/ml/{types,dataset-builder,preprocessing,models,anomaly-detector,registry-and-monitoring,synthetic,index}.ts`, `src/app/api/ml/route.ts`, `src/components/intelligence/MLFoundationPanel.tsx` |
| Backups, Logging & Security | `src/services/backup/*.ts`, `src/lib/errors/{logger,normalize,categories,request-context}.ts`, `src/lib/security/{http-guards,rate-limit}.ts` |
| Startup Daemon & Preflight/CI Scripts | `src/instrumentation.ts`, `src/scripts/{ci-runner,deploy-preflight,backup-cli}.ts`, `.github/workflows/ci.yml` |

---

## 8. Essential Development & Operations Commands

```powershell
# Setup & Local Run
npm ci
copy .env.example .env.local
npm run db:verify
npm run dev

# Verification & CI
npm run typecheck
npm run lint
npm run test:unit
npm run test:integration
npm run test:e2e
npm run db:migrate:test
npm run ci               # Full 10-stage local CI pipeline

# Production Build & Backup CLI
npm run build
npm run start
npm run backup:create
npm run backup:verify
```

---

## 9. Current Technical Debt Summary
- **`P1` (`TD-01`..`TD-04`):** No `.git` repo initialized locally; single-writer SQLite + `.elevn-rate-limit.json` single-node scaling bound; local-only password recovery without email SMTP; ensure `ELEVN_AUTH_SECRET` (`>= 32` chars) is passed in production env so Edge middleware validates signatures directly.
- **`P2` (`TD-05`..`TD-07`):** Minor window/case discrepancy between legacy `src/engines/*` (`training-load.ts`, `cricket-metrics.ts`) vs `src/services/reporting/*`; missing dot-ball/weigh-in history tables; public HTTPS/mobile install verification pending real domain deployment.
*(Full register in [technical-debt-and-known-issues.md](technical-debt-and-known-issues.md).)*

---

## 10. Recommended Next Steps
1. Review Prompts 33–38 outputs and approve initializing `.git` (`git init -b main`) + pushing to remote GitHub repository to activate `.github/workflows/ci.yml`.
2. Decide target persistent-volume Linux VPS / container host for V1 staging deployment per [../deployment-and-operations.md](../deployment-and-operations.md).
3. Approve alignment cleanup of `calculatePeriodLoad` in `src/engines/training-load.ts` (`TD-05`) before beginning any external integrations (`roadmap.md`).

---

## 11. Repository Baseline Snapshot
- **Git Branch & Commit:** **None** — directory `.git` does not exist in `c:\Academics\Engineering Design & Innovation\ELEVN\ELEVN - Mid-Sem` (`git` binary absent from environment PATH).
- **Working Tree State:** Active workspace containing verified live `elevn.db` (`26` tables, `integrity: ok`, `DEMO: 15`, `REAL: 19`, `TEST: 2` matches), uncommitted Prompt 37 & Prompt 38 source/documentation changes validated clean via `npm run ci`.
- **Verification Date:** December 9, 2026.

---

## 12. Handover Readiness Checklist
- [x] Source repository cleanly organized (`src/`, `tests/`, `scripts/`, `public/`, `.github/`)
- [x] Authoritative documentation hub & maintenance rules live at [../README.md](../README.md) & `docs/README.md`
- [x] Final end-to-end acceptance matrix, defect register (`DEF-001`..`008`), and **Level 3 Pre-Production Validated** readiness gate documented in `docs/quality/` (`acceptance-test-plan.md`, `acceptance-test-matrix.md`, `acceptance-test-report.md`, `defect-register.md`, `release-readiness.md`)
- [x] V1 Release Candidate (`v1.0.0-rc.1`) scope, release checklist, athlete user guide, demo guide, deployment checklist, and rollback plan ready in `docs/release/` (feature freeze active; do not auto-commit/deploy publicly without owner approval)
- [x] Safe `.env.example` template present with zero real secrets committed
- [x] Complete `26`-table SQLite schema & migration safety documented ([../database-schema.md](../database-schema.md))
- [x] Testing strategy (`33` test files / `48` suites + live browser CDP scripts) & latest `180/180` passing run documented ([../testing-strategy.md](../testing-strategy.md))
- [x] Production build (`npm run build`), `deploy-preflight.ts`, backup/restore CLI & runbooks documented ([../deployment-and-operations.md](../deployment-and-operations.md))
- [x] Feature inventory (`28` evaluated modules), ADRs (`ADR-001..016`), Technical Debt (`TD-01..09`), Layer 3 ML specs (`docs/ml/*.md`), and Future Roadmap documented
- [x] Permanent AI agent operating rules written at [../../AGENTS.md](../../AGENTS.md)

---

- **Prompt 42 — Longitudinal Athlete Model Handover Notes**
  - **Service Boundary (`src/services/longitudinal/`):** Strictly independent of composite ratings; enforces `date <= effectiveAt` leakage guards, `REAL` vs. `DEMO` isolation (`TEST` blocked 403), and workload minimums on PBs.
  - **Persistence:** Snapshots (`targetDomain = 'longitudinal_snapshot'`) and phase notes (`longitudinal_phase_note`) reuse `intelligence_jobs` cleanly with zero modifications to `elevn.db` schemas.
  - **UI & APIs:** `<AthleteDevelopmentPanel />` inside `/goals#athlete-development`, enhanced `/timeline` milestone filters, Section `J` in `/performance?view=reports`, `/api/longitudinal`, and `longitudinal_refresh` background queue worker. See `docs/intelligence/longitudinal-athlete-model.md`.

- **Prompt 43 — Contextual Relationship Engine Handover Notes**
  - **Service Boundary (`src/services/relationships/`):** Non-causal observational engine spanning Category `A–G` hypotheses, `factorDate < outcomeDate` windows (`excludedSameDayAmbiguousCount`), `>= 50%` nutrition gate, tie-corrected Kendall `τb`, Holm/BH-FDR multiplicity control, LOO sensitivity, Simpson's cross-context confounding audit, chronological stability splits, constrained OLS/Ridge (`VIF >= 5`), 5-tier eligibility, and `Prompt44RecommendationInputBrief`. **Never import `src/services/relationships/*` inside `src/services/longitudinal/*`** (engine imports longitudinal helpers cleanly).
  - **Persistence & Budget:** KB snapshots (`targetDomain = 'relationship_kb'`) reuse `intelligence_jobs` watermarked by value-hashed dataset metrics; `retrieveFreshQuestionEvidence` calls `getContextualRelationshipBundle({ ..., includeHistory: false, datasetCache })` (`0` extra SQLite queries).
  - **UI & APIs:** `<RelationshipExplorerClient />` inside `/performance?view=relationships`, `/api/analytics/relationships` (`GET`/`POST`), and `relationship_eval` queue worker. See `docs/intelligence/performance-relationship-architecture.md`.

- **Prompts 44–47 — Decisions, Outcomes, Personalization & Extensible Architecture Handover Notes**
  - **Phase 8 Intelligence Architecture (`src/services/{decisions,outcomes,personalization,architecture}/`):** Reuses `ScopedDatasetCache` and persists tracking/preferences cleanly inside `recommendations.source_metadata`, `athletes.source_metadata`, and `intelligence_jobs` with zero changes to `elevn.db`'s `26` tables.
  - **AI & Module Boundaries (`tests/extensible-architecture.test.ts`):** All AI explanation calls route strictly through `AIExplanationProvider` (`src/lib/ai-provider.ts`), UI components stay decoupled from runtime SQLite calls, `src/services/architecture/*` holds canonical `MetricDefinition`, `UnifiedEvidenceEnvelope`, normalization, `SportDefinition`, and `FUTURE_EXPANSION_READINESS_MATRIX` (`EXP-01..20`), and `/api/*` (`27` routes) + `src/actions/*` (`14` modules) enforce strict server scoping. See `docs/architecture/extensible-architecture-and-extension-guide.md` and `docs/future/future-expansion-strategy-and-matrix.md`.
