# ELEVN — Deployment Architecture & Production Operations Guide

> Covers V1 production configuration, persistent SQLite hosting, security, backups, background jobs, CI/CD, health monitoring, and incident recovery for a solo developer.

---

## 1. Recommended Deployment Architecture

ELEVN uses **SQLite (`better-sqlite3`, WAL mode)**, local atomic rate-limit state (`.elevn-rate-limit.json`), verified `.db` backup snapshots, and an in-process Node.js scheduler daemon ([src/instrumentation.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/instrumentation.ts)).

### Why Serverless Ephemeral Hosting Is Not Compatible (Without DB Migration)
- Standard serverless platforms (e.g., Vercel Serverless Functions, AWS Lambda, Netlify Functions) mount read-only or ephemeral `/tmp` filesystems that vanish between invocations, break SQLite WAL persistence, break `.elevn-rate-limit.json`, and terminate long-lived `setInterval` scheduler workers.
- **Recommended V1 Production Architecture:** Deploy ELEVN on a **single persistent Linux VPS / VM or single-replica Docker host** with attached persistent block storage (`/var/lib/elevn`), fronted by **Caddy** or **Nginx** terminating TLS/HTTPS on port `443` and reverse-proxying to Next.js bound strictly to loopback `127.0.0.1:3000`.

```text
Internet (HTTPS :443, Custom Domain, Let's Encrypt TLS)
   │
   ▼
Reverse Proxy (Caddy / Nginx)
   ├── Sets X-Forwarded-Proto: https, terminates TLS
   └── Proxies to http://127.0.0.1:3000
          │
          ▼
Single Persistent Node.js 22 Process (`npm run start`)
   ├── Next.js 15 App Router SSR / API Routes / Server Actions
   ├── In-process Scheduler & Priority Worker Drain (`src/instrumentation.ts`)
   └── Reads/Writes Persistent Volume (/var/lib/elevn):
         ├── /var/lib/elevn/elevn.db (+ -wal / -shm)
         ├── /var/lib/elevn/.elevn-rate-limit.json
         └── /var/lib/elevn/backups/ (verified WAL-safe snapshots)
```

---

## 2. Hosting Requirements

- **Compute:** Single Linux host (Ubuntu 24.04 LTS / Debian 12 / Alpine Docker container), ≥ 1 vCPU, ≥ 1 GB RAM.
- **Runtime:** Node.js **22 LTS** (`package-lock.json` lockfile reproducibility via `npm ci`) + native build toolchain (`python3`, `make`, `g++`) when compiling `better-sqlite3` on target OS.
- **Storage:** Persistent SSD/block volume (≥ 10 GB free headroom for DB growth, WAL spikes, and 14d/8w/6m verified backups) with strict permissions (`chmod 700 /var/lib/elevn`).
- **Networking:** Inbound `80`/`443` only; keep Node bound strictly to `127.0.0.1:3000`.

---

## 3. Environment Separation & Variable Reference

All runtime environment validation lives in [src/lib/env.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/env.ts). Never commit `.env`, `.env.local`, `.elevn-auth-secret`, or `*.db` files (verified excluded in `.gitignore`). See [.env.example](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/.env.example).

