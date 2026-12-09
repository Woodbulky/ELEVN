import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import {
  CORE_ELEVN_TABLES,
  checkAvailableDiskSpace,
  getMinRequiredFreeBytes,
  resolveBackupDir,
  resolveLiveDatabasePath,
} from './config';
import { readBackupManifest, upsertBackupMetadata } from './manifest';
import type { BackupCategory, BackupMetadataEntry } from './types';
import { logger, redactSensitiveText, startDurationTimer } from '@/lib/errors/logger';

export interface CreateBackupOptions {
  category?: BackupCategory;
  dbPath?: string;
  backupDir?: string;
  sourceSqlite?: Database.Database;
  minFreeBytesOverride?: number;
  simulateCorruptionAfterWrite?: boolean;
  simulateInterruption?: boolean;
}

export interface CreateBackupOutcome {
  ok: boolean;
  entry: BackupMetadataEntry;
  filePath: string | null;
  error?: string;
}

export interface VerifyBackupResult {
  ok: boolean;
  integrityCheckResult: string;
  tableCount: number;
  schemaCompatible: boolean;
  missingTables: string[];
  sha256Checksum: string | null;
  byteSize: number;
  error?: string;
}

export function computeFileSha256(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  hash.update(buf);
  return hash.digest('hex');
}

export function deriveDatabaseIdentifier(dbPath: string): string {
  const base = path.basename(dbPath, path.extname(dbPath)) || 'elevn';
  const normalized = base.replace(/[^a-zA-Z0-9_-]/g, '_');
  const digest = crypto.createHash('sha256').update(path.resolve(dbPath)).digest('hex').slice(0, 8);
  return `${normalized}-${digest}`;
}

function cleanupOrphanedStagingFiles(backupDir: string): void {
  try {
    const entries = fs.readdirSync(backupDir);
    const cutoffMs = Date.now() - 10 * 60 * 1000;
    for (const name of entries) {
      if (name.startsWith('.staging-') && name.endsWith('.tmp')) {
        const full = path.join(backupDir, name);
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs < cutoffMs) {
            fs.unlinkSync(full);
          }
        } catch {
          // Ignore individual cleanup failure
        }
      }
    }
  } catch {
    // Ignore directory read error
  }
}

/**
 * Validates SQLite structural integrity (`PRAGMA integrity_check`), core table presence,
 * and optional SHA-256 checksum parity on a backup file without altering it.
 */
