import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { requireAdminFromRequest } from '@/lib/auth/session';
import {
  readBackupManifest,
  resolveBackupDir,
  verifySqliteBackupFile,
} from '@/services/backup';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return withObservedApi('/api/admin/backups/[id]/download', request, async () => {
    const admin = requireAdminFromRequest(request);
    if (!admin.ok) return admin.response;

    const { id } = await context.params;
    const backupId = id?.trim();
    if (!backupId) {
      throw new ValidationAppError('Backup ID is required.');
    }

    const backupDir = resolveBackupDir();
    const manifest = readBackupManifest(backupDir);
    const entry = manifest.backups.find((b) => b.id === backupId);
    if (!entry || entry.status === 'deleted') {
      throw new NotFoundAppError('Backup record not found.');
    }

    const safeName = path.basename(entry.filename);
    const fullPath = path.resolve(backupDir, safeName);
    const resolvedDir = path.resolve(backupDir);
    if (!fullPath.startsWith(resolvedDir + path.sep)) {
      throw new ValidationAppError('Invalid backup identifier.');
    }

    const verified = verifySqliteBackupFile(fullPath, entry.sha256Checksum);
    if (!verified.ok) {
      const missing = verified.integrityCheckResult === 'missing_file';
      if (missing) {
        throw new NotFoundAppError('Backup file was not found in storage.');
      }
      const ioFailed = verified.integrityCheckResult === 'stat_failed' || verified.integrityCheckResult === 'sqlite_open_or_read_failed';
      return NextResponse.json(
        {
          success: false,
          error: ioFailed
            ? 'Backup file could not be read for verification.'
            : 'Backup failed integrity verification before download.',
          category: ioFailed ? 'DATABASE_ERROR' : 'CONFLICT',
        },
        { status: ioFailed ? 500 : 409, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    let buffer: Buffer;
    try {
      buffer = fs.readFileSync(fullPath);
    } catch (readErr) {
      if ((readErr as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new NotFoundAppError('Backup file was not found in storage.');
      }
      throw readErr;
    }

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        'Content-Type': 'application/x-sqlite3',
        'Content-Disposition': `attachment; filename="${safeName}"`,
        'Content-Length': String(buffer.length),
        'Cache-Control': 'no-store',
      },
    });
  });
}