| Variable | Required in Prod | Default / Notes |
| :--- | :--- | :--- |
| `NODE_ENV` | Managed by Next CLI | `'development'` \| `'test'` \| `'production'` (`next start` sets `'production'`). |
| `ELEVN_AUTH_SECRET` | **Yes (min 32 chars)** | HMAC-SHA256 session cookie signing key. Required in env so Edge [middleware.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/middleware.ts) enforces cryptographic cookie checks alongside Node SQLite session verification. |
| `ELEVN_DB_PATH` | **Recommended** | Persistent SQLite file path (e.g. `/var/lib/elevn/elevn.db`). Honored across dev, test, and production; paths inside `src/`, `public/`, `.next/`, or `node_modules/` are rejected. |
| `ELEVN_DEV_DB_PATH` | Optional safety guard | Optional dev DB path; strict env validation rejects `ELEVN_DB_PATH === ELEVN_DEV_DB_PATH` in production. |
| `ELEVN_BACKUP_DIR` | **Recommended** | External backup directory (e.g. `/var/lib/elevn/backups`). Rejected if inside `src/`, `public/`, or `.next/`. |
| `ELEVN_RATE_LIMIT_STORE` | Recommended | Persistent rate-limit file path (e.g. `/var/lib/elevn/.elevn-rate-limit.json`). |
| `ELEVN_FORCE_HTTPS_COOKIES` | `'true'` behind HTTPS | Forces `Secure` flag on session & env cookies and emits `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Leave `'false'` on local HTTP `127.0.0.1`. |
| `ELEVN_ALLOW_DEMO_MODE` | Optional (`'true'`) | Set to `'false'` in single-athlete production to block Demo sandbox switching (`403` on API / rejection on action) and force strict `'REAL'` scope. |
| `ELEVN_STRICT_ENV` | `'true'` in production | Fails startup immediately if required production configuration is invalid or directories are unwritable. |
| `ELEVN_CRON_SECRET` | Optional (min 24 chars) | Shared secret (`x-cron-secret` header) authorizing external cron calls to `POST /api/intelligence/triggers` (`action: "cron_tick"`). |
| `GROQ_API_KEY` | Optional | Server-only Groq LLM key. If absent or upstream fails, ELEVN stays fully functional using deterministic grounded analysis. |
| `ELEVN_LOG_LEVEL` | Optional (`INFO` prod) | `DEBUG` \| `INFO` \| `WARN` \| `ERROR` \| `FATAL`. |
| `ELEVN_LOG_FORMAT` | Optional (`json` prod) | `json` \| `pretty`. |
| `ELEVN_BACKUP_RETENTION_*` | Optional (`14`/`8`/`6`) | `ELEVN_BACKUP_RETENTION_DAILY`, `_WEEKLY`, `_MONTHLY`, `_MIN_FREE_BYTES`, `ELEVN_AUTO_BACKUP_RETENTION`. |

---

## 4. Production Build & Startup Commands

### Reproducible Build
```bash
npm ci
npx tsc --noEmit
npm run lint:src
npm test
npm run env:check -- --strict
npm run db:verify
npm run build
```

### Runtime Commands & Reverse Proxy Reference
```bash
# Start Next.js production server bound to loopback (behind Caddy/Nginx)
npm run start
```

Reference **Caddyfile** (automatic HTTPS + HSTS + forwarding proto):
```caddy
elevn.example.com {
    reverse_proxy 127.0.0.1:3000 {
        header_up X-Forwarded-Proto {scheme}
        header_up Host {host}
    }
}
```

Reference **systemd** unit behavior:
- Set `WorkingDirectory=/opt/elevn/current`
- Set `EnvironmentFile=/etc/elevn/elevn.env` (`chmod 600`)
- Run `ExecStart=/usr/bin/node ./node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3000`
- Send `SIGTERM` (`KillSignal=SIGTERM`, `TimeoutStopSec=15`) so [instrumentation.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/instrumentation.ts) cleanly invokes `stopIntelligenceSchedulerDaemon()` before exit.

---

## 5. Persistent Database, Backup & Migration Procedures

1. **Production Database Location:** Place `elevn.db`, `elevn.db-wal`, and `elevn.db-shm` on the persistent data mount (`/var/lib/elevn/elevn.db`), completely outside the build/release directory so code deployments never overwrite athlete records.
2. **Safe WAL-Aware Backup Policy:** Never use raw `cp`/`scp` on a live WAL database. Always use SQLite's Online Backup API via [backup-service.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/services/backup/backup-service.ts):
   - **Pre-deploy / manual snapshot:** `npm run backup:create -- --category=pre-migration`
   - **Automatic schedule:** Once per UTC day via server scheduler (`daily` / `weekly` on Sundays / `monthly` on day 1), verified with SHA-256 + `PRAGMA integrity_check` + `PRAGMA foreign_key_check`.
   - **Retention:** `14` daily, `8` weekly, `6` monthly snapshots (never prunes the last remaining verified backup).
3. **Database Restoration:**
   ```bash
   npm run backup:list
   npm run backup:verify -- --id=<backup-id>
   # Stop running web server before offline restore if needed
   npm run backup:restore -- --id=<backup-id> --confirm
   ```
   `restoreDatabaseFromBackup()` automatically captures a verified `pre-restore` snapshot and rolls back if post-restore integrity or foreign-key checks fail.
4. **Schema Migrations:** Boot-time `runProtectedMigrationSync()` executes additive, non-destructive DDL inside [init.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/db/init.ts) after recording pre-migration safety metadata. Never run destructive `DROP`/`TRUNCATE` commands without an explicit tested migration script and verified backup.

---

## 6. Authentication & Security Guarantees

- Session cookies (`elevn_session`) use `httpOnly: true`, `sameSite: 'lax'`, and `secure: true` whenever `X-Forwarded-Proto: https` or `ELEVN_FORCE_HTTPS_COOKIES=true`.
- Passwords use scrypt (`N=16384, r=8, p=1`) with constant-time dummy verification on missing emails.
- Session lifetime is 7 days with explicit server-side SQLite session revocation (`user_sessions.revoked_at`) on sign-out and password change.
- Strict athlete + `dataClass` (`REAL` vs `DEMO`) boundaries are resolved server-side in [environment.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/environment.ts) and [api-scope.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/auth/api-scope.ts); setting `ELEVN_ALLOW_DEMO_MODE=false` disables the Demo sandbox cleanly in production.

---

## 7. Background Processing & Scheduling Compatibility

- **Persistence Across Restarts:** All jobs live in SQLite (`intelligence_jobs`, `intelligence_schedules`). Jobs orphaned in `running` state after an unexpected crash recover automatically via `recoverStaleRunningJobs()`.
- **Concurrency & Duplication Prevention:** Conditional SQLite claim updates (`WHERE id = ? AND status IN ('pending', 'failed')`) plus `dedupeKey` prevent duplicate execution.
- **Separate Worker Process:** Not required for V1 single-instance Node deployment; however, if scaling behind multiple processes later, disable redundant in-process cron loops and schedule an external system cron timer to call:
  `POST /api/intelligence/triggers` (`{"action": "cron_tick"}`, header `x-cron-secret: $ELEVN_CRON_SECRET`).

---

## 8. Deployment & Rollback Workflow

### Zero-Overwrite Update Steps
1. Run `npm run backup:create -- --category=pre-migration` on the production host.
2. Run `npm run db:verify` to confirm source SQLite health (`integrity: ok`, `0` FK errors).
3. Pull release into a fresh artifact directory (`/opt/elevn/releases/<sha>`), leaving `/var/lib/elevn` untouched.
4. Execute `npm ci && npx tsc --noEmit && npm test && npm run env:check -- --strict && npm run build`.
5. Atomically swap `/opt/elevn/current` symlink, restart service (`systemctl restart elevn`).
6. Run `npm run deploy:verify -- --url=http://127.0.0.1:3000` (and HTTPS check `https://elevn.example.com/api/health`).

