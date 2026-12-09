import { NextRequest, NextResponse } from 'next/server';
import {
  getCricketPerformanceAnalytics,
  type CricketContextFilter,
} from '@/services/analytics/cricket-performance';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/cricket', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rawOvers = sp.get('matchOvers');
    let matchOvers: number | undefined;
    if (rawOvers !== null && rawOvers !== '') {
      const n = Number(rawOvers);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw new ValidationAppError(`Invalid matchOvers '${rawOvers}'. Expected integer 1-100.`);
      }
      matchOvers = n;
    }

    const filter: CricketContextFilter = {};
    if (sp.get('ballType')) filter.ballType = sp.get('ballType');
    if (sp.get('matchEnvironment')) filter.matchEnvironment = sp.get('matchEnvironment');
    if (sp.get('format')) filter.format = sp.get('format');
    if (sp.get('pitchType')) filter.pitchType = sp.get('pitchType');
    if (sp.get('contextSignature')) filter.contextSignature = sp.get('contextSignature');
    if (matchOvers !== undefined) filter.matchOvers = matchOvers;

    const result = await getCricketPerformanceAnalytics({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      windowDays: scope.windowDays,
      filter,
    });

    return NextResponse.json(
      {
        success: true,
        service: 'cricket_performance_analytics',
        athleteId: result.athleteId,
        dataClass: result.dataClass,
        data: result.report,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
