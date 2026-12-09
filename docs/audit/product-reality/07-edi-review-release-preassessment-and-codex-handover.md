# 07 — EDI Final Review Readiness, Preliminary Release Assessment & Independent Codex Handover (`Phases 53–55`)

---

## 1. Academic / EDI Final Project Review Evaluation (`Phase 53`)

If demonstrated tomorrow to technical evaluators, mentors, or external reviewers:

| Evaluation Pillar | Honest Strength Today | Risky Questions Evaluators Will Ask & How To Answer Truthfully |
|---|---|---|
| **Technical Rigor & Problem Solving** | **Very High.** Multi-layer SQLite architecture, base-6 cricket accuracy, cohort isolation (`Leather` vs `Tennis`), Benjamini-Hochberg FDR + VIF relationship checks, causal temporal alignment (`date < T`), HMAC + scrypt auth, WAL backup/restore (`SHA-256`), `0` secret scan leaks. | *"Why doesn't ML predict my exact next match score?"* -> **Honest answer:** Small individual samples (`< 18` matched-context games) fail walk-forward validation against simple baselines, so ELEVN enforces conservative gating (`BASELINE_ONLY`) rather than showing fake predictive precision. |
| **Live Demo Polish (`5–8 Min`)** | **Dashboard**, **Match Archive & Detail**, **Training**, **Goals progress**, and **Offline gate** look distinctive, responsive, and credible (`Fieldbook` light paper aesthetic, cricket pavilion hero). | **Avoid clicking haphazardly onto `/insights` ML tables or `/performance?view=relationships` watermark headers without explaining they are diagnostic tools** — AND fix `Recovery Score %` before any deep wellness demo if Option B is approved for Prompt 50! |
| **Truthful EDI Demonstration Sequence (Before Prompt 50 Changes)** | 1. Start in `DEMO` Sandbox banner on `/` (**Dashboard**: highlight cohort awareness + 4 independent KPIs, zero combined readiness hype) -> 2. Open `/matches` & a Scorecard (`/matches/[id]`: highlight base-6 overs + contextual baseline comparison + empty suppression on a `REAL` or sparse match) -> 3. Open `/performance?view=cricket` & `?view=reports` (show Leather vs Tennis isolation + Sections A–I + CSV export) -> 4. Open `/goals` (show measured `6.9h -> 7.15h` progress without causal overclaiming) -> 5. Briefly show `/insights` Recommendation card (`SUPPORTING EVIDENCE` + offline-safe deterministic Q&A `"How are my goals progressing?"`) -> 6. Toggle Mobile (`390px`) or `/offline` page to show integrity protection. | **Never claim:** live Groq HTTPS calls work without a configured key, external CricHeroes/wearable syncs exist today, or ML produces active predictions for 15-match histories. |

---

## 2. Pre-Prompt-50 Release Readiness Tiers (`Phase 54`)

| Deployment Tier | Verdict Right Now | Verified Gates & Blockers |
|---|---|---|
| **Level 1 — Academic Prototype / Local Dev Demo** | **READY NOW** | `next build` clean (`114–138 kB`), local dev & production `next start` verified across `25` routes, `0` console errors, `elevn.db` integrity `ok` (`0` FK errors). |
| **Level 2 — Controlled Single-Athlete Local Self-Hosted Use** | **READY WITH CAVEATS** | Local disk WAL SQLite + backups work reliably; warn athlete regarding `MatchForm` Tab 5 `5/10` defaults, `TrainingForm` hidden structured fields, and `Recovery Score %` UI contradiction until Prompt 50 cleans them up. |
| **Level 3 — Small Private Beta (`Trusted Testers on Dedicated HTTPS VPS`)** | **BLOCKED BY INFRA + UX CLEANUP (`Option B` + Hosting)** | Requires HTTPS TLS proxy (`TD-07`), SMTP token delivery or admin onboarding (`TD-03`), `.git` CI remote (`TD-01`), AND Option B decluttering (`Recovery Score %`, Q&A routing, `/insights` simplification). |
| **Level 4 — Public Single-Athlete V1 Launch** | **NOT READY** | Same blockers as Level 3 plus multi-day unattended operational monitoring & manual screen-reader A11y pass (`AUD-10`). |
| **Level 5 — Multi-Athlete / Multi-Sport Scale Platform** | **OUT OF SCOPE / DEFERRED** | Requires PostgreSQL + Redis migration (`TD-02`), normalized tables (`TD-10..13`), Coach/Org RBAC, and approved V2 roadmap. |