### Rollback Procedure
- **Code Regression (DB Compatible):** Switch `/opt/elevn/current` symlink back to the previous known-good release directory and restart `elevn`. Re-run `npm run deploy:verify`.
- **Database Regression:** Stop `elevn`, run `npm run backup:restore -- --id=<pre-migration-backup-id> --confirm`, switch release symlink back, start `elevn`, and verify `npm run db:verify` + `npm run deploy:verify`.

---

## 9. HTTPS, Domain & PWA Readiness

- **Service Worker & Cache Safety ([public/sw.js](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/public/sw.js), [next.config.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/next.config.ts)):**
  - `/sw.js` serves `Cache-Control: no-cache, no-store, must-revalidate` and `Service-Worker-Allowed: /` so browser clients discover new deployments promptly.
  - Precache uses `credentials: 'omit'` solely on static branding/icons/`/offline`. Authenticated SSR HTML, `/api/*`, Server Actions, and `_rsc` requests are **never** cached in Service Worker storage and emit `Cache-Control: no-store`.
  - Signing out dispatches `ELEVN_CLEAR_CACHES` cleanly.
  - Bump `SW_VERSION` in `public/sw.js` alongside static asset/offline shell updates so old `elevn-static-*` caches purge automatically on activation.
- **Remote Verification Note:** Local checks verify HTTP `http://127.0.0.1:3000` manifest, headers, offline shell, and build correctness; real public domain TLS certificates and remote mobile installability are verified once hosted behind your production domain + HTTPS proxy.

---

## 10. CI/CD Foundation

- Implemented three-job pipeline in [.github/workflows/ci.yml](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/.github/workflows/ci.yml) and local runner [ci-runner.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/scripts/ci-runner.ts) (`npm run ci` / `npm run ci:quick`).
- Executes on `main`/`master` pushes, pull requests, release tags (`v*.*.*`), and `workflow_dispatch`: `npm ci` → `typecheck` → full repo `lint` (`src` + `tests`) → `ci:secrets` → strict `env:check` → disposable `db:migrate:test` → categorized `test:unit` / `test:integration` / `test:e2e` → cached `next build` + disposable smoke `deploy:verify`.
- Intentionally stops at verified build/artifact preparation without auto-deploying to external cloud targets. See [docs/ci-cd-workflow.md](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/docs/ci-cd-workflow.md) for triggers, release workflow, and failure investigation.

