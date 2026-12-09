# ELEVN — System Architecture

> **Runtime Verified:** Next.js `15.5.26` App Router, React `19`, TypeScript `5.7`, SQLite (`better-sqlite3` WAL, `26` tables), Drizzle ORM, Groq SDK (`openai/gpt-oss-120b`), Persistent Node Scheduler (`src/instrumentation.ts`).  
> **Architectural Formula:** `DATABASE → DETERMINISTIC ENGINES → EVIDENCE & CONFIDENCE → GOALS / RECOMMENDATIONS / GROQ EXPLANATION`

---

## 1. High-Level System Architecture

```mermaid
flowchart TD
    subgraph CLIENT["Browser & Installable PWA Client"]
        PAGES["25 Next.js App Router Views\nFieldbook Theme · Native SVG Charts"]
        SW["Service Worker (public/sw.js)\nPublic Assets Only · Zero Private Cache"]
    end

    subgraph EDGE["Edge Middleware (src/middleware.ts)"]
        CORR["Correlation ID Propagation\n(X-Correlation-Id)"]
        GATE["elevn_session HMAC Gate\nPublic Paths Bypass"]
    end

    subgraph SERVER["Next.js 15 Node.js Server"]
        ACTIONS["14 Server Action Modules\n(src/actions/*.ts + revalidateAppPaths)"]
        REST["27 REST Routes (/api/*)\n+ /performance/export (withObservedApi)"]
        SCOPE["Auth, Ownership & Scope Guard\ngetActiveScope / resolveAuthenticatedApiScope\n(REAL vs DEMO; Blocks TEST/UNKNOWN 403)"]
        VAL["Zod Schemas & HTTP Guards\nSame-Origin CSRF · Persistent Rate Limit"]
    end

    subgraph CORE["Deterministic Analytics, Goals, Intelligence & Reporting"]
        ENG["Pure Math Engines (src/engines/*)\nCricket · Load · Baselines · KNN"]
        ANA["Analytics Services (src/services/analytics/*)\nScopedDatasetCache · Relationships · Evidence"]
        GOALS["Goal Monitor (src/services/goals/*)\n23 Categories · Checkpoints · Links"]
        REP["Reporting Workspace (src/services/reporting/*)\n9 Views · Sections A-L · CSV/Narrative"]
        ML["Layer 3 ML Foundation (src/services/ml/*)\nChronological Eval · Drift · MAD Anomalies"]
        LONG["Longitudinal Athlete Model (src/services/longitudinal/*)\n8 Dimensions · Baselines · PBs · Snapshots"]
        SCHED["Background Daemon & Queue\n(src/instrumentation.ts -> scheduler.ts)"]
    end

    subgraph STORAGE["Local Persistent Storage (Disk Required)"]
        SQLITE[("SQLite Database (elevn.db)\nWAL Mode · FK ON · 26 Tables")]
        BACKUPS["Verified Online Backups\n(ELEVN_BACKUP_DIR)"]
        RL["Sliding-Window Rate Store\n(.elevn-rate-limit.json)"]
    end

    EXT["AIExplanationProvider (src/lib/ai-provider.ts)\nGroq SDK openai/gpt-oss-120b (Server-Only)"]

    PAGES --> EDGE --> ACTIONS & REST
    ACTIONS & REST --> SCOPE --> VAL
    VAL --> ENG & ANA & GOALS & REP
    ACTIONS --> SCHED
    ENG & ANA & GOALS & REP & SCHED <--> SQLITE
    CORE --> BACKUPS
    VAL <--> RL
    REP & CORE -. "Grounded Evidence Only\n18s Timeout + Fallback" .-> EXT
```

---

## 2. Application Component Architecture

```mermaid
flowchart LR
    subgraph SHELL["Root Layout & Global Shell (src/app/layout.tsx)"]
        CSS["globals.css (Fieldbook #f8f7ef / #193e32 tokens)"]
        NAV["Sidebar.tsx (Desktop Nav & Mobile Drawer + Env Switcher)"]
        PWA["PwaProvider.tsx (SW lifecycle + update banner)"]
        GUARD["UnsavedChangesContext (Dirty form protection)"]
    end

    subgraph RSC["Server Components (Data Fetching & Scope Enforcement)"]
        HOME["/ (Dashboard + Pavilion)"]
        MATCH["/matches & /matches/[id]"]
        PERF["/performance (Workspace Orchestrator)"]
        GOAL["/goals & /goals/[id]"]
        INS["/insights (Intelligence Workspace)"]
    end

    subgraph INTERACT["Client Interactive Islands"]
        FORMS["MatchForm · TrainingForm · WellnessForms · ProfileForm"]
        CHARTS["Sparkline · RecordBars · ReportChart · TrainingCalendar"]
        EXPORTS["ExportControls (Print PDF / CSV / AI Narrative)"]
        AI_UI["IntelligenceChat · RecommendationsFeed"]
    end

    SHELL --> RSC --> INTERACT
```

---

## 3. Data Flow Architecture

