# 06 — Defect Register, Feature Dispositions, Ranked Roadmap & Strategic Options (`Phases 45–52`)

---

## 1. Module Product Maturity Matrix (`Phase 45`)

*Rated individually from `Level 0` (Absent) to `Level 5` (Polished, Intuitive Everyday Athlete Feature) — intentionally avoiding any meaningless synthetic overall percentage.*

| Module | Maturity Level (`0–5`) | Rationale |
|---|---|---|
| **Auth, Scope Isolation & SQLite Backups** | **Level 4** *(Local Ready)* / **Level 3** *(Public SaaS — `TD-01/03/07`)* | Rock-solid scrypt/HMAC sessions, strict `REAL`/`DEMO`/`TEST` isolation, WAL online `.backup()` verified; missing `.git` remote & SMTP email delivery prevent unattended public launch. |
| **Dashboard (`/`)** | **Level 4.5** | Cleanest surface in ELEVN: honest empty setup checklist (`REAL`), clear pavilion hero + 4 independent KPIs (`DEMO`), mixed-context alert, `0px` mobile overflow. |
| **Onboarding (`/onboarding`)** | **Level 4** | Resumable 6-step flow with strict Zod validation; slightly verbose onboarding questionnaire + priority enum leaks later (`improve_batting`). |
| **Match Centre (`/matches/*`)** | **Level 4** | Clean contextual filtering, accurate base-6 cricket scoring, and exceptional empty/unmatched honesty (`/matches/[id]`). Held back by repetitive match-info entry and silent `5/10` Experience defaults. |
| **Personal Tracker (`/training`, `/wellness`, `/timeline`)** | **Level 3** | Fast logging shell, **but** held back significantly by synthetic `Recovery Score %` on recovery forms & `/timeline`, blocked `rpe: null` UI entry, hidden structured gym/run/skill telemetry, and leaked timeline enum text. |
| **Analytics & Baselines (`/performance` Core)** | **Level 4** | Statistically disciplined cohort comparisons, `7d..all` trajectories, Sections A–I reports, and CSV exports; suffers from `39,698`-char overload on `?view=reports`. |
| **Goals Management (`/goals`)** | **Level 3.5** | Strong baseline-to-target auditing (`6.9h -> 7.15h -> 7.8h`), weakened by page bloat (`AthleteDevelopmentPanel` embedded), duplicate copy on `/profile`, and internal phrasing. |
| **Longitudinal & Relationships (`/goals` panel + `?view=relationships`)** | **Level 3** | Strong statistical core (`14` hypotheses, Kendall/FDR/VIF, 8-dimension state), weakened to athlete value **Level 2.5–3** by academic jargon (`WATERMARK`, `ELEVN-REL-V2.0.0`, `RUN EXPLORATORY MULTI-LAG`). |
| **Machine Learning (`src/services/ml/*`, `MLFoundationPanel`)** | **Level 2** *(Athlete Value)* / **Level 3** *(Code Research)* | Clean leak-free temporal engineering & honest gating, yet `0` active predictions for normal athlete match counts while adding clutter to `/insights`. |
| **Recommendations, Outcomes & Conversational AI (`/insights`)** | **Level 2.5–3** | Sound deterministic logic & non-causal safety, severely obscured by `62`-button stack bloat, dev queue controls, raw enum pills (`ELIGIBLE_WITH_LIMITATIONS`), `focusRecommendationId` chat trap, and `9/14` offline Q&A intent fallbacks. |
| **Personalization (`/profile` section)** | **Level 3** | Solid epistemic taxonomy (`A–I`) & resettable weights buried inside an overcrowded `/profile` mega-page (`TD-13`). |
| **PWA & Offline Mode (`/offline`, `sw.js`)** | **Level 4** *(Localhost)* | Clean integrity-preserving `/offline` shell & unauthenticated asset-only caching; real iOS/Android HTTPS install awaits live domain (`TD-07`). |

