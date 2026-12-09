# ELEVN — Product Vision, Principles, Requirements & User Workflows

---

## A. Product Vision

**ELEVN** is a performance intelligence platform built for individual athletes, starting with cricket and structured so additional sports can extend cleanly over the same core architecture.

- **What Problem ELEVN Solves:** Serious amateur, club, district, and aspiring professional athletes gather telemetry across match scorecards, gym sessions, running blocks, sleep, recovery check-ins, nutrition logs, and personal goals—but lack a disciplined analytical layer that normalizes those records, prevents false comparisons across playing formats, evaluates evidence quality, and connects personal actions to measurable development.
- **Why Personal Tracking Is the Acquisition Layer:** Accurate analytics and trustworthy recommendations depend on consistent longitudinal input. Training, match, sleep, recovery, and nutrition forms act strictly as clean, context-aware data capture leading into ELEVN's intelligence loop:

> `COLLECT → NORMALIZE → ANALYZE → LEARN → EXPLAIN → ACT → MEASURE AGAIN`

- **How Athlete Dimensions Connect:** Cricket performance (separated strictly by Format, Ball Type, Pitch, Environment), Skill & Physical Training (`Session Load = Duration × RPE`), Recovery & Sleep (individual scale metrics), Nutrition (recorded intake), and Athlete Goals feed deterministic relationship and evidence engines without collapsing domain reality into arbitrary global scores.

---

## B. Product Principles

1. **Individual Athlete First:** Designed around an athlete owning their private performance vault (`athleteId` scoped), not noisy team/social feeds.
2. **Cricket as Initial Sport:** First-class modeling of base-6 overs, dismissals/not-outs, boundaries, bowling spells, fielding dismissals, and playing-condition isolation.
3. **Personal Historical Baselines:** Compares athletes against their own trailing `7d`, `14d`, `28d`, and `all-time` trajectories rather than generic population averages.
4. **Evidence-Based Intelligence:** Every insight carries structured supporting data, sample counts, missing-data disclosures, and a 5-pillar confidence score.
5. **Deterministic Analytics:** 100% of math runs deterministically in TypeScript engines and SQLite queries.
6. **AI-Assisted Explanations Only:** Groq LLM explains verified statistical findings and conversational evidence without generating numbers.
7. **Actionable Recommendations:** Findings map into `immediate`, `daily`, and `weekly` recommendations tracked across `new`, `accepted`, `in_progress`, `completed`, and `dismissed` states.
8. **Longitudinal Development:** Goals combine measurable pre-start baselines, post-start progress checkpoints, and related activity completion separately.
9. **No Fabricated Statistics:** Undefined metrics (e.g., 0 dismissals, 0 wickets, missing RPE, unlogged nutrition days) yield `null` (`—`), never `0`.
10. **No Unsupported Causal Claims:** Observational statistics (`Pearson r`, `Spearman ρ`) use non-causal wording enforced statically and dynamically.
11. **No Arbitrary Combined Performance Scores:** Cricket, Training Load, Sleep, Subjective Recovery, and Nutrition never collapse into one synthetic readiness or readiness-index integer.
12. **No Unsupported Medical or Injury Predictions:** Rising workload (`ACWR` / `AU`) and fatigue ratings are informational telemetry, never clinical diagnoses or injury forecasts.

---

## C. Product Requirements Matrix

