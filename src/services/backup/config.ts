import fs from 'fs';
import path from 'path';
import { isForbiddenAppTreePath, resolveConfiguredDatabasePath } from '@/lib/env';
import { userHomeDir } from '@/lib/home-dir';
import type { RetentionPolicyConfig } from './types';

export const CORE_ELEVN_TABLES = [
  'athletes',
  'matches',
  'batting_performances',
  'bowling_performances',
  'fielding_performances',
  'activity_sessions',
  'cricket_skill_training',
  'physical_training',
  'sleep_records',
  'recovery_records',
  'nutrition_records',
  'athlete_goals',
  'insights',
  'recommendations',
  'conversation_sessions',
  'conversation_messages',
  'users',
] as const;

export function getDefaultRetentionPolicy(): RetentionPolicyConfig {
  const parsePositive = (raw: string | undefined, fallback: number): number => {
    if (!raw) return fallback;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 1 && n <= 3650 ? n : fallback;
  };
  return {
    dailyDays: parsePositive(process.env.ELEVN_BACKUP_RETENTION_DAILY, 14),
    weeklyWeeks: parsePositive(process.env.ELEVN_BACKUP_RETENTION_WEEKLY, 8),
    monthlyMonths: parsePositive(process.env.ELEVN_BACKUP_RETENTION_MONTHLY, 6),
  };
}

/**
 * Resolves the external backup storage directory strictly outside publicly served web trees
 * (`src/`, `public/`, `.next/`). Uses `ELEVN_BACKUP_DIR` when explicitly provided.
 */
export function resolveBackupDir(explicitDir?: string): string {
  const raw = explicitDir?.trim() || process.env.ELEVN_BACKUP_DIR?.trim();
  const candidates: string[] = [];

  if (raw) {
    candidates.push(path.resolve(raw));
  } else {
    if (process.platform === 'win32') {
      const localAppData = process.env.LOCALAPPDATA?.trim() || path.join(userHomeDir(), 'AppData', 'Local');
      candidates.push(path.join(localAppData, 'elevn', 'backups'));
    } else {
      candidates.push(path.join(userHomeDir(), '.elevn', 'backups'));
    }
    // Fallback for workspace-sandboxed environments (outside src/, public/, .next/; excluded via .gitignore)
    candidates.push(path.join(process.cwd(), 'backups', 'managed'));
  }

  // Prevent storing backups inside publicly served or app source folders
  let lastErr: unknown = null;
  for (const targetDir of candidates) {
    if (isForbiddenAppTreePath(targetDir)) {
      throw new Error(
        `Unsafe backup directory '${targetDir}': backups must live outside publicly accessible application directories.`
      );
    }

    try {
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true, mode: 0o700 });
      }
      const probeFile = path.join(targetDir, `.write-probe-${process.pid}-${Date.now()}`);
      fs.writeFileSync(probeFile, 'ok');
      fs.unlinkSync(probeFile);
      return targetDir;
    } catch (err) {
      lastErr = err;
      if (raw) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error('Unable to create or access any configured backup directory.');
}

export function resolveLiveDatabasePath(explicitDbPath?: string): string {
  return resolveConfiguredDatabasePath(explicitDbPath);
}

export function getMinRequiredFreeBytes(dbSizeBytes: number): number {
  const envRaw = process.env.ELEVN_BACKUP_MIN_FREE_BYTES?.trim();
  if (envRaw) {
    const n = Number(envRaw);
    if (Number.isFinite(n) && n >= 0) return n;
  }
  // At least 10 MB or 2x database size
  return Math.max(10 * 1024 * 1024, dbSizeBytes * 2);
}

export function checkAvailableDiskSpace(
  targetDir: string,
  requiredBytes: number
): { ok: true; availableBytes: number } | { ok: false; availableBytes: number; requiredBytes: number } {
  try {
    const stat = fs.statfsSync(targetDir);
    const availableBytes = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(availableBytes) && availableBytes < requiredBytes) {
      return { ok: false, availableBytes, requiredBytes };
    }
    return { ok: true, availableBytes: Number.isFinite(availableBytes) ? availableBytes : requiredBytes };
  } catch {
    // Environments without statfsSync fall through cleanly; real write catches ENOSPC explicitly
    return { ok: true, availableBytes: requiredBytes };
  }
}
