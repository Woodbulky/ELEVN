# 04 — Recommendations, Outcomes, Personalization, Goals, Reporting & Product Loop (`Phases 23–28, 41–44`)

---

## 1. Recommendation Intelligence & 13-Step Lifecycle (`Phase 23`)

- **Backend Strength (`src/services/decisions/`, `src/services/intelligence/recommendation-engine.ts`):** Category `A–H` structure (`A` Cricket, `B` Skill, `C` Athletic, `D` Training Load, `E` Recovery, `F` Nutrition, `G` Goal Alignment, `H` Data Completeness), deduplication via `topicKey`, safety guardrails shielding Categories `D` & `H` from adaptive suppression, conflict detection, trade-off alternatives (`Option A / Option B`), and deterministic review dates.
- **Athlete Reality (`p49-insights-workspace.png`, `p49-insights-outcomes.png`):**
  1. **Card Jargon Barrier:** Recommendation detail displays raw internal tags **`ELIGIBLE_WITH_LIMITATIONS`**, **`CAT A · MEDIUM (65/100)`**, and raw database metric keys **`sleep_duration_hours`** (`Monitoring Metric`).
  2. **13-Step Friction:** Moving from *Recommendation Presented -> Accepted -> Action Started -> Process Metric Tracked -> Review Date Reached -> Outcome Evaluated -> Feedback Submitted -> Future Priority Adjusted* works in code/tests (`system-integration.test.ts`), yet feels like filling out an internal research audit form on `/insights` rather than an effortless 2-tap athlete check-in.

---

## 2. Recommendation Outcome Evaluation Reality (`Phase 24`)

- **Implementation (`src/services/outcomes/`):** Cleanly enforces 8 separate evaluation dimensions (`Relevance`, `Acceptance`, `Action Implementation`, `Process Change`, `Observed Outcome`, `Perceived Usefulness`, `Evidence Quality`, `Non-Causal Attribution`), frozen `baselineSnapshot` before action starts, and never equates acceptance with outcome effectiveness.
- **Limitation (`TD-12` + UI Density):** Outcome tracking payloads serialize inside `source_metadata` + `intelligence_jobs` (`targetDomain = 'outcome_eval' / 'learning_preferences'`) instead of dedicated SQL-indexed tables, and `OutcomeIntelligencePanel.tsx` sits buried below `MLFoundationPanel` and the split queue/chat panel on `/insights`, with dense admin-looking classification cards.

---

## 3. Athlete Personalization, Knowledge Provenance & Privacy (`Phase 25`)

- **What Works Well (`src/services/personalization/`):**
  - Clean epistemic distinction across `A–I` knowledge layers (`Athlete-Declared Facts` vs `Directly Recorded Observations` vs `Derived Findings` vs `Statistical Associations` vs `Validated Model Estimates` vs `Preferences` vs `Historical Decisions` vs `Unconfirmed Inferences` vs `Unknowns`).
  - Controlled expiring memory and resettable adaptive category weights (`[-10, +10]`) mounted via `PersonalizationProfilePanel.tsx` (`4` tabs inside `/profile`).
- **Practical Weaknesses:**
  1. Stored inside `athletes.source_metadata.personalization` + `intelligence_jobs` (`TD-13`) rather than queryable relational columns.
  2. Mounted **inside the `/profile` mega-page** alongside backups, passwords, duplicate Goals, and PWA settings (`8,333` chars, `26` inputs, `53` buttons), reducing discoverability.
  3. Profile/priority raw enums (`improve_batting`, `improve_speed_conditioning`, `improve_recovery`) leak onto `/timeline` (`p49-timeline-demo.png`) under `Level:` and appear in uncapitalized space-joined lowercase in `/performance` header banners.

---

## 4. Goal Management & Reporting Reality (`Phases 26–27`)

### 4.1 Goals (`/goals`, `p49-goals-longitudinal-demo.png`)

