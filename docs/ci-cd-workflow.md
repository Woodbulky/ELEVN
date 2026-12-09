# ELEVN — CI/CD Pipeline & Automated Release Workflow

> Lightweight, solo-developer GitHub Actions & local verification workflow keeping regressions, secret leaks, type errors, lint violations, and broken builds out of `main` and production.

---

## 1. CI/CD Architecture

ELEVN uses a **two-layer verification pipeline**:
1. **Remote CI ([.github/workflows/ci.yml](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/.github/workflows/ci.yml)):** Runs on GitHub Actions (`ubuntu-latest`, Node.js `22`) with three dependent jobs (`quality_and_unit` → `integration_and_migrations` → `production_build`).
2. **Local Pipeline Runner ([src/scripts/ci-runner.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/scripts/ci-runner.ts)):** Mirrors CI cleanly on the developer's workstation (`npm run ci` for full gate, `npm run ci:quick` for pre-commit fast feedback) using exact cross-platform Node invocations.

> **Important:** CI intentionally builds and verifies release artifacts (`actions/upload-artifact@v4`) without automatically deploying to any public production host without explicit operator action.

---

## 2. Pipeline Triggers

- **Pull Requests (`pull_request` → `main`, `master`):** Validates code quality, unit/integration/E2E suites, disposable DB migrations, and production build before merge.
- **Branch Pushes (`push` → `main`, `master`):** Re-validates merged state on trunk.
- **Release Tags (`push` tags `v*.*.*`) & Manual Release Gate (`workflow_dispatch` with `release_check: true`):** Packages a non-secret release artifact bundle (`.next`, `public`, `src`, manifests, lockfile — excluding `.next/cache`, `*.db`, `.env*`) ready for manual host rollout.

---

## 3. Automated Checks

| Stage | Command | Purpose |
| :--- | :--- | :--- |
| **Dependency Lock** | `npm ci` | Reproducible install from `package-lock.json` |
| **TypeScript Check** | `npm run typecheck` | Strict compilation (`tsc --noEmit`) |
| **Repository Lint** | `npm run lint` | Zero-error ESLint across **both** `src/` and all `tests/` (`0` debt) |
| **Secret Hygiene Scan** | `npm run ci:secrets` | Checks `.gitignore` safeguards and scans tracked source/tests/docs for accidental keys (`gsk_`, private keys, raw hex secrets) |
| **Strict Env Check** | `npm run env:check -- --strict` | Validates env schema using disposable CI placeholders in `/tmp` |
| **Disposable Migration** | `npm run db:migrate:test` | Verifies fresh + populated `VACUUM INTO` pre-migration snapshot, `integrity_check`, and `foreign_key_check` in `os.tmpdir()` |
| **Categorized Tests** | `test:unit`, `test:integration`, `test:e2e` | Executes all 29 Node test suites cleanly in isolated temp/in-memory DBs |
| **Production Build & Smoke** | `npm run build` + `deploy:verify` | Builds `.next`, starts temporary smoke server on port `3019` with `/tmp` DB, verifies `/api/health`, `/login`, PWA shell, and `401` guards |

---

## 4. Test Execution Strategy & Categories

ELEVN groups automated checks by speed and cost so solo iteration stays fast without skipping critical coverage:

- **Unit (`npm run test:unit`, 12 suites — PR & `ci:quick`):** Validation schemas, data quality, domain analytics, personal baselines, statistical relationships, evidence/confidence, recommendations, design tokens, navigation helpers, accessibility contracts, PWA readiness, and performance equivalence.
- **Integration (`npm run test:integration`, 16 suites — PR / push CI & `npm run ci`):** SQLite triggers, background priority queue, intelligence workspace, goals, multi-athlete CRUD isolation, Groq timeout/sanitization, API errors, Priorities 1–3 security/auth, backup/restore, error handling, observability/redaction, deployment readiness, CI failure scenarios, and data integrity.
- **End-to-End (`npm run test:e2e`, 1 suite):** Full multi-domain athlete workflow simulation.
- **Browser CDP Suites (`npm run test:browser:pwa`, `npm run test:browser:perf` — Pre-release / manual UI edits):** Real headless Chrome verification scripts under `scripts/` — reserved for UI/PWA/performance changes or release readiness rather than every minor backend commit.