```mermaid
flowchart LR
    COLLECT["COLLECT\nMatches, Training, Sleep,\nRecovery, Nutrition, Profile"] --> NORM["NORMALIZE\nZod Validation, Base-6 Overs,\nScopes (athleteId, dataClass)"]
    NORM --> ANALYZE["ANALYZE\nService A Cricket, Athletic Dev,\nWellness, AU Load"]
    ANALYZE --> LEARN["LEARN\n7d/14d/28d Baselines,\nStatistical Relations, KNN"]
    LEARN --> EXPLAIN["EXPLAIN\n10-Section Evidence + Confidence\nGroq Explanation (Non-Causal)"]
    EXPLAIN --> ACT["ACT\nImmediate/Daily/Weekly Recs\nGoal Adjustments"]
    ACT --> MEASURE["MEASURE AGAIN\nPost-Start Progress & Outcome Tracking"]
    MEASURE --> COLLECT
```

---

## 4. Background Processing & Scheduler Lifecycle

Implemented in [src/instrumentation.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/instrumentation.ts), [src/services/intelligence/scheduler.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/scheduler.ts), and [src/services/intelligence/triggers.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/intelligence/triggers.ts):

```mermaid
stateDiagram-v2
    [*] --> QUEUED: Mutating Action / Enqueue / Schedule Tick
    QUEUED --> RUNNING: Daemon (60s) or POST /api/intelligence/triggers
    RUNNING --> COMPLETED: Handler succeeds -> records result_summary_json
    RUNNING --> RETRYING: Handler errors & attemptCount < maxAttempts (3)\nSets exponential next_retry_at backoff
    RETRYING --> RUNNING: Backoff timer due -> Retry execution
    RUNNING --> FAILED: attemptCount >= maxAttempts
    FAILED --> QUEUED: Manual Retry trigger (retryFailedJobAction)
    QUEUED --> CANCELLED: Cancel action (cancelBackgroundJobAction)
    RUNNING --> RETRYING: Startup stale-lock sweep recovers crashed jobs
```

- **Durability:** Jobs and due schedules persist in SQLite (`intelligence_jobs`, `intelligence_schedules`) using SHA-256 `dedupe_key` deduplication so duplicate events do not double-execute.
- **Process Boundary:** The `setInterval(..., 60_000)` daemon runs inside the Node.js process (`NEXT_RUNTIME === 'nodejs'`), recovers stale `running` locks cleanly on restart, runs due daily/weekly intelligence & scheduled SQLite backups (`ensureScheduledDailyBackup`), and shuts down cleanly on `SIGTERM`/`SIGINT`. Note that serverless architectures without a persistent Node daemon cannot host this background loop directly.

---

## 5. Deployment Architecture

```mermaid
flowchart LR
    USER["Athlete Browser / Installed PWA\n(HTTPS TLS 1.2+)"] --> PROXY["Reverse Proxy (Caddy / Nginx)\nTLS Termination + Static Headers"]
    PROXY --> NODE["Persistent Node.js 22 Server\nnext start -H 127.0.0.1 -p 3000\nIncludes Instrumentation Daemon"]
    NODE --> VOL[("Persistent Host Volume (/var/lib/elevn)\nelevn.db (+WAL/SHM)\nbackups/ · .elevn-rate-limit.json")]
    NODE -. "HTTPS API Request (Optional)" .-> GROQ["Groq Cloud Inference\nopenai/gpt-oss-120b"]
```

For step-by-step hosting requirements, systemd configuration, reverse proxy setup, zero-overwrite migrations, and disaster recovery runbooks, see [deployment-and-operations.md](deployment-and-operations.md).

---

## 6. Layer Directory Summary (`src/`)

| Layer | Directory | Responsibility |
|---|---|---|
| **Routing & UI Pages** | `src/app/` | `22` App Router pages (`/` dashboard, auth, onboarding, matches, training, wellness, timeline, goals, insights, performance, report, profile, offline), `27` `/api/*` endpoints, `/performance/export` CSV endpoint, error/loading boundaries |
| **Server Actions** | `src/actions/` | `14` `'use server'` modules (`90` exported async actions) mediating UI forms and data reads safely |
| **UI Components** | `src/components/` | Feature workspaces (`goals`, `intelligence`, `longitudinal`, `outcomes`, `personalization`, `relationships`, `matches`, `training`, `wellness`, `reports`, `onboarding`, `backup`, `auth`, `pwa`), shared `ui/` primitives, zero-dep SVG `charts/`, and `fieldbook/` |
| **Core Math Engines** | `src/engines/` | `8` pure computational files (`cricket-metrics`, `training-load`, `personal-baseline`, `contextual-baseline`, `similar-sessions`, `evidence`, `confidence`, `performance-analysis`) |
| **Application Services** | `src/services/` | Domain orchestration across `architecture/` (`contracts`, `normalization`, `metric-catalog`, `expansion-matrix`), `analytics/` (`13` files), `relationships/` (`7` files), `longitudinal/` (`5` files), `ml/` (`8` files), `decisions/` (`7` files), `outcomes/` (`6` files), `personalization/` (`6` files), `backup/` (`8` files), `data/`, `goals/`, `intelligence/` (`6` files), `onboarding/`, and `reporting/` (`6` files) |
| **Infrastructure Libs** | `src/lib/` | SQLite connection & migration (`db/`), scrypt/HMAC auth (`auth/`), env validator (`env.ts`), scope (`environment.ts`), observability & logger (`errors/`), security (`security/`), Zod (`validation/schemas.ts`), AI boundary (`ai-provider.ts` + `groq.ts`), safe return nav (`navigation/`) |
| **Operational CLI Scripts** | `src/scripts/` | `ci-runner.ts`, `deploy-preflight.ts`, `backup-cli.ts` |
