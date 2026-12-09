# ELEVN Acceptance Test Plan

**Scope:** Final End-to-End Product Acceptance Validation (`Prompt 39`)  
**Target Version:** `elevn@0.1.0` (`Next.js 15.5.26`, `React 19`, `TypeScript`, `SQLite`, `Groq AI`)  
**Principle:** End-to-end validation across isolated synthetic athlete datasets (`TEST` / disposable `ELEVN_DB_PATH` files in `os.tmpdir()`), live production server execution (`next start`), headless Chromium verification, and deterministic automated regression gates — never risking live athlete records in `elevn.db`.

---

## 1. Objectives & Acceptance Philosophy

1. Verify that ELEVN operates as one coherent product across `COLLECT -> NORMALIZE -> ANALYZE -> LEARN -> EXPLAIN -> ACT -> MEASURE AGAIN`.
2. Independently cross-check cricket, training load (`AU`), wellness, statistical correlation, baseline, goal-progress, and evidence calculations against hand-computed reference answers rather than trusting self-referential test assertions.
3. Prove data isolation (`REAL` vs `DEMO` vs `TEST`, and Athlete `A..E` multi-tenant ownership boundaries).
4. Verify authentication, CSRF, rate limiting, security headers, PWA caching safety, responsive layouts (`360px`–`1920px`), accessibility semantics, background job recovery, and WAL backup/restore integrity.
5. Classify honestly what is `PASS`, `PARTIAL`, and `NOT VERIFIED` externally (HTTPS domain hosting, SMTP mail delivery, live remote CI triggers).

---

## 2. Isolated Test Fixtures (`Athletes A–E`)

All backend and browser acceptance suites run exclusively against disposable SQLite files inside `os.tmpdir()` via `ELEVN_DB_PATH`, `ELEVN_BACKUP_DIR`, and `ELEVN_RATE_LIMIT_STORE`.

| Synthetic Profile | Role & Lifecycle State | Data Volume & Purpose | Classification |
| :--- | :--- | :--- | :--- |
| **Athlete A** | Incomplete FTUE cricketer (`step 2` `in_progress`, `0` records) -> completed onboarding | Validates midway save/resume, zero fabricated statistics, empty-state dashboard checklist, and getting-started guidance | Synthetic `REAL`-mode account inside isolated temp DB |
| **Athlete B** | Limited cricket & wellness fixture (`4` matches, `3` training sessions, `4` sleep nights) | Independent hand-computed arithmetic verification: Batting Avg `60.0`, SR `126.32`, Bowling Econ `6.00`, Avg `14.67`, Workload `960 AU` (+ `1` unrated session), Mean Sleep `7.5h`, plus `DEF-001` (`calculatePeriodLoad`) check | Synthetic `REAL`-mode account inside isolated temp DB |
| **Athlete C** | Longitudinal 90-day cricketer (historical pre/post `2026-10-15`, `T20` Leather vs `ODI` Leather vs `Box/Turf` Tennis, `45`/`20` training sessions, `24`/`45` wellness rows, goals, insights, recommendations, plus a `TEST`-tagged match row) | Validates full Intelligence loop, contextual separation, temporal leakage prevention (`2026-10-15` invariant when later matches added), directional goals, narrative fallback, CSV export, Groq guardrails, and live UI flows | Synthetic `REAL`-mode + isolated `TEST` leak fixture |
| **Athlete D** | High-volume 365-day scale athlete (`73` matches, `183` training sessions, `1,095` wellness rows) | Measures single-user query & full Section A–I analytics report latency budget | Synthetic scale fixture inside temp DB |
| **Athlete E** | Separate isolated athlete account (+ `ratelimit@elevn.local` brute-force fixture) | Tests cross-athlete HTTP/API/DB ownership isolation (`GET`/`PATCH`/`DELETE`), CSRF origin rejection (`403`), and login brute-force throttling (`429`) | Isolation / Security test fixture |

---

## 3. Verification Methods & Environments

| Layer | Runner / Mechanism | What It Validates |
| :--- | :--- | :--- |
| **Backend Acceptance Harness** | Isolated `tsx` runner over `src/lib/*`, `src/engines/*`, `src/services/*` against temp SQLite | `ACC-01`..`ACC-10`: `TEST` exclusion, auth lifecycle & revocation, onboarding steps, independent math parity, bivariate stats & temporal leakage, goals/recommendations/reports, Groq hallucination & causation filtering, ownership, job retry & WAL backup/restore, 365d scale |
| **Live Production Server & Chrome CDP** | `next start -H 127.0.0.1 -p 3019` (`NODE_ENV=production`) + Chrome `--headless=new` | `HTTP-01`..`HTTP-06`, `UI-01`..`UI-03`, responsive `scrollWidth` across `360/390/430/768/1024/1440/1920px`, DOM landmark/heading/label accessibility scan across `18` navigations, runtime error listener, Service Worker & Cache Storage inspection, `20` acceptance screenshots |
| **Automated CI Pipeline** | `npm run ci` (`env:check`, `docs` checks, `typecheck`, `lint`, `test:unit`, `test:integration`, `test:e2e`, `build`, `db:verify`) | Regression safety across all automated suites + clean `.next` bundle build + non-mutating integrity check of `elevn.db` |
| **Database Preservation Audit** | Read-only `npm run db:verify` + SQLite row count snapshot before & after tests | Proves live `elevn.db` (`26` tables, `36` matches, `integrity: ok`, `0` FK errors) remains untouched bit-for-bit |

---

## 4. Acceptance Classification Taxonomy

- **PASS:** Executed directly after the final code edit against isolated temp state or live server, with observed output matching expected behavior.
- **PARTIAL:** Core mechanism works cleanly locally, while full production fidelity depends on missing external/hosted infrastructure (e.g., SMTP email delivery, external domain TLS).
- **FAIL:** Reproduced defect blocking expected behavior (recorded in [defect-register.md](./defect-register.md)).
- **NOT VERIFIED:** Requires external physical devices, public HTTPS domains, or live remote CI platform runners unavailable in the local offline workspace.

---

## 5. Related Documentation

- [Acceptance Test Matrix](./acceptance-test-matrix.md)
- [Acceptance Test Report](./acceptance-test-report.md)
- [Defect Register](./defect-register.md)
- [Release Readiness Assessment](./release-readiness.md)
- [Testing Strategy](../testing-strategy.md)
- [Technical Debt & Known Issues](../project/technical-debt-and-known-issues.md)