- **Strengths:** Supports `23` structured goal categories (`higher-is-better`, `lower-is-better`, qualitative milestones), freezes start baselines (`6.9 hours -> 7.15 hours -> 7.8 hours`, `27.8% improving`), logs edit history, and refuses to imply training alone caused goal progress.
- **Friction & Duplication:**
  - Exact same `GoalsWorkspace` renders in **two routes** (`/goals` and `/profile#goals-section`).
  - `/goals` embeds the 4-tab `AthleteDevelopmentPanel` (`/api/longitudinal`), shifting `/goals` away from clean goal tracking into `"Athlete Development Hub"` diagnostics (`n=31 observation(s)`, `(SLEEP_DURATION_HOURS)`, `"Intelligence diagnostics in DEMO mode"`).
  - `goal_match_links` & `goal_activity_links` require deliberate linking (though `TrainingForm` includes optional `Goal` selector once active goals exist).

### 4.2 Reporting (`/performance?view=reports` vs `/report`, `Phases 27`)

- **High Value (`/performance?view=reports`, `p49-performance-reports.png`):** Clean printable Sections `A–I`, authenticated CSV download (`no-store`), `PeriodFields`, deterministic narrative generator (`GENERATE AI SUMMARY`) — genuinely useful for coach discussions or season reviews.
- **Bloat & Overlap:**
  - Measured **`39,698` text characters and `70` buttons** on `/performance?view=reports`, making it heavy to scan on screen.
  - Legacy `/report` (`p49-report-legacy.png`, `TD-08`) still duplicates weekly summaries while omitting from Sidebar navigation and displaying an `"OPTIMAL"` badge on `ACWR: 0.91`.

---

## 5. Complete `COLLECT → NORMALIZE → ANALYZE → LEARN → EXPLAIN → ACT → MEASURE AGAIN` Loop Audit (`Phase 28`)

| Stage | Operational Reality Today | Weakest Link(s) Observed |
|---|---|---|
| **1. COLLECT** | Clean Zod-guarded Scorecards, Training, Sleep, Recovery, Nutrition & Goals saved in SQLite. | High daily friction: `MatchForm` lacks sticky team/ground defaults + saves default `5/10` sliders silently; `TrainingForm` hides structured `ballsFaced`/`oversBowled`/`distanceMeters`/`setsCompleted` inputs and blocks `rpe: null`; Sleep + Recovery require 2 tab submits & show synthetic `Recovery Score %`. |
| **2. NORMALIZE** | Base-6 overs, `not_out` dismissal standardization (`architecture/normalization.ts`), missing-day non-padding, `REAL`/`DEMO`/`TEST` isolation. | Legacy `calculatePeriodLoad` (`days + 1` window, `DEF-001`) differs by 1 day from `reporting/performance.ts`, and composite `Recovery Score %` diverges from `shared-wellness.ts`. |
| **3. ANALYZE** | Excellent contextual cohort baselines, `7d..all` trajectories, 14 lagged relationship hypotheses (`Kendall`/`BH-FDR`/`VIF`). | `Performance → Relationships` & `Goals` bury helpful insights beneath research terminology (`WATERMARK`, `ELEVN-REL-V2.0.0`, `RUN EXPLORATORY MULTI-LAG`). |
| **4. LEARN** | Walk-forward `L2/KNN` ML pipeline, longitudinal role synthesis, adaptive feedback memory (`[-10,+10]`). | Real individual sample counts (`< 18` same-context innings) keep ML clamped at `BASELINE_ONLY` (`0` active predictions); `/insights` still devotes a full panel to ML diagnostics. |
| **5. EXPLAIN** | Deterministic fallback + Groq `openai/gpt-oss-120b` causal/hallucination validation + crisp `/matches/[id]` suppression notices. | `9/14` offline Q&A prompts fall back to generic `historical_evidence` dump (`question-evidence.ts`); `focusRecommendationId` hijacks follow-up turns; raw enum leaks across `/insights` & `/timeline`. |
| **6. ACT** | Priority queue, options `A/B`, evaluation plan freeze on Accept/Start. | Cognitive density on `/insights` (`62` buttons, queue worker controls mixed with coaching advice) discourages daily action logging. |
| **7. MEASURE AGAIN** | Goal checkpoints, post-match updates, match/session edit & wellness delete propagation (`INT-001`, `INT-002`), 8-dimension outcome snapshots. | Requires athletes to manually confirm outcomes/usefulness deep on `/insights` + `/timeline`; lack of effortless daily check-in feedback loop. |

