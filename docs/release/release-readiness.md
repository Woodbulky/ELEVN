# ELEVN Release Readiness Gate (`v1.0.0-rc.1`)

Consolidated entry point tying [Release Candidate Scope](./v1-scope.md) and [Defect Register](../quality/defect-register.md) to the authoritative 23-dimension maturity evaluation in [../quality/release-readiness.md](../quality/release-readiness.md).

---

## Current Gate Status

| Release Tier | Verdict | Supporting Evidence & Conditions |
| :--- | :--- | :--- |
| **Level 1 — Development Build** | **PASSED** | Full Next.js 15 / React 19 / SQLite build compiles with zero TypeScript or ESLint errors |
| **Level 2 — Functional MVP** | **PASSED** | All core cricket, training, wellness, baseline, intelligence, goal, and report flows operational |
| **Level 3 — Personal Use Ready** | **APPROVED (`v1.0.0-rc.1`)** | Verified locally across isolated synthetic fixtures (`ACC-01..10`), `22/22` release screenshots (`task-8480`), `170/170` CI suite tests, WAL backup/restore, deterministic offline AI fallback, and live `elevn.db` preservation |
| **Level 4 — Controlled Beta Ready** | **CONDITIONAL** | Single-node VPS + persistent volume + TLS reverse proxy required before opening to multiple invited users ([deployment-checklist.md](./deployment-checklist.md)) |
| **Level 5 — Public Production Ready** | **BLOCKED BY EXTERNAL PREREQS** | Requires outbound SMTP password recovery (`DEF-003`), public HTTPS + physical mobile device PWA verification (`DEF-005`), initialized Git CI (`DEF-004`), and online `npm audit --omit=dev` |

*(Detailed 23-dimension evidence table maintained without duplication in [../quality/release-readiness.md](../quality/release-readiness.md).)*
