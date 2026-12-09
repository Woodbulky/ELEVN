# ELEVN V1 Release Rollback & Recovery Plan

Recovery procedures distinguishing application code rollback, additive SQLite schema considerations, and verified WAL database restoration. Authoritative backup CLI details live in [backup-and-recovery.md](../backup-and-recovery.md).

---

## Critical Rollback Principle

Reverting application code (`.next` bundle / previous release commit) **does NOT reverse SQLite schema alterations or post-release writes**. Always capture a verified online SQLite backup (`npm run backup:create`) BEFORE every upgrade and separate code rollback from data restoration cleanly.

---

## 1. Failed Deployment / Startup Failure -> Code Rollback

1. Stop the failing Node process (`systemctl stop elevn` or container stop) cleanly so SQLite closes WAL handles cleanly.
2. Re-point release symlink / restore previous verified code build and run `npm ci && npm run build` against the prior stable version.
3. Verify environment variables match requirements (`npm run env:check:prod`).
4. Check DB integrity before restarting (`npm run db:verify` -> expects `integrity: ok`, `foreignKeyErrors: 0`). Because ELEVN V1 upgrades only apply **additive non-destructive columns/tables**, prior code cleanly reads intact rows if no breaking schema dependency was introduced.
5. Start prior build and validate `GET /api/health` (`HTTP 200`).

---

## 2. Database Corruption or Unwanted Data Mutation -> Safe WAL Restore

**NEVER** overwrite a live `.db` file while the Node server is running or without clearing matching `-wal` / `-shm` sidecar files via the safe restore pipeline.

1. **Test Restore First (Recommended):** Validate backup integrity cleanly (`npm run backup:verify`) against `backup-manifest.json` SHA-256 checksums.
2. **Stop Live Process** cleanly (preventing concurrent writer lock errors).
3. **Execute Verified Safe Restore:**
   - Via UI (`Profile -> Data Protection`) or CLI (`src/scripts/backup-cli.ts restore --id <backupId>`), which calls `restoreDatabaseFromBackup()`.
   - Automatically captures a pre-restore safety snapshot of current `elevn.db`, verifies target backup `PRAGMA integrity_check` & schema parity, strips stale `-wal`/`-shm` sidecars atomically, swaps the verified file cleanly, and confirms `foreign_key_check = 0` (automatically rolling back to pre-restore snapshot if verification fails).
4. **Restart Node Server** and verify record counts + `/api/health` (`200`).

---

## 3. Dependency, Config, Job & PWA Recovery

- **Environment Recovery:** Restore `.env` from secure operator backup (never commit `.env`); validate via `npm run env:check`.
- **Dependency Recovery:** Reinstall exact dependency graph deterministically via `npm ci` against `package-lock.json`.
- **Background Jobs Stuck `running` After Crash:** Startup (`src/instrumentation.ts` -> `recoverStaleRunningJobs`) automatically reclaims stale running rows after application restart with backoff retry up to `maxAttempts`.
- **Stale PWA Service Worker After Rollback:** `/sw.js` enforces `Cache-Control: no-store` so clients re-fetch the rolled-back worker manifest cleanly on navigation/reload without stale private API caches.
