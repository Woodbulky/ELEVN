# 03 — Analytics, ML & Conversational Intelligence Reality (`Phases 12–22`)

---

## 1. Layer 1–3 Analytical Surface Audit (`Phases 12–16`)

### 1.1 Classification Across Analytical Modules

| Analytical Capability | Primary Code Location | Current Reality | Athlete Trust & Clarity |
|---|---|---|---|
| **Cricket Batting/Bowling/Fielding (`Layer 1`)** | `src/engines/cricket-metrics.ts`, `src/services/analytics/cricket-performance.ts` | **Genuine & Exact.** Enforces base-6 legal overs (`oversToBalls('7.2') = 44`), excludes `not_out`/`retired_not_out` from dismissal denominator, renders `null` -> `—` when `0` wickets or `0` balls (`ACC-04`), separates `Leather`/`Tennis` & `Ground`/`Turf`. | **High.** Matches cricket laws and avoids cross-format pollution. |
| **Training Load (`Layer 1`, `DEF-001` Caveat)** | `src/engines/training-load.ts`, `src/services/reporting/performance.ts` | **Works with 2 subtle gaps:** (1) `calculatePeriodLoad(..., 7)` spans `days + 1` calendar days (`8d`), returning `600 AU` vs `300 AU` in `reporting/performance.ts` (`DEF-001`/`TD-05`). (2) `TrainingForm.tsx` blocks `rpe = null`, preventing unrated session entry through UI. Also legacy `/report` still displays `"OPTIMAL"` pill next to `ACWR: 0.91`. | **High in `/performance`, Medium on `/report` & UI logging.** |
| **Athletic Development & Wellness (`Layer 1`)** | `src/services/analytics/{athletic-development,shared-wellness}.ts`, `src/actions/analysis.ts` | Mixed! `shared-wellness.ts` properly excludes missing days (`7,8,missing,6,9` -> `7.5h`). Physical gym/run charts rely on `notes` text regex parsing because `TrainingForm.tsx` lacks distance/sets inputs! **Rule violation:** `actions/analysis.ts`, `NewWellnessClient.tsx`, `EditRecoveryForm.tsx`, `performance-analysis.ts`, `chat-service.ts`, and `/timeline` compute composite `Recovery Score %`. | **Compromised by synthetic `Recovery Score %`** and hidden physical telemetry fields. |
| **Personal Baselines & Comparable Sessions (`Layer 2`)** | `src/engines/{personal-baseline,contextual-baseline,similar-sessions}.ts`, `src/services/analytics/personal-baseline-engine.ts` | **Genuine & Statistically Clean.** `7d/14d/28d/all` Mean, Median, SD, P25/P75, EWMA, strict pre-cutoff invariance (`ACC-05`), `n < 3` suppression. Contextual baselines match `(format, ballType, matchEnvironment, pitchType)` cleanly (`p49-match-detail-real.png`). | **High mathematically; UI exposes statistical vocabulary (`EWMA`, `P25/P75`) awkwardly.** |
| **Longitudinal Athlete Model (`Layer 2` / Prompt 42)** | `src/services/longitudinal/{analytics,synthesis,service}.ts` | **Genuinely Computed 8-Dimension Point-in-Time State** (`7d/14d/28d/90d/6m/12m/all`), rolling slopes/trajectory labels (`Improving`/`Stable`/`Declining`/`Insufficient`), strengths & gaps, role-transition timeline, goal alignment, and snapshot persistence inside `intelligence_jobs` (`TD-10`). Mounted on `/goals` & `/timeline`. | **Good backend rigor; misplaced in `/goals` and leaks snake_case enums on `/timeline`.** |
| **Contextual Relationships (`Layer 2` / Prompt 43)** | `src/services/relationships/{registry,stats,engine,service}.ts` | **14 Hypotheses** *(docs claim `12`)* across Cricket, Physical, Recovery, and Nutrition. Uses pre-event lag alignment (`date < T`), Pearson `r`, Spearman `rho`, Kendall `tau_b`, leave-one-out outlier check, OLS multivariable VIF check, and Benjamini-Hochberg FDR `q` (`ELEVN-REL-V2.0.0`). On DEMO (`15` matches): `1` Robust, `0` Supported, `11` Exploratory, `1` Insufficient, `1` Not Evaluable (`p49-performance-relationships.png`). | **Scientifically honest, UX hostile** (heavy jargon, research controls `RUN EXPLORATORY MULTI-LAG` / `SAVE KB SNAPSHOT` exposed to athlete). |

---

## 2. Machine Learning Reality Audit (`Phases 17–19` & Honest ML Classification)

### 2.1 Honest ML Maturity Level Classification (`Phase 18`)

