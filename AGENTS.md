# AGENTS.md — Instructions for AI Coding Agents Working on ELEVN

This repository contains **ELEVN**, an individual athlete performance intelligence platform connecting cricket match performance, skill training, physical development, sleep, recovery, nutrition, goals, and evidence-backed explanations.

Always verify behavior directly against the codebase before proposing or applying changes.

---

## 1. Project Identity

- **Primary User:** Individual cricket athletes managing personal development (extensible architecture for future sports).
- **Core Loop:** `COLLECT → NORMALIZE → ANALYZE → LEARN → EXPLAIN → ACT → MEASURE AGAIN`
- **Differentiator:** ELEVN never presents generic fitness chatbots or fabricated readiness scores. Every insight and explanation originates from deterministic, context-isolated statistical calculations audited for sample sufficiency and framed strictly with non-causal language.

---

## 2. Architectural Principles

1. **Audit Before Modifying:** Inspect existing routes (`src/app/`), Server Actions (`src/actions/`), services (`src/services/`), engines (`src/engines/`), and SQLite schema (`src/lib/db/schema.ts`, `src/lib/db/init.ts`) before writing new abstractions. Never duplicate analytics engines.
2. **Preserve Data Integrity:** All mutations must validate via Zod (`src/lib/validation/schemas.ts`), respect SQLite WAL transactions (`runWriteTransaction` in `src/lib/db/index.ts`), and preserve strict foreign keys (`PRAGMA foreign_keys = ON`).
3. **Enforce Ownership Boundaries:** Every server read and mutation must scope strictly by authenticated `athleteId`, `dataClass` (`REAL` vs `DEMO`; never `TEST`/`UNKNOWN`), and `recordStatus = 'active'`. Use `getActiveScope()` for RSC/Actions and `resolveAuthenticatedApiScope(req)` for REST endpoints.
4. **Deterministic Core + Grounded AI:** Analytics belong in TypeScript (`src/engines/*`, `src/services/analytics/*`). LLMs (`src/lib/groq.ts`, `openai/gpt-oss-120b`) only narrate already-computed evidence and must always retain clean deterministic fallback paths.
5. **Solo-Developer Maintainability:** Keep architectures cohesive and dependency-light. Do not introduce microservices, Redis, cloud lock-in, or external SaaS dependencies without explicit project-owner approval.

---

## 3. Data Protection Rules

- **NEVER** delete or overwrite real athlete data (`elevn.db`) during development, seeding, or testing.
- **NEVER** seed `DEMO` data into `REAL` athlete records or mix `DEMO`/`TEST` rows into `REAL` analytics.
- **NEVER** read, print, or commit `.env`, `.env.local`, `.elevn-auth-secret`, `GROQ_API_KEY`, session cookies, or private athlete records into code or docs.
- **NEVER** execute destructive schema changes (`DROP TABLE`, dropping columns, wiping rows) without explicit approval; use non-destructive additive helpers in `src/lib/db/init.ts` guarded by `runProtectedMigrationSync`.
- **ALWAYS** run automated and browser tests against disposable `:memory:` or `os.tmpdir()` databases (`ELEVN_DB_PATH`).

---

## 4. Standard Implementation Workflow

1. Read relevant documentation starting from `docs/README.md`.
2. Inspect the exact source files, schemas, and tests you plan to touch.
3. Identify reusable helpers (`ScopedDatasetCache`, `cricket-performance.ts`, `withObservedApi`, etc.).
4. Implement the smallest clean, backward-compatible change.
5. Run relevant targeted tests (`node --import tsx --test tests/<file>.test.ts`).
6. Run full validation before declaring completion (`npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`, `npm run db:verify`, or `npm run ci`).
7. Verify interactive UI workflows in headless Chrome when touching UI/CSS/navigation, using isolated temp DBs.
8. Update affected documentation per `docs/README.md` Section "Documentation Maintenance".
9. Report only directly observed changes, test counts, and limitations.

---

## 5. Design & Analytics Rules