| Module | Implemented MVP Requirements | Explicitly Future / Deferred |
|---|---|---|
| **Authentication & Security** | Registration, login, scrypt password hashing, 7d `elevn_session` HttpOnly cookies, password change, local recovery token reset, logout/revoke all | Email/SMTP delivery for forgot-password tokens, MFA, OAuth/SSO |
| **Onboarding & FTUE** | 6-step persisted wizard (Identity, Cricket role/formats, Playing level, Development priorities, Training/Recovery baseline, Review), idempotent save, dashboard guidance checklist | Multi-sport onboarding branching beyond cricket |
| **Athlete Profile** | Edit demographics, cricket styles, heights/weights snapshot, environments, target weekly frequencies, training limitation notes, `REAL`/`DEMO` scope toggle, DB export/backups | Historical weigh-in time series table |
| **Fieldbook Dashboard** | Hero latest match scorecard + `Pavilion` canvas, 4 KPI Sparkline cards linking to `/performance`, role-tailored quick shortcuts, recent insights panel, 7d load breakdown | Customizable widget layout |
| **Match Centre** | CRUD + edit scorecards (Match info, batting, bowling, fielding, subjective 1–10 ratings), format/ball/pitch filtering, deterministic `ELEVN Analysis`, match recommendations | Ball-by-ball timeline, opponent scouting, CricHeroes import |
| **Personal Tracker & Timeline** | Unified training log (cricket skill drills + physical modalities), RPE `AU` load calculation, gym exercise weight parsing, Wellness logs (Sleep, Recovery, Nutrition), chronological Timeline feed | Auto wearable sync (Strava, Garmin, WHOOP, Apple Health, Health Connect) |
| **Performance Analytics (`/performance`)** | 9 contextual tabs, global & context filters, multi-chart SVG plots (Line, Bar, Stacked, Scatter, Distribution, Calendar), comparison period deltas, drill-down tables | Multi-athlete comparative benchmarks |
| **Goals & Development (`/goals`)** | 23 goal categories across Cricket, Athletic, Recovery/Nutrition & General dev, quantitative & milestone goals, auto telemetry refresh, manual checkpoints, goal-session/match linking | Coach shared goals & notifications |
| **Intelligence Workspace (`/insights`)** | Insight cards + confidence/limitations explorer, Recommendation queue with feedback/outcome notes, interactive multi-turn grounded Groq Q&A, manual job trigger & retry console | Multi-provider LLM router |
| **Performance Reports (`/performance?view=reports`)** | Section `A–I` deterministic reports (`Weekly`/`Monthly`/`Custom`), print-to-PDF layout, formula-safe CSV export (`/performance/export`), optional Groq/deterministic narrative summary | Scheduled automated email PDF delivery |
| **PWA Experience** | Web App Manifest (`standalone`, shortcuts, icons), unauthenticated public asset caching, clean `/offline` fallback, install prompt helper | Background IndexedDB offline mutation queue |

---

## D. End-to-End User Workflows

### Workflow 1: Registration & Onboarding
- **Entry Point:** `/register` (`AuthCardForm.tsx`) -> `/onboarding` (`OnboardingWizard.tsx`)
- **User Actions:** Register account (name, email, password `>=8` chars), step through 6 onboarding screens (`saveOnboardingStep`), review summary, confirm (`completeOnboarding`).
- **Components & Backend:** `POST /api/auth/register` (`login/registerUserAccount` creates `users`, `athletes`, `user_sessions`) -> Server Actions in `src/actions/onboarding.ts` (`src/services/onboarding/onboarding-service.ts`).
- **Database Interactions:** Writes `users`, `user_sessions`, updates `athletes` columns (`onboarding_status`, `onboarding_step`, `development_priorities_json`, etc.).
- **Outcome:** Redirects to `/` personalized with cricket role badges, selected priorities, primary goal banner, and dismissible FTUE checklist (`FirstTimeGuidanceCard.tsx`).
- **Error Handling & Limitations:** Zod rejects invalid inputs (`400`); rate limit enforces `15` requests / `5m` on auth (`429`); existing completed profiles are not forced back through `/onboarding`.

### Workflow 2: Profile Management
- **Entry Point:** `/profile` (`ProfileForm.tsx`, `AccountSecurityPanel.tsx`, `DataProtectionPanel.tsx`)
- **User Actions:** Update athletic details/preferences, change password (`POST /api/auth/password`), switch `REAL`/`DEMO` mode (`switchEnvironment`), trigger backup (`POST /api/admin/backups`), or download export (`GET /api/export`).
- **Outcome:** Persists profile without overwriting unrelated fields; session revocation invalidates sibling cookies cleanly on password rotation.

### Workflow 3 & 4: Recording Cricket & Physical Training

```mermaid
flowchart LR
    A["Athlete opens /training/new"] --> B["TrainingForm.tsx (Zod client check)"]
    B --> C["createTrainingSession Server Action"]
    C --> D["runWriteTransaction: activity_sessions + child cricket_skill_training or physical_training"]
    D --> E["Optional Goal Linking (goal_activity_links)"]
    D --> F["triggerTrainingEvent -> enqueue intelligence_jobs (training.created)"]
    F --> G["Updates /training, /timeline, /performance, Goal Activity counts"]
```

- **Entry Point:** `/training/new` or `/training/[id]/edit` (`TrainingForm.tsx`)
- **User Actions:** Select domain (`CRICKET_SKILL`, `PHYSICAL`, `RECOVERY`), activity type, duration, optional RPE (`1–10`), plus modality fields (balls faced / overs bowled / distance meters / sets & volume / structured exercise weights) and optional linked Goal.
- **Backend & DB:** `src/actions/training.ts` validates via `trainingSchema`, inserts/updates `activity_sessions` + 1:1 `cricket_skill_training` or `physical_training`, optionally links `goal_activity_links`, enqueues event trigger (`src/services/intelligence/triggers.ts`).
- **Error Handling & Limitations:** Null RPE is stored cleanly and excluded from `AU` load; Gym exercise progression requires structured `source_metadata` or recognized set notation (`"Squat 4x6 @ 85kg"`).