- **Verdict: Level 3 — Experimental Machine Learning Research Foundation** *(sitting right on the conservative boundary of Level 4 Gated Prediction Pipeline — explicitly **NOT** Level 5 Live Validated ML Product)*.
- **What Is Actually Implemented (`src/services/ml/`):**
  - Strictly causal pre-target feature dataset builder (`date < targetDate`, `dataset-builder.ts`) across `4` targets (`batting_runs_next_innings`, `batting_sr_next_innings`, `bowling_economy_next_match`, `training_weekly_load_au`).
  -Walk-forward expanding-window cross-validation comparing simple baselines (`globalMean`, `recent3Mean`, `recent5Mean`, `contextualBaseline`, `persistenceLast`, `ewma`) against `Ridge Regression (L2)` and `Distance-Weighted KNN` (`models.ts`).
  - Conservative `5`-state eligibility gate (`VALIDATED_FOR_LIMITED_USE`, `BASELINE_ONLY`, `EXPERIMENTAL_DO_NOT_SURFACE`, `INSUFFICIENT_DATA`, `REJECTED_BY_VALIDATION` in `registry-and-monitoring.ts`), plus `MAD` & `IQR` outlier checks (`anomaly-detector.ts`) and dataset-watermarked history tracking (`/api/ml`, `MLFoundationPanel.tsx`).
- **Why ELEVN Is Honest But Practically Non-Predictive Today:**
  - Because genuine individual cricketers play `10–30` matches across mixed contexts per season and need `n >= 18` matched-context rows before walk-forward L2/KNN models safely outscore baselines, **every realistic `REAL` and `DEMO` dataset stays clamped at `BASELINE_ONLY` or `INSUFFICIENT_DATA`**!
  - Exposed on `/insights` via `MLFoundationPanel.tsx`, athletes mostly see diagnostic model tables (`Ridge vs Baseline MAE`, `rejectedAlgorithms: Deep Neural Networks`, `VALIDATED` vs `BASELINE_ONLY` badges) that deliver **zero actionable predictions** today while inflating cognitive clutter. Moving ML diagnostics out of the primary athlete workspace until `VALIDATED_FOR_LIMITED_USE` triggers is strongly recommended.

---

## 3. Evidence, Confidence & Intelligence Workspace (`Phases 20 & 22`)

- **Evidence & Confidence (`src/engines/{evidence,confidence}.ts`, `evidence-confidence-engine.ts`):** Rigorous 5-pillar scoring rubric + mandatory threshold gates (`n < 5` paired correlation suppressed cleanly).
- **Intelligence Workspace (`/insights`, `p49-insights-workspace.png`, `p49-insights-outcomes.png`):**
  - Split-pane Recommendation Inspector + Conversational AI works functionally (`task-3017` `ACCEPTED` clicks & chat posts function smoothly), **however** the page commits three UX mistakes at once:
    1. Stacks **4 separate enterprise subsystems** vertically (`DataCompletenessPanel` + `MLFoundationPanel` + `IntelligenceWorkspace` + `OutcomeIntelligencePanel`), driving `10,026` visible chars and `62` buttons.
    2. Leaks raw internal developer tokens directly in athlete pills: **`ELIGIBLE_WITH_LIMITATIONS`**, **`CAT A · MEDIUM (65/100)`**, **`sleep_duration_hours`**.
    3. Places **Developer Queue Operations** (`enqueueBackgroundJobAction`, `retryFailedJobAction`, `cancelJobAction`) inline where a cricketer expects calm coaching guidance.

---

## 4. Conversational Intelligence & 14-Question Grounding Probe Audit (`Phase 21`)

Executed directly via standalone probe (`audit-p49-intelligence.ts`, `exit 0`, deterministic offline fallback with `GROQ_API_KEY` intentionally uninvoked so fallback accuracy is tested without external cost/hallucination masking, against seeded isolated temp DB containing `6` recent matches, `8` training sessions, `8` sleep/recovery logs, confirmed role transition `Bowler -> Batting all-rounder` + `Right-arm leg-spin`, and saved recommendations/outcomes, `refDate = '2026-12-08'`):

### 4.1 Critical Finding #1 — `focusRecommendationId` Hijacks Every Follow-Up Question

When `focusRecommendationId` (`task-3017`) remained active in the session, **all 14 completely unrelated questions** (`Q2 bowling economy`, `Q10 outcome check`, `Q14 active goals`, etc.) began identically with:
> `"Focused context — **Expand Sleep Logging Coverage Before Evaluating Sleep Associations**..."`
Athletes clicking `"Ask ELEVN about this"` on one card and subsequently asking about bowling or goals get trapped inside the previous card's topic!

### 4.2 Critical Finding #2 — Offline 14-Question Intent Detection & Fallback Quality (Without Focus)

Inspecting [src/services/intelligence/question-evidence.ts](../../../src/services/intelligence/question-evidence.ts) (`detectQuestionIntents`, lines `496–578`) alongside live probe outputs (`latency: 33.6–67.2 ms/question`):

