# ELEVN — ML Data Readiness Assessment

Verified read-only against live `elevn.db` data (`PRAGMA integrity_check = ok`, `0` foreign-key violations across all `26` tables; live records untouched) and benchmarked with `assessAthleteDataReadiness` + `evaluateTargetChronologically`.

---

## 1. Observed Live Database Readiness (`REAL` vs `DEMO`)

### A. Primary `REAL` Athlete (`elevn.db` — Read-Only Probe)
- **Domain Counts & Fragmentation:** `19` active `REAL` matches exist across **6 distinct homogeneous cricket context cohorts** (`11` in `LIMITED_OVERS · Tennis · Box/Turf · Astroturf`, and `1–2` each across 5 other format/ball/pitch/environment combinations), plus `2` training sessions (`2` cricket skill, `0` physical training), **`0` sleep records**, **`0` recovery records**, **`0` nutrition records**, and **`0` goals**.
- **Per-Target Observed Readiness & Benchmark Results:**

| Target ID | Usable Samples (`n`) | Dominant Homogeneous Cohort | Readiness / Eligibility | Walk-Forward Winner & MAE | Suppression State |
|---|---|---|---|---|---|
| `batting_runs_next_innings` | `7` | `Tennis · Box/Turf · LIMITED_OVERS · Astroturf (6 ov)` | **`BASELINE_ONLY`** | `historical_mean` (**`28.867`** runs) beat Ridge (`36.431`, $R^2 = -0.9538$) & KNN (`40.258`, $R^2 = -1.2061$) | **Suppressed** (`n < 12` experimental & `< 18` validated) |
| `batting_sr_next_innings` | `5` | `Tennis · Box/Turf · LIMITED_OVERS · Astroturf (6 ov)` | **`INSUFFICIENT_DATA`** | Below `minBaselineSamples = 6` | **Suppressed** |
| `bowling_economy_next_match` | `8` | `Tennis · Box/Turf · LIMITED_OVERS · Astroturf (6 ov)` | **`BASELINE_ONLY`** | `rolling_5_mean` (**`4.631`** rpo) beat Ridge (`5.033`, $R^2 = -0.459$) & KNN (`4.960`, $R^2 = -0.423$) | **Suppressed** (`n < 12` & negative $R^2$) |
| `training_weekly_load_au` | `1` (`2` total sessions) | `Weekly Training Workload (AU)` | **`INSUFFICIENT_DATA`** | Below `minBaselineSamples = 6` | **Suppressed** |

### B. `DEMO` Athlete (`demo-athlete-001` — Read-Only Probe)
- Dominant context: `Leather · Ground · T20 · Turf (20 ov)`.
- Observed results across `4` targets (`anomalies = 1`):
  - `batting_runs_next_innings` (`n=13`, `7` walk-forward steps): `rolling_5_mean` (`MAE = 14.6`) beats Ridge (`23.742`, $R^2 = -2.0871$) and KNN (`20.401`, $R^2 = -1.365`) -> **`BASELINE_ONLY`** (`suppressed = true`).
  - `batting_sr_next_innings` (`n=12`, `6` steps): `rolling_5_mean` (`MAE = 37.072`) beats Ridge (`59.931`) and KNN (`45.174`) -> **`BASELINE_ONLY`** (`suppressed = true`).
  - `bowling_economy_next_match` (`n=14`, `7` steps): `rolling_5_mean` (`MAE = 1.803`) beats Ridge (`3.69`) and KNN (`2.559`) -> **`BASELINE_ONLY`** (`suppressed = true`).
  - `training_weekly_load_au` (`n=6`, `23` sessions): **`BASELINE_ONLY`** (`suppressed = true`).

---

## 2. Input Signal Quality & Leakage Audit

| Source Field | Completeness Risk | Handling Policy in `dataset-builder.ts` & `preprocessing.ts` |
|---|---|---|
| `matches.date`, `format`, `ballType`, `pitchType`, `matchEnvironment` | High completeness | Hard context-cohort key (`buildCricketContextIdentity`); cohorts never merged blindly |
| `batting_performances.runs`, `balls`, `dismissal` | High completeness | `Did Not Bat` excluded; SR target requires `balls >= 5` |
| `bowling_performances.overs`, `runsConceded` | High completeness | Converted via base-6 `oversToBalls(overs) >= 6` (`1.0` over minimum) |
| `activity_sessions.rpe` | Frequently optional | Unrated (`rpe = null`) sessions excluded cleanly from `AU` sum (`null != 0 AU`) |
| `sleep_records.duration_hours` | Sparse or `0` in `REAL_1` | Missing `null` preserved explicitly; dropped safely if `missingRateTrain > 0.65` |
| `recovery_records`, `nutrition_records` | `0` rows in `REAL_1` | Excluded from current V1 predictor sets until longitudinal coverage reaches `> 35%` |

---

## 3. Critical Conclusion

Running `Ridge` and `Weighted KNN` on current real/demo sample sizes produces negative out-of-sample $R^2$ (`-0.42` to `-3.28`), confirming that **naive ML degrades accuracy on small cohorts**. ELEVN's readiness and walk-forward eligibility guard prevents premature forecast activation automatically.
