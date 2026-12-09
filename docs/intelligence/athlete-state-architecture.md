# Athlete State Architecture, Snapshots & Lifecycle

> **Source Modules:** [src/services/longitudinal/service.ts](../../src/services/longitudinal/service.ts), [src/app/api/longitudinal/route.ts](../../src/app/api/longitudinal/route.ts), [src/services/intelligence/triggers.ts](../../src/services/intelligence/triggers.ts)

---

## 1. Point-in-Time Athlete State (`LongitudinalAthleteState`)

Every longitudinal read answers: **"What did ELEVN know or reconstruct for `(athleteId, dataClass)` as of `effectiveAt`?"**

### Isolation & Temporal Leakage Guarantees
1. **Scope Filtering:** `assertAnalyticsDataClass(dataClass)` permits `'REAL'` or `'DEMO'` strictly (`'TEST'` / `'UNKNOWN'` throw `403 AuthorizationAppError`). Every row is filtered by `athleteId === scope.athleteId`, `dataClass === scope.dataClass`, and `recordStatus === 'active'`.
2. **Causal Date Cutoff:** `scopeRecordsToEffectiveDate` rejects any row whose activity/match/log date is strictly greater than `effectiveAt` (`date <= effectiveAt`). Future match scores, edits logged after `effectiveAt`, and future sleep/training sessions cannot influence historical baselines, timelines, trends, or PBs.
3. **Deterministic Watermarking:** `computeLongitudinalWatermark` computes a 16-char SHA-256 digest over scoped `(id, updatedAt/values)` metadata across all active tables bounded by `effectiveAt`. Editing, archiving, or adding any record alters the watermark automatically.

---

## 2. Historical As-Known Snapshots vs. Retrospective Reconstruction

To prevent premature schema disruption while guaranteeing reproducibility, snapshots reuse the existing `intelligence_jobs` table cleanly without introducing a duplicate athlete database:

| Mode | Behavior | Persistence Target |
|---|---|---|
| `as_known_snapshot` | Returns the serialized `LongitudinalAthleteState` stored in `intelligence_jobs` (`targetDomain = 'longitudinal_snapshot'`, `periodKey = effectiveAt`) preserving what ELEVN knew originally even if historical rows are later edited or deleted | `intelligence_jobs.resultSummaryJson` (`dedupeKey = LONGITUDINAL\|<athleteId>\|<dataClass>\|<effectiveAt>\|<watermark>`) |
| `retrospective` | Recomputes the historical state at `effectiveAt` dynamically from current active SQLite records matching `date <= effectiveAt` | Computed on demand (never overwrites saved `as_known_snapshot` payloads) |
| `auto` | Default read path: uses fresh retrospective computation reflecting latest corrected athlete history | In-memory SSR / API response |

Optional athlete phase context notes (`POST /api/longitudinal` `{ action: 'phase_note', phaseId, note }`) persist in `intelligence_jobs` (`targetDomain = 'longitudinal_phase_note'`) without mutating or fabricating underlying performance rows.

---

## 3. Background Refresh & Concurrency

- **Queue Integration:** `BackgroundJobKind` includes `'longitudinal_refresh'`. `enqueueBackgroundJob({ jobKind: 'longitudinal_refresh', athleteId, dataClass })` deduplicates pending/queued runs by `(athleteId, dataClass, targetDomain)` and delegates execution to `runLongitudinalRefreshWorker`, which captures a watermark-deduped snapshot and preserves retry/backoff error logging (`RETRYING` -> `retryFailedIntelligenceJob`).
- **Additive Future Schema Proposal (Not Yet Applied):** If long-term snapshot volume grows beyond ~500 snapshots per athlete, a dedicated additive table `athlete_longitudinal_snapshots` with `(athlete_id, data_class, effective_at, watermark, state_json)` is proposed for explicit project-owner migration approval rather than modifying `elevn.db` prematurely.