---

## 11. Operational Health & Recovery Runbooks

All runtime events emit structured JSON logs (`ELEVN_LOG_FORMAT=json`) with `correlationId` and redacted metadata (see [error-handling.md](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/docs/error-handling.md)).

| Failure Scenario | Automatic Recovery | Diagnostics & Manual Intervention Required |
| :--- | :--- | :--- |
| **Startup / Env Validation Failure** | Logs `FATAL startup.env.invalid`; fails fast if `ELEVN_STRICT_ENV=true`. | Check `npm run env:check -- --strict`, fix missing/invalid variable in host `.env`, restart service. |
| **Database Unavailable / Locked** | SQLite `busy_timeout=5000`, `WAL`, `/api/health` returns `503`. | Verify persistent volume mount, permissions, `ELEVN_DB_PATH`, and free disk space. |
| **Database Corruption (`SQLITE_CORRUPT`)** | Logged as `FATAL db.init.failed`. | Stop server cleanly, inspect `npm run backup:verify`, run `npm run backup:restore -- --id=... --confirm`. |
| **Groq AI Provider Outage** | Deterministic evidence/analytics fallback returns grounded answers cleanly (`18s` timeout). | None required for core app; inspect `logger` `EXTERNAL_SERVICE_ERROR` entries & Groq quota if persistent. |
| **Background Job Crash / Timeout** | `ERR_JOB_TIMEOUT` / transient backoff retries up to `maxAttempts`; stale `running` recovery at tick/boot. | Inspect failed job in `/insights` Queue drawer or trigger `retryFailedJobAction`. |
| **Disk Exhaustion** | Backup creation aborts safely before staging if `< max(10MB, 2x DB)` free bytes (`insufficient_disk_space`). | Clear old artifacts outside backups, run `npm run backup:retention`, expand disk volume. |
| **Unexpected Process Termination** | `SIGTERM`/`SIGINT` drains active tick cleanly; ungraceful crash jobs recover on restart. | Restart via process supervisor (`systemd`/`docker`) and inspect structured logs. |
| **Failed Migration / Schema Drift** | `runProtectedMigrationSync` snapshots verified pre-migration DB before applying additive SQL. | Inspect `migrationHistory` via `/api/admin/backups`, run `npm run db:verify`, restore pre-migration backup if needed. |
| **Performance Degradation** | `logger.perf` records DB/service query timings per request (`ScopedDatasetCache` avoids repeated queries). | Filter date ranges on `/performance`, verify SQLite indexes via `db:verify`, inspect host CPU/disk I/O. |
| **Authentication / Session Failure** | Invalid or missing `elevn_session` rejects cleanly (`401` API / `307 /login` page) with constant-time checks. | Verify `ELEVN_AUTH_SECRET` (>= 32 chars) across Edge/Node processes & `ELEVN_FORCE_HTTPS_COOKIES` matches protocol. |
| **PWA Update / Offline Failure** | `/sw.js` enforces `no-cache, no-store`; new `SW_VERSION` clears stale `elevn-static-*` caches on activation. | Instruct client reload (`Skip Waiting` prompt via `PwaProvider`) or reset browser site storage for origin. |

---

## 12. Known Deployment Limitations & Technical Debt

1. **Single-Node Vertical Scale Limit:** Because SQLite is single-writer and rate-limit state uses `.elevn-rate-limit.json`, ELEVN V1 must run as **one active Node process** writing to the database rather than multi-container horizontal autoscaling.
2. **Edge Middleware Fallback Secret Check:** If `ELEVN_AUTH_SECRET` is omitted and Node falls back to disk `.elevn-auth-secret`, Edge middleware delegates signature checking to Node route handlers/Server Actions. Always set `ELEVN_AUTH_SECRET` in production env.
3. **Local Git Initialization Pending:** The repository folder does not yet have `.git` initialized or a pushed GitHub remote; run `git init -b main` and push to GitHub to activate remote CI triggers in [.github/workflows/ci.yml](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/.github/workflows/ci.yml). (All ESLint and TypeScript checks across `src/` and `tests/` are clean.)