| # | Question Tested (`refDate = 2026-12-08`) | `detectedIntents` Observed | Opening / Quality of Deterministic Fallback Reply | Verdict & Root Cause (`question-evidence.ts`) |
|---|---|---|---|---|
| **Q1** | How has my batting performance changed? | `["historical_evidence"]` | Opens with `"Physical Training Load (7d / 28d): 300 AU..."` instead of batting stats! | **Degraded.** `"changed"` fails `\bchange\b` word-boundary regex (`line 563`); no `batting_*` intent exists (`lines 496–575`). |
| **Q2** | Compare my bowling economy across recent matches. | `["bowling_comparison"]` | Opens with `"Sleep Mean (28d): 7.44h"` before reaching bowling context! | **Partial.** Intent detected (`line 505`), but fallback prints `keyMetrics` in static builder order (`Sleep -> Recovery -> Load -> Bowling`) rather than question-matched priority. |
| **Q3** | What relationships exist between sleep and batting performance? | `["workload_relationships"]` | Opens with `"Sleep Mean (28d): 7.44h"` — fails to elevate sleep-batting pair correlation up top. | **Partial.** Same static `keyMetrics` ordering hides actual matched relationship row further down. |
| **Q4** | How has my training distribution changed? | `["historical_evidence"]` | Opens with `"Physical Training Load (7d / 28d): 300 AU..."`; generic dump. | **Degraded.** `"training"` / `"distribution"` / `"changed"` miss every regex (`lines 505–572`). |
| **Q5** | What are my current development priorities? | `["historical_evidence"]` | Generic `"Physical Training Load..."` dump; does **not** surface active profile/decision priorities! | **Degraded.** Plural `"priorities"` misses `\bpriorit`? No — `\b(priorit|...)\b` requires trailing word boundary right after `priorit` (`line 521`), rejecting `"priority"` and `"priorities"`! Wait: verify exact line `521`: `/\b(priorit|focus|week|should i|recommend|plan|next)\b/` — YES! Trailing `\b` after `priorit` stops `"priorities"` from matching! |
| **Q6** | What should I focus on this week? | `["weekly_priorities", "decision_priorities"]` | Cleanly targets weekly priorities & focus! | **Strong.** Matches `\bfocus\b` and `\bweek\b`. |
| **Q7** | Why did my performance dip or improve? | `["workload_relationships", "performance_change"]` (`Sleep Mean` lead) | Static sleep lead; does not isolate match/training delta upfront. | **Partial.** Static metric serialization order. |
| **Q8** | What evidence supports this recommendation? | `["historical_evidence"]` | Generic dump! Does not detect `"supports"` or `"recommendation"` when `"recommendation"` has only exact `recommend` boundary (`line 521`). | **Degraded.** `\brecommend\b` rejects `"recommendation"` (`trailing \b`)! |
| **Q9** | Which findings are uncertain or lack sufficient data? | `["historical_evidence"]` | Generic dump; ignores `"uncertain"` / `"sufficient data"` wording (`line 534` checks `missing data`, `extra data`). | **Degraded.** Narrow regex keyword list. |
| **Q10** | What happened after my previous recommendation? | `["historical_evidence"]` | Returned generic `"Physical Training Load (7d / 28d): 300 AU..."` dump! | **Degraded.** `"recommendation"` & `"happened after"` missed exact phrases in lines `521` & `538`. |
| **Q11** | What information is currently missing from my logs? | `["historical_evidence"]` | Generic dump; missed `decision_data_gaps` because `"missing from"` lacked `"missing data"` exact substring (`line 534`). | **Degraded.** Strict two-word phrase match `missing data`. |
| **Q12** | How have my cricket role and profile evolved? | `["personalization_context", "longitudinal_development"]` | Intents matched (`my profile`), yet opened with `"Sleep Mean (28d): 7.44h"` instead of `Bowler -> Batting all-rounder`! | **Partial.** Correct intents bypassed by fixed `keyMetrics` preamble order. |
| **Q13** | What was my performance during `2026-07-20 to 2026-08-15`? | `["historical_evidence"]` | Generic dump using `refDate = 2026-12-08`, completely ignoring `2026-07-20..2026-08-15`! | **Unsupported (`Defect`).** Date-range extraction absent from `retrieveFreshQuestionEvidence`. |
| **Q14** | How are my goals progressing? | `["goals_progress"]` | **Best reply in probe:** opens cleanly with `"Goal (Batting): Maintain T20 Strike Rate above 130: 197.5 strike_rate"`. | **Strong**, aside from raw snake_case unit (`strike_rate`). |

- **Conversational Honesty & Guardrail Hygiene (`Verified`):**
  - `validateAndSanitizeGroqReply` + `enforceRecommendationNonCausation` + `src/lib/ai-provider.ts` robustly block injected hallucinated statistics (`r=0.99`), strip `javascript:` links, preserve `REAL`/`DEMO` isolation (`ACC-07`), and degrade gracefully when Groq is offline/unconfigured without fabricating claims.
  - **Live Groq API Caveat:** Live external LLM phrasing from `openai/gpt-oss-120b` over HTTPS was **not** executed during this offline audit probe; live Groq tone/latency with `GROQ_API_KEY` remains externally dependent and requires real-key smoke testing on deployment.