### Workflow 5: Recording Match Performance

```mermaid
flowchart LR
    A["Athlete opens /matches/new"] --> B["MatchForm.tsx: Info, Batting, Bowling, Fielding, Ratings"]
    B --> C["createMatch / updateMatch (src/actions/matches.ts)"]
    C --> D["Zod Check: Base-6 Overs (.0-.5), Format-Valid Result, Context Scope"]
    D --> E["runWriteTransaction: matches + batting/bowling/fielding_performances"]
    E --> F["enqueue match.created -> Immediate Match Evidence + Recommendation"]
    F --> G["Redirect /matches/[id] showing Scorecard & ELEVN Analysis"]
```

- **Entry Point:** `/matches/new`, `/matches/[id]/edit` (`MatchForm.tsx`), Detail `/matches/[id]`
- **Error Handling & Limitations:** Invalid decimal overs like `4.7` rejected (`oversDecimalSchema`); scorecard schema stores innings totals rather than ball-by-ball deliveries.

### Workflow 6 & 7: Recording Nutrition, Sleep & Recovery
- **Entry Point:** `/wellness/new` (`NewWellnessClient.tsx`), `/wellness/{sleep,recovery,nutrition}/[id]/edit`
- **Backend & DB:** `src/actions/wellness.ts` writes `sleep_records`, `recovery_records`, `nutrition_records`, enqueues `sleep.upserted` / `recovery.upserted` / `nutrition.upserted` events.
- **Limitations:** Dates containing both `daily_total` and meal logs are excluded cleanly from daily averages to avoid double counting; gaps mean missing logs, not zero sleep/intake.

### Workflow 8: Reviewing Performance Analytics
- **Entry Point:** `/performance` (`src/app/performance/page.tsx`, `ReportChart.tsx`, `PeriodFields.tsx`)
- **Backend:** `loadWorkspace` (`src/services/reporting/workspace.ts`) pulls `ScopedDatasetCache`, computes domain views via `cricket()`, `training()`, `athletic()`, `wellness()`, `computePerformanceRelationships`, and `evaluateAllGoalsProgress`.
- **Outcome:** Multi-chart SVGs with click/tap point inspection linking back to raw records.

### Workflow 9 & 10: Receiving Insights & Acting on Recommendations
- **Entry Point:** `/insights` (`IntelligenceWorkspace.tsx`, `RecommendationsFeed.tsx`, `RecommendationPanel.tsx`, `IntelligenceChat.tsx`)
- **Backend:** `getIntelligenceWorkspaceDataAction`, `updateRecommendationStatusAction` (`accepted`, `in_progress`, `completed`, `dismissed`), `chatWithElevn`.
- **Limitations:** Dismissal creates a topic-key cooldown preventing duplicate repeat suggestions; requires `>=3` baseline points or `>=6` paired correlation observations before raising confident findings.

### Workflow 11 & 12: Creating & Tracking Development Goals
- **Entry Point:** `/goals` (`GoalsWorkspace.tsx`), `/goals/[id]` (`GoalDetailClient.tsx`)
- **Backend & DB:** `src/services/goals/goal-monitor.ts` (`evaluateAllGoalsProgress`, `logGoalProgressEntryForScope`, `toggleGoalLinkForScope`) reading `athlete_goals`, `goal_progress_entries`, `goal_activity_links`, `goal_match_links`.
- **Outcome:** Direction-aware progress percentage (only when measurable baseline/current/target exist), verified achievement gating, and clean visual separation between sessions completed and metric change.

### Workflow 13: Generating Performance Reports & Exports
- **Entry Point:** `/performance?view=reports` (`ExportControls.tsx`, `src/app/performance/export/route.ts`, `src/app/api/performance/summary/route.ts`)
- **Outcome:** Section `A–I` report rendered in browser/print PDF, formula-safe CSV downloaded authenticated, optional Groq or deterministic narrative rendered on demand.

### Workflow 14: Installing & Using the PWA
- **Entry Point:** `/profile` (`AppInstallCard.tsx`) or browser install prompt (`manifest.ts`, `public/sw.js`, `PwaProvider.tsx`)
- **Outcome:** Installs standalone shell; authenticated HTML/API responses bypass service worker cache (`Cache-Control: private, no-store`), falling back offline to `/offline` (`OfflineFormNotice.tsx` guards client submits while offline).