---

## 2. Product Value vs Engineering Effort (`Phase 46`)

- **A. High Product Value / Low Effort (`Quick Wins`):** (1) Remove `Recovery Score %` UI calculation & display (`NewWellnessClient`, `EditRecoveryForm`, `actions/analysis.ts`, `/timeline`); (2) Fix `MatchForm` Tab 5 silent `5/10` sliders to nullable opt-in; (3) Fix raw enum strings (`improve_batting`, `ELIGIBLE_WITH_LIMITATIONS`, `sleep_duration_hours`) across UI components; (4) Fix `question-evidence.ts` regex boundaries (`changed`, `priorities`, `recommendation`) + `focusRecommendationId` unlock button + question-first fallback ordering; (5) Hide ML Diagnostics & Queue retry/cancel controls behind a collapsed `"Diagnostics"` disclosure on `/insights`; (6) Sticky `"Same team/venue as last match"` pre-fill on `MatchForm`; (7) Redirect/deprecate `/report` into `/performance?view=reports&range=7`.
- **B. High Product Value / Higher Effort:** Combine morning `Sleep + Recovery` 1-screen check-in; expose clean optional `ballsFaced`/`oversBowled`/`distanceMeters`/`sets` + `Unrated RPE` toggle on `TrainingForm`; declutter `/insights`, `/profile`, and `/performance?view=reports`; split `IntelligenceWorkspace.tsx` (`2,101` lines) & `question-evidence.ts` (`1,745` lines).
- **C. High Engineering Effort / Low Athlete Value Right Now:** Adding deep neural networks or forcing ML predictions on small cricket samples; building multi-sport/coach/wearable UI on top of `src/services/architecture/*`; normalizing `TD-10..TD-13` JSON blobs into SQL tables before core UX flows are streamlined.

---

## 3. Comprehensive Defect, Friction & Limitation Register (`Phase 47`)

