# ELEVN — Future Development Roadmap

Strictly separates approved engineering priorities from deferred external integrations and unapproved proposals. **None of these deferred or proposed capabilities should be implemented without explicit project-owner approval.**

---

## 1. Post-Prompt-50 Prioritized Engineering Tracks (Option B — Awaiting Owner Approval)

1. **Category A — Release & Trust Blockers (`AUD-01..AUD-04`, `AUD-11`):**
   - Purge composite `Recovery Score %` calculation & UI (`NewWellnessClient`, `EditRecoveryForm`, `actions/analysis.ts`, `/timeline`, `performance-analysis.ts`, `chat-service.ts`).
   - Fix `MatchForm` Tab 5 silent `5/10` Experience sliders -> nullable opt-in + sticky club/ground preset.
   - Repair `question-evidence.ts` intent boundaries, add batting/date-range parsing, lead fallback with matched context, and auto-clear/toggle `focusRecommendationId`.
   - Expose `"Unrated RPE"` toggle & structured telemetry (`ballsFaced`, `oversBowled`, `distanceMeters`, `setsCompleted`) on `TrainingForm`.
   - Fix `scripts/verify-{pwa-browser,performance-workflows}.mjs` post-register `'/onboarding'` assertion (`AUD-11`).
2. **Category B & C — Product Experience & Surface Consolidation (`AUD-05..AUD-06`):**
   - Declutter `/insights` (hide ML baseline benchmarks & Job Queue Retry/Cancel controls behind a `"Diagnostics"` drawer; replace `ELIGIBLE_WITH_LIMITATIONS` / snake_case leaks with athlete language).
   - Redirect `/report` -> `/performance?view=reports&range=7` (`TD-08`), remove duplicate `GoalsWorkspace` from `/profile` (`AUD-06`), relocate `AthleteDevelopmentPanel` into `/performance`, and simplify `/performance?view=relationships`.
3. **Category D & E — Operations, Governance & Manual Verification (`TD-01`, `TD-05`, `AUD-10`):**
   - Initialize Git (`git init -b main`) & push cleanly per [../../deploy.md](../../deploy.md) (`TD-01`) so `.github/workflows/ci.yml` executes remotely.
   - Run manual NVDA/VoiceOver assistive technology & keyboard audit (`AUD-10`) and execute live `GROQ_API_KEY` smoke test across representative athlete questions.
   - Reconcile legacy `calculatePeriodLoad` (`days + 1` -> `days`) inside `src/engines/training-load.ts` (`DEF-001` / `TD-05`) once approved.
   - Provision persistent-disk single-node host (Render Starter Disk / VPS per [../../deploy.md](../../deploy.md)) and validate physical mobile PWA install behind TLS (`TD-07`).

---

## 2. Deferred Integrations (Prepared Schema Only — Requires Explicit Approval)

`schema.ts` retains `integration_connections` plus `source`, `external_id`, `source_synced_at`, `source_metadata`, and partial unique indexes (`WHERE external_id IS NOT NULL`) strictly to enable future sync cleanly without schema rewrites. Zero OAuth clients or ingestion webhooks exist today:

| Integration Target | Prepared Schema Anchor | Why Deferred | Prerequisites Before Starting |
|---|---|---|---|
| **CricHeroes Scorecard Sync** | `matches`, `batting/bowling/fielding_performances` | Partner API access / parser fragility; manual entry stabilizes context rules first | API credentials, format/ball mapping rules, athlete opt-in consent UI |
| **Strava Activity Sync** | `physical_training` (`distance_meters`, `elevation_gain_meters`, `avg_heart_rate_bpm`) | OAuth secrets & webhook infra omitted for solo V1 scope | Public HTTPS callback domain + encrypted OAuth token store |
| **Apple Health / Health Connect** | `sleep_records`, `recovery_records`, `physical_training` | Requires native iOS/Android bridge or companion export ingestion | Mobile companion wrapper or file import parser |
| **Garmin & WHOOP Sync** | `sleep_records` (stages), `recovery_records` (`hrv_ms`, `resting_hr_bpm`, `readiness_score`), `physical_training` (`strain_score`) | Vendor developer review & webhook verification overhead | Explicit developer program credentials & TLS host |

---

## 3. Exploratory Analytics & Product Ideas (Pending Research & Design Validation)

1. **Email Password Reset Transport (`TD-03`):** Add SMTP / transactional email delivery before public multi-athlete signups.
2. **Optional Longitudinal Body-Weight & Ball-by-Ball Schemas (`TD-06`):** Dedicated `body_measurements` table and opt-in delivery logs for verified dot-ball % / conceded boundary % tracking.
3. **Optional Scheduled Report Digest:** Wire Prompt 32 `intelligence_schedules` to precompute weekly Section `A–I` deterministic + Groq digests.

---

## 4. Unapproved Proposals (Out of Current V1 Scope)

The following concepts represent distinct multi-tenant or heavy ML shifts requiring explicit architectural approval (`ADR-002`, `ADR-003`, `ADR-011` reconsideration):
- Coach & Academy multi-athlete management portals (`coach` RBAC / org sharing).
- Multi-sport onboarding & sport-specific statistical engines beyond Cricket.
- Video-based biomechanics or ball-tracking CV pipelines.
- Predictive ML / injury-risk modeling (requires clinical/biomechanical validation far outside observational V1 heuristics).
- Database migration from single-node SQLite to cloud PostgreSQL + Redis queues.

---

## 5. V1 -> Post-V1 Separation Summary (`Phase 31` Handover)

| Track | Scope & Governance Rule | Reference |
| :--- | :--- | :--- |
| **A. Stable V1 Core (Frozen)** | Auth, Onboarding, Tracker, Match Centre, Analytics, Baselines, Intelligence/Recommendations, Goals, Section `A–I` Reports, Backup/Restore, PWA Shell | [../release/v1-scope.md](../release/v1-scope.md) |
| **B. Known Technical Debt** | `TD-01`..`TD-09` & `DEF-001`..`DEF-007` (`DEF-002`, `DEF-008` resolved cleanly) | [technical-debt-and-known-issues.md](technical-debt-and-known-issues.md), [../quality/defect-register.md](../quality/defect-register.md) |
| **C. Product Improvements** | Outbound SMTP password recovery (`TD-03`), live domain TLS PWA check (`TD-07`), consolidated `/report` redirect (`TD-08`) | Above Sections 1 & 3 |
| **D. Future Intelligence Research** | Weighted recommendation outcome evaluation & feedback adaptation (`Prompt 44`, fed by validated `Prompt44RecommendationInputBrief` outputs), scheduled Section `A–J` digests (`Layer 3` ML in `docs/ml/`, `Prompt 42` Longitudinal Athlete Model & `Prompt 43` Contextual Relationship Engine in `docs/intelligence/` completed & verified) | Section 3 (Research/Approval Required) |
| **E. Deferred Integrations** | `CricHeroes`, `Strava`, `Health Connect`, `Apple Health`, `Garmin`, `WHOOP` (schema slots prepared in `integration_connections`) | Section 2 (Approved Integrations Only) |
| **F. Future Product Expansion** | Multi-sport onboarding/metrics, coach/team multi-org workspaces, biomechanics video CV pipeline, PostgreSQL/Redis scale tier | Section 4 (Unapproved Major Shifts) |
