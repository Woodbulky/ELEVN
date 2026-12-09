# ELEVN — Model Eligibility & Suppression Framework

Every ML target is governed by a strict 5-state eligibility state machine enforced in `evaluateTargetChronologically` ([../../src/services/ml/models.ts](../../src/services/ml/models.ts)) and rendered prominently in [../../src/components/intelligence/MLFoundationPanel.tsx](../../src/components/intelligence/MLFoundationPanel.tsx).

---

## Eligibility States (`MLModelEligibilityStatus`)

| Eligibility State | Trigger Condition | Forecast Display (`suppressed`) | Lifecycle Status |
|---|---|---|---|
| **`INSUFFICIENT_DATA`** | `n < minBaselineSamples` (`6`) in one matched homogeneous context | **Suppressed (`true`)** · Shows readiness gap guidance | `failed` |
| **`BASELINE_ONLY`** | `n < 12`, zero target variance (`tVariance < 1e-8`), `evalSteps < 3`, OR candidate ML fails to beat best baseline MAE by `>= 5%` | **Suppressed (`true`)** · Retains best deterministic baseline MAE transparently | `evaluated` |
| **`EXPERIMENTAL_MODEL`** | Candidate ML beats best baseline MAE by `>= 5%`, but `n < 18`, `evaluatedCount < 8`, or out-of-sample $R^2 < 0.15$ | **Suppressed (`true`)** · Surfaced read-only for researcher/developer benchmarking | `experimental` |
| **`VALIDATED_FOR_LIMITED_USE`** | `n >= 18`, `evaluatedCount >= 8`, out-of-sample $R^2 \ge 0.15$, `candidateMae < bestBaselineMae * 0.95`, and `driftDetected === false` | **Enabled (`false`)** · Shows range estimate $[q_{10}, q_{90}]$, nearest neighbors, and caveats | `active` |
| **`DISABLED`** | Drift detector triggers (`recent5Mae > max(mae * 1.45, mae + 0.35 * targetStdDev)` with `evaluatedCount >= 8`) | **Suppressed (`true`)** · Automatic conservative downgrade back to simple baseline | `disabled` |

---

## Current Live & Exploratory Status

Because real athlete `elevn.db` data (`n = 1..8` per matched cohort) and demo data (`n = 6..14` per cohort) both yield negative candidate ML $R^2$, **no athlete-facing forecast is activated prematurely**. Athletes see transparent baseline benchmarks and exact missing-data guidance instead of fabricated confidence intervals.
