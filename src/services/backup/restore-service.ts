import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { closeDbConnection } from '@/lib/db';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { CORE_ELEVN_TABLES, resolveBackupDir, resolveLiveDatabasePath } from './config';
import { createVerifiedBackup, verifySqliteBackupFile } from './backup-service';
import { acquireRestoreLock, readBackupManifest, releaseRestoreLock } from './manifest';
import type { RestoreReport } from './types';

export interface RestoreOptions {
  backupId: string;
  dbPath?: string;
  backupDir?: string;
  closeActiveDb?: () => void;
  simulatePostSwapFailure?: boolean;
}

function checkpointAndCopyBackupToTarget(sourceBackupPath: string, targetDbPath: string): void {
  const dir = path.dirname(targetDbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // Remove stale WAL/SHM sidecars after closing active connections cleanly
  for (const ext of ['-wal', '-shm']) {
    if (fs.existsSync(`${targetDbPath}${ext}`)) {
      fs.unlinkSync(`${targetDbPath}${ext}`);
    }
  }

  // Write via temporary restored DB file and rename atomically
  const stagingRestorePath = `${targetDbPath}.restore-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.copyFileSync(sourceBackupPath, stagingRestorePath);
  try {
    // Re-set WAL mode & run integrity check cleanly before swapping into active path
    const checkDb = new Database(stagingRestorePath);
    checkDb.pragma('journal_mode = WAL');
    checkDb.pragma('wal_checkpoint(TRUNCATE)');
    const integrity = checkDb.pragma('integrity_check', { simple: true }) as string;
    const fkErrors = checkDb.pragma('foreign_key_check') as unknown[];
    checkDb.close();
    if (integrity !== 'ok') {
      throw new Error(`Staged restore integrity failed: ${integrity}`);
    }
    if (fkErrors.length > 0) {
      throw new Error(`Staged restore foreign_key_check reported ${fkErrors.length} violations.`);
    }
    for (const ext of ['-wal', '-shm']) {
      if (fs.existsSync(`${stagingRestorePath}${ext}`)) {
        fs.unlinkSync(`${stagingRestorePath}${ext}`);
      }
    }
    fs.renameSync(stagingRestorePath, targetDbPath);
    for (const ext of ['-wal', '-shm']) {
      if (fs.existsSync(`${targetDbPath}${ext}`)) {
        fs.unlinkSync(`${targetDbPath}${ext}`);
      }
    }
  } catch (err) {
    for (const f of [stagingRestorePath, `${stagingRestorePath}-wal`, `${stagingRestorePath}-shm`]) {
      if (fs.existsSync(f)) {
        try {
          fs.unlinkSync(f);
        } catch {
          // Ignore cleanup
        }
      }
    }
    throw err;
  }
}

/**
 * Safe database restoration workflow (Phase 5 & 8):
 * 1. Acquires restore lock & verifies backup existence, SHA-256 checksum, integrity, and schema compatibility.
 * 2. Creates a verified pre-restore safety backup of the active DB before replacing anything.
 * 3. Closes active DB handles cleanly & detects active file locks before replacement.
 * 4. Swaps in verified backup cleanly and validates post-restore integrity, foreign keys, tables & critical counts.
 * 5. Automatically rolls back to the pre-restore snapshot if any step fails, preserving recovery guarantees.
 */
export async function restoreDatabaseFromBackup(options: RestoreOptions): Promise<RestoreReport> {
  const timer = startDurationTimer();
  const restoredAt = new Date().toISOString();
  const backupDir = resolveBackupDir(options.backupDir);
  const targetDbPath = resolveLiveDatabasePath(options.dbPath);

  acquireRestoreLock(backupDir, options.backupId);
  let preRestoreBackupId: string | null = null;
  let preRestoreBackupPath: string | null = null;

  try {
    const manifest = readBackupManifest(backupDir);
    const entry = manifest.backups.find((b) => b.id === options.backupId);
    if (!entry) {
      logger.warn('backup.restore_failed', 'Database restore aborted: backup entry not found', {
        event: 'backup.restore_failed',
        durationMs: timer(),
        category: 'NOT_FOUND',
        context: { backupId: options.backupId, reason: 'not_found' },
      });
      return {
        ok: false,
        backupId: options.backupId,
        restoredAt,
        preRestoreBackupId: null,
        rolledBack: false,
        integrityCheck: 'not_run',
        foreignKeyViolations: 0,
        tableCount: 0,
        athleteCount: 0,
        matchCount: 0,
        error: `Backup '${options.backupId}' was not found in manifest.`,
      };
    }

    const sourceBackupPath = path.join(backupDir, path.basename(entry.filename));
    const preVerify = verifySqliteBackupFile(sourceBackupPath, entry.sha256Checksum);
    if (!preVerify.ok || !preVerify.schemaCompatible) {
      logger.warn('backup.restore_failed', 'Database restore aborted: backup failed pre-restore verification', {
        event: 'backup.restore_failed',
        durationMs: timer(),
        category: 'VALIDATION_ERROR',
        context: {
          backupId: options.backupId,
          schemaCompatible: preVerify.schemaCompatible,
          tableCount: preVerify.tableCount,
        },
      });
      return {
        ok: false,
        backupId: options.backupId,
        restoredAt,
        preRestoreBackupId: null,
        rolledBack: false,
        integrityCheck: preVerify.integrityCheckResult,
        foreignKeyViolations: 0,
        tableCount: preVerify.tableCount,
        athleteCount: 0,
        matchCount: 0,
        error:
          preVerify.error ||
          'Selected backup failed pre-restore integrity or schema compatibility verification.',
      };
    }

    // Create fresh pre-restore snapshot BEFORE touching live database
    if (fs.existsSync(targetDbPath)) {
      const preBackup = await createVerifiedBackup({
        category: 'pre-restore',
        dbPath: targetDbPath,
        backupDir,
      });
      if (!preBackup.ok || !preBackup.filePath) {
        return {
          ok: false,
          backupId: options.backupId,
          restoredAt,
          preRestoreBackupId: preBackup.entry.id,
          rolledBack: false,
          integrityCheck: 'aborted_pre_backup_failed',
          foreignKeyViolations: 0,
          tableCount: 0,
          athleteCount: 0,
          matchCount: 0,
          error: `Aborted restoration: failed to capture safety backup of current database (${preBackup.error}).`,
        };
      }
      preRestoreBackupId = preBackup.entry.id;
      preRestoreBackupPath = preBackup.filePath;
    }

    // Quiesce active connections cleanly (default singleton close when operating on app DB path)
    if (options.closeActiveDb) {
      options.closeActiveDb();
    } else if (path.resolve(targetDbPath) === path.resolve(resolveLiveDatabasePath())) {
      closeDbConnection();
    }

    // Confirm no external writer holds an active immediate write lock during swap
    if (fs.existsSync(targetDbPath)) {
      const lockProbe = new Database(targetDbPath, { fileMustExist: true });
      try {
        lockProbe.pragma('busy_timeout = 250');
        lockProbe.exec('BEGIN IMMEDIATE; ROLLBACK;');
      } catch (lockErr) {
        throw new Error(
          `Database is busy with active writes; cannot safely replace during concurrent write lock (${lockErr instanceof Error ? lockErr.message : 'locked'}).`
        );
      } finally {
        lockProbe.close();
      }
    }

    // Perform controlled swap
    checkpointAndCopyBackupToTarget(sourceBackupPath, targetDbPath);

    if (options.simulatePostSwapFailure) {
      throw new Error('Simulated post-swap verification error.');
    }

    // Post-restore structural, FK, table, and record accessibility checks
    const restoredDb = new Database(targetDbPath, { readonly: true, fileMustExist: true });
    try {
      const integrity = restoredDb.pragma('integrity_check', { simple: true }) as string;
      if (integrity !== 'ok') {
        throw new Error(`Post-restore integrity_check returned '${integrity}'.`);
      }

      const fkErrors = restoredDb.pragma('foreign_key_check') as unknown[];
      if (fkErrors.length > 0) {
        throw new Error(`Post-restore foreign_key_check reported ${fkErrors.length} violations.`);
      }

      const tables = restoredDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as { name: string }[];
      const tableSet = new Set(tables.map((t) => t.name));
      const missing = CORE_ELEVN_TABLES.filter((t) => !tableSet.has(t));
      if (missing.length > 0) {
        throw new Error(`Restored database missing expected tables: ${missing.join(', ')}`);
      }

      const athleteCount = Number(
        (restoredDb.prepare('SELECT count(*) as cnt FROM athletes').get() as { cnt: number }).cnt
      );
      const matchCount = Number(
        (restoredDb.prepare('SELECT count(*) as cnt FROM matches').get() as { cnt: number }).cnt
      );

      logger.info('backup.restored', 'Database backup restored and verified', {
        event: 'backup.restored',
        durationMs: timer(),
        context: {
          backupId: options.backupId,
          preRestoreBackupId,
          tableCount: tables.length,
          athleteCount,
          matchCount,
          foreignKeyViolations: 0,
        },
      });

      return {
        ok: true,
        backupId: options.backupId,
        restoredAt,
        preRestoreBackupId,
        rolledBack: false,
        integrityCheck: integrity,
        foreignKeyViolations: 0,
        tableCount: tables.length,
        athleteCount,
        matchCount,
      };
    } finally {
      restoredDb.close();
    }
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Database restoration failed.';
    let rollbackSucceeded = false;

    if (preRestoreBackupPath && fs.existsSync(preRestoreBackupPath)) {
      try {
        checkpointAndCopyBackupToTarget(preRestoreBackupPath, targetDbPath);
        const rollbackVerify = verifySqliteBackupFile(targetDbPath);
        rollbackSucceeded = rollbackVerify.ok;
      } catch {
        rollbackSucceeded = false;
      }
    }

    logger.error('backup.restore_failed', 'Database restore failed', {
      event: 'backup.restore_failed',
      category: 'DATABASE_ERROR',
      durationMs: timer(),
      error: err,
      context: {
        backupId: options.backupId,
        preRestoreBackupId,
        rolledBack: Boolean(preRestoreBackupPath),
        rollbackSucceeded,
      },
    });

    return {
      ok: false,
      backupId: options.backupId,
      restoredAt,
      preRestoreBackupId,
      rolledBack: Boolean(preRestoreBackupPath),
      rollbackSucceeded,
      integrityCheck: 'failed',
      foreignKeyViolations: 0,
      tableCount: 0,
      athleteCount: 0,
      matchCount: 0,
      error: errorMsg,
      recoveryInstructions: preRestoreBackupId
        ? `Automatic rollback ${rollbackSucceeded ? 'succeeded' : 'did not finish cleanly'}. Pre-restore safety snapshot ID: ${preRestoreBackupId} (${preRestoreBackupPath}).`
        : 'Original database remained untouched before replacement.',
    };
  } finally {
    releaseRestoreLock(backupDir);
  }
}
