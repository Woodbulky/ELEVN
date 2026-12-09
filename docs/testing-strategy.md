# ELEVN — Testing Strategy & Latest Verified Results

> **Latest Full Verification Run (`npm run ci` — Post Prompt 48 Complete System Integration & End-to-End Validation):** **PASSED** (**`212` total passing automated assertions** across `40` test files / `55` test suites: **`81` Unit + `130` Integration + `1` E2E**, `0` failed, `0` skipped, TypeScript `0` errors, ESLint `0` errors/warnings, Secret Scan `363` files/`0` findings, Live `elevn.db` `26` tables/`integrity: ok`/`0` FK errors, Production Build exit `0`).

---

## 1. Test Categories, Frameworks & Execution Commands

All automated tests execute via Node.js native test runner (`node --import tsx --test`), zero external Jest/Playwright test-framework lock-in. Browser UI/responsive/PWA verifications execute against live Next.js production servers using headless Chrome DevTools Protocol (`scripts/*.mjs`).

| Category | Command | Scope & Coverage (`tests/*.test.ts`) |
|---|---|---|
| **Unit Tests (`13` files, `81` tests)** | `npm run test:unit` | `validation.test.ts`, `data-quality.test.ts`, `domain-analytics.test.ts`, `personal-baselines.test.ts`, `performance-relationships.test.ts`, `evidence-confidence.test.ts`, `recommendation-engine.test.ts`, `ui-design-system.test.ts`, `navigation-and-workflows.test.ts`, `accessibility-audit.test.ts`, `pwa-readiness.test.ts`, `performance-optimization.test.ts`, `performance-reporting.test.ts` |
| **Integration & Security (`26` files, `130` tests)** | `npm run test:integration` | `intelligence-triggers.test.ts`, `background-jobs-and-queue.test.ts`, `intelligence-workspace.test.ts`, `athlete-goals.test.ts`, `goals-development.test.ts`, `comprehensive-crud-isolation.test.ts`, `groq-safeguards.test.ts`, `ux-ssr-and-api-errors.test.ts`, `security-priority1.test.ts`, `security-priority2.test.ts`, `security-priority3.test.ts`, `backup-and-recovery.test.ts`, `error-handling.test.ts`, `observability-and-logging.test.ts`, `deployment-readiness.test.ts`, `ci-cd-pipeline.test.ts`, `onboarding-ftue.test.ts`, `data-integrity.test.ts`, `ml-foundation.test.ts`, `longitudinal-intelligence.test.ts`, `contextual-relationships.test.ts`, `recommendation-intelligence.test.ts`, `outcome-intelligence.test.ts`, `personalization-intelligence.test.ts`, `extensible-architecture.test.ts`, `system-integration.test.ts` |
| **End-to-End (`1` file, `1` workflow test)** | `npm run test:e2e` | `e2e-demo-workflow.test.ts` (18-step isolated athlete workflow confirming zero cross-leakage onto `REAL` athlete records) |
| **Live Browser CDP Verification (`8` scripts)** | `node scripts/verify-*.mjs` (`npm run test:browser:pwa`, `npm run test:browser:perf`) | `verify-accessibility-browser.mjs`, `verify-navigation-workflows.mjs`, `verify-performance-workflows.mjs`, `verify-pwa-browser.mjs`, `verify-reporting-browser.mjs`, `verify-responsive-browser.mjs`, `benchmark-browser.mjs`, `benchmark-performance.ts` |

---

## 2. Database & Environment Isolation Strategy

- **Zero Live DB Contamination:** Automated tests construct ephemeral SQLite databases via `new Database(':memory:')` or `os.tmpdir()` (`ELEVN_DB_PATH` + `initializeDatabase`), closing and deleting temp files cleanly in `finally` blocks.
- **Seed & Scope Verification:** Integration tests seed distinct `REAL` (`athlete-alpha`, `athlete-beta`), `DEMO`, `TEST`, and `UNKNOWN` rows verifying strict API/query exclusion (`401`/`403`/`404`).
- **Live DB Read-Only Guard (`npm run db:verify`):** Runs `PRAGMA quick_check` / `integrity_check` and `foreign_key_check` strictly read-only without modifying `elevn.db`.

---

## 3. Known Testing Coverage Gaps

1. **GitHub Actions Hosted Execution:** `.github/workflows/ci.yml` is verified syntactically and mirrors local `npm run ci` (`tsc`, `eslint`, `secret-scan`, `env-check`, `db:migrate:test`, `test:unit`, `test:integration`, `test:e2e`, `next build`), but remote GitHub Actions cloud runners have not been executed because the workspace has no initialized `.git` origin remote.
2. **Real Live Groq Network Calls inside Automated Tests:** `groq-safeguards.test.ts` and `performance-reporting.test.ts` test deterministic fallback and sanitization deterministically offline rather than calling external `api.groq.com` endpoints in CI.
3. **Live HTTPS Mobile Install Store Prompts:** Chrome desktop/headless verifies manifest, service worker registration, and `/offline` fallback cleanly; real iOS Safari / Android Play Store / mobile TLS install testing remains external host verification once deployed behind HTTPS.