**Single Weakest Stage in Practice:** **Step 1 (`COLLECT`) -> Step 5 (`EXPLAIN` UX Layer)**. The deterministic backend (`Steps 2–4, 7`) is stronger than the UI framing around collecting structured inputs cleanly and surfacing plain-language athlete answers without jargon.

---

## 6. Seven Realistic Athlete Usage Scenarios (`Phase 41`)

| Scenario | How ELEVN Handles It Today (`Verified Behavior`) | Outcome Classification |
|---|---|---|
| **A. Brand-New User After Onboarding** | Honest setup checklist (`p49-dashboard-empty-real.png`), zero fake averages (`p49-match-detail-real.png`), clear context isolation notice. | **Strong** *(once onboarding copy glitches & `/recover` SMTP note are understood)*. |
| **B. Weekly Weekend Club Cricketer (`1` match/wk + `2` nets)** | Matches (`Leather/Ground`) separate cleanly from backyard `Tennis/Box`; `Post-Match` review clarifies sample gaps; `ML` stays hidden/baseline-only honestly. | **Good** — delayed mainly by `MatchForm` repeated venue/team typing and hidden cricket drill ball/over inputs in `TrainingForm`. |
| **C. High-Volume Academy / Club Player (`5+` sessions/wk)** | ACWR workload tracking, Longitudinal `90d` trends, Relationships Explorer & Sections A–I reports scale fast (`< 100 ms` on `365d` dataset `ACC-10`). | **Strong Analytics, Mixed Capture** (`TrainingForm` omits structured gym weights/run distances without markdown-notes tricks). |
| **D. Irregular Logging (`2 weeks on, 3 weeks off`)** | Unlogged nights/sessions **never pad with `0h` or `0 AU`**; sparse relationships return `Insufficient Data` (`n < 5`). | **Strong Statistical Integrity.** |
| **E. Switching Format or Role (`Bowler -> Batting all-rounder`)** | Contextual baseline prevents format contamination; confirmed role transitions update `/profile` Preferences & Longitudinal timeline cleanly. | **Good** *(timeline prints raw priority tokens right beside role events)*. |
| **F. Asking Hard `"Why Did Form Drop?"` Question** | With `focusRecommendationId` set or offline fallback, Q&A often misroutes (`Q1` batting change -> `historical_evidence`, `Q2` bowling -> sleep-first preamble, `Q13` date range unsupported). | **Weak Offline / Untested Live Groq.** |
| **G. Offline Ground Usage (`Poor Stadium Signal`)** | Service Worker catches navigations safely when offline and renders `/offline` (`p49-offline.png`) with Data Integrity warning; client forms preserve inputs in React state and refuse false `"Saved"` toasts. | **Honest & Safe** *(intentionally server-backed, zero offline write queue)*. |

---

## 7. Twelve Essential Athlete Value Questions (`Phase 42`) & True Differentiation (`Phases 43–44`)

- **Questions 1–12 Verdict:** Out of 12 practical athlete questions (*How is my batting/bowling really changing? Should I trust this small streak? Why is a metric missing? Is sleep helping my game? What should I practice this week? Did my change work?*), ELEVN **accurately answers `9/12` in deterministic backend/reports**, answers `2/12` (`Did my last change actually work?`, `What should I do differently Tuesday?`) only through dense developer-heavy interfaces, and **struggles offline on open conversational queries (`Q1/Q4/Q5/Q13`)**.
- **Genuine Differentiation Today:** ELEVN truly separates itself from generic scorecards (CricHeroes) and generic wearable apps through **cricket-context isolation (`Leather/Ground` vs `Tennis/Box`) + non-causal honest uncertainty + auditable evidence trails**. Its weakest non-differentiating drag right now is trying to showcase **every statistical/ML/queue internal mechanism upfront** inside athlete workflows.
