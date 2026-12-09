# ELEVN — Data Protection, Backup & Disaster Recovery Guide

## 1. Backup Architecture

ELEVN uses SQLite (`better-sqlite3`, WAL journal mode) backed by transactionally consistent online snapshot mechanisms:

- **Online Database Backups (`src/services/backup/backup-service.ts`):**
  - Uses SQLite's native `db.backup(stagingPath)` Online Backup API so committed WAL pages are safely captured without shutting down active readers or copying live `-wal`/`-shm` sidecars.
  - Stages every backup into `.staging-<filename>.tmp`, validates file size, checks `PRAGMA integrity_check === 'ok'`, verifies all core ELEVN tables (`CORE_ELEVN_TABLES`), computes a SHA-256 checksum, and atomically renames the verified snapshot to a timestamped `.db` file.
  - Incomplete, interrupted, or corrupted backups are purged from staging immediately and recorded as `failed` or `corrupted` — never marked `verified`.
- **Metadata & Migration Ledger (`src/services/backup/manifest.ts`):**
  - Stores `backup-manifest.json`, `retention-log.jsonl`, `migration-history.json`, and temporary `.restore-lock.json` cleanly inside the external backup folder using atomic file writes.
  - **Zero Secrets Rule:** Backup metadata records timestamps, database ID, checksum, size, table count, integrity status, and schema compatibility — never passwords, `GROQ_API_KEY`, `ELEVN_AUTH_SECRET`, or session tokens.

---

## 2. Backup Storage Location & Security

- Backups are stored **strictly outside** the publicly served application directory (`src/`, `public/`, `.next/`):
  - **Windows default:** `%LOCALAPPDATA%\elevn\backups`
  - **macOS / Linux default:** `~/.elevn/backups`
  - **Custom override:** `ELEVN_BACKUP_DIR` environment variable
- Configuring a path under `src/`, `public/`, or `.next/` is explicitly rejected by `resolveBackupDir()`.
- Historical pre-refactor files inside workspace `./backups/` are excluded from Git in `.gitignore` and kept read-only untouched.

---

## 3. Schedule & Retention Policy

- **Automated Daily Schedule (`src/services/intelligence/scheduler.ts`):**
  - When the Node server runs (`src/instrumentation.ts`), the persistent scheduler ensures at most one verified daily snapshot per UTC day (`monthly` on day 1, `weekly` on Sundays, `daily` otherwise).
- **Default Retention (`src/services/backup/retention.ts`):**
  - **Daily tier:** retain for `14` days (configurable via `ELEVN_BACKUP_RETENTION_DAILY`).
  - **Weekly tier:** retain 1 backup per ISO week for `8` weeks (`ELEVN_BACKUP_RETENTION_WEEKLY`).
  - **Monthly tier:** retain 1 backup per month for `6` months (`ELEVN_BACKUP_RETENTION_MONTHLY`).
- **Safety Invariants:**
  - Never deletes the last remaining `verified` backup regardless of age.
  - Never deletes any backup locked by an active restoration (`.restore-lock.json`).
  - Logs every `kept`, `deleted`, `skipped_last_valid`, `skipped_active_restore`, and `delete_failed` event to `retention-log.jsonl`.

---

## 4. Backup Management & Manual Operations

Full-database backup management is **restricted strictly to verified Admin accounts (`role === 'admin'`)** and local server operators:

### Browser UI (`/profile` → Database Backups & Disaster Recovery)
- **Admin users only** (`401` if unauthenticated, `403` for regular `'athlete'` users).
- Supports creating a manual verified backup, re-verifying SHA-256 + `PRAGMA integrity_check`, downloading a verified `.db` snapshot (`/api/admin/backups/[id]/download`), running retention pruning, inspecting migration history, and performing a controlled restore (requiring explicit `RESTORE DATABASE` confirmation).

### Server-Side CLI (`src/scripts/backup-cli.ts`)
- `npm run backup:create` — creates a verified manual snapshot
- `npm run backup:list` — prints manifest inventory & migration history
- `npm run backup:verify -- --id=<backupId>` — re-verifies checksum & SQLite integrity
- `npm run backup:retention -- --dry-run` (or omit `--dry-run`) — previews/applies retention pruning
- `npm run backup:restore -- --id=<backupId> --confirm` — executes controlled restore
- `npm run backup:export -- --athlete=<athleteId> --class=REAL --format=json|csv --out=<file>` — CLI export

