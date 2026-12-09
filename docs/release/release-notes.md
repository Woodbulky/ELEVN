# ELEVN V1 Release Candidate Notes (`v1.0.0-rc.1`)

> **Candidate Classification:** `v1.0.0-rc.1` (`elevn@0.1.0`) — Approved for **Controlled Personal Use** on persistent Node.js + SQLite environments. Remote multi-user public hosting gates remain open pending TLS reverse proxy, transactional email recovery, and remote CI provisioning.

---

## 1. Release Overview & Product Purpose

ELEVN connects your match scorecards, cricket skill sessions, gym & running workouts, sleep, subjective recovery, nutrition, and development goals into one consistent athlete journal and intelligence loop:

`COLLECT -> NORMALIZE -> ANALYZE -> LEARN -> EXPLAIN -> ACT -> MEASURE AGAIN`

Instead of opaque fitness scores or ungrounded AI chat, ELEVN computes deterministic baselines from your recorded history, respects sample sizes and format differences, and explains what actually changed across your records.

---

## 2. What Is Included in V1

### Athlete Onboarding & Personalized Fieldbook
- **6-step athlete setup (`/onboarding`):** Captures cricket role, batting/bowling profiles, formats, current playing level, development priorities, weekly availability targets, and training schedule context with step-level persistence and midway resume.
- **Personalized Dashboard (`/`):** Displays role shortcuts, latest match card, rolling training load (`AU`), wellness context, and a dismissible getting-started checklist when you have not logged sessions yet.

### Personal Tracker (`/training`, `/wellness`, `/timeline`)
- **Cricket & Physical Training:** Log batting, bowling, fielding, gym, running, conditioning, or mobility sessions with duration and optional session RPE (`1–10`). Unrated sessions still track time and consistency without artificially scoring `0 AU`.
- **Sleep, Recovery & Nutrition:** Record sleep hours/schedule quality, subjective scales (`Energy`, `Fatigue`, `Soreness`, `Stress`), and meal nutrition entries. Partial meal logs never pretend to represent complete daily food intake.

### Match Centre (`/matches`)
- Record `T20`, `ODI`, `Test`, custom limited-overs, and `Box/Turf` matches with explicit **ball type (`Leather`/`Tennis`/`Other`)**, **environment (`Ground`/`Box/Turf`)**, **pitch surface**, and batting/bowling/fielding stats.
- Supports `Did Not Bat`, `Not Out`, `0`-wicket bowling spells, and base-6 cricket overs (`4.2` overs = `26` legal deliveries).

### Performance Analytics (`/performance`)
- **9 focused views:** `Overview`, `Cricket`, `Training`, `Athletic development`, `Recovery`, `Nutrition`, `Relationships`, `Goal progress`, and `Reports`.
- **Context-honest math:** Separates `Leather`/`Ground` and `Tennis`/`Box-Turf` rates cleanly instead of blending incompatible averages; highlights exploratory non-causal caveats and sample sufficiency thresholds.

### Intelligence & Recommendations (`/insights`)
- **Deterministic Findings & Evidence:** Evaluates matched contexts, baseline comparisons (`7d`/`14d`/`28d`/`all`), and 5-pillar confidence scoring.
- **Recommendations & Q&A:** Track recommendations across `New -> Accepted -> In Progress -> Completed / Dismissed`. When Groq AI is unavailable or offline, deterministic SQLite evidence answers remain functional.

### Goals & Development (`/goals`)
- Create numeric or qualitative goals across `23` categories with proper improvement polarity (`higher_is_better` vs `lower_is_better`), log progress checkpoints while preserving edit history, and link relevant matches or training sessions.

### Performance Reports & Exports (`/performance?view=reports`)
- Section `A–I` structured reviews comparing current vs prior windows, deterministic narrative synthesis, print/PDF formatting, authenticated `CSV` report downloads (`/performance/export`), and full athlete `JSON`/`CSV` bundle exports (`/api/export`).

### Progressive Web App & Local Reliability
- Installable web manifest, standalone mobile-friendly Fieldbook interface (`360px`+ responsive), `/offline` resilience notice, unauthenticated-only static asset caching (private athlete records are never stored offline), background job retries, and verified SQLite WAL online backup/restore.

---

## 3. Known Limitations & Deferred Scope

- **Password Recovery Email:** Local deployments store time-limited hashed reset tokens server-side (`DEF-003`); automatic email delivery (`SMTP`) is pending hosted V1 launch configuration.
- **Public HTTPS & Real Mobile Store Installs:** Verified cleanly over `localhost` Chromium (`DEF-005`); public custom-domain TLS and physical Android/iOS device install prompts must be tested after live VPS provisioning.
- **Granular Telemetry:** Ball-by-ball dot-ball percentages, bowling speeds, longitudinal weight-timeline tracking (`DEF-007`), and external syncs (`CricHeroes`, `Strava`, `Health Connect`, `Apple Health`, `Garmin`, `WHOOP`) are not included in V1.

---

## 4. Setup & Upgrade Notes

See [README.md](../../README.md) for local startup (`npm install`, `.env` configuration from `.env.example`, `npm run build`, `npm run start`), [deployment-checklist.md](./deployment-checklist.md) for server setup, and [rollback-plan.md](./rollback-plan.md) before upgrading an existing `elevn.db` database (`npm run backup:create` first!).
