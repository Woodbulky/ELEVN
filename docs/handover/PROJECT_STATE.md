# ELEVN — Verified Repository & Project State (`Prompt 50` Baseline)

> **Evaluation Date:** December 9, 2026 | **Candidate Tag Recommendation:** `v1.0.0-rc.1` *(held pending `Option B` refinement; `package.json`: `"0.1.0"`)*

---

## 1. Exact Repository & Runtime Baseline (`Phase 2`)

| Item | Directly Verified Fact |
|---|---|
| **Workspace Root** | `c:\Academics\Engineering Design & Innovation\ELEVN\ELEVN - Mid-Sem` |
| **Git State** | `.git` **absent** (`Test-Path '.git'` = `False`); `.github/workflows/ci.yml` untested on remote GitHub runner (`TD-01` / `DEF-004`). |
| **OS & Runtime** | Windows PowerShell (`npm.ps1` script execution disabled by local policy; run `node ...` binaries directly or `cmd /c npm ...`), Node.js **`v22.23.1`**. |
| **Dependencies (`package.json`)** | `next@^15.1.0` (`15.5.26` runtime), `react@^19.0.0`, `react-dom@^19.0.0`, `typescript@^5.7.0`, `better-sqlite3@^11.7.0`, `drizzle-orm@^0.38.0`, `zod@^3.24.0`, `groq-sdk@^1.6.0`, `uuid@^11.0.0`, `tsx@^4.19.0`, `eslint@^9`. |
| **Codebase Footprint** | **`25`** `src/app/**/page.tsx` routes, **`27`** `/api/*` + `/performance/export` route handlers (`28`), **`14`** `src/actions/*.ts`, **`85`** `src/services/**/*.ts` (`14` domains), **`8`** `src/engines/*.ts`, **`26`** SQLite tables (`src/lib/db/schema.ts`), **`40`** test files (`tests/*.test.ts`). |
| **Sensitive / Local Files (Protected via `.gitignore`, NEVER Committed)** | `.env`, `.env.local`, `.elevn-auth-secret`, `.elevn-rate-limit.json`, `elevn.db`, `elevn.db-wal`, `elevn.db-shm`, `backups/` (note: workspace also contains local unindexed folder `chatgpt/` — verify with owner before staging Git). |
| **Live `elevn.db` Read-Only Check** | `integrity: ok`, `foreignKeyErrors: 0`, `tableCount: 26`, `missingTables: []`, match counts: `DEMO: 15`, `REAL: 19`, `TEST: 2`. |

---

## 2. Fresh Prompt 50 Verification Evidence (`Observed Results`)

### 2.1 Full 10-Stage Local CI (`node --import tsx src/scripts/ci-runner.ts`)

Executed against clean workspace cleanly (`exit code: 0`, total duration `206,795 ms`):

| Stage | Status | Directly Observed Result | Duration |
|---|---|---|---|
| `1. TypeScript Typecheck` | **PASS** | `tsc --noEmit` `0` errors | `5,481 ms` |
| `2. Full Repository ESLint` | **PASS** | `eslint src tests` `0` errors | `36,008 ms` |
| `3. Secret & Hygiene Scan` | **PASS** | `372` scanned files, `0` findings | `1,552 ms` |
| `4. Strict Env Validation` | **PASS** | `ok: true`, `strict: true` (disposable temp config) | `987 ms` |
| `5. Disposable SQLite Migration` | **PASS** | `freshStatus=completed`, `upgradeStatus=completed`, `26` tables, `0` FK errors | `1,557 ms` |
| `6. Unit Tests` | **PASS** | **`81/81` passing** across `28` suites (`0` failed/skipped) | `9,341 ms` |
| `7. Integration Tests` | **PASS** | **`130/130` passing** across `26` suites (`0` failed/skipped) | `45,669 ms` |
| `8. End-to-End Tests` | **PASS** | **`1/1` passing** (`e2e-demo-workflow.test.ts`) | `6,809 ms` |
| `9. Live DB Read-Only Verify` | **PASS** | `elevn.db` `integrity: ok`, `0` FK errors | `1,058 ms` |
| `10. Production Next.js Build` | **PASS** | `next build` clean (`103 kB` shared, `/` `8 kB (114 kB total)`, `/insights` `21.9 kB (137 kB)`) | `98,332 ms` |

### 2.2 Isolated Service & Reference Fixture Verification (`audit-p50-verification.ts`, exit `0`)