---

## 5. Restoration & Disaster Recovery Procedure (`src/services/backup/restore-service.ts`)

Every restoration runs through a rollback-safe verification pipeline:
1. Acquires `.restore-lock.json` so retention cannot prune the source snapshot mid-restore.
2. Validates backup file presence, manifest SHA-256 checksum, `PRAGMA integrity_check === 'ok'`, and core ELEVN table compatibility.
3. Captures a fresh verified `pre-restore` safety backup of the current live database before altering anything.
4. Closes active singleton database handles (`closeDbConnection()`), verifies no concurrent write lock is held (`BEGIN IMMEDIATE; ROLLBACK`), and removes stale `-wal`/`-shm` sidecars cleanly.
5. Restores via staging WAL-checkpointed swap into target DB path.
6. Runs post-restore verification: `PRAGMA integrity_check === 'ok'`, `PRAGMA foreign_key_check` (`0` violations), expected tables present, and readable `athletes`/`matches` counts.
7. **Failure Rollback:** If swap or post-restore checks fail, ELEVN automatically restores the pre-restore safety snapshot cleanly and outputs its `preRestoreBackupId` and recovery instructions.

**Offline Emergency Recovery Steps:**
If the web server will not start:
1. Stop all Node processes accessing `elevn.db`.
2. Inspect available backups: `npm run backup:list`.
3. Verify target backup integrity: `npm run backup:verify -- --id=<backupId>`.
4. Restore safely: `npm run backup:restore -- --id=<backupId> --confirm`.

---

## 6. Athlete Data Export (`src/services/backup/export-service.ts`)

- Any authenticated user can download their **own** active records from `/profile` (`GET /api/export?format=json|csv&env=real|demo`).
- Covers athlete profile, matches, batting/bowling/fielding stats, training sessions, cricket skill/physical details, sleep, recovery, nutrition, goals, recommendations, insights, baselines, and conversations.
- Preserves ISO dates (`YYYY-MM-DD`), ISO timestamps, `measurement_units`, and foreign-key parent/goal relationships while excluding password hashes, tokens, deleted rows, and other users' profiles.
- **Important:** Athlete CSV and JSON exports are scoped data portability extracts and **do not replace full SQLite database backups**.

---

## 7. Schema Migration Protection (`src/services/backup/migration-guard.ts`)

- `getDb()` wraps `initializeDatabase(sqlite)` cleanly inside `runProtectedMigrationSync`:
  - Checks `migration-history.json` against `CURRENT_SCHEMA_VERSION`.
  - When an existing database requires upgrades, captures and verifies a `pre-migration` snapshot using SQLite transactional `VACUUM INTO` **before** running DDL.
  - Aborts safely without touching schema if the pre-migration backup fails.
  - Never auto-drops newly written tables/rows on migration failure; logs failed status and pre-migration recovery ID cleanly.

---

## 8. Configuration & Known Limitations

- **Environment Variables:**
  - `ELEVN_BACKUP_DIR`: Custom backup storage directory (outside workspace).
  - `ELEVN_BACKUP_RETENTION_DAILY` (default `14`), `ELEVN_BACKUP_RETENTION_WEEKLY` (default `8`), `ELEVN_BACKUP_RETENTION_MONTHLY` (default `6`).
  - `ELEVN_BACKUP_MIN_FREE_BYTES`: Minimum free disk bytes check override.
  - `ELEVN_AUTO_BACKUP_RETENTION`: Set `'false'` to disable automatic retention pruning inside the scheduler daemon.
- **Known Limitations:**
  - Backups and restored `.db` files are stored on local host disk (not replicated automatically to off-site S3/cloud storage); mirror `%LOCALAPPDATA%\elevn\backups` off-machine for hardware disaster resilience.
  - SQLite backup files mirror host OS filesystem permissions rather than SQLCipher encryption at rest; restrict OS permissions on `ELEVN_BACKUP_DIR`.
  - Restoring a live database resets SQLite state across active requests cleanly, though external worker processes holding separate file handles should be stopped before offline CLI restoration.
