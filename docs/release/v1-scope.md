# ELEVN V1 Product Scope & Release Boundary (`v1.0.0-rc.1`)

**Target Product:** ELEVN V1 — Personal Athlete Performance Intelligence Platform (Cricket First)  
**Candidate Version:** `v1.0.0-rc.1` *(base manifest `elevn@0.1.0`; formal tag `v1.0.0-rc.1` awaits owner approval + `.git` initialization)*  
**Core Loop:** `COLLECT -> NORMALIZE -> ANALYZE -> LEARN -> EXPLAIN -> ACT -> MEASURE AGAIN`  
**Feature Freeze Policy:** Active during V1 Release Candidate stabilization. New features, external OAuth syncs, ML models, team/coach dashboards, extra sports, and schema migrations are **frozen and deferred** beyond V1.

---

## Release Boundary Matrix

Every module evaluated directly against verified source code (`src/`), Prompt 39 acceptance runs, and the V1 Personal Athlete goal:

| Category | Capability | Classification | Verification & Known Boundary Notes |
| :--- | :--- | :--- | :--- |
| **A. Athlete Foundation** | Registration, Login, Logout, Password Rotate (`HttpOnly` HMAC sessions) | **Included in V1** | Verified in `ACC-02`, `HTTP-02`..`05` (`401`/`307`/`403`/`429`) |
| | Self-service Email Password Recovery (`/recover`) | **Included with documented limitations** | DB token hashing & session revocation work cleanly; outbound SMTP email transport absent (`DEF-003`) |
| | 6-Step Onboarding Wizard & Getting-Started Checklist | **Included in V1** | Verified (`ACC-03`, `acc-02`, `acc-03`) — idempotent persistence, empty guidance without fabricated metrics |
| | Athlete Profile, Priorities & Personalized Dashboard | **Included in V1** | Verified (`acc-04`); physical weight is a snapshot rather than time-series weigh-ins |
| **B. Personal Tracker** | Cricket Skill Training (Batting, Bowling, Fielding) | **Included in V1** | Domain-isolated from physical sessions; `missing RPE != 0 AU` |
| | Physical Training (Gym, Running, Conditioning, Mobility, Other) | **Included in V1** | Distance-weighted running pace, sets volume, and load `AU` verified |
| | Sleep, Subjective Recovery & Nutrition Logging (`/wellness`) | **Included in V1** | Missing nights != `0h`; partial meal logs never framed as complete daily diet; no fake composite score |
| | Historical Timeline (`/timeline`) & Record Edit/Delete | **Included in V1** | Archive/edit/soft-delete with `ScopedDatasetCache` invalidation & ownership guards |
| **C. Match Centre** | Match CRUD, Context Tags, Batting/Bowling/Fielding Telemetry | **Included in V1** | Base-6 legal deliveries (`oversToBalls`), `Did Not Bat`, `Not Out`, `0`-wicket spellings, format/ball/pitch/env filters verified |
| | Delivery-by-delivery / Dot-Ball / Speed Tracking | **Not implemented** | Omitted cleanly per scorecard-only V1 schema (`DEF-007`) |
| **D. Performance Analytics** | Cricket Analytics, Cohort Separation & Contextual Comparison | **Included in V1** | Never mixes Leather/Ground and Tennis/Box-Turf averages into collapsed totals |
| | Training Analytics (`AU`, Rolling 7d/14d/28d, ACWR band) | **Included with documented limitations** | `/performance` charts/reports exact; legacy `src/engines/training-load.ts` `calculatePeriodLoad` spans `days+1` (`DEF-001` deferred pending owner approval) |
| | Athletic Development, Recovery & Nutrition Analytics | **Included in V1** | Verified hand math (`ACC-04`, `ACC-05`) |
| | Personal Baselines (`7d/14d/28d/all` Mean, Median, SD, P25/P75, EWMA) | **Included in V1** | Temporal cutoff invariance verified (`2026-10-15`, `ACC-05`) |
| **E. Intelligence** | Deterministic Evidence Engine & 5-Pillar Confidence Rubric | **Included in V1** | Sample thresholds suppress small cohorts (`n < 5` pairs) cleanly |
| | Supported Performance Relationships (`Pearson r`, `Spearman rho`, OLS, KNN) | **Included with documented limitations** | Exploratory observational correlations only; strict non-causal labels enforced |
| | Evidence-Based Recommendations & 5-State Lifecycle + Outcome Monitor | **Included in V1** | Verified `new -> accepted -> in_progress -> completed` + topicKey dedupe + UI pill click |
| | Conversational Intelligence (`/insights` + Groq Q&A) | **Included with documented limitations** | Deterministic SQLite fallback verified (`ACC-06`, `ACC-07`); Groq API calls unverified live inside offline sandbox (`DEF-005` sibling env constraint) |
| **F. Goals & Development** | 23-Category Numeric & Qualitative Goals, Checkpoints, Session/Match Links | **Included in V1** | Higher-is-better & lower-is-better (`65.5%` directional) verified (`acc-15`, `acc-16`) |
| **G. Performance Reports** | 9-View `/performance` Hub, Sections `A–I`, SVG Visuals, CSV Export, Print | **Included in V1** | Narrative fallback & `56,532`-char HTTP `200` CSV verified (`UI-02`) |
| | Legacy `/report` Route | **Included with documented limitations** | Retained with direct header shortcut to `/performance?view=reports&range=7` |
| **H. App & Platform** | Desktop & Mobile Responsive (`360px`–`1920px`), WCAG A11y, Error/Empty States | **Included in V1** | `7/7` breakpoints overflow-free, `18/18` A11y clean post-`DEF-002`, `0` runtime errors |
| | PWA Manifest, Service Worker, `/offline`, Cache Isolation | **Included with documented limitations** | Verified in headless Chrome over `localhost`; native iOS/Android HTTPS install requires live TLS domain (`DEF-005`) |
| | Persistent SQLite Backup, WAL Restore (`SHA-256`), Background Job Queue | **Included in V1** | Requires persistent single-node Node.js + writable filesystem (incompatible with ephemeral serverless) |
| **Deferred Beyond V1** | CricHeroes, Strava, Health Connect, Apple Health, Garmin, WHOOP Sync | **Deferred to a future release** | Table `integration_connections` schema placeholder only; zero UI stubs or OAuth adapters |
| | Coach/Team Multi-Org Intelligence, Video Analysis, Additional Sports, ML | **Deferred to a future release** | Explicitly excluded under V1 solo-athlete feature freeze |
| | Remote GitHub Actions Cloud Runner Execution | **Release-blocking incomplete functionality (Public Cloud CI Only)** | `.github/workflows/ci.yml` valid; local workspace lacks `.git` / remote repository (`DEF-004`) |

---

## Feature Freeze Rules Confirmed

1. **Zero new database tables or destructive migrations** during V1 release candidate preparation.
2. **Zero external service signups or OAuth connectors** added prior to V1 sign-off.
3. **Changes restricted strictly to:** verified UI copy accuracy fixes, release checklists/guides, live workflow verification, and regression tests without altering existing analytics formulas (`DEF-001` held for explicit approval).
