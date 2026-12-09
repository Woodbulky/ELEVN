# Temporal Alignment, Leakage Prevention & Context Isolation

> **Source Modules:** [src/services/relationships/engine.ts](../../src/services/relationships/engine.ts), [src/services/analytics/comparable-sessions.ts](../../src/services/analytics/comparable-sessions.ts), [src/services/longitudinal/analytics.ts](../../src/services/longitudinal/analytics.ts)

---

## 1. Chronological Alignment & Conservative Same-Day Safeguards

Performance relationships only use predictor measurements observable **before** the outcome event:

1. **Future Cutoff (`effectiveAt`):** All domain rows are filtered through `scopeRecordsToEffectiveDate` (`record.date <= effectiveAt`) prior to baseline computation, context stratification, pairing, or correlation calculation.
2. **Pre-Match Training Windows (`[T-lag .. T-1]`):** Training sessions logged on the exact calendar date of a match (`factorDate === outcomeDate`) lack reliable intra-day timestamps to confirm whether training happened before the match or as an evening post-match cool-down. They are conservatively excluded from pre-match predictor sums and reported transparently via `missingDataSummary.excludedSameDayAmbiguousCount`.
3. **Sleep Window (`getPreEventSleep`):** Uses morning-wake sleep records on `outcomeDate` (reflecting the night ending `outcomeDate`) or strictly preceding night `outcomeDate - 1d`.
4. **Lagged Recovery (`D -> D+1`):** Pairs total physical load on training day `D` strictly with next-day fatigue check-in on `D + 1 <= effectiveAt`.
5. **Exploratory Multi-Lag Safeguard:** When `includeExploratoryLags` runs (`1d`, `3d`, `7d`, `14d`, `28d`), every lag window is printed inside `lagSensitivitySeries` with individual raw `p` and BH-FDR `q` values rather than cherry-picking only the peak window. Adjacent overlapping windows note effective-sample dependence in `effectiveSampleSizeNote`.

---

## 2. Three-Tier Context Match Isolation

ELEVN isolates compatible sporting conditions via `buildCricketContextIdentity` (`format | ballType | pitchType | matchEnvironment`):

- **`EXACT_CONTEXT`:** Matches the athlete's dominant/selected context signature across format, ball type, pitch surface, and playing environment.
- **`PARTIAL_CONTEXT`:** Shares primary format/ball dimensions while secondary characteristics (or multi-context history) differ, flagged in context limitations.
- **`INCOMPATIBLE_CONTEXT`:** Separates incompatible cohorts (e.g., Leather/Ground/T20 vs. Tennis/Box Turf, Pace vs. Spin transitions detected by `analyzeRoleEvolution`, or running distances `< 500m`).

Category `F` stratification tables (`contextStratifications.battingByContext` / `bowlingByContext`) surface sample size `n`, mean, median, and MAD per context without pooling dissimilar regimes silently.

---

## 3. Nearest Comparable Historical Peers

When sufficient matches exist inside the dominant context (`>= 2`), the engine calls `findComparableMatches(..., { k: 5, strictContext: true, historicalOnly: true, enableKNN: true })` to surface concrete historical peer matches alongside statistical estimates, reinforcing explainability with verifiable match logs.