export function verifySqliteBackupFile(
  filePath: string,
  expectedSha256?: string | null
): VerifyBackupResult {
  if (!fs.existsSync(filePath)) {
    return {
      ok: false,
      integrityCheckResult: 'missing_file',
      tableCount: 0,
      schemaCompatible: false,
      missingTables: [...CORE_ELEVN_TABLES],
      sha256Checksum: null,
      byteSize: 0,
      error: 'Backup file does not exist on disk.',
    };
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return {
      ok: false,
      integrityCheckResult: 'stat_failed',
      tableCount: 0,
      schemaCompatible: false,
      missingTables: [...CORE_ELEVN_TABLES],
      sha256Checksum: null,
      byteSize: 0,
      error: err instanceof Error ? err.message : 'Unable to stat backup file.',
    };
  }

  if (stat.size <= 0) {
    return {
      ok: false,
      integrityCheckResult: 'empty_file',
      tableCount: 0,
      schemaCompatible: false,
      missingTables: [...CORE_ELEVN_TABLES],
      sha256Checksum: null,
      byteSize: 0,
      error: 'Backup file is empty (0 bytes).',
    };
  }

  const sha256Checksum = computeFileSha256(filePath);
  if (expectedSha256 && sha256Checksum !== expectedSha256) {
    return {
      ok: false,
      integrityCheckResult: 'checksum_mismatch',
      tableCount: 0,
      schemaCompatible: false,
      missingTables: [],
      sha256Checksum,
      byteSize: stat.size,
      error: 'Backup SHA-256 checksum does not match manifest.',
    };
  }

  let verifyDb: Database.Database | null = null;
  try {
    verifyDb = new Database(filePath, { readonly: true, fileMustExist: true });
    const integrity = verifyDb.pragma('integrity_check', { simple: true }) as string;
    if (integrity !== 'ok') {
      return {
        ok: false,
        integrityCheckResult: `integrity_failed:${integrity}`,
        tableCount: 0,
        schemaCompatible: false,
        missingTables: [],
        sha256Checksum,
        byteSize: stat.size,
        error: `SQLite integrity_check returned '${integrity}'.`,
      };
    }

    const tables = verifyDb
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[];
    const tableSet = new Set(tables.map((t) => t.name));
    const missingTables = CORE_ELEVN_TABLES.filter((t) => !tableSet.has(t));
    const schemaCompatible = missingTables.length === 0;

    const fkViolations = verifyDb.pragma('foreign_key_check') as unknown[];
    if (fkViolations.length > 0) {
      return {
        ok: false,
        integrityCheckResult: 'foreign_key_violation',
        tableCount: tables.length,
        schemaCompatible,
        missingTables,
        sha256Checksum,
        byteSize: stat.size,
        error: `SQLite foreign_key_check reported ${fkViolations.length} integrity violations.`,
      };
    }

    return {
      ok: true,
      integrityCheckResult: 'ok',
      tableCount: tables.length,
      schemaCompatible,
      missingTables,
      sha256Checksum,
      byteSize: stat.size,
      error: schemaCompatible ? undefined : `Missing core tables: ${missingTables.join(', ')}`,
    };
  } catch (err) {
    return {
      ok: false,
      integrityCheckResult: 'sqlite_open_or_read_failed',
      tableCount: 0,
      schemaCompatible: false,
      missingTables: [...CORE_ELEVN_TABLES],
      sha256Checksum,
      byteSize: stat.size,
      error: err instanceof Error ? err.message : 'Failed to inspect SQLite backup.',
    };
  } finally {
    if (verifyDb) {
      try {
        verifyDb.close();
      } catch {
        // Ignore close cleanup error
      }
    }
  }
}

/**
 * Executes a transactionally consistent, WAL-safe SQLite Online Backup (`db.backup`)
 * into a staging file, runs `PRAGMA integrity_check` before promoting to timestamped `.db`,
 * and records secret-free metadata in `backup-manifest.json`.
 */
