import fs from 'fs';
import path from 'path';
import { getDefaultRetentionPolicy, resolveBackupDir } from './config';
import {
  appendRetentionLogs,
  readActiveRestoreBackupId,
  readBackupManifest,
  writeBackupManifest,
} from './manifest';
import type {
  BackupMetadataEntry,
  RetentionActionEntry,
  RetentionPolicyConfig,
  RetentionReport,
} from './types';

function getIsoWeekKeyUtc(date: Date): string {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Evaluates and applies configurable GFS backup retention (14d daily, 8w weekly, 6m monthly):
 * - Never deletes the sole remaining verified backup.
 * - Never deletes a backup currently marked active in `.restore-lock.json`.
 * - Logs all retention actions to `retention-log.jsonl` and handles unlink errors safely.
 */
export function applyBackupRetentionPolicy(options?: {
  backupDir?: string;
  policy?: Partial<RetentionPolicyConfig>;
  now?: Date;
  dryRun?: boolean;
}): RetentionReport {
  const now = options?.now ?? new Date();
  const dryRun = options?.dryRun === true;
  const defaults = getDefaultRetentionPolicy();
  const policy: RetentionPolicyConfig = {
    dailyDays: options?.policy?.dailyDays ?? defaults.dailyDays,
    weeklyWeeks: options?.policy?.weeklyWeeks ?? defaults.weeklyWeeks,
    monthlyMonths: options?.policy?.monthlyMonths ?? defaults.monthlyMonths,
  };

  const backupDir = resolveBackupDir(options?.backupDir);
  const manifest = readBackupManifest(backupDir);
  const activeRestoreId = readActiveRestoreBackupId(backupDir);

  const dailyCutoffMs = now.getTime() - policy.dailyDays * 86_400_000;
  const weeklyCutoffMs = now.getTime() - policy.weeklyWeeks * 7 * 86_400_000;
  const monthlyCutoffMs = now.getTime() - policy.monthlyMonths * 31 * 86_400_000;

  // Sort newest first
  const candidates = manifest.backups
    .filter((b) => b.status === 'verified')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

  const keptDailyDays = new Set<string>();
  const keptWeeklyKeys = new Set<string>();
  const keptMonthlyKeys = new Set<string>();
  const keepSet = new Set<string>();
  const keepReasons = new Map<string, string>();

  for (const b of candidates) {
    const dt = new Date(b.createdAt);
    const ts = dt.getTime();
    if (!Number.isFinite(ts)) {
      keepSet.add(b.id);
      keepReasons.set(b.id, 'Retained backup with unrecognized timestamp.');
      continue;
    }

    const dayKey = b.createdAt.slice(0, 10);
    const weekKey = getIsoWeekKeyUtc(dt);
    const monthKey = b.createdAt.slice(0, 7);

    // Keep all manual/safety snapshots inside the daily window and 1 daily snapshot per day
    if (ts >= dailyCutoffMs) {
      if (b.category === 'manual' || b.category === 'pre-migration' || b.category === 'pre-restore') {
        keepSet.add(b.id);
        keepReasons.set(b.id, `Within daily retention window (${policy.dailyDays}d safety/manual).`);
        keptDailyDays.add(dayKey);
        keptWeeklyKeys.add(weekKey);
        keptMonthlyKeys.add(monthKey);
        continue;
      }
      if (!keptDailyDays.has(dayKey)) {
        keptDailyDays.add(dayKey);
        keptWeeklyKeys.add(weekKey);
        keptMonthlyKeys.add(monthKey);
        keepSet.add(b.id);
        keepReasons.set(b.id, `Daily retention tier (${dayKey}, within ${policy.dailyDays}d).`);
        continue;
      }
    }

    // Weekly bucket
    if (ts >= weeklyCutoffMs && !keptWeeklyKeys.has(weekKey)) {
      keptWeeklyKeys.add(weekKey);
      keptMonthlyKeys.add(monthKey);
      keepSet.add(b.id);
      keepReasons.set(b.id, `Weekly retention tier (${weekKey}, within ${policy.weeklyWeeks}w).`);
      continue;
    }

    // Monthly bucket
    if (ts >= monthlyCutoffMs && !keptMonthlyKeys.has(monthKey)) {
      keptMonthlyKeys.add(monthKey);
      keepSet.add(b.id);
      keepReasons.set(b.id, `Monthly retention tier (${monthKey}, within ${policy.monthlyMonths}m).`);
      continue;
    }
  }

  // Guarantee at least 1 valid verified backup ALWAYS remains
  let remainingValidCount = keepSet.size;
  if (remainingValidCount === 0 && candidates.length > 0) {
    keepSet.add(candidates[0].id);
    keepReasons.set(candidates[0].id, 'Protected as the sole remaining valid backup.');
    remainingValidCount = 1;
  }

  const actions: RetentionActionEntry[] = [];
  let keptCount = 0;
  let deletedCount = 0;
  let failedDeleteCount = 0;
  let remainingVerifiedPool = candidates.length;
  const nowIso = now.toISOString();

  const updatedBackups: BackupMetadataEntry[] = manifest.backups.map((b) => {
    if (b.status !== 'verified') {
      return b;
    }

    if (activeRestoreId && b.id === activeRestoreId) {
      keptCount += 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: 'skipped_active_restore',
        reason: 'Backup is locked by an active restoration workflow.',
      });
      return b;
    }

    if (keepSet.has(b.id)) {
      keptCount += 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: keepReasons.get(b.id)?.includes('sole remaining') ? 'skipped_last_valid' : 'kept',
        reason: keepReasons.get(b.id) || 'Matched retention bucket.',
      });
      return b;
    }

    // Never delete if only 1 verified backup remains in the pool
    if (remainingVerifiedPool <= 1) {
      keptCount += 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: 'skipped_last_valid',
        reason: 'Cannot delete the only available valid backup.',
      });
      return b;
    }

    if (dryRun) {
      remainingVerifiedPool -= 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: 'deleted',
        reason: 'Dry-run: eligible for pruning outside retention window.',
      });
      deletedCount += 1;
      return b;
    }

    const fullPath = path.join(backupDir, path.basename(b.filename));
    try {
      if (fs.existsSync(fullPath)) {
        fs.unlinkSync(fullPath);
      }
      remainingVerifiedPool -= 1;
      deletedCount += 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: 'deleted',
        reason: 'Pruned outside configured GFS retention policy.',
      });
      return {
        ...b,
        status: 'deleted',
      };
    } catch (err) {
      failedDeleteCount += 1;
      keptCount += 1;
      actions.push({
        timestamp: nowIso,
        backupId: b.id,
        filename: b.filename,
        category: b.category,
        action: 'delete_failed',
        reason: err instanceof Error ? err.message : 'Failed to unlink expired backup file.',
      });
      return b;
    }
  });

  if (!dryRun) {
    writeBackupManifest(backupDir, {
      ...manifest,
      backups: updatedBackups,
    });
    appendRetentionLogs(backupDir, actions);
  }

  return {
    executedAt: nowIso,
    dryRun,
    policy,
    totalEvaluated: candidates.length,
    keptCount,
    deletedCount,
    failedDeleteCount,
    actions,
  };
}
