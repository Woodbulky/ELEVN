# Role Evolution, Personal Bests, Strengths & Goal Alignment

> **Implementation:** [src/services/longitudinal/analytics.ts](../../src/services/longitudinal/analytics.ts), [src/services/longitudinal/synthesis.ts](../../src/services/longitudinal/synthesis.ts)

---

## 1. Athlete Role Evolution (`analyzeRoleEvolution`)

ELEVN separates athlete identity into two explicit sub-structures:
- **`declared`:** `playingRole`, `battingStyle`, `bowlingStyle`, `preferredBattingPosition`, `primaryFormats`, and `developmentPriorities` from `athletes`. ELEVN never automatically overwrites declared athlete profile fields from observed scorecards.
- **`periods` (`Earlier History` vs `Recent History`):** When `matches >= 6`, participation balance (`batting_heavy`, `bowling_heavy`, `all_round`) and bowling/batting counts are evaluated chronologically.
- **Incompatible Context Warnings:** Flags mixed match environments/ball types (e.g., Leather Ground T20 alongside Tennis Box matches) and profile bowling style notes (`pace` vs `spin`) so incompatible records are never silently pooled.

---

## 2. Contextual Personal Best Eligibility (`extractPersonalBests`)

Small-sample spikes are blocked by explicit workload eligibility criteria:

| Metric | Domain | Minimum Context Threshold |
|---|---|---|
| `highest_batting_score` | Cricket | Active non-DNB batting innings |
| `highest_batting_strike_rate` | Cricket | `balls >= 15` (blocks 1–2 ball cameo spikes) |
| `best_bowling_figures` | Cricket | `balls >= 6` (minimum `1.0` legal base-6 over) & `wickets != null` |
| `lowest_bowling_economy` | Cricket | `balls >= 12` (minimum `2.0` legal overs; prevents 1-ball `0.00` rpo distortion) |
| `fastest_running_pace` | Athletic | `modality === 'running'`, `distanceMeters >= 500`, `durationMinutes > 0` |
| `peak_weight_<exercise>` | Athletic | Recorded positive resistance load in `physical_training` |
| `goal_<category>` | Development | Goal marked `'achieved'` with verified post-start progress |

---

## 3. Strengths, Development Opportunities & Goal Alignment

- **Demonstrated Strengths & Development Opportunities:** Derived solely from verified trends (`observationCount >= 4`), consistency narrowing (`>= 6`), meaningful baseline epoch shifts, eligible PBs, and goal allocation checks. Confidence reflects sample count and variance (`high` >= 8 observations; never rated against external populations).
- **Training, Recovery & Nutrition Profiles (`analyzeTrainingAndWellnessProfiles`):** Uses a rolling 30-day comparison window against the prior 30 days. Unrated training sessions retain duration while staying excluded from `AU` load; missing sleep or nutrition days lower `loggingCompletenessPct` without inserting synthetic zero intakes.
- **Goal Alignment (`computeGoalAlignment`):** Compares stated development priorities and active goals against aligned session share and verified metric status (`aligned`, `under_allocated`, `unmeasured_target`, `achieved`, `paused_or_closed`). `requiresAthleteConfirmation = true` enforces that ELEVN never mutates athlete goals autonomously.