export async function createVerifiedBackup(
  options: CreateBackupOptions = {}
): Promise<CreateBackupOutcome> {
  const timer = startDurationTimer();
  const category: BackupCategory = options.category ?? 'manual';
  const dbPath = resolveLiveDatabasePath(options.dbPath);
  const databaseId = deriveDatabaseIdentifier(dbPath);
  const createdAt = new Date().toISOString();
  const id = crypto.randomUUID();
  const safeStamp = createdAt.replace(/[:.]/g, '-');
  const filename = `elevn-backup-${category}-${safeStamp}-${id.slice(0, 8)}.db`;

  let backupDir: string;
  try {
    backupDir = resolveBackupDir(options.backupDir);
    cleanupOrphanedStagingFiles(backupDir);
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Failed to access backup directory.';
    return {
      ok: false,
      filePath: null,
      error: errorMsg,
      entry: {
        id,
        filename,
        category,
        databaseId,
        createdAt,
        byteSize: 0,
        sha256Checksum: null,
        integrityCheckResult: 'dir_unavailable',
        tableCount: 0,
        schemaCompatible: false,
        status: 'failed',
        errorMessage: errorMsg,
      },
    };
  }

  if (!options.sourceSqlite && !fs.existsSync(dbPath)) {
    const errorMsg = `Source SQLite database not found at '${dbPath}'.`;
    const failedEntry: BackupMetadataEntry = {
      id,
      filename,
      category,
      databaseId,
      createdAt,
      byteSize: 0,
      sha256Checksum: null,
      integrityCheckResult: 'source_missing',
      tableCount: 0,
      schemaCompatible: false,
      status: 'failed',
      errorMessage: errorMsg,
    };
    upsertBackupMetadata(backupDir, failedEntry, databaseId);
    return { ok: false, filePath: null, error: errorMsg, entry: failedEntry };
  }

  const dbSize = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const walPath = `${dbPath}-wal`;
  const walSize = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  const requiredBytes = options.minFreeBytesOverride ?? getMinRequiredFreeBytes(dbSize + walSize);
  const spaceCheck = checkAvailableDiskSpace(backupDir, requiredBytes);
  if (!spaceCheck.ok) {
    const errorMsg = `Insufficient disk space for backup: ${spaceCheck.availableBytes} bytes available, ${spaceCheck.requiredBytes} bytes required.`;
    const failedEntry: BackupMetadataEntry = {
      id,
      filename,
      category,
      databaseId,
      createdAt,
      byteSize: 0,
      sha256Checksum: null,
      integrityCheckResult: 'insufficient_disk_space',
      tableCount: 0,
      schemaCompatible: false,
      status: 'failed',
      errorMessage: errorMsg,
    };
    upsertBackupMetadata(backupDir, failedEntry, databaseId);
    return { ok: false, filePath: null, error: errorMsg, entry: failedEntry };
  }

  const stagingPath = path.join(backupDir, `.staging-${filename}.tmp`);
  const finalPath = path.join(backupDir, filename);
  let openedTempSource: Database.Database | null = null;

  try {
    const sourceDb =
      options.sourceSqlite ??
      (openedTempSource = new Database(dbPath, { readonly: true, fileMustExist: true }));
    sourceDb.pragma('busy_timeout = 5000');

    // SQLite Online Backup API safely copies active WAL state without locking out writers
    await sourceDb.backup(stagingPath);

    if (options.simulateInterruption) {
      throw new Error('Backup interrupted before completion.');
    }
    if (options.simulateCorruptionAfterWrite) {
      fs.writeFileSync(stagingPath, 'CORRUPTED_NON_SQLITE_BYTES', 'utf8');
    }

    const verified = verifySqliteBackupFile(stagingPath);
    if (!verified.ok) {
      throw new Error(verified.error || `Integrity check failed (${verified.integrityCheckResult}).`);
    }

    // Atomically promote verified staging backup into final timestamped .db file
    fs.renameSync(stagingPath, finalPath);

    // Strip any temporary staging/final WAL or SHM sidecars cleanly
    for (const candidate of [
      `${stagingPath}-wal`,
      `${stagingPath}-shm`,
      `${finalPath}-wal`,
      `${finalPath}-shm`,
    ]) {
      if (fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {
          // Best-effort cleanup
        }
      }
    }

    const finalEntry: BackupMetadataEntry = {
      id,
      filename,
      category,
      databaseId,
      createdAt,
      byteSize: verified.byteSize,
      sha256Checksum: verified.sha256Checksum,
      integrityCheckResult: verified.integrityCheckResult,
      tableCount: verified.tableCount,
      schemaCompatible: verified.schemaCompatible,
      status: 'verified',
    };
    upsertBackupMetadata(backupDir, finalEntry, databaseId);
    logger.info('backup.created', 'Verified SQLite backup snapshot completed cleanly', {
      durationMs: timer(),
      context: { backupId: id, category, byteSize: verified.byteSize, tableCount: verified.tableCount },
    });

    return {
      ok: true,
      entry: finalEntry,
      filePath: finalPath,
    };
  } catch (err) {
    // Clean up incomplete or failed staging artifacts so partial backups are never treated as valid
    for (const candidate of [stagingPath, `${stagingPath}-wal`, `${stagingPath}-shm`]) {
      if (fs.existsSync(candidate)) {
        try {
          fs.unlinkSync(candidate);
        } catch {
          // Ignore cleanup contention
        }
      }
    }

    const errorMsg = err instanceof Error ? err.message : 'Backup operation failed.';
    const failedEntry: BackupMetadataEntry = {
      id,
      filename,
      category,
      databaseId,
      createdAt,
      byteSize: 0,
      sha256Checksum: null,
      integrityCheckResult: 'failed',
      tableCount: 0,
      schemaCompatible: false,
      status: 'failed',
      errorMessage: errorMsg,
    };
    try {
      upsertBackupMetadata(backupDir, failedEntry, databaseId);
    } catch {
      // Ignore secondary manifest error
    }

    logger.error('backup.create_failed', redactSensitiveText(errorMsg), {
      category: 'DATABASE_ERROR',
      durationMs: timer(),
      error: err,
      context: { backupId: id, category },
    });
    return {
      ok: false,
      entry: failedEntry,
      filePath: null,
      error: errorMsg,
    };
  } finally {
    if (openedTempSource) {
      try {
        openedTempSource.close();
      } catch {
        // Ignore close error
      }
    }
  }
}

