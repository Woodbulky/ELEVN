# ELEVN — Frontend Architecture & Design System

> **Canonical visual identity:** the white, forest-green design system defined in [src/app/globals.css](../src/app/globals.css), with reporting rules in [src/app/performance/reporting.css](../src/app/performance/reporting.css). It replaced the earlier warm "Fieldbook" paper palette in the UI/UX redesign; see [UI_UX_REDESIGN.md](UI_UX_REDESIGN.md) for the rationale and change log.

---

## 1. Visual Design Principles & Tokens

- **Light theme only.** No dark mode, glassmorphism, glow, gradients-as-decoration or ungrounded score gauges.
- **Core palette (`globals.css` `:root`):**
  - Canvas & surfaces: `--background` / `--surface` `#ffffff`, `--background-secondary` `#f7f8f7`, `--surface-subtle` `#f3f5f3`
  - Brand: `--brand-primary` `#163f32` (forest green: primary actions, active navigation, key figures), `--brand-hover` `#205442`, `--brand-soft` `#eaf1ec`, `--brand-border` `#c9d8ce`
  - Restrained gold: `--accent-gold` `#ad803d` is decorative only (rules, markers); `--accent-gold-text` `#7d5a22` when gold must be read as text
  - Text: `--text-primary` `#17251f`, `--text-secondary` `#52615a`, `--text-tertiary` `#5f6d65`, `--text-disabled` `#8a958f`
  - Borders: `--border-subtle` `#e6ebe7`, `--border-default` `#e0e6e2`, `--border-strong` `#cbd5ce`, `--border-focus` `#205442`
  - Semantic (each with a `-soft` background): success `#24734b`, warning `#8a5a14`, danger `#a63f3f`, information `#365f80`
  - Legacy token names (`--surface-card`, `--brand-accent`, `--color-*`) are kept as aliases so older components inherit the new palette.
- **Typography:** self-hosted Inter variable font (`src/app/fonts/InterVariable.woff2`). Sentence case for every heading, label, button and tab. Figures use `.tabular-nums` (`.mono-num` is kept as an alias).
- **Spacing & shape:** 4px spacing scale (`--space-1` … `--space-12`, 4–80px); radii 6 / 8 / 12 / 16px (`--radius-sm` … `--radius-xl`).
- **Shared patterns:** `.metric-strip` / `.metric` (key figures), `.row-list` (scannable lists), `.data-table` + `.data-table-responsive` / `.data-table-compact` (tables that become cards at ≤640px), `.segmented` (filters with `aria-pressed`), `.toolbar` / `.filter-field`, `.disclosure` (progressive detail), `.status-*` pills, `.context-note`, `.progress` (`GoalProgressBar`), `.rec-layer` (recommendation layers: what to do → why → evidence), `.menu` (popover menus built on `<details>`).
- **Honest inputs:** sliders that have not been touched render as "Not rated" (`.slider-input input[data-unset="true"]`) and save `null`, never a mid-scale default.

### Navigation

Five sections (`src/lib/navigation/sections.ts`): **Overview** (`/`), **Activity** (`/matches`, `/training`, `/wellness`, `/timeline`), **Performance** (`/performance`, `/report`), **Development** (`/goals`, `/goals?view=development`) and **Intelligence** (`/insights`). A sub-navigation (`SectionNav`) shows the pages inside the current section. Profile, data mode (Your data / Demo data) and sign-out live in the account menu. The "+ Log" menu is the single entry point for new records.

---

## 2. Application Route Map (22 UI Page Routes)

| Route | Server/Client Boundary | Purpose |
|---|---|---|
| `/` | Server Component (`src/app/page.tsx`) + Client `Sparkline`, `FirstTimeGuidanceCard`, `GoalProgressBar` | Overview: today's focus, key figures with trends linking into `/performance`, goal progress, what ELEVN noticed, recent activity |
| `/login`, `/register`, `/recover` | Client `AuthCardForm.tsx` | Authentication & local token password reset (public paths bypassing `middleware.ts` gate) |
| `/onboarding` | Server check -> Client `OnboardingWizard.tsx` | 6-step persisted athlete setup wizard |
| `/profile` | Server -> `ProfileForm.tsx`, `AccountSecurityPanel.tsx`, `DataProtectionPanel.tsx`, `AppInstallCard.tsx` | Profile editor, password rotation, `REAL`/`DEMO` switch, SQLite backups & exports, PWA installer |
| `/matches`, `/matches/new`, `/matches/[id]`, `/matches/[id]/edit` | Server loader + Client `MatchListClient`, `MatchForm`, `RecommendationPanel`, `MatchGoalLinkBar` | Match archive with context filtering, scorecard CRUD, `ELEVN Analysis`, recommendation panel |
| `/training`, `/training/new`, `/training/[id]/edit` | Server loader + Client `TrainingListClient`, `TrainingForm` | Cricket skill & physical logging with Session Load `AU` preview |
| `/wellness`, `/wellness/new`, `/wellness/{sleep,recovery,nutrition}/[id]/edit` | Server loader + Client wellness tabs & edit forms | Sleep schedule, subjective 1–10 check-ins, meal/daily nutrition logs |
| `/timeline` | Server loader + Client `TimelineClient` | Unified chronological date stream linking matches, sessions, sleep, recovery, nutrition & insights |
| `/goals`, `/goals?view=development`, `/goals/[id]` | Server loader + Client `GoalsWorkspace`, `AthleteDevelopmentPanel`, `GoalDetailClient` | Goals list with honest progress bars and group filter; Athlete development view (trajectory, phases, coverage); goal detail with progress history and links |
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
  - Desktop (`> 1024px`), tablet/mobile drawer (`<= 1024px`), stacked single-column grids (`<= 768px`), tables to cards (`<= 640px`), touch targets (`>= 40–44px`), `16px` mobile inputs to avoid iOS zoom. Checked in headless Chromium at 1440, 1280, 1024, 768, 390 and 360px with no horizontal overflow (`scrollWidth <= innerWidth`).
