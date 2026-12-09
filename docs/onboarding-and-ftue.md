# ELEVN — Athlete Onboarding & First-Time User Experience

> End-to-end onboarding wizard, persistent SQLite profile configuration, conditional validation, dashboard personalization, and non-intrusive first-time guidance connected to ELEVN's core analytics and Intelligence loop.

---

## 1. Architecture & User Lifecycle

```
POST /api/auth/register (brand-new user)
  └── creates 1:1 REAL athlete row (onboarding_status = 'not_started', onboarding_step = 1)
  └── AuthCardForm routes to /onboarding

User opens /onboarding
  ├── onboarding_status === 'not_started' -> Welcome/Entry card -> Step 1
  ├── onboarding_status === 'in_progress' -> Resumes directly at saved onboarding_step (1..6)
  └── onboarding_status === 'completed'   -> Redirects cleanly to / (never forces re-onboarding)

Returning User Sign-In (POST /api/auth/login)
  ├── onboarding_status !== 'completed' -> Redirects to /onboarding to resume setup
  └── onboarding_status === 'completed' -> Redirects directly to Dashboard /

Step Save (PATCH /api/onboarding) -> merges validated partial fields inside transaction; preserves prior steps
Completion (POST /api/onboarding) -> atomic validation, marks completed, idempotently creates primary goal
```

---

## 2. Database Schema & Additive Migration Guarantees

Implemented in [schema.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/db/schema.ts) and [init.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/lib/db/init.ts):

- **Reused Existing `athletes` Columns:** `id`, `user_id`, `name`, `date_of_birth`, `playing_role`, `batting_style`, `bowling_style`, `height_cm`, `weight_kg`, `experience_level`, `source`, `data_class`, `record_status`, `created_at`, `updated_at`.
- **Additive Columns Added Non-Destructively:**
  - Location & Sport: `country`, `city`, `primary_sport` (`'Cricket'`, extensible for future sports)
  - Cricket Specialization: `preferred_batting_position`, `primary_formats_json` (`TEST`, `ODI`, `T20`, `LIMITED_OVERS`, `BOX_TURF`)
  - Athletic Tier: `team_or_academy`, `years_experience`, `training_environment`
  - Objectives: `development_priorities_json`, `primary_goal_title`, `primary_goal_target_date`, `primary_goal_summary`
  - Optional Training & Recovery Context: `cricket_sessions_per_week`, `physical_sessions_per_week`, `avg_sleep_hours`, `preferred_training_days_json`, `training_availability`, `training_limitation_note`
  - Lifecycle & FTUE Flags: `onboarding_status` (`not_started | in_progress | completed`), `onboarding_step` (`1..6`), `onboarding_completed_at`, `guidance_dismissed` (`0 | 1`).
- **Pre-Prompt-35 Data Preservation:** On schema upgrade, existing populated athletes (`playing_role IS NOT NULL AND experience_level IS NOT NULL`) or athletes with active `matches` / `activity_sessions` are automatically backfilled to `onboarding_status = 'completed'` so existing profiles and records remain untouched and never forced through setup again.
- **No Duplicate Profiles / Fake Goals:** Completion updates the authenticated user's single `REAL` athlete row in SQLite inside `BEGIN IMMEDIATE` transactions and idempotently mirrors the athlete's stated primary goal into `athlete_goals` (`external_id = 'onboarding-primary-goal'`) with `target_value = NULL` (zero fabricated target numbers).

---

## 3. Six-Step Onboarding Flow

Implemented in [OnboardingWizard.tsx](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/components/onboarding/OnboardingWizard.tsx) and [onboarding/page.tsx](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/app/onboarding/page.tsx):

1. **Step 1 — Basic Athlete Profile:** Full name, date of birth (consistent live age derivation; unnecessary gender omitted), country, optional city, height (cm), weight (kg).
2. **Step 2 — Sport & Cricket Profile:** Primary sport (`Cricket`), cricket role (`Batter`, `Bowler`, `Batting all-rounder`, `Bowling all-rounder`, `Wicketkeeper-batter`), batting hand (`Right-handed` / `Left-handed`), conditional bowling style (required only for `Bowler` / `Bowling all-rounder`, optional for batters), preferred batting position, and multi-select primary formats.
3. **Step 3 — Current Athletic Level:** Self-reported level (`Beginner`, `Recreational`, `College`, `Club`, `District`, `State`, `National`, `Professional`), optional team/academy, years of experience, and training environment (`Academy`, `Club`, `College`, `Independent`, `Combination`).
4. **Step 4 — Performance Objectives:** Multi-select development priorities across skill, athletic, and recovery domains, required primary development goal headline, optional target date, and short goal description.
5. **Step 5 — Training & Recovery Context (Optional):** Weekly cricket/physical session frequencies, average sleep duration, preferred weekdays, training availability, and strictly voluntary non-medical workload limitation note.
6. **Step 6 — Review & Complete:** Clean grouped summary cards with direct section `Edit` jump buttons, offline guard checks, duplicate-submission prevention, and final idempotent completion redirect to `/`.

---

## 4. Dashboard Personalization & First-Time Guidance

Implemented in [analysis.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/actions/analysis.ts), [page.tsx](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/app/page.tsx), and [FirstTimeGuidanceCard.tsx](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/src/components/dashboard/FirstTimeGuidanceCard.tsx):

- **Real Profile Context:** Displays saved athlete name, cricket role badge, self-reported level, primary formats, active development priorities, training availability, and primary goal headline.
- **Role-Tailored Shortcuts:** Dynamically prioritizes relevant log actions (`/training/new?activityType=bowling|batting|fielding|gym`, `/wellness/new?tab=nutrition|recovery`, `/matches/new`).
- **Resume Prompt & Insufficient Data Honesty:** Surfaces incomplete onboarding resume banners (`Step X of 6`) when unfinished and clearly communicates data minimums (`>= 3` matches, sessions, or sleep entries) before computing baselines or Intelligence insights — zero fabricated trends or stats.
- **Dismissible First-Time Checklist:** Tracks live SQLite milestone counts across profile, first training session, first match, sleep/recovery, analytics exploration, and Intelligence readiness, and persists permanent dismissal via `PATCH /api/onboarding { action: 'dismiss_guidance' }`.

---

## 5. Verification & Security Coverage

Covered in [onboarding-ftue.test.ts](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN%20-%20Mid-Sem/tests/onboarding-ftue.test.ts):
- Unauthenticated `401` and cross-athlete `403` isolation checks.
- Leave-midway step save, sign-in resume (`onboardingStep = 3`), conditional bowling validation, invalid date/bounds rejection, and idempotent double-completion checks.
- Pre-Prompt-35 database upgrade migration and match-record preservation checks.
- Dashboard personalization, honest insufficient-data messaging, and responsive/UI contracts.
