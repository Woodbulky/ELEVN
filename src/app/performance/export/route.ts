import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { withObservedApi } from '@/lib/errors/request-context';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { loadWorkspace } from '@/services/reporting/workspace';
import { reportCsv } from '@/services/reporting/csv';
import { views } from '@/services/reporting/model';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return withObservedApi('/performance/export', req, async () => {
    const scope = resolveAuthenticatedApiScope(req);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'athlete:export',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.exportData,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const q = Object.fromEntries(req.nextUrl.searchParams);
    const data = await loadWorkspace(q, {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      mode: scope.env,
      userId: scope.user.id,
      userName: scope.user.name,
      userEmail: scope.user.email,
    });

    if ('error' in data) {
      return NextResponse.json(
        { success: false, error: data.error, category: 'VALIDATION_ERROR' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const filters = data.filters.flatMap((f) => {
      const value = f.options.find((v) => v.value === q[f.key]);
      return value ? [`${f.label} = ${value.label}`] : [];
    });

    const csv = reportCsv(
      {
        Athlete: data.identity,
        Profile: data.profile,
        Report: views[data.view],
        Period: `${data.window.start} to ${data.window.end}`,
        Comparison: data.window.previous
          ? `${data.window.previous.start} to ${data.window.previous.end}`
          : 'None',
        Timezone: data.timezone,
        Generated: data.generated,
        Dataset: data.classification,
        Source: data.source,
        Filters: filters.join(' · ') || 'All',
      },
      data.sections,
      data.previous
    );

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="elevn-${data.view}-${data.window.end}.csv"`,
        'Cache-Control': 'private, no-store',
        'X-Export-Scope': 'athlete-records-only',
      },
    });
  });
}
