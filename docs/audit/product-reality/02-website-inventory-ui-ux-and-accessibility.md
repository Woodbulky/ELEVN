# 02 — Website Inventory, UI/UX, Visual Design & Accessibility Audit (`Phases 5–6, 29–33`)

---

## 1. Complete Website Route Inventory (`25` App Router Pages + Subviews, `Phase 5`)

All 14 primary desktop (`1440x900`) and 5 core mobile (`390x844`) views were verified live via headless Chrome CDP against `next start`, with `0px` horizontal overflow across every checked route and `loadMs` between `415.0 ms` and `784.8 ms`.

| Route | View Name | Desktop Load / DOM Observed | Authoritative Source & Purpose | Actual Reality & Critique | Screenshot Evidence |
|---|---|---|---|---|---|
| `/` | Dashboard (`The fieldbook`) | `638.4ms`, `3245` chars, `5` buttons, `0px` overflow | `actions/analysis.ts` (`getDashboardData`), `actions/matches.ts` | **Strongest page in ELEVN.** Clean empty guidance in `REAL`, rich cricket hero + 4 independent domain cards in `DEMO`, mixed-context notice (`INT-004`). Misses lightweight surface link for active high-priority recommendations. | `p49-dashboard-empty-real.png`, `p49-dashboard-demo.png`, `p49-mobile-dashboard.png` |
| `/login` | Sign In | Clean auth card, `0` noise | `/api/auth/login` (`scrypt`, `HttpOnly` HMAC) | Clean Fieldbook pavilion card, rate-limited (`429`), honest error banner. No public landing preview exists before login. | `p49-auth-login.png` |
| `/register` | Registration | Verified live (`AuditAthlete` signup) | `/api/auth/register` -> redirects `/onboarding` | Clean creation of scoped `REAL` athlete row & session. | — |
| `/recover` | Password Reset | Copy fixed in Prompt 40 (`DEF-008`) | `/api/auth/recover`, `password_reset_tokens` | Honestly states email transport is absent (`local/admin token flow`) — works locally, blocks public SaaS self-recovery (`TD-03`). | — |
| `/onboarding` | 6-Step Wizard | Step 1 verified (`AuditAthlete` saved cleanly) | `/api/onboarding` -> `athletes` + `athlete_goals` | Resumable, strict Zod guards, no synthetic stats. Priorities store snake_case enums (`improve_batting`) that leak later. | `p49-onboarding-step1.png` |
| `/matches` | Match Archive | `622.3ms`, `2637` chars, `22` buttons | `actions/matches.ts`, `MatchListClient.tsx` | Crisp `Leather`/`Tennis` + `Ground`/`Turf` filters, Runs bar chart, clean scorecard rows (`PAGE_SIZE = 40`). | `p49-matches-demo.png` |
| `/matches/new` | Log Match | `624.3ms`, `556` chars, `4` inputs, `30` buttons | `actions/matches.ts` (`createMatch`) | Works (`postMatchFormSaveMs: 547.1ms`), **no quick team/venue presets**, Tab 5 silently saves default `5/10` sliders (`MatchForm.tsx:269`). | `p49-match-new.png` |
| `/matches/[id]` | Scorecard & Match Intelligence | Real match verified (`48 (32)`) | `actions/matches.ts`, `actions/analysis.ts` | Excellent honest baseline suppression (`Insufficient data for assessment`, `CONTEXTUAL BASELINE SR —`, `NO COMPARABLE MATCHES`). | `p49-match-detail-real.png` |
| `/matches/[id]/edit` | Edit Match | Optimistic lock + return path | `actions/matches.ts` (`updateMatch`) | Safe edit propagation; same slider/preset caveats as `/matches/new`. | — |
| `/training` | Training Archive | `613.5ms`, `2152` chars, `10` buttons | `actions/training.ts`, `actions/analysis.ts` | Clear 7d/28d load & session cards cleanly separating cricket skill vs physical sessions. | — |
| `/training/new` | Log Training | `598.1ms`, `623` chars, `7–8` inputs | `actions/training.ts` (`createTrainingSession`) | Clean fast load, **blocks `rpe: null` entry** (`RPE` slider mandatory) & **hides structured fields** (`distanceMeters`, `ballsFaced`, `setsCompleted`). | `p49-training-new.png` |
| `/training/[id]/edit` | Edit Training | Scoped CRUD + propagation | `actions/training.ts` | Safe update/delete with `ScopedDatasetCache` invalidation; inherits `TrainingForm` limitations. | — |
| `/wellness` | Sleep, Recovery & Nutrition | `619.5ms`, `1420` chars, `5` buttons | `actions/wellness.ts`, `actions/analysis.ts` | Clean overview of sleep bars and counts (`42 / 43 / 1`); recent recovery items show synthetic `60%` badge via timeline/analysis. | — |
| `/wellness/new` | Log Wellness (`?tab=recovery`) | `590.1ms`, `397` chars, `5` inputs, `10` buttons | `NewWellnessClient.tsx` -> `actions/wellness.ts` | **Bug / Rule Contradiction:** displays live synthetic **`Recovery Score: 50%`** (`NewWellnessClient.tsx:94,377`). Forces separate submits for Sleep vs Recovery. | `p49-wellness-recovery-new.png` |
| `/wellness/sleep/[id]/edit` | Edit Sleep | Scoped sleep edit | `actions/wellness.ts` | Functional & safe optimistic locking. | — |
| `/wellness/recovery/[id]/edit` | Edit Recovery | Scoped recovery edit | `EditRecoveryForm.tsx` | **Same Rule Contradiction (`line 66, 137-138`):** displays **`Recovery Score: XX%`**. | — |
| `/wellness/nutrition/[id]/edit` | Edit Nutrition | Scoped macro/hydration edit | `actions/wellness.ts` | Clean edit preserving `loggingCompleteness` honesty. | — |
| `/timeline` | Unified Timeline | `705.3ms`, `6694` chars, `15` buttons | `actions/analysis.ts` + `getLongitudinalAthleteModel` | Nice chronological stream & domain filter counts (`138` items), **leaks raw enum strings (`Level: improve_batting...`)** & synthetic `60%` recovery score. | `p49-timeline-demo.png` |
| `/goals` | Goals & Development Hub | `784.8ms`, `9485` chars, `34` buttons | `GoalsWorkspace`, `AthleteDevelopmentPanel`, `/api/longitudinal` | Auditable numeric progress cards (`6.9h -> 7.15h -> 7.8h`), but overloaded by embedding full 4-tab `AthleteDevelopmentPanel` + dev phrasing (`Intelligence diagnostics in DEMO mode`, `n=31 observation(s)`). | `p49-goals-longitudinal-demo.png` |
| `/goals/[id]` | Goal Detail & Evidence | Scoped goal detail + history | `actions/goals.ts` | Shows baseline, progress checkpoints, and manual match/session links. | — |
| `/performance` | Performance Hub (9 Tabs) | Overview `696.1ms` (`9875` chars); Relationships `740.7ms` (`19,487` chars, `28` btns); Reports `758.9ms` (`39,698` chars, `70` btns) | `reporting/*`, `relationships/*`, `/api/analytics/relationships`, `/api/performance/summary` | Sections `A–I`, cohort isolation, and CSV export are genuinely strong; **cognitive overload** hits hard in `Relationships` (`ELEVN-REL-V2.0.0`, `WATERMARK ...`, `RUN EXPLORATORY MULTI-LAG`) and `Reports` (`39,698` chars, `70` buttons). | `p49-performance-overview.png`, `p49-performance-relationships.png`, `p49-performance-reports.png` |
| `/report` | Legacy Weekly Report | `651.8ms`, `2593` chars, `5` buttons | `actions/analysis.ts` (`getWeeklyReportData`) | **Redundant route (`TD-08`)** absent from Sidebar, overlaps `/performance?view=reports&range=7`, and prints `ACWR: 0.91 OPTIMAL` label. | `p49-report-legacy.png` |
| `/insights` | Intelligence Workspace | `708.2ms`, `10026` chars, `62` buttons (`#outcomes-learning` `415ms`) | `IntelligenceWorkspace`, `MLFoundationPanel`, `OutcomeIntelligencePanel`, `/api/ml` | **Most overwhelming page.** Stacks completeness + ML baseline diagnostics + split recommendation/chat + queue job table + dense outcome evaluation panel; exposes `ELIGIBLE_WITH_LIMITATIONS` & raw metric keys (`sleep_duration_hours`). | `p49-insights-workspace.png`, `p49-insights-outcomes.png` |
| `/profile` | Athlete Profile & Settings | `644.0ms`, `8333` chars, `26` inputs, `53` buttons | `ProfileForm`, `PersonalizationProfilePanel`, `GoalsWorkspace`, `DataProtectionPanel`, `AccountSecurityPanel`, `AppInstallCard` | **Mega-page stacking 6 distinct tools vertically**, duplicating `/goals` inside Profile, mixing personalization memory/role transitions with backups, password security, and PWA install. | `p49-profile-mega.png` |
| `/offline` | Offline Connectivity Gate | `600.4ms`, `737` chars, `6` buttons | `public/sw.js`, `OfflinePage` | Honest, calm integrity protection screen (`Records are only marked saved after server SQLite confirmation`). | `p49-offline.png` |