---

## 3. Independent ChatGPT Codex Developer Handover (`Phase 55`)

*Structured directly for another senior engineering agent (e.g., Codex) taking over zero-context maintenance cleanly without access to `.env`, secrets, or private `elevn.db` records:*

1. **Workspace Location & Stack Summary:**
   - Root: `c:\Academics\Engineering Design & Innovation\ELEVN\ELEVN - Mid-Sem` (`Windows PowerShell`, `Node v22.23.1`, `.git` NOT initialized — `TD-01`). If PowerShell blocks `npm.ps1`, run Node binaries directly (`node ./node_modules/next/dist/bin/next ...`, `node ./node_modules/typescript/bin/tsc --noEmit`, `node ./node_modules/eslint/bin/eslint.js src tests`, `node --import tsx ...`).
   - Core files: `src/app/` (`25` `page.tsx`, `28` route handlers), `src/actions/` (`14` files), `src/services/` (`85` files across `14` domain dirs), `src/engines/` (`8` math helpers), `src/lib/` (`db`, `auth`, `ai-provider`, `groq`, `errors`, `validation`), `tests/` (`40` files).
2. **Non-Negotiable Invariants Before Any Edit:**
   - **Never mutate live `elevn.db`** for tests (`ELEVN_DB_PATH` must point to `os.tmpdir()` or `:memory:`). Confirm `node --import tsx src/scripts/deploy-preflight.ts db-verify` & `secret-scan` cleanly before/after work.
   - Preserve `(athleteId, dataClass, recordStatus = 'active')` isolation (`getActiveScope` / `resolveAuthenticatedApiScope`) across all queries & writes.
   - Never expose `.env`, `.env.local`, `.elevn-auth-secret`, or `GROQ_API_KEY`.
   - Maintain base-6 cricket overs (`oversToBalls`), non-zero-padded missing sleep/RPEs (`null != 0`), strict context cohort separation, and non-causal AI/stats guardrails (`src/lib/ai-provider.ts`).
3. **Top Recommended Prompt 50 Execution Brief (Option B):**
   1. Remove equal-weighted `Recovery Score %` from `NewWellnessClient.tsx`, `EditRecoveryForm.tsx`, `src/actions/analysis.ts`, `src/app/timeline/page.tsx`, `src/actions/intelligence.ts`, `src/engines/performance-analysis.ts`, and `src/services/intelligence/chat-service.ts` (updating dependent unit tests honestly under approval).
   2. Fix `MatchForm.tsx:269-272` so untouched Experience sliders submit `null` (opt-in rather than silent `5/10`), and add a sticky `"Same team & ground as last match"` helper.
   3. Fix `src/services/intelligence/question-evidence.ts:496-578` regex word boundaries (`changed`, `priorities`, `recommendation`), add `batting_analysis` & explicit date-range extraction (`YYYY-MM-DD to YYYY-MM-DD`), reorder deterministic fallback blocks to lead with the detected intent's metrics, and allow toggling/clearing `focusRecommendationId` effortlessly.
   4. Declutter `/insights` (`IntelligenceWorkspace.tsx`, `MLFoundationPanel.tsx`, `OutcomeIntelligencePanel.tsx`), purge leaked enums (`improve_batting`, `ELIGIBLE_WITH_LIMITATIONS`, `sleep_duration_hours`, `WATERMARK` headers from athlete headings), redirect `/report` -> `/performance?view=reports&range=7`, and remove duplicate `GoalsWorkspace` from `/profile` (cleaning `/profile` into tabs & relocating `AthleteDevelopmentPanel` under `/performance`).
   5. Upgrade `TrainingForm.tsx` cleanly to expose `"Unrated RPE"` + optional collapsible cricket/physical telemetry (`ballsFaced`, `oversBowled`, `distanceMeters`, `setsCompleted`).
   6. Initialize `.git` once approved by project owner (`TD-01`), run manual NVDA/keyboard check, run full `node --import tsx src/scripts/ci-runner.ts` + isolated headless Chrome visual regression sweep, and complete **Prompt 50 Final Release Evaluation**.