- **Visual Identity:** Honor the white, forest-green design system (`src/app/globals.css`: `#ffffff` canvas, `#163f32` forest green primary, restrained `#ad803d` gold for decoration only, self-hosted `Inter`, sentence case, 4px spacing, semantic tokens, responsive 1440-to-360px layout, light theme only, zero dark glassmorphism or decorative glow). See `docs/UI_UX_REDESIGN.md` and `docs/design-system.md`.
- **Analytics Accuracy:**
  - Never fabricate values when records are empty (`null` renders as `—`, never `0` where denominator is zero).
  - Bowling overs use cricket base-6 notation (`oversToBalls`: `6.5` = `41` deliveries).
  - Unrated training sessions (`rpe = null`) count toward Duration and Missing RPE, never as `0 AU`.
  - Never combine cricket, training, sleep, recovery, and nutrition into an arbitrary synthetic overall score.
  - Never collapse distinct match contexts (e.g., Leather/Ground/T20 vs Tennis/Box/Turf) unless explicitly showing side-by-side comparison caveats.
  - Never infer causation from observational correlations (`r`/`rho`) or imply completing training caused goal progress.
  - Layer 3 ML (`src/services/ml/`): strictly separate train/eval (`date < targetDate`), retain simple baselines unless a model beats all baselines out-of-sample (`VALIDATED_FOR_LIMITED_USE`), and never expose unvalidated ML forecasts or clinical/injury anomaly diagnoses.

---

## 6. AI Rules (Groq Integration)

- Groq calls (`src/lib/groq.ts`) are server-only (`connect-src 'self'` CSP).
- Pass only deterministic, pre-aggregated metrics/evidence (bounded context sizes) to Groq.
- Enforce `enforceRecommendationNonCausation` and numeric verification (`validateAndSanitizeGroqReply` / `collectAllowedNumbers`) so ungrounded numbers or medical claims cannot leak to users.
- Always test and preserve non-blocking deterministic fallback when `GROQ_API_KEY` is missing, rate-limited, or network-blocked.

---

## 7. Reporting & Verification Honesty

- Report actual files changed, commands executed, pass/fail counts observed after your final edit, and verified `elevn.db` integrity status.
- Explicitly classify work as `Fully Implemented and Verified`, `Partially Implemented`, `UI-Only`, `Blocked`, or `Deferred`. Never mark unverified or UI-only work as complete.

---

## 8. Recommended Reading Order for New Agents

1. [docs/handover/START_HERE.md](docs/handover/START_HERE.md) & [docs/handover/CODEX_INDEPENDENT_AUDIT.md](docs/handover/CODEX_INDEPENDENT_AUDIT.md) — Prompt 50 closure entry point & independent audit protocol *(start here after roadmap completion)*
2. [docs/release/FINAL_RELEASE_EVALUATION.md](docs/release/FINAL_RELEASE_EVALUATION.md) & [docs/audit/product-reality/README.md](docs/audit/product-reality/README.md) — Prompt 50 dual classifications (`VERDICT D`), Release Gates `A–G`, and Prompt 49 unbiased Product Reality Audit (`AUD-01..AUD-11`)
3. [README.md](README.md) & [deploy.md](deploy.md) — Product scope, stack, GitHub/Render/Vercel deployment rules, and CLI overview
4. [docs/project/developer-handover.md](docs/project/developer-handover.md) — Historical architectural invariants & handover baseline
5. [docs/architecture.md](docs/architecture.md) — System boundaries, data flows & Mermaid diagrams
6. [docs/database-schema.md](docs/database-schema.md) — Complete 26-table schema, ownership & scope isolation
7. [docs/metric-dictionary.md](docs/metric-dictionary.md) — Verified math formulas & source locations
8. [docs/intelligence-architecture.md](docs/intelligence-architecture.md) — Evidence pipeline, scheduler daemon & Groq boundaries
9. [docs/api-design.md](docs/api-design.md) — All 27 HTTP REST routes (+ `/performance/export`) & 14 Server Action modules
10. [docs/ml/machine-learning-strategy.md](docs/ml/machine-learning-strategy.md) — Layer 3 ML specs, data readiness & eligibility gates (`BASELINE_ONLY` in sparse samples)
11. [docs/architecture/extensible-architecture-and-extension-guide.md](docs/architecture/extensible-architecture-and-extension-guide.md) & [docs/future/future-expansion-strategy-and-matrix.md](docs/future/future-expansion-strategy-and-matrix.md) — Target boundaries, extension POCs & 20-area expansion readiness matrix
12. [docs/project/feature-inventory.md](docs/project/feature-inventory.md) & [docs/project/technical-debt-and-known-issues.md](docs/project/technical-debt-and-known-issues.md)

> **Post-Prompt 50 Feature Freeze & Known Audit Remediation Notice:** Do not modify schemas, auth, analytics definitions, or deploy infrastructure without explicit owner approval. The owner-approved UI/UX redesign resolved `AUD-01` (composite `Recovery Score %` removed from UI and AI context) and `AUD-02` (match ratings default to `null`), and partially resolved `AUD-04` (`rpe: null` allowed; structured fields still hidden). Remaining findings (`AUD-03` offline Q&A regex misses & `focusRecommendationId` lock-in, `AUD-04` structured fields, `AUD-11` legacy browser redirect scripts) await owner-approved remediation under **Option B**.
