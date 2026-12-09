import { NextRequest, NextResponse } from 'next/server';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { buildAthleteExportBundle, buildAthleteExportCsv } from '@/services/backup/export-service';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/export', request, () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'athlete:export',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.exportData,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const rawFormat = request.nextUrl.searchParams.get('format')?.trim().toLowerCase() || 'json';
    if (rawFormat !== 'json' && rawFormat !== 'csv') {
      throw new ValidationAppError(`Invalid export format '${rawFormat}'. Expected 'json' or 'csv'.`);
    }

    const today = new Date().toISOString().slice(0, 10);
    const filename = `elevn-athlete-export-${scope.dataClass.toLowerCase()}-${today}.${rawFormat}`;

    if (rawFormat === 'csv') {
      const csvText = buildAthleteExportCsv({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      return new NextResponse(csvText, {
        status: 200,
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
          'X-Export-Scope': 'athlete-records-only',
        },
      });
    }

    const bundle = buildAthleteExportBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return new NextResponse(JSON.stringify(bundle, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Export-Scope': 'athlete-records-only',
      },
    });
  });
}
