# ELEVN Defect Register

Defects identified, reproduced, fixed, or tracked cleanly across `Prompt 39` End-to-End Acceptance Testing.

---

## Summary Counts

- **Resolved in Prompt 39 & Prompt 40:** `2` (`DEF-002` — `ReportChart.tsx` heading skip fixed with CSS parity + unit regression + Chrome verification; `DEF-008` — `/recover` server-console UI copy corrected in `AuthCardForm.tsx` with regression test in `security-priority3.test.ts`)
- **Open Functional / Analytics Debt (`Deferred / Unapproved Changes`):** `2` (`DEF-001`, `DEF-006`)
- **Open Product Scope Limitations:** `1` (`DEF-007`)
- **Open Production Hosting / Governance Prerequisites:** `3` (`DEF-003`, `DEF-004`, `DEF-005`)

---

## Defect Entries

### DEF-001 (`TD-05`) — Legacy `calculatePeriodLoad` spans `days + 1` calendar days
- **Severity:** `P2` (Medium — consistency discrepancy, not runtime crash)
- **Module:** Analytics Engine (`src/engines/training-load.ts`)
- **Status:** **OPEN (Deferred)** — intentionally left untouched in Prompt 39 pending project-owner approval of legacy engine alignment (per Prompt 39 rule not to modify metric definitions unilaterally).
- **Reproduction Steps:** Call `calculatePeriodLoad(sessions, '2026-12-09', 7)` with one `300 AU` session on `'2026-12-02'` and one `300 AU` session on `'2026-12-09'`.
- **Expected Result:** `300 AU` for a strict `7`-day inclusive window `[2026-12-03 .. 2026-12-09]` (matching `src/services/reporting/performance.ts` `training()`).
- **Actual Observed Result (`ACC-04`):** `calculatePeriodLoad` returned `600 AU` because `start.setDate(start.getDate() - 7)` produces `2026-12-02` (`8` calendar days when comparing inclusive `>= start`).
- **Scope Impact:** Affects internal `calculateTrainingLoad` / `calculatePeriodLoad` consumers only; `/performance` reports and charts use unified `reporting/performance.ts` windowing cleanly.

### DEF-002 — Heading hierarchy skip (`h2 -> h4`) inside `ReportChart` components
- **Severity:** `P2` (Accessibility WCAG 2.2 AA structure)
- **Module:** Performance Analytics / Reports (`src/components/reports/ReportChart.tsx`, `src/app/performance/reporting.css`)
- **Status:** **FIXED & VERIFIED**
- **Reproduction Steps:** Navigate to `/performance?view=cricket|training|relationships|reports` cleanly and scan visible heading levels sequentially.
- **Expected Result:** Heading structure descends strictly without skipping levels (`<h1>` -> `<h2>` section -> `<h3>` plot card).
- **Actual Before Fix (`task-8257`):** Chrome scanner logged `skippedHeadings: 4` on `cricket` view and `9` on `reports` view (`ReportChart.tsx` lines 15 and 73 used `<h4>{plot.title}</h4>` right beneath `<h2>{section.title}</h2>`).
- **Resolution Applied:** Changed `<h4>{plot.title}</h4>` -> `<h3>{plot.title}</h3>` in [ReportChart.tsx](../../src/components/reports/ReportChart.tsx), updated `.report-plot-head h3` in [reporting.css](../../src/app/performance/reporting.css), and added a permanent regression guard in [tests/accessibility-audit.test.ts](../../tests/accessibility-audit.test.ts). Rebuilt `.next` and verified `skippedHeadings: 0` across all `18` Chrome route scans (`task-8339`).

