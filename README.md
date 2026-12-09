# ELEVN

**ELEVN** is a full-stack individual athlete performance intelligence platform built initially for cricket athletes and extensible across sports. It connects structured data logging with deterministic analytics, historical personal baselines, statistical relationships, goal progress tracking, evidence-backed recommendations, and grounded AI explanations.

> **Central Product Loop:** `COLLECT → NORMALIZE → ANALYZE → LEARN → EXPLAIN → ACT → MEASURE AGAIN`

---

## Product Overview

Athletes routinely log match scorecards, training sessions, sleep, recovery, and nutrition across disconnected notes and spreadsheets, making it hard to see context-specific progress or understand how training load and recovery align with competition output.

**ELEVN solves this by treating personal tracking as the data-acquisition layer for an evidence-first intelligence system:**

1. **Deterministic Computation First:** Batting, bowling, training load, baselines, statistical correlations, confidence rubrics, and goal evaluations run deterministically in TypeScript (`src/engines/*` & `src/services/*`). Zero statistics are invented or calculated by an LLM.
2. **Strict Context & Cohort Isolation:** Leather-ball turf T20 records are never averaged into tennis-ball box cricket records, missing RPE values are never imputed as `0`, and zero denominators return `null` (`—`).
3. **Dataset Scope Boundaries:** Every query isolates `REAL`, `DEMO`, `TEST`, and `UNKNOWN` classifications by authenticated `(athleteId, dataClass, recordStatus = 'active')` ownership.
4. **AI as Explanation Layer Only:** Groq (`openai/gpt-oss-120b`) explains validated findings, conversational queries, and performance reports using grounded database evidence, automatically falling back to deterministic summaries when unconfigured or unreachable.

---

## Core Modules

| Module | Routes | Description |
|---|---|---|
| **Fieldbook Dashboard** | `/` | Contextual overview of latest match, batting/bowling Sparklines, 7d/ACWR training load, sleep/recovery, role shortcuts, and insights |
| **Auth & Account Security** | `/login`, `/register`, `/recover`, `/profile` | Scrypt password auth, HttpOnly HMAC-SHA256 sessions backed by SQLite `user_sessions`, password change/reset, account export |
| **6-Step Onboarding & FTUE** | `/onboarding` | Stateful role, batting/bowling hand, playing level, development priorities, training context, and review flow |
| **Match Centre** | `/matches`, `/matches/new`, `/matches/[id]`, `/matches/[id]/edit` | Format/ball/pitch/environment scorecards, batting/bowling/fielding metrics, match evidence analysis, recommendations |
| **Personal Tracker (Training & Wellness)** | `/training/*`, `/wellness/*`, `/timeline` | Cricket skill vs physical training (`AU = Duration × RPE`), running & gym volume/progression, sleep, recovery ratings, nutrition |
| **Performance Analytics & Reports** | `/performance`, `/performance/export`, `/report` | 9-view analytics workspace (SVG line/scatter/stacked/bar/distribution/calendar charts), Section A–I reports, print PDF & CSV export |
| **Goals & Development** | `/goals`, `/goals/[id]` | Quantitative & qualitative goals across cricket, athletic, recovery & nutrition categories; activity vs outcome separation |
| **Intelligence Workspace** | `/insights` | Evidence-backed insights carousel, recommendation queue (`new`, `accepted`, `in_progress`, `completed`, `dismissed`), grounded AI chat |
| **Background Worker & Backups** | `src/instrumentation.ts`, `/profile` | Persistent SQLite `intelligence_jobs`/`intelligence_schedules` daemon + online SQLite backup/restore CLI & UI |
| **Progressive Web App** | `/manifest.webmanifest`, `/offline`, `public/sw.js` | Installable manifest, static public asset caching, zero caching of authenticated athlete data |

---

## Technology Stack

Verified directly against [package.json](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/package.json):

| Layer | Technology | Version | Notes |
|---|---|---|---|
| **Framework** | Next.js (App Router) | `15.5.26` (`^15.1.0`) | React Server Components, Server Actions, Route Handlers, Node runtime instrumentation |
| **UI Library** | React / React DOM | `^19.0.0` | Light paper-and-ink Fieldbook styling (`Host Grotesk`), native responsive SVG charts |
| **Language** | TypeScript | `^5.7.0` | Strict mode enabled (`noEmit` verified in CI) |
| **Database** | SQLite (`better-sqlite3`) + Drizzle ORM | `^11.7.0` / `^0.38.0` | WAL mode, `foreign_keys = ON`, `26` normalized tables |
| **Validation** | Zod | `^3.24.0` | Shared client/server runtime validation + base-6 overs enforcement |
| **AI Explanation** | Groq SDK (`groq-sdk`) | `^1.6.0` | `openai/gpt-oss-120b` with timeout (`18_000ms`), schema checks & deterministic fallback |
| **Testing & Quality** | `node:test`, `tsx`, ESLint 9, Chrome CDP | `tsx ^4.19.0` | `40` automated test files (`212/212` tests across `55` suites) + isolated Chrome CDP scripts |

