# ELEVN Longitudinal Athlete Model (`elevn-longitudinal-v1.0.0`)

> **Code Entry Points:** [src/services/longitudinal/types.ts](../../src/services/longitudinal/types.ts), [src/services/longitudinal/analytics.ts](../../src/services/longitudinal/analytics.ts), [src/services/longitudinal/synthesis.ts](../../src/services/longitudinal/synthesis.ts), [src/services/longitudinal/service.ts](../../src/services/longitudinal/service.ts)  
> **UI Surface:** `<AthleteDevelopmentPanel />` integrated into `/goals#athlete-development`, enhanced `/timeline`, `/performance?view=reports` (`Section J`), and grounded Conversational Intelligence (`/insights`).

---

## 1. Core Design Objective

ELEVN's longitudinal athlete model builds an evidence-backed, context-isolated picture of an individual athlete's progression across eight independent performance and development dimensions.

**Strict Non-Synthetic Invariant:** Dimensions are never collapsed into a single aggregate athlete rating, overall percentage score, radar-chart skill attribute (e.g. `Batting 85/100`), career progression guarantee, selection probability, or medical/injury diagnosis.

---

## 2. Independent Athlete Dimensions

| Dimension | Domain Sources | Outputs | UI Presentation |
|---|---|---|---|
| **A. Identity & Context** | `athletes` (`playingRole`, `battingStyle`, `bowlingStyle`, `developmentPrioritiesJson`) + inferred `matches` distribution | `identity`, `roleEvolution` (strictly separates athlete-declared role from inferred participation balance) | Overview tab in `/goals#athlete-development` |
| **B. Cricket Performance** | `matches`, `batting_performances`, `bowling_performances`, `fielding_performances` (`date <= effectiveAt`, compatible `contextSignature`) | Context-isolated `cricketMetrics`, `baselineEvolution`, `personalBests`, `trajectories` (Batting, Bowling, Fielding) | Trajectories & Baseline Evolution tabs |
| **C. Cricket Skill Training** | `activity_sessions` (`CRICKET_SKILL`), `cricket_skill_training` | Skill share breakdown, duration, RPE-weighted AU load (unrated sessions kept in duration, excluded from AU load) | Strengths & Goal Alignment tab |
| **D. Athletic Development** | `activity_sessions` (`PHYSICAL`), `physical_training` | Gym progression, running pace (`>= 500m`), load/duration trajectories, eligible physical PBs | Trajectories, Phases & PBs |
| **E. Recovery Patterns** | `sleep_records`, `recovery_records`, `activity_sessions` (`RECOVERY`) | Sleep duration, schedule timing SD (midnight-wrapped), subjective recovery trends, logging completeness % | Training & Recovery card |
| **F. Nutrition Patterns** | `nutrition_records` (`daily_summary` & consistent logs) | Recorded calorie/protein/carb/fat/water means strictly over logged days + completeness % (missing days never zero-filled) | Training & Recovery card |
| **G. Development Goals** | `athlete_goals`, `goal_progress_entries`, `goal_activity_links`, `goal_match_links` | `goalsSummary.alignment` linking active goals, priority tags, aligned sessions/matches & progress status | Goal Alignment cards (review-only) |
| **H. Athlete Intelligence** | Layer 3 `mlBundle`, `insights`, `recommendations` | Validated ML predictions (when `VALIDATED_FOR_LIMITED_USE`), suppressed forecast disclosures, saved findings & evidence trail | `/insights`, `/timeline`, `/performance?view=reports` |

---

## 3. Multi-Timescale State Windows

`computeMultiTimescaleWindows` evaluates 8 fixed windows ending inclusively on `effectiveAt`:

- **Short-Term:** `7d`, `14d`
- **Medium-Term:** `28d`, `30d`, `90d`
- **Long-Term:** `6m` (`180d`), `12m` (`365d`), `all`

Every `TimescaleStateWindow` reports calendar boundaries alongside **exact contributing observation counts** (`contributingMatches`, `contributingTrainingSessions`, `contributingSleepLogs`, `contributingRecoveryLogs`, `contributingNutritionLogs`) plus explicit `missingDataLimitations` so calendar span is never mistaken for high sample volume.
