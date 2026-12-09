# ELEVN — Error Handling & Failure Management Architecture

> **Last Updated:** December 8, 2026 (Prompt 31 — Logging, Monitoring & Observability)

This guide defines how ELEVN classifies, logs, monitors, handles, and surfaces errors and telemetry across the database layer, authentication, API routes, Server Actions, Groq intelligence calls, background scheduler jobs, and interactive React UI components.

---

## 1. Error Categories & HTTP Status Mapping (`src/lib/errors/categories.ts`)

Every handled failure maps to one of 11 typed categories in `ErrorCategory`:

| Error Category | Default HTTP Status | Typed Class | Intended Usage |
| :--- | :--- | :--- | :--- |
| `VALIDATION_ERROR` | `400` / `422` | `ValidationAppError` (`400`), `BusinessValidationError` (`422`) | Malformed inputs, invalid query params (`400`), or business/integrity rules (`422` e.g., premature goal achievement) |
| `AUTHENTICATION_ERROR` | `401` | `AuthenticationAppError` | Missing, expired, or invalid user session/credentials |
| `AUTHORIZATION_ERROR` | `403` | `AuthorizationAppError` | Authenticated user lacking required role (`role === 'admin'`, blocked DEMO mutation, scope violation) |
| `NOT_FOUND` | `404` | `NotFoundAppError` | Target match, training, wellness, goal, recommendation, job, or backup ID does not exist in active scope |
| `CONFLICT` | `409` | `ConflictAppError` | Duplicate records, SQLite `UNIQUE`/`FOREIGNKEY` constraint violations, invalid state transitions |
| `RATE_LIMITED` | `429` | `RateLimitAppError` | Sliding-window API rate limits or Groq 429 quota limits (includes `Retry-After`) |
| `DATABASE_ERROR` | `503` | `DatabaseAppError` | `SQLITE_BUSY`/`LOCKED`, uninitialized/corrupt/readonly DB files (`DB_INIT_FAILED`, `SQLITE_NOTADB`) |
| `EXTERNAL_SERVICE_ERROR` | `502` | `ExternalServiceAppError` | Upstream Groq API 5xx, auth invalid (`401`/`403`), context length (`413`), malformed/empty completions |
| `NETWORK_ERROR` | `503` | `NetworkAppError` (via `AppError`) | Upstream DNS/TCP failures (`ECONNREFUSED`, `ENOTFOUND`, fetch network failure) |
| `TIMEOUT_ERROR` | `504` | `TimeoutAppError` | Groq completion deadline expiration (`18_000` ms default) or client abort timeout |
| `INTERNAL_SERVER_ERROR` | `500` | `InternalServerAppError` | Unclassified unexpected runtime errors (sanitized safe message exposed to client) |

Payload/media size and unsupported content-type guards in `src/lib/security/http-guards.ts` continue to return `413` and `415` cleanly.

---

## 2. Backend Normalization Contracts (`src/lib/errors/normalize.ts`)

- **`classifySqliteError(err)`:** Inspects SQLite driver codes (`SQLITE_BUSY`, `SQLITE_LOCKED`, `SQLITE_CONSTRAINT_UNIQUE`, `SQLITE_CONSTRAINT_PRIMARYKEY`, `SQLITE_CONSTRAINT_FOREIGNKEY`, `SQLITE_CONSTRAINT_CHECK`, `SQLITE_CONSTRAINT_NOTNULL`, `SQLITE_CANTOPEN`, `SQLITE_CORRUPT`, `SQLITE_NOTADB`, `SQLITE_IOERR`, `SQLITE_FULL`) and translates them into typed `DatabaseAppError`, `ConflictAppError`, or `ValidationAppError` instances without exposing database paths or raw SQL.
- **`normalizeUnknownError(err, fallbackSafeMessage)`:** Converts Zod validation failures, `AppError` instances, `AuthenticationError` subclasses, SQLite driver errors, and plain thrown `Error`s (without echoing internal stack traces or system paths) into safe `AppError` objects.
- **`apiErrorResponse(err, opts)`:** Logs server diagnostics with correlation ID via `logger`, preserves `Retry-After` / `Cache-Control: no-store` headers on rate limits, and emits consistent JSON `{ success: false, error, category, code, correlationId, fieldErrors?, retryAfterSeconds? }`.
- **`actionErrorResult(err, opts)`:** Standard Server Action error adapter returning `ActionResult<never>` (`{ success: false, error, category, correlationId, fieldErrors? }`) so Client Components never receive raw exception throws over RSC boundaries.

---

## 3. Structured Sanitized Logging & Observability (`src/lib/errors/logger.ts`, `src/lib/errors/request-context.ts`)