---

## 2. 20-Task Usability & Completion Evaluation (`Phase 6`)

| # | Athlete / User Task | Can Complete via UI Today? | Navigation Friction | Real Friction / Defect Observed |
|---|---|---|---|---|
| 1 | Register brand-new account (`/register`) | **Yes** (`Verified`) | Low (`2` clicks) | Redirects cleanly into onboarding. |
| 2 | Complete 6-step onboarding (`/onboarding`) | **Yes** (`Verified`) | Low–Moderate | Long 6 steps, but resumable and saves per step cleanly. |
| 3 | Switch cleanly between `REAL` & `DEMO` | **Yes** (`Verified`) | Low (`Sidebar` footer toggle) | Works seamlessly without mixing DB scopes. |
| 4 | Log post-match scorecard with batting/bowling | **Yes** (`Verified`, `547ms`) | Moderate | Must re-pick Team, Venue, Format, Ball, Env, Pitch every time; Experience sliders silently record `5/10` if untouched. |
| 5 | Inspect why a match shows `"Insufficient data"` | **Yes** (`Verified`) | Low | Very clear explanation on `/matches/[id]` (`p49-match-detail-real.png`). |
| 6 | Edit or delete an existing match & see updates | **Yes** | Low | `revalidateAppPaths` + propagation fixed in Prompt 48 (`INT-001/002`). |
| 7 | Log a cricket batting/bowling drill with balls/overs | **Partial** | High | **No `ballsFaced` or `oversBowled` UI fields** in `TrainingForm.tsx`; notes workaround required. |
| 8 | Log an unrated training session (`rpe = null`) | **No (UI Blocked)** | High | `TrainingForm.tsx` requires RPE slider (`1–10`, default `5`), blocking unrated entry despite backend support. |
| 9 | Log gym sets/weight or run distance into Athletic charts | **Partial** | High | Only works if user knows undocumented `notes` string conventions (`TrainingForm.tsx` omits structured fields). |
| 10 | Log morning sleep + recovery together | **Partial / Tedious** | Moderate | Requires switching tabs & submitting twice (`Sleep` then `Recovery`), and displays prohibited `Recovery Score %`. |
| 11 | Review Leather T20 vs Tennis Box stats separately | **Yes** (`Verified`) | Low | Clean filter pills on `/matches` and separated cohorts on `/performance?view=cricket`. |
| 12 | Understand 28d personal baselines & Z-score changes | **Yes** | Moderate | Clear once on `/performance`, though wording leans academic (`p25/p75`, `SD`, `EWMA`). |
| 13 | Explore longitudinal role evolution & phase notes | **Yes** | Moderate | Unexpectedly buried under `/goals` (`AthleteDevelopmentPanel`) rather than `/performance` or `/timeline`. |
| 14 | Inspect why Sleep vs Batting is `Exploratory` not `Causal` | **Yes** | High | Buried in `/performance?view=relationships` surrounded by `WATERMARK`, `Kendall tau`, `FDR q`, and `VIF` jargon. |
| 15 | Create numeric/qualitative Goal & track progress | **Yes** | Low–Moderate | Clear on `/goals`; linking specific matches/sessions remains mostly manual after creation. |
| 16 | Accept / implement / evaluate a Recommendation | **Yes** (`ACC-06`, UI) | High | Overwhelming UI on `/insights`: internal enum badges (`ELIGIBLE_WITH_LIMITATIONS`), dense Outcome forms, developer job queue table nearby. |
| 17 | Ask free-text performance question in Intelligence chat | **Degraded Offline** | High | `focusRecommendationId` locks answers onto focused card; without focus, `9/14` questions fell back to generic `historical_evidence` (`audit-p49-intelligence.ts`). |
| 18 | Export clean CSV + Print/PDF performance report | **Yes** (`Verified`) | Moderate | Both work well (`/performance?view=reports`), though `39,698` chars & `70` buttons intimidate casual users. |
| 19 | Create & verify SQLite backup before edits | **Yes** | Moderate | Buried mid-way down the 6-section `/profile` mega-page (`DataProtectionPanel`). |
| 20 | Reset forgotten password offline/publicly | **Partial / Blocked Publicly** | High | Requires admin CLI token handoff unless SMTP is wired (`TD-03`). |