---

## Quick Start & Installation

### Prerequisites
- **Node.js 22+** (matches `.github/workflows/ci.yml` CI environment)
- **npm** (uses committed `package-lock.json`)
- *(Optional)* `GROQ_API_KEY` from Groq if enabling live AI explanations; ELEVN runs cleanly without it using deterministic fallbacks.

### 1. Install Dependencies & Configure Environment
```powershell
npm ci
copy .env.example .env.local
```
Set a strong random secret in `.env.local` (minimum 32 chars):
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```
> **Never commit `.env`, `.env.local`, `*.db`, `.elevn-auth-secret*`, or `backups/`.**

### 2. Initialize / Verify SQLite Database & Seed Optional Demo Data
Running the app initializes and non-destructively migrates SQLite automatically via `getDb()`. To verify schema integrity or optionally seed the isolated `DEMO` dataset (`demo-athlete-001` only — never overwrites `REAL` records):
```powershell
npm run db:verify
npm run seed
```

### 3. Local Development & Production Commands
```powershell
# Development server (binds to 127.0.0.1)
npm run dev

# Static analysis & typechecking
npm run typecheck
npm run lint

# Tests
npm run test:unit
npm run test:integration
npm run test:e2e
npm run test          # Full 39-file suite

# Full local CI verification (types, lint, secrets, env, migrations, tests, DB check, production build)
npm run ci