### DEF-003 (`TD-01`) — No live SMTP / transactional email delivery for password recovery
- **Severity:** `P1` (Public Production Blocker; zero impact on local single-user operation)
- **Module:** Authentication Recovery (`src/lib/auth/service.ts`)
- **Status:** **OPEN — Architectural Prerequisite for Public Launch**
- **Expected Result:** `requestPasswordReset()` dispatches single-use password reset token via configured mail provider when deployed publicly.
- **Actual Result:** Tokens are safely hashed (SHA-256) and stored with a 15-minute TTL inside `password_reset_tokens`, without an outbound email provider (`_serverToken` stays server-internal and never leaks in HTTP responses). Password changes/resets still revoke active sessions cleanly.

### DEF-004 (`TD-04`) — Local workspace lacks initialized `.git` history and live remote CI triggers
- **Severity:** `P2`
- **Module:** Engineering & CI Governance (`.github/workflows/ci.yml`)
- **Status:** **OPEN — Repository Setup Prerequisite**
- **Expected Result:** Push/PR events automatically execute `.github/workflows/ci.yml` on GitHub Actions.
- **Actual Result:** `.github/workflows/ci.yml` and local `npm run ci` (`run-ci.ts`) are valid and passing locally, but no `.git` folder exists in workspace root so remote GitHub Actions triggers have not executed externally (`NOT VERIFIED`).

### DEF-005 (`TD-06`) — Public HTTPS reverse proxy & real-device mobile PWA installation unverified locally
- **Severity:** `P1` (Public Hosting Prerequisite)
- **Module:** Production Infrastructure / PWA
- **Status:** **OPEN — Deployment Prerequisite**
- **Actual Result:** Verified Service Worker lifecycle, manifest, icons, `/offline`, `no-store` cache headers, and private route cache-isolation cleanly over `http://127.0.0.1:3019` headless Chrome (`HTTP-06`, `cacheCheck`). Real custom-domain TLS termination (`443`), `__Host-` / `Secure` cookie transport over TLS, and physical iOS/Android install prompts require a live VPS + TLS reverse proxy.

### DEF-006 (`TD-05` sibling) — Legacy `cricket-metrics.ts` dismissal casing difference
- **Severity:** `P3` (Low)
- **Module:** `src/engines/cricket-metrics.ts` (`Line 51`)
- **Status:** **OPEN (Low Risk)** — `cricket-metrics.ts` checks title-case `'Not Out' | 'Retired'`, whereas normalized `cricket-performance.ts` compares normalized snake_case (`'not_out' | 'retired_not_out'`). UI forms and normalized services write consistent formats cleanly; reconciling casing in a dedicated `engines/` cleanup pass keeps code uniform.

### DEF-007 (`TD-07`) — Longitudinal body weigh-in history & per-ball dot-ball tracking absent from schema
- **Severity:** `P3` (Known V1 Scope Boundary)
- **Module:** Schema & Analytics (`athletes`, `batting_performances`, `bowling_performances`)
- **Status:** **DOCUMENTED LIMITATION** — Explicitly handled in Reporting Section `E` and `F` (`dot-ball %` and longitudinal weight series remain suppressed / guidance-only rather than fabricating points).

### DEF-008 — Misleading server-console password recovery UI copy (`/recover`)
- **Severity:** `P2` (UX Clarity / Honest Functionality)
- **Module:** Authentication UI (`src/components/auth/AuthCardForm.tsx`)
- **Status:** **FIXED & VERIFIED (Prompt 40)**
- **Expected Result:** Password recovery screen copy matches actual server token handling (`password_reset_tokens` DB issuance without writing secrets to server logs or returning tokens over HTTP JSON).
- **Actual Before Fix:** Lines 178 & 279 displayed `"logged to the server console"` and `"Paste 15-minute token from server console"`.
- **Resolution Applied:** Replaced both strings in [AuthCardForm.tsx](../../src/components/auth/AuthCardForm.tsx) cleanly without altering auth logic or exposing tokens, added regression check in [tests/security-priority3.test.ts](../../tests/security-priority3.test.ts), rebuilt `.next`, and verified `/recover` via headless Chrome (`def008RecoverCopyClean: true` in `task-8480`).