---

## 3. Visual Design, "AI Slop" Check, Responsive & Accessibility Reality (`Phases 29–33`)

- **Visual Design (`Fieldbook` System) & "AI Slop" Audit:**
  - **Passed Cleanly:** Cream paper canvas (`#f8f7ef`), forest ink (`#193e32`), warm yellow-ochre latest-match hero with custom line-art cricket pavilion (`p49-dashboard-demo.png`), calm pill cards, subtle borders, monochrome/semantic palette, zero dark glassmorphism, zero glowing gradients, zero decorative floating AI orbs.
  - **Clean UI Failed Checks (`Minor–Medium`):** Visual clutter via **badge overload + snake_case/developer copy leaks** (`ELEVN-REL-V2.0.0`, `WATERMARK 13CFDD55094067B4`, `CAT A · MEDIUM (65/100)`, `ELIGIBLE_WITH_LIMITATIONS`, `sleep_duration_hours`, `Level: improve_batting...`, `RUN EXPLORATORY MULTI-LAG`, `SAVE KB SNAPSHOT`). `NewWellnessClient.tsx` even retains an older class name `card-glass` on its Recovery Score box!
- **Responsive Design (`390x844` Mobile vs `1440x900` Desktop):**
  - Inspected `p49-mobile-dashboard.png` and `p49-mobile-nav-drawer.png`: clean vertical stacking, generous `>= 44px` drawer menu targets (`10` drawer controls cleanly spaced), crisp `+ LOG MATCH` header CTA, **exact `0px` horizontal overflow** verified via DOM checks across `/`, `/matches/new`, `/training/new`, `/insights`, `/goals` at `390x844` (and `360px`–`1920px` in prior acceptance CI). Weak spot: `/performance` 9-tab strip & `/insights` stacked panels create very long vertical scroll lengths on mobile.