---

## 5. Environment & Secret Management in CI

- Real API keys, `.env`, `.env.local`, `.elevn-auth-secret`, and production `elevn.db` are excluded in `.gitignore` and must never enter Git or CI logs.
- CI uses non-sensitive placeholder values scoped to `/tmp` (`ci_validation_placeholder_secret_minimum_32_characters_long`) strictly for strict env validation and smoke-server verification.
- Automated tests use `:memory:` SQLite or `os.tmpdir()` (`setupIsolatedTestAuthDb`) so live `elevn.db` is never touched or modified during CI runs.

---

## 6. Database Migration Safety Rules

1. Never auto-run unverified destructive DDL on production `elevn.db`.
2. Test every additive schema update cleanly with `npm run db:migrate:test` before pushing.
3. Always run `npm run backup:create -- --category=pre-migration` and `npm run db:verify` on the production server before applying a release containing schema updates.
4. Remember **application code rollback does not automatically reverse schema changes** — restore the verified `pre-migration` snapshot via `npm run backup:restore -- --id=<id> --confirm` if schema rollback is required.

---

## 7. Recommended Git & Release Workflow (Solo Developer)

- **Branching Model:** Lightweight GitHub Flow — keep `main` always releasable; work on short topic branches (`feat/...`, `fix/...`) or focused commits, merge via PR once all 3 CI jobs turn green.
- **Local Workspace Git Setup:** Once initializing Git cleanly (`git init -b main`), add your GitHub remote and enable branch protection on `main` requiring status checks:
  - `Static Checks, Env Hygiene & Unit Tests`
  - `Disposable Migrations, Integration & E2E Tests`
  - `Production Build & Verification`
- **Release Steps:**
  1. Run full local verification: `npm run ci`
  2. Tag semantic version: `git tag -a v1.0.0 -m "Release v1.0.0"` and push tag (`git push origin v1.0.0`).
  3. Run pre-release browser checks (`npm run test:browser:pwa`, `npm run test:browser:perf`) when UI/PWA code changed.
  4. On production server: create pre-deploy backup (`npm run backup:create -- --category=pre-migration`) → deploy release artifact → restart service → run `npm run deploy:verify`.

---

## 8. Failure Reporting & Investigation

- Each GitHub Actions job writes status markdown into `$GITHUB_STEP_SUMMARY` and exits non-zero immediately on failure (`TypeScript`, `ESLint`, secret scan, migration check, test assertions, or `next build`).
- Locally, `npm run ci` fails fast on the broken step, prints `[CI SUMMARY FAILED]` with exact `failedStep`, `exitCode`, and elapsed milliseconds, and never prints env secrets.
- Re-run individual checks directly (`npm run typecheck`, `npm run lint`, `npm run test:unit`, `npm run db:migrate:test`, `npm run env:check -- --strict`) for immediate iteration.

---

## 9. Caching & Pipeline Performance

- **Dependency Caching:** `actions/setup-node@v4` with `cache: "npm"` reuses `node_modules` keyed on `package-lock.json`.
- **Next.js Build Caching:** `actions/cache@v4` caches `.next/cache` keyed on `package-lock.json`, `src/**`, and `next.config.ts`.
- **Browser Test Discipline:** Heavy Chromium CDP suites run manually/pre-release instead of blocking quick PR loops.

---

## 10. Known Limitations

- The local workspace does not yet contain a `.git` repository or GitHub remote (`GIT_PRESENT: false`); GitHub Actions runs automatically once committed and pushed to GitHub.
- Release artifacts require manual server deployment (pre-deploy backup + artifact copy + service restart + `deploy:verify`) to satisfy zero unapproved public auto-deployment.