| ID | Category | Surface / File(s) | Exact Issue Observed | Priority |
|---|---|---|---|---|
| **AUD-01** | Product Integrity / Rule Contradiction | `NewWellnessClient.tsx:94,377`, `EditRecoveryForm.tsx:66,137`, `actions/analysis.ts:24,558`, `/timeline`, `performance-analysis.ts:205`, `chat-service.ts:254` | Computes & surfaces arbitrary synthetic **`Recovery Score %`** (`50%` on `/wellness/new`, `60%` on `/timeline`), contradicting ELEVN's documented "no fake composite score" policy. | **P1** |
| **AUD-02** | Data Quality / False Precision | `MatchForm.tsx:269-272` | Experience sliders default to `5` (`energy`, `fatigue`, `confidence`, `matchIntensity`) and save into SQLite even if athlete never opens Tab 5. | **P1** |
| **AUD-03** | Conversational Q&A / Fallback Degradation | `question-evidence.ts:496-578` (`audit-p49-intelligence.ts` probe) | `9/14` diverse questions fell back to `historical_evidence` opening with `Physical Training Load...` due to strict `\b...\b` boundaries (`changed`, `priorities`, `recommendation`, missing `batting` intent, missing date-range parser `2026-07-20..2026-08-15`); active `focusRecommendationId` locks all unrelated answers onto focused rec. | **P1** |
| **AUD-04** | Personal Tracker / Missing Inputs & Blocked Null RPE | `TrainingForm.tsx` vs `crud-service.ts` & `athletic-development.ts` | Blocks logging `rpe: null` (despite engine supporting unrated sessions) and omits `ballsFaced`, `oversBowled`, `distanceMeters`, `setsCompleted` fields, forcing manual regex tricks inside `notes`. | **P1** |
| **AUD-05** | Cognitive Overload & Raw Internal Leakage | `/insights` (`10k` chars, `62` btns), `/performance?view=reports` (`39.7k` chars, `70` btns), `/performance?view=relationships` (`ELEVN-REL-V2.0.0`, `WATERMARK`), `/timeline` (`Level: improve_batting...`) | Leaks snake_case metrics (`sleep_duration_hours`), internal states (`ELIGIBLE_WITH_LIMITATIONS`, `CAT A · MEDIUM`), ML baseline tables (`BASELINE_ONLY`), research action buttons (`RUN EXPLORATORY MULTI-LAG`), and background job tables directly to athletes. | **P1** |
| **AUD-06** | Information Architecture Duplication | `/report` (`p49-report-legacy.png`) vs `/performance?view=reports`; `/goals` vs `/profile#goals-section`; `Dashboard` `Profile & Goals ->` vs `Goals` | Unlinked `/report` still renders competing weekly view + `ACWR: 0.91 OPTIMAL` badge; full `GoalsWorkspace` duplicated on two pages; `Longitudinal` buried in `/goals`. | **P2** |
| **AUD-07** | Daily Capture Friction | `MatchForm.tsx`, `NewWellnessClient.tsx` | Re-entering team/ground/format every match + two separate tab saves required for morning Sleep + Recovery. | **P2** |
| **AUD-08** | Documentation vs Code Drift | `docs/integration/system-integration-architecture-and-matrix.md:65` vs `relationships/registry.ts` | Prior docs claim `12` relationship hypotheses (`registry.ts` & UI actually have `14`), claim zero composite recovery score (`Recovery Score %` still active), and omit Prompt 49 UX reality caveats. | **P2** |
| **AUD-09** | Pre-Existing Engineering / Ops Prerequisites | `TD-01..TD-07`, `DEF-001` (`training-load.ts` `8d` window), `IntelligenceWorkspace.tsx` (`2,101` lines) | No `.git` repo (`TD-01`), no SMTP recovery (`TD-03`), local-only HTTP (`TD-07`), legacy `8d` period load (`DEF-001`), large monolithic client/service files (`2.1k`/`1.7k` lines). | **P2** |
| **AUD-10** | Manual Assistive Technology Verification Gap | `accessibility-audit.test.ts` | Automated DOM checks pass cleanly, **but live screen-reader (NVDA/VoiceOver) and keyboard-only modal/tabpanel testing has never been run manually.** | **P2** |

---

## 4. Feature Disposition Matrix (`Phase 48`)