### 3.1 Architecture & Output Format
- **Supported log levels:** `DEBUG`, `INFO`, `WARN`, `ERROR`, `FATAL`.
  - Default floor (`resolveConfiguredMinLevel()`): `INFO` in production (`NODE_ENV=production`), `WARN` in development/test; override anytime with `ELEVN_LOG_LEVEL=DEBUG|INFO|WARN|ERROR|FATAL`.
- **Environment formatting (`resolveLogFormat()`):**
  - Production (`NODE_ENV=production`) & Test: single-line JSON (`JSON.stringify(entry)`) for clean stdout ingestion/filtering.
  - Development (`NODE_ENV=development`): developer-friendly readable single-line format: `[<iso>] <LEVEL> [<service>:<event>] cid=<correlationId> env=<env> [dur=...] [cat=...] [err=...] — <message>`.
  - Override explicitly via `ELEVN_LOG_FORMAT=json|pretty`.
- **Canonical `StructuredLogEntry` schema:**
  `{ timestamp, level, environment, service, event, operation, correlationId, category?, durationMs?, message, error?, context? }`
- **When to use each level:**
  - `DEBUG`: Routine diagnostic timing (`logger.perf` when fast), invalid/expired session probes, duplicate recommendation reuse.
  - `INFO`: Key lifecycle telemetry — HTTP API completions (`withObservedApi`), DB initialization, auth sign-in/registration/password change, profile updates, CRUD create/update/delete metadata, backup create/restore, intelligence job/chat completion.
  - `WARN`: Recoverable anomalies — failed login/forbidden access, slow operations (`logger.perf` exceeding `slowWarnThresholdMs`), Groq timeout/rate-limit/hallucination fallback, failed retryable intelligence job.
  - `ERROR`: Handled server/DB/action failures (`apiErrorResponse`, `actionErrorResult`, scheduler pass failures, failed restore).
  - `FATAL`: Startup/database corruption or unopenable SQLite conditions (`SQLITE_CORRUPT`, `SQLITE_NOTADB`, `SQLITE_CANTOPEN`) surfaced during `getDb()`.

### 3.2 Request Correlation & Tracing (`src/middleware.ts` + `src/lib/errors/request-context.ts`)
- `src/middleware.ts` validates incoming `x-correlation-id` / `x-request-id` headers (regex `/^[A-Za-z0-9_-]{6,36}$/`, Edge-safe) or mints a fresh 12-char ID, forwards `x-correlation-id` downstream, and returns `X-Correlation-Id` on every response (including `401` JSON and login redirects).
- API routes use `withObservedApi(route, request, handler)`, which binds `{ correlationId, method, route }` into Node `AsyncLocalStorage` (`runWithRequestContext`) and registers a resolver in `logger.ts`.
- Any nested logger call inside DB initialization, write transactions, auth, CRUD services, analytics engines, Groq calls, or `apiErrorResponse` automatically inherits the active request's `correlationId` without threading extra parameters.
- `withObservedApi` also guarantees `X-Correlation-Id` and `Cache-Control: no-store` response headers and records total route latency (`durationMs`) and HTTP outcome (`401`/`403` `WARN`, `>=400` `INFO`, `<400` `INFO`, thrown exceptions via `apiErrorResponse`).

### 3.3 Privacy & Redaction Rules (Mandatory Safeguards)
ELEVN handles sensitive athlete health, recovery, nutrition, and credential data. **`redactSensitiveText(input)`, `serializeSafeError(err)`, and `sanitizeLogContext(context)`** enforce strict scrubbing before emission:
- **Never logged / automatically scrubbed:**
  - Passwords, passcodes, tokens, secrets, cookies (`elevn_session=...`), `Authorization: Bearer ...`, JWTs (`eyJ...`), API keys, and Groq credentials (`gsk_...` -> `[redacted_groq_key]`).
  - Emails (`[redacted_email]`), full request headers, raw request bodies, `env` / `processEnv` objects.
  - Private athlete notes (`note`, `notes`, `privateNotes`), chat prompts/messages/histories (`message`, `messages`, `prompt`, `content`, `chatHistory`), and full nutrition/recovery/sleep payloads (`calories`, `proteinG`, `carbohydratesG`, `fatG`, `waterMl`, `recovery`, `sleep`, `fatigue`, `soreness`, `stress`). Safe numerical telemetry counters (`messageCount`, `queryCount`) and IDs (`athleteId`, `sessionId`, `recommendationId`) remain intact for debugging.
  - SQL literal values (`VALUES (...)` -> `VALUES ([redacted_values])`, `WHERE ... = '...'` -> `WHERE ... = '[redacted]'`) and host filesystem paths (`[redacted_path]`).
  - Stack traces are omitted from structured JSON client/server error payloads (`serializeSafeError` captures `{ name, message, code?, category?, httpStatus? }`).

