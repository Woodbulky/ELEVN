export type BackupCategory =
  | 'manual'
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'pre-migration'
  | 'pre-restore';

export type BackupStatus =
  | 'verified'
  | 'failed'
  | 'corrupted'
  | 'in_progress'
  | 'deleted';

export interface RetentionPolicyConfig {
  dailyDays: number;
  weeklyWeeks: number;
  monthlyMonths: number;
}

export interface BackupMetadataEntry {
  id: string;
  filename: string;
  category: BackupCategory;
  databaseId: string;
  createdAt: string;
  byteSize: number;
  sha256Checksum: string | null;
  integrityCheckResult: string;
  tableCount: number;
  schemaCompatible: boolean;
  status: BackupStatus;
  errorMessage?: string;
}

export interface BackupManifest {
  manifestVersion: number;
  databaseId: string;
  updatedAt: string;
  backups: BackupMetadataEntry[];
}

export interface RetentionActionEntry {
  timestamp: string;
  backupId: string;
  filename: string;
  category: BackupCategory;
  action: 'kept' | 'deleted' | 'skipped_last_valid' | 'skipped_active_restore' | 'delete_failed';
  reason: string;
}

export interface RetentionReport {
  executedAt: string;
  dryRun: boolean;
  policy: RetentionPolicyConfig;
  totalEvaluated: number;
  keptCount: number;
  deletedCount: number;
  failedDeleteCount: number;
  actions: RetentionActionEntry[];
}

export interface MigrationHistoryEntry {
  id: string;
  version: string;
  databaseId: string;
  startedAt: string;
  completedAt: string | null;
  status: 'completed' | 'failed' | 'aborted_pre_backup_failed';
  preMigrationBackupId: string | null;
  preMigrationBackupVerified: boolean;
  errorMessage?: string;
  recoveryInstructions?: string;
}

export interface RestoreReport {
  ok: boolean;
  backupId: string;
  restoredAt: string;
  preRestoreBackupId: string | null;
  rolledBack: boolean;
  rollbackSucceeded?: boolean;
  integrityCheck: string;
  foreignKeyViolations: number;
  tableCount: number;
  athleteCount: number;
  matchCount: number;
  error?: string;
  recoveryInstructions?: string;
}
