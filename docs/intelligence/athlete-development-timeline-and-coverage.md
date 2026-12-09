# Athlete Development Timeline & Model Capability Coverage

> **Implementation:** [src/services/longitudinal/synthesis.ts](../../src/services/longitudinal/synthesis.ts), [src/app/timeline/page.tsx](../../src/app/timeline/page.tsx), [src/components/timeline/TimelineClient.tsx](../../src/components/timeline/TimelineClient.tsx)

---

## 1. Unified Athlete Development Timeline

ELEVN merges raw logged entries (`getTimelineData()`) with **curated longitudinal milestones** (`buildDevelopmentTimeline`) on `/timeline`, ensuring routine daily sessions never masquerade as development milestones while highlighting genuine inflection points.

### Timeline Categories & Filters
Supported filter categories matching UI chips (`TimelineClient`):
- `Cricket` (`cricket`) — context-eligible personal bests, historical baseline lifts, role shifts, plus logged matches
- `Training` (`training`) — significant 30-day training allocation shifts & raw sessions
- `Physical Dev` (`physical_development`) — eligible running pace & strength peak milestones
- `Sleep` / `Recovery` (`recovery`) & `Nutrition` (`nutrition`) — logged wellness & notable pattern observations
- `Goals` (`goals`) — goal creation and verified achievement confirmations
- `Intelligence` (`intelligence`) — moderate/high-confidence insights and accepted/completed recommendations

### Provenance Distinction (`sourceType`)
Every longitudinal milestone tags its origin cleanly:
1. `athlete_recorded` — Athlete Recorded (profile creation, goal creation)
2. `system_calculated` — System Calculated (eligible PBs, baseline shifts, training shifts, deterministic insights)
3. `athlete_confirmed` — Athlete Confirmed (goal achievement confirmation, accepted/completed recommendations)
4. `analytically_inferred` — Analytically Inferred (role participation shifts across half-splits)

---

## 2. Analytical Capability Coverage Matrix (`buildModelCoverageMatrix`)

Coverage tiers communicate **what statistics are mathematically safe to compute** — never how skilled or fit the athlete is:

| Capability Level | Meaning & Data Threshold |
|---|---|
| `no_data` | `0` usable active records in dimension (`date <= effectiveAt`) |
| `limited_observations` | `1–2` records (descriptive raw values only; trends/baselines withheld) |
| `descriptive_available` | `3–5` records (averages, medians, SD/MAD/IQR, simple descriptive rollups) |
| `trend_available` | `6–9` records (chronological half-splits & epoch baseline evolution eligible) |
| `contextual_comparison_available` | `>= 10` records (matched-context longitudinal comparisons & KNN peer candidates eligible) |
| `experimental_modelling_available` | ML cohort in experimental Tier (`12–17` rows; athlete-facing forecasts still suppressed) |
| `validated_model_available` | Layer 3 ML model passed `VALIDATED_FOR_LIMITED_USE` gate in `ml_model_registry` |

Every row documents `recordCount`, `dateStart..dateEnd`, `missingFields` (e.g., `dot_ball_percentage` unavailable in current match scorecard schema), `eligibleMethods`, `unsupportedMethods`, and actionable `nextStepGuidance`.