- **Accessibility Reality (`Automated vs Manual` Honest Distinction):**
  - **Observed Automated DOM Checks (`Verified`):** Valid `<html lang="en">`, landmark `<main>`, skip-to-content link in [layout.tsx](../../../src/app/layout.tsx), single `<h1>` per route, `ReportChart.tsx` heading-skip (`DEF-002`) fixed cleanly (`h2 -> h3`), zero unlabeled buttons in static/CI `tests/accessibility-audit.test.ts` and `18` Chrome route scans (`task-8339`).
  - **UNVERIFIED Manual Accessibility Scope:** **Zero** manual testing has been performed with live **NVDA / JAWS / VoiceOver screen readers**, high-contrast OS themes, cognitive load simplification testing, keyboard-only focus ordering across complex tabpanels in `IntelligenceWorkspace` (`2,101` lines) or `MLFoundationPanel`, or mobile screen-reader focus trapping inside modal dialogs.
- **Navigation Map Audit (`Sidebar.tsx`):**
  - **Current Top Nav (`9` links):** `Overview (/), Goals (/goals), Timeline (/timeline), Matches (/matches), Training (/training), Wellness (/wellness), Workspace (/insights), Performance (/performance), Profile (/profile)` — while `/report` is unlinked in nav (`TD-08`) and `/goals` is duplicated inside `/profile`.
  - **Recommended Clean Architecture (`5–6` clear groups):** Keep `Overview (/)`, `Log & Archive (Matches / Training / Wellness / Timeline)`, `Performance (/performance — absorbing /goals & Longitudinal & Reports/Relationships tabs, redirecting /report -> /performance?view=reports)`, `Assistant (/insights — athlete-friendly Q&A + simplified priority actions, hiding dev queue & raw ML diagnostics behind an optional "Evidence & Diagnostics" drawer)`, and `Profile (/profile — removing duplicate GoalsWorkspace)`.