export function verifyManifestBackupById(
  backupId: string,
  options?: { backupDir?: string }
): { ok: boolean; entry: BackupMetadataEntry | null; verification: VerifyBackupResult | null; error?: string } {
  const backupDir = resolveBackupDir(options?.backupDir);
  const manifest = readBackupManifest(backupDir);
  const entry = manifest.backups.find((b) => b.id === backupId) ?? null;
  if (!entry) {
    return { ok: false, entry: null, verification: null, error: 'Backup record not found.' };
  }
  const fullPath = path.join(backupDir, path.basename(entry.filename));
  const verification = verifySqliteBackupFile(fullPath, entry.sha256Checksum);

  const updated: BackupMetadataEntry = {
    ...entry,
    integrityCheckResult: verification.integrityCheckResult,
    tableCount: verification.tableCount,
    schemaCompatible: verification.schemaCompatible,
    status: verification.ok ? 'verified' : fs.existsSync(fullPath) ? 'corrupted' : 'failed',
    errorMessage: verification.error,
  };
  upsertBackupMetadata(backupDir, updated, manifest.databaseId);

  return {
    ok: verification.ok,
    entry: updated,
    verification,
    error: verification.error,
  };
}

/**
 * Ensures at least one verified daily backup exists for the current UTC date.
 * Reuses existing verified daily backup on the same date to avoid duplicates.
 */
export async function ensureScheduledDailyBackup(options?: {
  dbPath?: string;
  backupDir?: string;
  sourceSqlite?: Database.Database;
  now?: Date;
}): Promise<{ created: boolean; skippedExisting: boolean; outcome?: CreateBackupOutcome }> {
  const now = options?.now ?? new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const backupDir = resolveBackupDir(options?.backupDir);
  const dbPath = resolveLiveDatabasePath(options?.dbPath);
  const targetDatabaseId = deriveDatabaseIdentifier(dbPath);
  const manifest = readBackupManifest(backupDir);

  const alreadyBackedUpToday = manifest.backups.some(
    (b) =>
      b.status === 'verified' &&
      (!b.databaseId || b.databaseId === targetDatabaseId) &&
      (b.category === 'daily' || b.category === 'weekly' || b.category === 'monthly') &&
      b.createdAt.slice(0, 10) === todayUtc
  );

  if (alreadyBackedUpToday) {
    return { created: false, skippedExisting: true };
  }

  // Classify 1st-of-month as monthly, Sunday as weekly, otherwise daily
  const category: BackupCategory =
    now.getUTCDate() === 1 ? 'monthly' : now.getUTCDay() === 0 ? 'weekly' : 'daily';

  const outcome = await createVerifiedBackup({
    category,
    dbPath: options?.dbPath,
    backupDir,
    sourceSqlite: options?.sourceSqlite,
  });

  return {
    created: outcome.ok,
    skippedExisting: false,
    outcome,
  };
}
