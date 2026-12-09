import { NextRequest, NextResponse } from 'next/server';
import { NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { redactSensitiveText } from '@/lib/errors/logger';
import { withObservedApi } from '@/lib/errors/request-context';
import { requireAdminFromRequest } from '@/lib/auth/session';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import {
  applyBackupRetentionPolicy,
  createVerifiedBackup,
  deriveDatabaseIdentifier,
  getDefaultRetentionPolicy,
  readActiveRestoreBackupId,
  readBackupManifest,
  readMigrationHistory,
  resolveBackupDir,
  resolveLiveDatabasePath,
  restoreDatabaseFromBackup,
  verifyManifestBackupById,
} from '@/services/backup';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/admin/backups', request, () => {
    const admin = requireAdminFromRequest(request);
    if (!admin.ok) return admin.response;

    const backupDir = resolveBackupDir();
    const dbPath = resolveLiveDatabasePath();
    const databaseId = deriveDatabaseIdentifier(dbPath);
    const manifest = readBackupManifest(backupDir, databaseId);
    const activeRestoreBackupId = readActiveRestoreBackupId(backupDir);
    const migrationHistory = readMigrationHistory(backupDir);
    const retentionPolicy = getDefaultRetentionPolicy();

    return NextResponse.json(
      {
        success: true,
        backupDir: 'External host backup store',
        databaseId,
        retentionPolicy,
        activeRestoreBackupId,
        backups: manifest.backups.filter((b) => b.status !== 'deleted'),
        migrationHistory: migrationHistory.slice(0, 20),
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/admin/backups', request, async () => {
    const admin = requireAdminFromRequest(request);
    if (!admin.ok) return admin.response;

    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;

    const rl = consumePersistentRateLimit({
      bucket: 'admin:backups',
      key: admin.user.id,
      ...INTELLIGENCE_RATE_LIMITS.backupAdmin,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const action =
      typeof parsed.body.action === 'string' ? parsed.body.action.trim().toLowerCase() : '';

    if (action === 'create') {
      const outcome = await createVerifiedBackup({ category: 'manual' });
      if (!outcome.ok) {
        const lower = (outcome.error || '').toLowerCase();
        const isCapacityOrBusy = lower.includes('disk space') || lower.includes('busy') || lower.includes('locked');
        const safeErr = isCapacityOrBusy
          ? redactSensitiveText(outcome.error || 'Backup storage temporarily unavailable.')
          : 'Backup creation failed verification checks.';
        return NextResponse.json(
          {
            success: false,
            error: safeErr,
            category: isCapacityOrBusy ? 'DATABASE_ERROR' : 'INTERNAL_SERVER_ERROR',
            entry: { ...outcome.entry, errorMessage: undefined },
          },
          { status: isCapacityOrBusy ? 503 : 500, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return NextResponse.json(
        { success: true, entry: outcome.entry },
        { status: 201, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'verify') {
      const backupId =
        typeof parsed.body.backupId === 'string' ? parsed.body.backupId.trim() : '';
      if (!backupId) {
        throw new ValidationAppError('backupId is required.');
      }
      const res = verifyManifestBackupById(backupId);
      if (!res.entry) {
        throw new NotFoundAppError('Backup not found.');
      }
      const isMissing = res.verification?.integrityCheckResult === 'missing_file';
      const status = res.ok ? 200 : isMissing ? 404 : 409;
      return NextResponse.json(
        {
          success: res.ok,
          entry: { ...res.entry, errorMessage: undefined },
          verification: res.verification
            ? {
                ok: res.verification.ok,
                integrityCheckResult: res.verification.integrityCheckResult,
                tableCount: res.verification.tableCount,
                schemaCompatible: res.verification.schemaCompatible,
              }
            : null,
          error: res.ok
            ? undefined
            : isMissing
              ? 'Backup file could not be found in storage.'
              : 'Backup failed integrity or checksum verification.',
          ...(res.ok ? {} : { category: isMissing ? 'NOT_FOUND' : 'CONFLICT' }),
        },
        { status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'run_retention') {
      const dryRun = parsed.body.dryRun === true;
      const report = applyBackupRetentionPolicy({ dryRun });
      return NextResponse.json(
        { success: true, report },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'restore') {
      const backupId =
        typeof parsed.body.backupId === 'string' ? parsed.body.backupId.trim() : '';
      const confirmPhrase =
        typeof parsed.body.confirmPhrase === 'string' ? parsed.body.confirmPhrase.trim() : '';
      if (!backupId) {
        throw new ValidationAppError('backupId is required.');
      }
      if (confirmPhrase !== 'RESTORE DATABASE') {
        throw new ValidationAppError(
          "Explicit confirmation required: confirmPhrase must equal 'RESTORE DATABASE'."
        );
      }
      const report = await restoreDatabaseFromBackup({ backupId });
      if (!report.ok) {
        const lower = (report.error || '').toLowerCase();
        const isNotFound = lower.includes('not found');
        const isLocked = lower.includes('busy') || lower.includes('locked') || lower.includes('lock');
        const status = isNotFound ? 404 : isLocked ? 409 : 422;
        return NextResponse.json(
          {
            success: false,
            category: isNotFound ? 'NOT_FOUND' : isLocked ? 'CONFLICT' : 'VALIDATION_ERROR',
            report: {
              ok: report.ok,
              preRestoreBackupId: report.preRestoreBackupId,
              rolledBack: report.rolledBack,
              athleteCount: report.athleteCount,
              matchCount: report.matchCount,
              recoveryInstructions: report.recoveryInstructions
                ? redactSensitiveText(report.recoveryInstructions)
                : undefined,
            },
            error: isNotFound
              ? 'Selected backup was not found.'
              : isLocked
                ? 'Database is currently busy or locked for another operation. Retry shortly.'
                : 'Database restore validation failed cleanly; original database preserved.',
          },
          { status, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return NextResponse.json(
        { success: true, report },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    throw new ValidationAppError(
      "Invalid action. Expected 'create', 'verify', 'run_retention', or 'restore'."
    );
  });
}
