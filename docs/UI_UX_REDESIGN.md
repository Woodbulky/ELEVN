# ELEVN UI/UX redesign

This redesign changes how ELEVN looks and reads. It does not change what ELEVN calculates. Analytics formulas, scoping (`athleteId`, `dataClass`, `recordStatus`), API routes, Server Actions, exports and editing all behave as before. The few deliberate behaviour changes are listed under [Approved behaviour changes](#approved-behaviour-changes).

## Goals

- **Clarity first.** Each page answers one question ("What matters today?", "How did this match go?", "Am I on track?"), and detail sits behind progressive disclosure.
- **Honest data.** Missing values render as `—` and untouched ratings render as "Not rated". ELEVN shows no synthetic composite scores and never implies causation.
- **Calm, professional, light.** White surfaces, forest-green ink, restrained gold, Inter, and sentence case everywhere.

## Design system

The full token list is in [design-system.md](design-system.md). In summary:

| Area | Decision |
|---|---|
| Colour | White `#ffffff` canvas; forest green `#163f32` for primary actions, active navigation and key figures; gold `#ad803d` for decoration only (`#7d5a22` when used as text); semantic success, warning, danger and information colours, each with a soft background |
| Type | Inter variable (self-hosted); sentence case; tabular numerals for figures |
| Spacing / radii | 4px scale; radii 6 / 8 / 12 / 16 |
| Patterns | Metric strips, row lists, responsive data tables (cards at ≤640px), segmented filters, disclosures, status pills, context notes, honest progress bars, layered recommendations |
| Theme | Light only. No dark mode, glow or glassmorphism |

## Information architecture

Nine flat links became five sections. Every existing route still works.

| Section | Routes | Question it answers |
|---|---|---|
| Overview | `/` | What matters today? |
| Activity | `/matches`, `/training`, `/wellness`, `/timeline` | What have I recorded? |
| Performance | `/performance`, `/report` | How am I trending? |
| Development | `/goals`, `/goals?view=development` | Am I progressing toward my goals? |
| Intelligence | `/insights` | What should I do next, and why? |

Profile, data mode (Your data / Demo data) and sign-out moved into the account menu. "+ Log" is the single entry point for new records. The section sub-navigation comes from `src/lib/navigation/sections.ts`.

## Page changes

- **Overview:** today's focus, key figures with trends, goal progress, what ELEVN noticed, and recent activity. Internal eligibility codes are hidden.
- **Matches:** a filter toolbar (ball, venue, format, result) with a summary of the filtered set and a note when conditions are mixed. A responsive table replaces the cards.
- **Match detail:** scorecard, "Compared with your usual" (with the comparison basis), other things that were different, why this confidence level, the next-step recommendation, and linked goals.
- **Training:** last-7-day figures from the existing load engine; neutral workload-ratio wording plus its limitation note; domain filter with counts; unrated RPE shown as "Not rated", with load `—`.
- **Wellness:** latest entries first. Energy, fatigue, soreness and stress appear as separate x/10 values, with no composite percentage.
- **Goals:** summary strip, group filter, goal cards with honest progress bars (negative progress is hatched and labelled "moving away"), and details behind a disclosure. Athlete development has its own view.
- **Goal detail:** page header with status and priority, progress summary, history, and plain-language diagnostics ("What ELEVN noticed").
- **Intelligence:** "Where things stand" strip, "Priorities and next steps" queue, and an inspector layered as what to do → why → supporting evidence → technical details. A sticky "Ask ELEVN" chat column; generators sit in a "New suggestion" menu.
- **Performance:** filters apply on change, one chart picker per section, a contents list for reports, readable dates, and "Your data" / "Demo data" provenance labels.
- **Forms:** sentence-case labels across match, training, wellness, profile and onboarding forms. Honest optional ratings (see below).
- **Formatting:** dates use fixed month names, so server and client render identical text (no hydration mismatch). `toSentenceCase` and `describeWorkloadRatio` live in `src/lib/format.ts`.

## Approved behaviour changes

These were approved by the project owner before implementation.

1. **AUD-01. No composite recovery percentage in the product.** It was removed from the wellness entry and edit forms, the wellness page and the match-detail "other differences" list, and it is no longer sent to the AI chat context. The engine's internal `recovery_score` factor is still computed (an analytics-definition change is outside this redesign) but is not displayed.
2. **Workload ratio (ACWR) wording.** The "OPTIMAL" style classification was replaced by neutral bands ("Within 0.8–1.3 · similar to usual") and a note that the ratio is not an injury or readiness prediction.
3. **AUD-02. Match self-ratings.** Energy, fatigue, confidence and intensity start as "Not rated" and save `null` unless the athlete sets them; each has a Clear control. Validation now accepts `null` (the database columns were already nullable).
4. **AUD-04. Unrated training RPE.** "I didn't rate this session" saves `rpe = null`. Existing unrated sessions open as unrated instead of being re-saved at 5. Unrated sessions count toward duration and Missing RPE, never as 0 AU. (The structured skill/physical fields part of AUD-04 is not addressed.)
5. **Navigation.** Five sections, with Profile in the account menu.

## Verification

Verification ran against disposable databases only (`:memory:` in tests; a scratch SQLite file under the session scratchpad for the browser). `elevn.db` was opened read-only by `npm run db:verify`.

| Check | Result |
|---|---|
| `npm run typecheck` | Pass |
| `npm run lint` | Pass |
| `npm test` | 227 / 227 pass (includes new `tests/unrated-inputs.test.ts`) |
| `npm run build` | Pass |
| `npm run db:verify` | `integrity: ok`, 0 foreign-key errors, 26 tables |
| Headless Chromium | 13 routes at 1280 / 1024 / 768 / 360px, plus key routes at 1440 / 390px: no horizontal overflow and no page errors |
| Browser journey | Unrated training session saved through the UI and stored with `rpe = null`; match ratings: Not rated → keyboard → Clear |

Tests that asserted exact old copy or markup were updated to the new copy. No behavioural assertion was removed.

## Known limitations

- A manual screen-reader walkthrough (NVDA / VoiceOver) has not been run (AUD-10). Automated accessibility tests pass.
- The structured skill/physical fields from AUD-04, the offline Q&A intents from AUD-03, and the legacy browser scripts from AUD-11 are unchanged.
- The legacy `/report` page is restyled by the shared tokens but was not redesigned.
