# ELEVN — Frontend Architecture & Fieldbook Design System

> **Canonical Visual Identity:** **Fieldbook** warm paper-and-ink aesthetic defined in [src/app/globals.css](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/app/globals.css), paired with modular reporting rules in [src/app/performance/reporting.css](file:///c:/Academics/Engineering%20Design%20%26%20Innovation/ELEVN/ELEVN - Mid-Sem/src/app/performance/reporting.css).

---

## 1. Visual Design Principles & Verified Tokens

- **Paper & Forest Ink Palette (`globals.css` `:root`):**
  - `--surface-base`: `#f8f7ef` (warm matte fieldbook canvas)
  - `--surface-card` / `--surface-raised` / `--surface-elevated`: `#fffef8` (crisp archival paper cards)
  - `--surface-overlay`: `#edeee3`
  - `--brand-primary`: `#193e32` (deep cricket-ground forest green; primary ink & CTAs)
  - `--brand-accent`: `#8a512d` (muted leather/earth accent)
  - `--text-primary`: `#193e32`, `--text-secondary`: `#47594a`, `--text-tertiary`: `#596451`
  - `--border-subtle`: `#d9dbce`, `--border-default`: `#afb7a4`, `--border-strong`: `#758470`
  - `--color-success`: `#29613d`, `--color-warning`: `#825316`, `--color-danger`: `#993f31`, `--color-info`: `#3f604f`
  - `--chart-series-1`: `#264f3a`, plus semantic accents for secondary/stacked charts
- **Typography:** Local variable-weight `'Host Grotesk'` loaded via `@font-face` (`src/components/fieldbook/HostGrotesk.ttf`, `public/fonts/HostGrotesk-OFL.txt`) alongside `.mono-num` (`font-variant-numeric: tabular-nums`) for match scores, overs, strike rates, economics, and deltas.
- **No Generic AI Aesthetic:** Zero neon glow, glassmorphism, decorative animations, or ungrounded score gauges. Icons are minimalist inline SVGs (`src/components/ui/Icons.tsx`).

---

## 2. Application Route Map (22 UI Page Routes)

| Route | Server/Client Boundary | Purpose |
|---|---|---|
| `/` | Server Component (`src/app/page.tsx`) + Client `Pavilion`, `Sparkline`, `FirstTimeGuidanceCard` | Fieldbook dashboard hero, role/goals strip, 4 KPI Sparklines linking into `/performance`, `ELEVN Noticed`, 7d load breakdown |
| `/login`, `/register`, `/recover` | Client `AuthCardForm.tsx` | Authentication & local token password reset (public paths bypassing `middleware.ts` gate) |
| `/onboarding` | Server check -> Client `OnboardingWizard.tsx` | 6-step persisted athlete setup wizard |
| `/profile` | Server -> `ProfileForm.tsx`, `AccountSecurityPanel.tsx`, `DataProtectionPanel.tsx`, `AppInstallCard.tsx` | Profile editor, password rotation, `REAL`/`DEMO` switch, SQLite backups & exports, PWA installer |
| `/matches`, `/matches/new`, `/matches/[id]`, `/matches/[id]/edit` | Server loader + Client `MatchListClient`, `MatchForm`, `RecommendationPanel`, `MatchGoalLinkBar` | Match archive with context filtering, scorecard CRUD, `ELEVN Analysis`, recommendation panel |
| `/training`, `/training/new`, `/training/[id]/edit` | Server loader + Client `TrainingListClient`, `TrainingForm` | Cricket skill & physical logging with Session Load `AU` preview |
| `/wellness`, `/wellness/new`, `/wellness/{sleep,recovery,nutrition}/[id]/edit` | Server loader + Client wellness tabs & edit forms | Sleep schedule, subjective 1–10 check-ins, meal/daily nutrition logs |
| `/timeline` | Server loader + Client `TimelineClient` | Unified chronological date stream linking matches, sessions, sleep, recovery, nutrition & insights |
| `/goals`, `/goals/[id]` | Server loader + Client `GoalsWorkspace`, `GoalDetailClient` | Goal creation, metric targets, telemetry refresh, manual checkpoints, session/match link toggles |
| `/insights` | Server loader + Client `IntelligenceWorkspace`, `RecommendationsFeed`, `IntelligenceChat` | Evidence explorer, confidence breakdown, 5-state recommendation triage, grounded AI Q&A, worker queue trigger |
| `/performance` | Dynamic SSR Workspace (`src/app/performance/page.tsx`) + Client `ReportChart`, `ExportControls`, `PeriodFields`, `TrainingCalendar` | 9-view analytics & Section `A–I` structured reporting workspace |
| `/report` | Dynamic SSR (`src/app/report/page.tsx`) | Legacy 7-day comparison summary linking directly into `/performance?view=reports&range=7` |
| `/offline` | Static/SSR (`src/app/offline/page.tsx`, `OfflineActions.tsx`) | Clean offline notice showing zero synthetic data & retry actions |

---

## 3. Shared UI, Chart, Navigation & PWA Components

- **Charts (Zero External Bloat):**
  - `src/components/charts/Sparkline.tsx` — native cubic-Bezier SVG trendlines on Dashboard KPIs with baseline guides & ARIA summaries.
  - `src/components/charts/RecordBars.tsx` — compact latest-6 Fieldbook vertical bars.
  - `src/components/reports/ReportChart.tsx` — interactive multi-chart renderer supporting `line` (baseline/target dashed overlays), `scatter` (2D XY grid), `stacked` (Cricket Skill vs Physical vs Recovery), `bar`/`distribution`, and `calendar` heatmap (`TrainingCalendar.tsx`), with click/tap point inspection linking to raw records.
  - `src/components/fieldbook/Pavilion.tsx` + `drawGround.js` — lightweight HTML5 `<canvas>` cricket pavilion ground header artwork.
- **Navigation Safety & Dirty Form Protection:**
  - `src/lib/navigation/safe-return.ts` validates relative `returnTo` targets (blocking external redirects), `UnsavedChangesContext.tsx` + `useUnsavedChangesGuard.ts` prevent silent form abandonment, and `Breadcrumbs.tsx` / `ConfirmDialog.tsx` standardize modals and trail navigation.
- **Error, Loading & Offline States:**
  - App Router `loading.tsx`, `error.tsx`, `global-error.tsx`, `not-found.tsx` + `PageErrorCard.tsx` + `StateBanners.tsx` + `OfflineFormNotice.tsx` (`navigator.onLine` guard).
- **Responsive Breakpoints (`globals.css` & `reporting.css`):**
  - Desktop (`> 1024px`), Tablet/Mobile drawer (`<= 1024px`), Stacked single-column grids (`<= 768px` / `<= 767px`), Touch targets (`>= 40–44px`), `16px` mobile inputs to avoid iOS zoom, tested down to `390x844` with `0px` horizontal overflow (`scrollWidth <= innerWidth`).