| Disposition | Affected Product Capabilities & Components |
|---|---|
| **KEEP AS IS** | Fieldbook cream/forest theme (`globals.css`), Auth (`login`/`register`), Scoped SQLite (`REAL`/`DEMO`/`TEST` isolation), Dashboard (`/`) KPI structure + mixed-context strip, Matches list/filter + Match Detail (`/matches/[id]`), Goal numeric auditing (`/goals/[id]`), Offline gate (`/offline`, `sw.js`), WAL online backup engine. |
| **KEEP AND IMPROVE** | Onboarding priority display formatting; `MatchForm` (add `"Same as last match"` preset + nullable Experience sliders); `TrainingForm` (add `"Leave RPE unrated"` toggle + optional metric drawer for balls/overs/distance/sets); Weekly Goals (move Longitudinal panel to `/performance`); `/insights` chat intent detection (`detectQuestionIntents`) + date-range parsing + release `focusRecommendationId` on topic shift; Reporting Sections A–I formatting. |
| **SIMPLIFY** | `/insights` layout (collapse `DataCompletenessPanel`, `MLFoundationPanel`, `OutcomeIntelligencePanel`, and Queue Worker controls behind calm expandable summaries or `"Diagnostics"`); `/performance?view=relationships` (default athlete view to plain-English `Supported Patterns` before showing `VIF`/`FDR`/`WATERMARK`); `/profile` (turn into focused settings tabs without stacking everything at once); recommendation badges (`ELIGIBLE_WITH_LIMITATIONS` -> `"Early observation · low sample"`). |
| **RELOCATE OR CONSOLIDATE** | Redirect legacy `/report` -> `/performance?view=reports&range=7` (`TD-08`); remove duplicate `GoalsWorkspace` from `/profile` (link cleanly to `/goals`); relocate `AthleteDevelopmentPanel` (Longitudinal Evolution) under `/performance` (`Longitudinal` tab) rather than inside `/goals`; promote `Morning Check-in` (Sleep + Recovery combined quick submit). |
| **HIDE FROM PRIMARY ATHLETE UI (DEV/DIAGNOSTICS ONLY)** | Background Job Queue Retry/Cancel table, ML walk-forward model comparison table (until `VALIDATED_FOR_LIMITED_USE` activates), `Watermark` SHA hashes, `RUN EXPLORATORY MULTI-LAG` / `SAVE KB SNAPSHOT` dev triggers. |
| **DEFER UNTIL V2+** | Live OAuth wearable/CricHeroes syncs (`integration_connections`), multi-athlete coach portals, video biomechanics, deep neural/black-box ML models, horizontal Redis/Postgres rewrite (`TD-02`), normalized `TD-10..TD-13` table migrations until core schema stabilizes. |
| **REMOVE OR FIX CONTRADICTIONS** | Delete synthetic equal-weighted `Recovery Score %` computation/UI (`NewWellnessClient`, `EditRecoveryForm`, `/timeline` `computeRecoveryScoreFromRecord`, `actions/intelligence.ts`, `performance-analysis.ts`, `chat-service.ts`), delete `ACWR OPTIMAL` badge on legacy `/report`, and eliminate silent `5/10` auto-submitted Match Experience defaults. |

---

## 5. Top 15 Ranked Product Improvements (`Phase 49`)

| Rank | Improvement | Impact on Athlete Value | Complexity |
|---|---|---|---|
| **1** | **Eliminate synthetic `Recovery Score %` everywhere** (`NewWellnessClient`, `EditRecoveryForm`, `actions/analysis.ts`, `/timeline`, `chat-service.ts`) cleanly restoring domain-pure recovery metrics. | Eliminates internal trustworthiness contradiction (`P1`). | Low |
| **2** | **Fix `MatchForm` silent `5/10` sliders + add `"Reuse last team & ground"` button.** | Stops polluted data at source & halves match logging time. | Low |
| **3** | **Fix `question-evidence.ts` intent boundaries, add batting/date-range parsing, question-first fallback ordering, & auto-clear/toggle `focusRecommendationId`.** | Transforms `/insights` Q&A from 9/14 generic dumps into sharp grounded coaching answers. | Low–Med |
| **4** | **Declutter `/insights` into a calm `"Today's Advice + Q&A"` primary view** (move Queue Worker, `MLFoundationPanel` benchmark diagnostics, and dense Outcome evaluation details into collapsible `"Diagnostics"`). | Eliminates #1 cause of cognitive overwhelm (`62` buttons -> ~`12`). | Medium |
| **5** | **Replace leaked internal strings everywhere** (`improve_batting` -> `"Improve batting"`, `ELIGIBLE_WITH_LIMITATIONS` -> plain guidance, `sleep_duration_hours` -> `"Nightly sleep"`, hide `WATERMARK`/`ELEVN-REL-V2.0.0`). | Makes every page read like a refined consumer product instead of an engineering console. | Low |
| **6** | **Enhance `TrainingForm` with an `"Unrated RPE"` option + optional expandable sport/gym telemetry (`ballsFaced`, `oversBowled`, `distanceMeters`, `sets`).** | Unlocks `/performance?view=athletic` & cricket volume without cryptic regex in notes. | Medium |
| **7** | **Create 1-tap combined `"Morning Check-in"` (Sleep + Subjective Energy/Fatigue/Soreness/Stress in one submit).** | Doubles likelihood an athlete logs sleep & recovery consistently past Week 3. | Medium |
| **8** | **Consolidate Duplicate Navigation:** Redirect `/report` -> `/performance?view=reports&range=7`, remove duplicate `GoalsWorkspace` from `/profile`, relocate `AthleteDevelopmentPanel` cleanly to `/performance`. | Tightens navigation mental model cleanly (`9` tabs -> focused core). | Low–Med |
| **9** | **Clean `/profile` into tabbed sub-views** (`Identity & Playing Details`, `Goals/Preferences Link`, `Data & Backups`, `Security & App`) instead of one `8,333`-char wall. | Dramatically improves mobile & desktop settings usability. | Low–Med |
| **10** | **Plain-English Refactor of `/performance?view=relationships`:** Show plain insight summaries first and collapse correlation math (`tau_b`, `FDR q`, `VIF`) into `"Statistical Details"`. | Makes diagnostic discoveries understandable to regular cricketers. | Low–Med |
| **11** | **Condense `/performance?view=reports` default screen density** (`39,698` chars -> executive overview + accordion Sections A–I) while retaining full Printable PDF/CSV output. | Faster weekly review without losing analytical depth. | Medium |
| **12** | **Run Live `GROQ_API_KEY` Smoke Suite & Measure Cost/Latency Across the 14 Prompts.** | Validates actual LLM narration quality rather than fallback-only behavior. | Low |
| **13** | **Initialize Git repository + run manual screen-reader (`NVDA`/`VoiceOver`) + keyboard accessibility audit.** | Closes governance (`TD-01`) & real manual A11y verification gaps cleanly. | Low |
| **14** | **Resolve `DEF-001` (`calculatePeriodLoad` 7d boundary) & audit `/api/*` orphans (`14` unused UI routes).** | Removes legacy calculation drift & clarifies backend surface. | Low–Med |
| **15** | **Harden VPS/HTTPS/SMTP deployment readiness (when transitioning from local to hosted beta).** | Unblocks `/recover` email reset & physical mobile PWA install (`TD-03/07`). | Medium |

