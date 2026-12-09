import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type Database from 'better-sqlite3';
import { checkAvailableDiskSpace, getMinRequiredFreeBytes, resolveBackupDir } from './config';
import {
  createVerifiedBackup,
  deriveDatabaseIdentifier,
  verifySqliteBackupFile,
} from './backup-service';
import { readMigrationHistory, recordMigrationHistory, upsertBackupMetadata } from './manifest';

export const CURRENT_SCHEMA_VERSION = '2026-12-08.priority3-auth-v1';

/**
 * Synchronous pre-migration backup + migration ledger used by `getDb()`.
 * Uses SQLite's synchronous transactional `VACUUM INTO` snapshot whenever an existing
 * file-backed DB has not yet completed `CURRENT_SCHEMA_VERSION`.
 */
export function runProtectedMigrationSync(options: {
  sqlite: Database.Database;
  dbPath: string;
  applyMigrations: (sqlite: Database.Database) => void;
  backupDir?: string;
  forcePreMigrationBackup?: boolean;
}): {
  migrated: boolean;
  preMigrationBackupId: string | null;
  status: 'up_to_date' | 'completed';
} {
  const { sqlite, dbPath, applyMigrations } = options;
  if (!dbPath || dbPath === ':memory:') {
    applyMigrations(sqlite);
    return { migrated: false, preMigrationBackupId: null, status: 'up_to_date' };
  }

  const backupDir = resolveBackupDir(options.backupDir);
  const databaseId = deriveDatabaseIdentifier(dbPath);
  const history = readMigrationHistory(backupDir);

  const existingTables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];

  const alreadyRecordedVersion = history.some(
    (h) =>
      h.databaseId === databaseId &&
      h.version === CURRENT_SCHEMA_VERSION &&
      h.status === 'completed'
  );

  if (alreadyRecordedVersion && !options.forcePreMigrationBackup) {
    applyMigrations(sqlite);
    return { migrated: false, preMigrationBackupId: null, status: 'up_to_date' };
  }

  const startedAt = new Date().toISOString();
  const migrationId = crypto.randomUUID();
  let preMigrationBackupId: string | null = null;
  let preMigrationBackupVerified = false;

  if (existingTables.length > 0) {
    const bId = crypto.randomUUID();
    const safeStamp = startedAt.replace(/[:.]/g, '-');
    const filename = `elevn-backup-pre-migration-${safeStamp}-${bId.slice(0, 8)}.db`;
    const stagingPath = path.join(backupDir, `.staging-${filename}.tmp`);
    const finalPath = path.join(backupDir, filename);

    try {
      const dbSize = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
      const spaceCheck = checkAvailableDiskSpace(backupDir, getMinRequiredFreeBytes(dbSize));
      if (!spaceCheck.ok) {
        throw new Error(
          `Insufficient disk space for pre-migration backup (${spaceCheck.availableBytes} available, ${spaceCheck.requiredBytes} required).`
        );
      }
      sqlite.prepare('VACUUM INTO ?').run(stagingPath);
      const verified = verifySqliteBackupFile(stagingPath);
      if (!verified.ok) {
        throw new Error(verified.error || `Pre-migration backup failed (${verified.integrityCheckResult}).`);
      }
      fs.renameSync(stagingPath, finalPath);
      upsertBackupMetadata(
        backupDir,
        {
          id: bId,
          filename,
          category: 'pre-migration',
          databaseId,
          createdAt: startedAt,
          byteSize: verified.byteSize,
          sha256Checksum: verified.sha256Checksum,
          integrityCheckResult: verified.integrityCheckResult,
          tableCount: verified.tableCount,
          schemaCompatible: verified.schemaCompatible,
          status: 'verified',
        },
        databaseId
      );
      preMigrationBackupId = bId;
      preMigrationBackupVerified = true;
    } catch (err) {
      if (fs.existsSync(stagingPath)) {
        try {
          fs.unlinkSync(stagingPath);
        } catch {
          // Ignore cleanup
        }
      }
      const errMsg = err instanceof Error ? err.message : 'Pre-migration snapshot failed.';
      const recoveryMsg = `Pre-migration backup failed before applying schema '${CURRENT_SCHEMA_VERSION}': ${errMsg}. Live schema was NOT modified.`;
      recordMigrationHistory(backupDir, {
        id: migrationId,
        version: CURRENT_SCHEMA_VERSION,
        databaseId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: 'aborted_pre_backup_failed',
        preMigrationBackupId: bId,
        preMigrationBackupVerified: false,
        errorMessage: errMsg,
        recoveryInstructions: recoveryMsg,
      });
      throw new Error(recoveryMsg);
    }
  }

  try {
    applyMigrations(sqlite);
    recordMigrationHistory(backupDir, {
      id: migrationId,
      version: CURRENT_SCHEMA_VERSION,
      databaseId,
      startedAt,
      completedAt: new Date().toISOString(),
      status: 'completed',
      preMigrationBackupId,
      preMigrationBackupVerified,
    });
    return {
      migrated: true,
      preMigrationBackupId,
      status: 'completed',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Schema migration failed.';
    const recoveryInstructions = preMigrationBackupId
      ? `Migration '${CURRENT_SCHEMA_VERSION}' failed mid-run. Existing data was NOT auto-dropped. Restore verified pre-migration backup '${preMigrationBackupId}' via CLI (npm run backup:restore -- --id=${preMigrationBackupId}).`
      : `Migration '${CURRENT_SCHEMA_VERSION}' failed on uninitialized database; fix schema and retry.`;

    recordMigrationHistory(backupDir, {
      id: migrationId,
      version: CURRENT_SCHEMA_VERSION,
      databaseId,
      startedAt,
      completedAt: new Date().toISOString(),
      status: 'failed',
      preMigrationBackupId,
      preMigrationBackupVerified,
      errorMessage: errMsg,
      recoveryInstructions,
    });
    throw new Error(`${errMsg} ${recoveryInstructions}`);
  }
}

