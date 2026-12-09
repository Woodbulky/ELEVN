# START HERE — Independent Engineer & Codex Handover (`Prompt 50` Closure)

> **Important Directive for Incoming Engineers & AI Agents (e.g., ChatGPT Codex):**  
> The prior nine-phase development roadmap (`Prompts 1–50`) was executed in Antigravity. **Do not assume earlier implementation reports are 100% accurate.** Inspect the actual repository files, run isolated verification yourself, and independently confirm current state before proposing or implementing changes. **Do not rewrite ELEVN from scratch** without demonstrated justification and explicit project-owner approval.

---

## 1. What ELEVN Actually Is Today

- **Purpose:** A **cricket-first individual athlete performance intelligence platform** connecting match scorecards, cricket skill training, physical training, sleep, subjective recovery, nutrition, goals, baselines, statistical performance relationships, structured recommendations, and grounded AI Q&A.
- **Primary User:** Individual cricket athlete (solo-developer maintainable modular monolith; coach/team/academy/other sports/wearables are deferred).
- **Verified Product Classification (Prompt 49):** **Level 4 — Evidence-Based Athlete Intelligence Platform** *(strong descriptive/diagnostic core + grounded recommendations; not yet a Level 5 frictionless closed-loop learning product due to UI complexity, conservative ML sample suppression, and offline Q&A routing gaps)*.
- **Verified Release Classification (Prompt 50):** **`v1.0.0-rc.1` (`package.json` `0.1.0`) — `VERDICT D`: Personal-Use Release Candidate Conditionally Approved** *(safe for controlled local/single-disk personal use **under explicitly documented defects `AUD-01`–`AUD-11`**; **not** approved for unattended multi-user public SaaS or unmodified serverless Vercel persistence)*.

---

## 2. Verified Technology Stack (`package.json`)

- **Framework:** Next.js `15.5.26` (`^15.1.0`, App Router, Server Actions, Route Handlers, Node runtime instrumentation)
- **UI:** React `^19.0.0`, TypeScript `^5.7.0`, Fieldbook paper-and-ink light CSS (`#f8f7ef` canvas, `#193e32` ink, `Host Grotesk`), custom responsive SVG charts
- **Database:** SQLite via `better-sqlite3` `^11.7.0` (`WAL` mode, `foreign_keys = ON`) + `drizzle-orm` `^0.38.0` (`26` tables)
- **Validation & AI:** `zod` `^3.24.0`, `groq-sdk` `^1.6.0` (`openai/gpt-oss-120b` strictly behind `src/lib/ai-provider.ts` with deterministic fallback)
- **PWA & Hosting Target:** `/manifest.webmanifest`, privacy-isolated `public/sw.js`, `/offline`; **persistent single-node Node 22 + persistent disk required** (see [../../deploy.md](../../deploy.md)).

---

## 3. Repository Map (Where Everything Lives)

| Area | Path | Notes |
|---|---|---|
| **App Routes (`25` pages, `28` HTTP handlers)** | `src/app/` | `27` `/api/*` + `/performance/export` CSV route (`14` REST APIs currently have zero direct UI component callers) |
| **Server Actions (`14` modules)** | `src/actions/` | Primary mutation & page-query path for SSR/Client forms (`revalidateAppPaths` wired across mutations) |
| **Domain, Analytics & Intelligence Services (`85` files)** | `src/services/` | `analytics/`, `architecture/`, `backup/`, `data/`, `decisions/`, `goals/`, `intelligence/`, `longitudinal/`, `ml/`, `onboarding/`, `outcomes/`, `personalization/`, `relationships/`, `reporting/` |
| **Core Deterministic Math (`8` files)** | `src/engines/` | Cricket base-6 metrics, load (`DEF-001` `days+1` caveat on `calculatePeriodLoad`), baselines, evidence, confidence |
| **DB, Auth, Env, Security, Errors, AI** | `src/lib/` | `db/{schema,init,index}.ts`, `auth/`, `env.ts`, `security/`, `errors/`, `ai-provider.ts`, `groq.ts` |
| **Automated Tests (`40` files / `55` suites)** | `tests/` | `212/212` passing via `node:test` + `tsx` against `:memory:` / `os.tmpdir()` DBs |
| **Deployment & Operations** | `deploy.md`, `docs/deployment-and-operations.md` | Full GitHub, Render (Persistent Disk), and Vercel (ephemeral caveats) instructions |
| **Product Reality Audit (`Prompt 49`)** | `docs/audit/product-reality/README.md` | Unbiased 5-perspective reality evaluation across UI, UX, analytics, ML, and Q&A (`01`..`07`) |
| **Final Release Evaluation (`Prompt 50`)** | `docs/release/FINAL_RELEASE_EVALUATION.md` | Gates `A–G`, release scope, 9-phase closure, and 20 owner questions |

---

## 4. How To Run & Verify Without Corrupting Athlete Data

> **PowerShell Note:** If local PowerShell execution policy blocks `npm.ps1`, invoke Node binaries directly as shown below or use `cmd /c npm ...`. **NEVER point tests at `elevn.db`.**

```powershell
# 1. Inspect existing live SQLite integrity read-only (never modify elevn.db!)
node --import tsx src/scripts/deploy-preflight.ts db-verify

# 2. Verify zero secrets tracked/leaked
node --import tsx src/scripts/deploy-preflight.ts secret-scan

# 3. Run full 10-stage CI (tsc, eslint, secret-scan, strict env, disposable migration, 212 tests, db-verify, next build)
node --import tsx src/scripts/ci-runner.ts

# 4. Run local dev server (ensure next build is not running simultaneously on .next/)
node ./scripts/dev.mjs -H 127.0.0.1 -p 3001
```

---

## 5. What Must Be Reviewed First & What Requires Explicit Approval

1. **Start With Audit First:** Follow [CODEX_INDEPENDENT_AUDIT.md](CODEX_INDEPENDENT_AUDIT.md).
2. **Active Open Issues (`AUD-01`..`AUD-11`):**
   - `AUD-01`: Equal-weighted `Recovery Score %` still appears in `NewWellnessClient.tsx`, `EditRecoveryForm.tsx`, `actions/analysis.ts`, `/timeline`, `performance-analysis.ts`, and `chat-service.ts` despite ELEVN's no-synthetic-score rule.
   - `AUD-02`: `MatchForm.tsx:269-272` silently submits default `5/10` Experience sliders when Tab 5 is untouched.
   - `AUD-03`: `question-evidence.ts:496-578` misses word boundaries (`changed`, `priorities`, `recommendation`), lacks batting/date-range intents (`8/12` offline Prompt 50 queries fell back to generic `historical_evidence`), and locks answers on `focusRecommendationId`.
   - `AUD-04`: `TrainingForm.tsx` hides `ballsFaced`/`oversBowled`/`distanceMeters`/`setsCompleted` and forbids `rpe: null` in UI.
   - `AUD-11`: `scripts/verify-pwa-browser.mjs:202` and `scripts/verify-performance-workflows.mjs:204` expect post-register redirect to `'/'` instead of `'/onboarding'`.
3. **Never Modify Without Explicit Project-Owner Approval:** DB schemas (`DROP`/`ALTER` without additive `runProtectedMigrationSync`), metric/confidence/eligibility math, auth/session boundaries, major UI redesigns, or external SaaS integrations.
4. **Workspace Boundaries Not Available Here:** No `.git` repo yet (`TD-01`), no SMTP password reset transport (`TD-03`), `.env` / `.env.local` / `.elevn-auth-secret` and `REAL` records in `elevn.db` are local-private and must never be committed or printed.
