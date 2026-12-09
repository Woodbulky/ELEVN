import { NextRequest, NextResponse } from 'next/server';
import { getSharedWellnessAnalytics } from '@/services/analytics/shared-wellness';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/wellness', request, async () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const result = await getSharedWellnessAnalytics({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      windowDays: scope.windowDays,
    });

    return NextResponse.json(
      {
        success: true,
        service: 'shared_wellness_analytics',
        athleteId: result.athleteId,
        dataClass: result.dataClass,
        data: result.report,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