/**
 * Wraps SQLite schema initialization with:
 * - Pre-migration verified online backup whenever an existing database needs DDL updates
 * - Migration status & timestamp tracking in external `migration-history.json`
 * - Non-destructive failure handling (never auto-drops newly written data; surfaces recovery steps)
 */
export async function runProtectedMigration(options: {
  sqlite: Database.Database;
  dbPath: string;
  applyMigrations: (sqlite: Database.Database) => void;
  backupDir?: string;
  forcePreMigrationBackup?: boolean;
}): Promise<{
  migrated: boolean;
  preMigrationBackupId: string | null;
  status: 'up_to_date' | 'completed';
}> {
  const { sqlite, dbPath, applyMigrations } = options;

  // Ephemeral in-memory test DBs do not require external pre-migration disk snapshots
  if (!dbPath || dbPath === ':memory:') {
    applyMigrations(sqlite);
    return { migrated: false, preMigrationBackupId: null, status: 'up_to_date' };
  }

  const backupDir = resolveBackupDir(options.backupDir);
  const databaseId = deriveDatabaseIdentifier(dbPath);
  const history = readMigrationHistory(backupDir);

  const existingTables = sqlite
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];

  const alreadyRecordedVersion = history.some(
    (h) =>
      h.databaseId === databaseId &&
      h.version === CURRENT_SCHEMA_VERSION &&
      h.status === 'completed'
  );

  if (alreadyRecordedVersion && !options.forcePreMigrationBackup) {
    // Still execute idempotent column/index guards quickly in memory without redundant backup spam
    applyMigrations(sqlite);
    return { migrated: false, preMigrationBackupId: null, status: 'up_to_date' };
  }

  const startedAt = new Date().toISOString();
  const migrationId = crypto.randomUUID();
  let preMigrationBackupId: string | null = null;
  let preMigrationBackupVerified = false;

  // Capture and verify pre-migration backup BEFORE running DDL if database already has tables
  if (existingTables.length > 0) {
    const preBackup = await createVerifiedBackup({
      category: 'pre-migration',
      dbPath,
      backupDir,
      sourceSqlite: sqlite,
    });

    if (!preBackup.ok) {
      const recoveryMsg = `Pre-migration backup failed before applying schema version '${CURRENT_SCHEMA_VERSION}'. Live schema was NOT modified. Inspect backup directory '${backupDir}' permissions/disk space and retry.`;
      recordMigrationHistory(backupDir, {
        id: migrationId,
        version: CURRENT_SCHEMA_VERSION,
        databaseId,
        startedAt,
        completedAt: new Date().toISOString(),
        status: 'aborted_pre_backup_failed',
        preMigrationBackupId: preBackup.entry.id,
        preMigrationBackupVerified: false,
        errorMessage: preBackup.error,
        recoveryInstructions: recoveryMsg,
      });
      throw new Error(recoveryMsg);
    }

    preMigrationBackupId = preBackup.entry.id;
    preMigrationBackupVerified = true;
  }

  try {
    applyMigrations(sqlite);
    recordMigrationHistory(backupDir, {
      id: migrationId,
      version: CURRENT_SCHEMA_VERSION,
      databaseId,
      startedAt,
      completedAt: new Date().toISOString(),
      status: 'completed',
      preMigrationBackupId,
      preMigrationBackupVerified,
    });
    return {
      migrated: true,
      preMigrationBackupId,
      status: 'completed',
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Schema migration failed.';
    const recoveryInstructions = preMigrationBackupId
      ? `Migration '${CURRENT_SCHEMA_VERSION}' failed mid-run. Existing data has NOT been auto-dropped to avoid destroying post-start writes. To recover safely, inspect the error and restore verified pre-migration backup '${preMigrationBackupId}' via CLI (npm run backup:restore -- --id=${preMigrationBackupId}) or Admin Backup Management.`
      : `Migration '${CURRENT_SCHEMA_VERSION}' failed on an uninitialized database; fix schema error and retry.`;

    recordMigrationHistory(backupDir, {
      id: migrationId,
      version: CURRENT_SCHEMA_VERSION,
      databaseId,
      startedAt,
      completedAt: new Date().toISOString(),
      status: 'failed',
      preMigrationBackupId,
      preMigrationBackupVerified,
      errorMessage: errMsg,
      recoveryInstructions,
    });
    throw new Error(`${errMsg} ${recoveryInstructions}`);
  }
}