Executed against isolated `os.tmpdir()` SQLite database (`elevn.db` untouched):
- **Phase 9 (Auth, Onboarding & Ownership):** User registration + login verified (`ok: true`); mid-onboarding `step 2` (`in_progress`) resumed & completed cleanly (`completed`); cross-athlete match update rejected (`404 NOT_FOUND`).
- **Phase 12 (Exact Reference Math Fixtures):**
  - *Batting (`40/30 out`, `60/40 not out`, `20/25 out`):* `runs: 120`, `balls: 95`, `innings: 3`, `dismissals: 2`, `avg: 60`, `sr: 126.32`, `rpi: 40`, `hs: 60` (`100%` exact).
  - *Bowling (`4.0 ov 24r/2w`, `3.2 ov 20r/1w`):* `balls: 44`, `overs: 7.2`, `runs: 44`, `wickets: 3`, `econ: 6.00`, `avg: 14.67`, exact `sr: 14.67` (`calculateAggregatedBowling` rounds 1 decimal to `14.7`).
  - *Training Load (`60m × 7` + `90m × 6`):* `load7d: 960 AU`, `duration7d: 150 min`, `sessions7d: 2` (`DEF-001` legacy `calculatePeriodLoad` 8-day boundary reproduced honestly: returned `600 AU` vs `300 AU` on `7d` check).
  - *Sleep (`7, 8, missing, 6, 9`):* `4` logged nights, mean `7.5h` (`missing` never padded).
- **Phase 13–17 & 21–22 (ML, Longitudinal, 12-Step Loop & Propagation):** Temporal pre-cutoff `2026-10-15` baseline invariant (`true`); ML targets honestly gated (`3` `BASELINE_ONLY`, `1` `INSUFFICIENT_DATA`, `21.33 ms`); 12-step closed loop ran start-to-finish preserving frozen evaluation baseline (`hasFrozenBaseline: true`, `outcomeClassification: INSUFFICIENT_EVIDENCE` after 1 post-action match); `40 -> 55` run edit propagated exact `+15` runs delta; sleep delete decremented count cleanly (`11 -> 10`).
- **Phase 18–19 (12 Questions Offline Q&A + Resilience):** Prompt injection (`"299.9"` causal phrasing) blocked (`hallucinationBlocked: true`); empty athlete honest (`0 matches, 0 training sessions, 0 sleep logs`). However, **`8/12`** diverse Phase 18 offline questions resolved to generic `["historical_evidence"]`, and all `12/12` opened with the same summary lead (`AUD-03`).
- **Phase 24 & 29 (Backup & WAL Restore):** `preBakMatches: 10` -> extra match -> `postMutateMatches: 11` -> `restoreDatabaseFromBackup` -> **`postRestoreMatches: 10`** (`backupOk: true`, `restoreOk: true`, `233.09 ms`).

### 2.3 Live Production HTTP, PWA & 7-Viewport Browser Checks (`audit-p50-browser.mjs`, `audit-p50-pwa.mjs`)

- **Post-Deploy HTTP Checks (`http://127.0.0.1:3042`):** `GET /api/health` (`200 healthy`), `/login` (`200`), `/manifest.webmanifest` (`200`), `/sw.js` (`200`), unauth `/api/admin/backups` (`401`), unauth `/api/intelligence/triggers` cron (`401`) — **`6/6` PASS**.
- **7-Viewport Matrix (`360, 390, 430, 768, 1024, 1440, 1920` × `8` routes = `56` checks):** **`OVERFLOW_FAILS: 0`, `JS_ERRORS: 0`**.
- **PWA Verification (`audit-p50-pwa.mjs` on `:3043`):** `swInfo` (`activated`), `22` cached public/static entries, **`leakedPrivateCount: 0`**, `hasSwActive: true`, `offlineBannerVisible: true`, `jsErrors: []`.
- **Legacy Script Drift Found (`AUD-11`):** Running `scripts/verify-pwa-browser.mjs` timed out (`PWA_EXIT: 1`) waiting for post-register URL `'/'`, whereas `AuthCardForm.tsx:123-125` actually redirects new un-onboarded accounts to **`'/onboarding'`** (same defect confirmed in `scripts/verify-performance-workflows.mjs:204`).

---

## 3. Reproducibility & Deployment Readiness Summary (`Phase 53`)

A new developer on **Node.js `22`** + Windows/Linux/macOS **can reliably reproduce** local development, tests, production `next build`, `next start`, WAL backups, and offline fallbacks cleanly using [../../deploy.md](../../deploy.md).  
Public internet SaaS hosting requires: (1) initializing `.git` + GitHub remote (`TD-01`), (2) single-instance persistent-disk Render hosting (`ELEVN_DB_PATH=/var/lib/elevn/elevn.db`) rather than ephemeral Vercel serverless, (3) outbound SMTP/email reset delivery (`TD-03`), and (4) fixing `AUD-01..AUD-04` first under owner approval.