### 3.4 Error Investigation Workflow
1. Capture the `X-Correlation-Id` header (or JSON `correlationId` field) from a failing API response or UI error notice.
2. Filter production JSON stdout logs by `correlationId` (all API, auth, DB transaction, analytics, and Groq fallback events for that request share the same ID).
3. Inspect `service`, `event`, `category`, `error.name`/`error.code`, and `durationMs` to pinpoint whether the failure occurred in validation, auth/scope, SQLite locking, or upstream Groq availability.
4. For persistent background failures, inspect `GET /api/intelligence/triggers` (or run `npm run backup:verify` for database storage checks).

### 3.5 Performance Metrics & Baseline Measurements
- `startDurationTimer()` measures high-resolution latency (`performance.now()`), rounded to `0.01ms`.
- `logger.perf(operation, durationMs, context, opts?)` emits baseline latency measurements at `DEBUG` without imposing arbitrary runtime warning thresholds (`slowWarnThresholdMs` remains an opt-in helper for caller-defined SLAs only):
  - **API latencies (`api.request`):** HTTP method, route, status, and total execution `durationMs`.
  - **Database durations (`db.transaction`, `db.query`):** SQLite `IMMEDIATE` transaction duration and scoped table read latency (`table`, `rowCount` — zero row contents) + `db.init` startup latency.
  - **Groq AI latency (`ai.groq.request`, `intelligence.chat.completion`):** upstream completion and turn durations alongside the pre-existing `18_000ms` Groq timeout deadline (`GROQ_DEFAULT_TIMEOUT_MS`).
  - **Analytics, recommendations & background tasks (`analytics.*`, `intelligence.recommendation.daily/weekly`, `scheduler.tick`):** execution durations for baseline computations, correlation analyses, recommendation runs, and scheduler sweeps.
- **Documented Future Candidate Alert Thresholds (Reference Baselines):** Observed clean local baselines sit near `~1–5ms` for SQLite reads/transactions, `~2–40ms` for full analytics computations, and `~200–2500ms` for external Groq calls. As ELEVN data scales, potential future log-collector alert rules could flag `db.transaction > 500ms`, `analytics.* > 500ms`, or `scheduler.tick > 5000ms` without hardcoding arbitrary warning thresholds in app logic.

### 3.6 Health Endpoint (`GET /api/health`)
- Public lightweight health/readiness probe listed in `PUBLIC_API_PATHS` (`src/app/api/health/route.ts`).
- Executes SQLite connectivity check (`SELECT 1 as ok`) and verifies table readiness (`sqlite_master` count `>= CORE_ELEVN_TABLES.length`) + Groq configuration status (`isGroqConfigured()`).
- Returns `200 OK` (`status: 'healthy'`) or `503 Service Unavailable` (`status: 'unhealthy'`) with `X-Correlation-Id` and `Cache-Control: no-store`.
- Never exposes filesystem DB paths, connection strings, secrets, or athlete record counts.

### 3.7 Log Retention, Management & Current Limitations
- **Log Destination & Size Control:** Logs write strictly to structured `console.*` streams (`stdout`/`stderr`) for capture by the runtime/process supervisor (Docker/systemd/platform log collector). ELEVN intentionally avoids writing logs into SQLite tables or unbounded app-managed log files (`logs/` and `*.log` remain gitignored).
- **Development Noise Control:** Server-side logs respect `ELEVN_LOG_LEVEL` (`WARN` default in dev/test; set `ELEVN_LOG_LEVEL=DEBUG` to trace all timings and read queries).
- **Known Limitations (No External APM):** Metrics are emitted as structured log events rather than pushed to external telemetry backends (e.g., Prometheus/Datadog/Sentry) or aggregated into time-series dashboards inside the app, avoiding third-party dependencies and PII exfiltration risk. Client-side React errors are masked by App Router error boundaries (`src/app/error.tsx` / `global-error.tsx`) and are not shipped to a client error-collection endpoint.

---

## 4. Database, Auth & Transaction Rules (`src/lib/db/index.ts`, `src/services/data/crud-service.ts`, `src/lib/auth/`)

