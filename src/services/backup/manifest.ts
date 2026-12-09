import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  BackupManifest,
  BackupMetadataEntry,
  MigrationHistoryEntry,
  RetentionActionEntry,
} from './types';

const MANIFEST_FILENAME = 'backup-manifest.json';
const MIGRATION_HISTORY_FILENAME = 'migration-history.json';
const RETENTION_LOG_FILENAME = 'retention-log.jsonl';
const RESTORE_LOCK_FILENAME = '.restore-lock.json';

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  const payload = JSON.stringify(data, null, 2);
  fs.writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, payload, { encoding: 'utf8', mode: 0o600 });
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup contention
      }
    }
  }
}

export function readBackupManifest(backupDir: string, defaultDbId = 'elevn-primary'): BackupManifest {
  const manifestPath = path.join(backupDir, MANIFEST_FILENAME);
  if (!fs.existsSync(manifestPath)) {
    return {
      manifestVersion: 1,
      databaseId: defaultDbId,
      updatedAt: new Date().toISOString(),
      backups: [],
    };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as Partial<BackupManifest>;
    return {
      manifestVersion: typeof parsed.manifestVersion === 'number' ? parsed.manifestVersion : 1,
      databaseId: typeof parsed.databaseId === 'string' ? parsed.databaseId : defaultDbId,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
      backups: Array.isArray(parsed.backups) ? parsed.backups : [],
    };
  } catch {
    return {
      manifestVersion: 1,
      databaseId: defaultDbId,
      updatedAt: new Date().toISOString(),
      backups: [],
    };
  }
}

export function writeBackupManifest(backupDir: string, manifest: BackupManifest): void {
  const next: BackupManifest = {
    ...manifest,
    updatedAt: new Date().toISOString(),
  };
  writeJsonAtomic(path.join(backupDir, MANIFEST_FILENAME), next);
}

export function upsertBackupMetadata(
  backupDir: string,
  entry: BackupMetadataEntry,
  databaseId: string
): void {
  const manifest = readBackupManifest(backupDir, databaseId);
  const idx = manifest.backups.findIndex((b) => b.id === entry.id);
  if (idx >= 0) {
    manifest.backups[idx] = entry;
  } else {
    manifest.backups.unshift(entry);
  }
  manifest.databaseId = databaseId;
  writeBackupManifest(backupDir, manifest);
}

export function appendRetentionLogs(backupDir: string, entries: RetentionActionEntry[]): void {
  if (entries.length === 0) return;
  const logPath = path.join(backupDir, RETENTION_LOG_FILENAME);
  const lines = entries.map((e) => JSON.stringify(e)).join('\n') + '\n';
  fs.appendFileSync(logPath, lines, { encoding: 'utf8', mode: 0o600 });
}

export function readMigrationHistory(backupDir: string): MigrationHistoryEntry[] {
  const histPath = path.join(backupDir, MIGRATION_HISTORY_FILENAME);
  if (!fs.existsSync(histPath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(histPath, 'utf8'));
    return Array.isArray(parsed) ? (parsed as MigrationHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

export function recordMigrationHistory(backupDir: string, entry: MigrationHistoryEntry): void {
  const history = readMigrationHistory(backupDir);
  const idx = history.findIndex((h) => h.id === entry.id);
  if (idx >= 0) {
    history[idx] = entry;
  } else {
    history.unshift(entry);
  }
  writeJsonAtomic(path.join(backupDir, MIGRATION_HISTORY_FILENAME), history.slice(0, 100));
}

const RESTORE_LOCK_STALE_MS = 10 * 60 * 1000;

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    return code === 'EPERM';
  }
}

export function acquireRestoreLock(backupDir: string, backupId: string): void {
  const lockPath = path.join(backupDir, RESTORE_LOCK_FILENAME);
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  }

  const payload = JSON.stringify(
    {
      backupId,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    },
    null,
    2
  );

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, payload, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') {
        throw err;
      }
      let isStale = false;
      try {
        const existing = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as {
          pid?: number;
          startedAt?: string;
        };
        const ageMs = existing.startedAt ? Date.now() - Date.parse(existing.startedAt) : Number.POSITIVE_INFINITY;
        const pidDead = typeof existing.pid === 'number' && !isPidAlive(existing.pid);
        if (pidDead || (Number.isFinite(ageMs) && ageMs > RESTORE_LOCK_STALE_MS)) {
          isStale = true;
        }
      } catch {
        isStale = true;
      }
      if (!isStale || attempt === 1) {
        throw new Error('Another database restoration is currently in progress.');
      }
      try {
        fs.unlinkSync(lockPath);
      } catch {
        throw new Error('Another database restoration is currently in progress.');
      }
    }
  }
}

export function readActiveRestoreBackupId(backupDir: string): string | null {
  const lockPath = path.join(backupDir, RESTORE_LOCK_FILENAME);
  if (!fs.existsSync(lockPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(lockPath, 'utf8')) as { backupId?: string };
    return typeof parsed.backupId === 'string' ? parsed.backupId : null;
  } catch {
    return null;
  }
}

export function releaseRestoreLock(backupDir: string): void {
  const lockPath = path.join(backupDir, RESTORE_LOCK_FILENAME);
  if (fs.existsSync(lockPath)) {
    try {
      fs.unlinkSync(lockPath);
    } catch {
      // Best-effort unlock
    }
  }
}