---

## 6. Three Post-Audit Development Options (`Phase 52`)

| Option | Strategy Summary | Pros | Cons / Risks | Verdict |
|---|---|---|---|---|
| **Option A — Surgical Hardening Only** | Fix only `AUD-01..03` contradictions (`Recovery Score %`, `MatchForm` `5/10` default, `question-evidence` fallback) + deploy prerequisites without UI simplification. | Fast, tiny diff, zero route churn. | Leaves `/insights` (`62` buttons), `/profile` mega-page, duplicate `/report` & `/goals`, and missing `TrainingForm` fields intimidating for real cricketers. | Viable only for pure academic deadline crunch. |
| **Option B — Focused Product Refinement & Simplification (`RECOMMENDED`)** | Execute **Top 11 Improvements** above **strictly inside Prompt 50 / Phase 10** — zero new complex ML features or speculative architectures; laser focus on simplifying UX, purging jargon/contradictions (`Recovery Score %`, `WATERMARK`, `ELIGIBLE_...`), fixing `MatchForm` / `TrainingForm` / Q&A routing, and consolidating duplicate routes (`/report`, `/profile` tabs). | Turns an already deep statistical engine into a coherent, athlete-friendly flagship product while cutting cognitive bloat dramatically and preserving all 40 test suites & DB integrity. | Requires careful regression verification across Playwright/CDP flows and documentation sync. | **STRONG RECOMMENDATION** (`Best EDI + Real Product Outcome`). |
| **Option C — Major Platform Redesign** | Rebuild schemas (`TD-10..13`), extract microservices, redesign UI framework, build OAuth Garmin/CricHeroes pipelines & mobile native client. | Theoretically cleaner database normalization. | Massive regression risk, stalls V1 momentum, violates solo-developer scope invariants. | **Reject for V1/Mid-Sem.** |
