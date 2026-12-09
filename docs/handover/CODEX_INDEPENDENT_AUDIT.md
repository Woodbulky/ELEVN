# CODEX INDEPENDENT AUDIT BRIEF

Use this audit-only checklist when opening ELEVN cleanly in a new engineering environment (e.g., ChatGPT Codex). **Complete Steps 1–23 strictly in read/verification mode before editing source files, schemas, or UI.**

---

## Audit Rules Before Changing Anything

- **Audit-Only First:** Do NOT immediately rebuild ELEVN, redesign pages, replace SQLite, drop tables, or implement speculative Prompt 51+ features.
- **Verify Claims Against Code:** Treat prior documentation (including Prompt 49/50 reports) as hypotheses to verify directly against `src/`, `tests/`, and runtime execution.
- **Protect Live Data:** Never mutate `elevn.db`, never inspect or print `.env`, `.env.local`, `.elevn-auth-secret`, or `REAL` PII rows. Run all automated/browser tests against `:memory:` or `os.tmpdir()` (`ELEVN_DB_PATH`).

---

## 23-Step Independent Audit Sequence

1. Read [../../AGENTS.md](../../AGENTS.md) in full.
2. Read [START_HERE.md](START_HERE.md) and [PROJECT_STATE.md](PROJECT_STATE.md).
3. Inspect complete repository tree (`src/`, `tests/`, `scripts/`, `docs/`, root configs).
4. Verify Git state (`Test-Path '.git'` / `git status` — confirm `.gitignore` blocks `.env*`, `*.db*`, `.elevn-*`, `backups/`).
5. Verify actual dependencies in [../../package.json](../../package.json) (Next.js `15.5.x`, React `19`, TypeScript `5.7`, `better-sqlite3`, `drizzle-orm`, `zod`, `groq-sdk`, `tsx`, zero Redis/Playwright/external ORM).
6. Inspect database architecture (`src/lib/db/{schema,init,index}.ts`) and run read-only `node --import tsx src/scripts/deploy-preflight.ts db-verify`.
7. Verify data protection, session ownership (`getActiveScope` / `resolveAuthenticatedApiScope`), CSRF Origin checks, and rate limits (`src/lib/{auth,security,environment}.ts`).
8. Verify analytical math parity (`src/engines/*`, `src/services/analytics/*`, [../metric-dictionary.md](../metric-dictionary.md)) — confirm `DEF-001` (`calculatePeriodLoad` `days+1` window) and check whether `AUD-01` (`Recovery Score %`) remains live.
9. Run `node --import tsx src/scripts/ci-runner.ts` cleanly when no dev server shares `.next/` and verify all `10` stages (`tsc`, `eslint`, `secret-scan`, `env-check`, `db-migrate-test`, `212/212` tests, `db-verify`, `next build`).
10. Inspect live isolated production Chrome CDP scripts — note `scripts/verify-pwa-browser.mjs:202` and `scripts/verify-performance-workflows.mjs:204` (`'/'` vs `'/onboarding'` script drift `AUD-11`).
11. Review the live website visually across `/` (Empty & Demo), `/matches/*`, `/training/new`, `/wellness/new`, `/timeline`, `/goals`, `/performance` (`?view=cricket,relationships,reports`), `/insights`, `/report`, `/profile`, `/offline`, and `360px`–`1920px` viewports.
12. Verify Backend-to-Frontend wiring (`25` pages, `14` Server Actions, `27` `/api/*` + `/performance/export` — spot the `14` REST endpoints lacking direct UI callers).
13. Audit the Intelligence pipeline (`src/services/{ml,longitudinal,relationships,decisions,outcomes,personalization,intelligence}/`): verify ML stays safely gated at `BASELINE_ONLY` for small cohorts (`< 18` matched rows).
14. Audit conversational grounding & fallback Q&A (`src/services/intelligence/question-evidence.ts:496-578` + `chat-service.ts`): reproduce `AUD-03` (`focusRecommendationId` lock-in + `\b...\b` regex misses + unimplemented date ranges).
15. Verify Outcome Evaluation (`src/services/outcomes/*`) preserves frozen original baselines and distinguishes acceptance/completion from effectiveness.
16. Verify Personalization (`src/services/personalization/*`) preserves `A–I` knowledge provenance and prompt-injection checks (`TD-13` JSON storage).
17. Cross-check prior documentation claims vs runtime code (`14` hypotheses in `relationships/registry.ts` vs `12` in older docs; `Recovery Score %` prohibition vs UI).
18. Catalog architectural duplication (`/report` vs `/performance?view=reports`; `GoalsWorkspace` on `/goals` & `/profile`; legacy `src/engines/` vs `src/services/reporting/`).
19. Verify all `AUD-01`–`AUD-11` and `TD-01`–`TD-13` defects independently with reproduction steps.
20. Rank high-value product refinements (starting with Prompt 49 **Option B**: purge `Recovery Score %`, fix `MatchForm` `5/10` sliders, fix `question-evidence.ts` fallback routing, declutter `/insights`, consolidate `/report` & `/profile`, expose optional `TrainingForm` metrics).
21. Establish your own independent **Product Classification (`1–6`)**.
22. Establish your own independent **Release Readiness Classification (`1–5` / `Verdict A–F`)**.
23. Present your evidence-backed plan to the project owner and request explicit approval before modifying code, schemas, or Git state.