- **`busy_timeout = 5000` pragma** enabled alongside `journal_mode = WAL` and `foreign_keys = ON` in `src/lib/db/index.ts` so brief concurrent reader/writer contention waits rather than failing immediately. Failed DB initialization closes orphaned handles and throws `DatabaseAppError` (`503`).
- **`sqlite.transaction(...)`** wraps all multi-table CRUD operations (match + batting/bowling/fielding inserts/updates, duplicate detection + insert, physical/cricket training sub-rows, goal creation + initial evaluation, and conversation session + user/assistant message persistence) so partial writes roll back atomically.
- Mutation queries verify `.changes === 1` before reporting success and verify foreign-key goal ownership (`verifyGoalOwnedInScope`) inside the transaction before inserting child sessions.
- Secondary baseline recalculation and trigger dispatch (`recalculateBaselinesSafely`, `dispatchTriggerSafely`) isolate failures with warning logs after the primary save succeeds.
- **Session lookup (`src/lib/auth/session.ts`):** Propagates `DatabaseAppError` when DB initialization/query fails (returning `503` instead of misreporting a valid user as logged out `401`), while invalid or expired cookies still return `null`.
- Password reset tokens (`requestPasswordReset` in `src/lib/auth/service.ts`) never log plaintext recovery tokens.

---

## 5. Groq AI Resilience (`src/lib/groq.ts`, `src/services/intelligence/chat-service.ts`, `src/actions/intelligence.ts`)

- `getGroqClient()` initializes `Groq` with `timeout: 18_000` ms and `maxRetries: 1`.
- `runWithGroqTimeout()` enforces a hard deadline around Groq SDK calls without un-refing the active event-loop timer prematurely and always clears timers in `finally`.
- `classifyGroqError()` categorizes `UNCONFIGURED`, `AUTH_INVALID`, `RATE_LIMITED`, `TIMEOUT`, `NETWORK_ERROR`, `CONTEXT_TOO_LARGE`, `MODEL_UNAVAILABLE`, and `UPSTREAM_UNAVAILABLE` safely without exposing `gsk_` API keys.
- Chat turns (`executeIntelligenceChatTurn`) and structured recommendations (`generateStructuredRecommendation`) validate/parse Groq outputs with Zod schemas + hallucination/causation checks, and fall back seamlessly to deterministic evidence / rule-based recommendations on API errors, empty responses, timeouts, or invalid JSON.

---

## 6. Frontend Error Boundaries & Client Fetch Guards (`src/lib/errors/client-fetch.ts`)

- **App Router Boundaries:**
  - `src/app/global-error.tsx`: Root shell fallback when `RootLayout` fails.
  - `src/app/error.tsx`: Route boundary masking internal paths/SQL details (`NODE_ENV === 'production'` strict redaction) with safe optional `AppRouterContext` refresh + reset.
  - `src/app/not-found.tsx`: 404 recovery screen cleanly linking back to dashboard/matches.
  - `src/components/ui/PageErrorCard.tsx`: Reusable Server Component error presentation with retry and safe navigation.
  - `src/app/layout.tsx`: Enters degraded banner mode if database/environment state cannot be loaded instead of crashing the shell.
- **Client APIs & Downloads:**
  - `safeFetchJson()` wraps `fetch` with an `AbortController` timeout (`15_000` ms default), cleans up timers, detects offline/network failures and timeouts (`isTimeout`, `isNetworkError`), handles HTML/non-JSON responses gracefully, and maps HTTP codes cleanly.
  - `safeFetchBlobDownload()` prevents raw `<a href="/api/export">` browser navigation to JSON error pages on failed downloads.
  - `getSafeUiErrorMessage()` and `formatActionFailure()` prevent `SQLITE_*`, `ENOENT`, `EPERM`, Windows/POSIX paths, and stack traces from displaying in client UI banners.
- **Form Submission Safety:** Client forms (`MatchForm`, `TrainingForm`, `ProfileForm`, wellness forms, `GoalsWorkspace`, `IntelligenceChat`, `RecommendationPanel`, `DataProtectionPanel`, `AccountSecurityPanel`, `AuthCardForm`) enforce `inFlightRef` double-submit locks, `try/catch/finally` loading resets, and unmount timer cleanup while preserving user inputs on failed saves.

---

## 7. Background Scheduler & Trigger Resilience (`src/services/intelligence/triggers.ts`, `src/services/intelligence/scheduler.ts`)

- **Atomic Claim Guard:** `executeJobById()` executes a conditional update (`WHERE id = ? AND status IN ('pending', 'failed')`) checking `.changes === 1` to block duplicate concurrent execution.
- **Stale Recovery:** `recoverStaleRunningJobs()` recovers interrupted `'running'` jobs exceeding the staleness threshold back into retryable `'failed'` state with `nextRetryAt`.
- **Failure Isolation:** `processDueFailedJobRetries()`, `runDueIntelligenceSchedules()`, and the background daemon tick isolate `recoverStaleRunningJobs`, `runDueIntelligenceSchedules`, `processDueFailedJobRetries`, and `ensureScheduledDailyBackup` in independent `try/catch` blocks so one failing athlete schedule, job, or backup check never stalls the remaining queue. Error messages persisted to `intelligence_jobs.error_message` pass through `redactSensitiveText()`.
