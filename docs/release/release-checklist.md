# ELEVN V1 Release Candidate Checklist (`v1.0.0-rc.1`)

Go / no-go release verification checklist prior to declaring **V1 Personal Use Ready (`v1.0.0-rc.1`)** or promoting toward public production (`Level 5`).

---

## 1. Feature Freeze & Scope Discipline

- [x] V1 scope frozen strictly per [v1-scope.md](./v1-scope.md) (no external syncs, ML models, coach/team views, or destructive migrations)
- [x] All `integration_connections` third-party connectors remain deferred without misleading UI buttons
- [x] Legacy `/report` view provides explicit link forward to `/performance?view=reports&range=7`

## 2. Defect Triage & Functional Workflows

- [x] **Zero unresolved `P0` defects** across auth, isolation, metrics, and persistence
- [x] **Zero unresolved local `P1` defects** (`DEF-003` SMTP and `DEF-005` TLS remain explicitly classified as external public-launch blockers, documented cleanly in [known-limitations.md](./known-limitations.md))
- [x] `DEF-002` (`ReportChart.tsx` `h4` heading skip) resolved + regression test passing (`accessibility-audit.test.ts`)
- [x] `DEF-008` (`/recover` misleading server-console recovery copy) resolved + regression test passing (`security-priority3.test.ts`)
- [x] Workflows `1–7` & empty-state onboarding validated cleanly in headless Chrome against rebuilt `.next` bundle (`22/22` screenshots, `0` console errors, `686ms–1070ms` measured page readiness)

## 3. Code Quality, Tests & Database Integrity

- [x] Execute final post-edit `npm run ci` (`TypeScript`, `ESLint`, secret scan, strict env validation, disposable migration, unit, integration, E2E, live DB verify, `next build` — `10/10` stages PASS in `143.44s`)
- [x] Live `elevn.db` preserved bit-for-bit (`26` tables, `integrity: ok`, `0` FK errors, `DEMO:15 / REAL:19 / TEST:2`)
- [x] Isolated `ACC-01..10` (`10/10`) and WAL Backup/Restore (`SHA-256`) verified on disposable temp SQLite

## 4. Versioning & Release Governance Gate (Manual Approval Required)

- [ ] **Do NOT auto-commit, push, or tag** without project-owner approval
- [ ] Initialize `.git` & clean baseline commit when owner is ready (`git init -b main`)
- [ ] Run online `npm audit --omit=dev` cleanly outside offline sandbox prior to public hosting
- [ ] Obtain owner decision on `TD-05` / `DEF-001` (`calculatePeriodLoad` legacy 8-day boundary) for next maintenance patch