# Production build & start (persistent Node server + SQLite volume required)
npm run build
npm run start
```

> **Speed note:** `npm run dev` compiles each page the first time it is opened, so first clicks take roughly 2–17 s (measured). For everyday use, run `npm run build` once (and again after code changes), then `npm run start`: pages then respond in about 15–150 ms. Use `npm run dev` only while editing code.

### 4. Backup & Disaster Recovery Commands
```powershell
npm run backup:create
npm run backup:list
npm run backup:verify
npm run backup:retention
```

---

## Repository Structure

```text
ELEVN/
├── .env.example                 # Safe environment variable template
├── .github/workflows/ci.yml     # GitHub Actions CI & manual release verification workflow
├── AGENTS.md                    # Instructions for AI coding agents working in this repo
├── CHANGELOG.md                 # Chronological implementation history
├── CONTRIBUTING.md              # Coding standards, testing rules & documentation maintenance
├── deploy.md                    # Step-by-step GitHub, Render (Persistent Disk) & Vercel deployment guide
├── SECURITY.md                  # Security architecture, session controls & readiness boundary
├── PROJECT_STATUS.md            # Executive milestone status summary
├── docs/                        # Authoritative knowledge base, schemas, ADRs & metrics
├── public/                      # Service worker (sw.js), PWA icons, favicon & font license
├── scripts/                     # Headless Chrome responsive, PWA, accessibility & benchmark scripts
├── src/
│   ├── actions/                 # 14 Next.js Server Action modules
│   ├── app/                     # App Router pages (25), REST API endpoints (27) & CSV export route
│   ├── components/              # Modular UI primitives, Fieldbook charts, forms & workspaces
│   ├── demo/                    # Idempotent isolated DEMO athlete dataset seeder
│   ├── engines/                 # Pure deterministic domain math engines (cricket, load, baselines)
│   ├── hooks/                   # Client hooks (unsaved changes guard)
│   ├── lib/                     # DB client, migrations, auth, env validation, security, logging, AI provider
│   ├── scripts/                 # CLI tooling (deploy-preflight.ts, ci-runner.ts, backup-cli.ts)
│   ├── services/                # Architecture, analytics, backup, CRUD, goals, intelligence, ML, longitudinal, relationships, decisions, outcomes, personalization, onboarding, reporting
│   ├── instrumentation.ts       # Node runtime startup checks & scheduler daemon registration
│   └── middleware.ts            # Edge correlation IDs & session cookie gate
└── tests/                       # 40 automated unit, integration, security, DB, & E2E suites
```

---

## Documentation Index

Start at the central index **[docs/README.md](docs/README.md)** or jump directly to core specifications:

- **Independent Engineer & Codex Handover (`START HERE`):** [docs/handover/START_HERE.md](docs/handover/START_HERE.md), [docs/handover/CODEX_INDEPENDENT_AUDIT.md](docs/handover/CODEX_INDEPENDENT_AUDIT.md)
- **Final Release Evaluation (`Prompt 50`) & Product Audit (`Prompt 49`):** [docs/release/FINAL_RELEASE_EVALUATION.md](docs/release/FINAL_RELEASE_EVALUATION.md), [docs/audit/product-reality/README.md](docs/audit/product-reality/README.md)
- **GitHub, Render & Vercel Deployment Guide:** [deploy.md](deploy.md)
- **Historical Handover & Product Requirements:** [docs/project/developer-handover.md](docs/project/developer-handover.md), [docs/product/product-vision-and-requirements.md](docs/product/product-vision-and-requirements.md)
- **System Architecture & Diagrams:** [docs/architecture.md](docs/architecture.md)
- **Database Schema (26 Tables) & Migrations:** [docs/database-schema.md](docs/database-schema.md)
- **Metric Dictionary (Single Source of Truth):** [docs/metric-dictionary.md](docs/metric-dictionary.md)
- **Analytics Engine:** [docs/analytics-engine.md](docs/analytics-engine.md)
- **Intelligence & Groq Architecture:** [docs/intelligence-architecture.md](docs/intelligence-architecture.md)
- **API & Server Actions Reference:** [docs/api-design.md](docs/api-design.md)
- **Security Architecture:** [docs/security-architecture.md](docs/security-architecture.md)
- **Deployment, Backup & Operations Runbook:** [docs/deployment-and-operations.md](docs/deployment-and-operations.md)
- **Feature Inventory & Technical Debt (`AUD-01..11`, `TD-01..13`):** [docs/project/feature-inventory.md](docs/project/feature-inventory.md), [docs/project/technical-debt-and-known-issues.md](docs/project/technical-debt-and-known-issues.md)
- **V1 Release Candidate (`v1.0.0-rc.1`):** [docs/release/v1-scope.md](docs/release/v1-scope.md), [docs/release/release-notes.md](docs/release/release-notes.md), [docs/release/athlete-user-guide.md](docs/release/athlete-user-guide.md)
- **Acceptance QA & Readiness Gate:** [docs/quality/acceptance-test-report.md](docs/quality/acceptance-test-report.md), [docs/quality/release-readiness.md](docs/quality/release-readiness.md)
- **Architecture Decision Records (ADRs):** [docs/decisions/README.md](docs/decisions/README.md)

---

## Current Status & Known Limitations

- **Current Stage (`Prompt 50` Closure):** Product Capability **Level 4 (`Evidence-Based Athlete Intelligence Platform`)** and **`v1.0.0-rc.1` (`package.json` `0.1.0`) — `VERDICT D`: Personal-Use Release Candidate Conditionally Approved** (preserves live athlete records in `elevn.db`, `26` tables, `integrity: ok`, `0` FK errors). Open remediation priorities (`AUD-01` synthetic `Recovery Score %` leak, `AUD-02` `MatchForm` silent `5/10` sliders, `AUD-03` offline Q&A intent fallbacks, `AUD-04` `TrainingForm` hidden metrics & required RPE, `AUD-05` `/insights` & `/profile` UX bloat, `AUD-11` legacy script redirects) are prioritized under **Option B** pending owner sign-off.
- **Hosting Constraint:** Uses local file-backed SQLite (`better-sqlite3` WAL) and an in-process Node scheduler daemon — requires a persistent Node.js server with persistent disk storage (e.g. Render Persistent Disk per [deploy.md](deploy.md); incompatible with ephemeral serverless Vercel persistence without DB migration). Remote multi-user hosting also awaits `.git` CI setup (`TD-01`), SMTP email recovery (`TD-03`), public HTTPS verification (`TD-07`), and manual screen-reader checks (`AUD-10`).
- **Deferred External Sync:** `integration_connections` and `source` / `external_id` schema columns are prepared for CricHeroes, Strava, Health Connect, Apple Health, Garmin, and WHOOP, but no third-party OAuth sync pipelines are implemented.
- **Cricket Telemetry Boundaries:** Ball-by-ball logs (dot-ball %, conceded boundary %) and separate multi-date weigh-in history tables are not yet modeled and are surfaced explicitly as unavailable rather than estimated.
