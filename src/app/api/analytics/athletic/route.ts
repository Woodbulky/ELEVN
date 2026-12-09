import { NextRequest, NextResponse } from 'next/server';
import { getAthleticDevelopmentAnalytics } from '@/services/analytics/athletic-development';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { CRICKET_ACTIVITY_TYPES } from '@/types';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/athletic', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const modality = sp.get('modality')?.trim().toLowerCase() || undefined;
    if (modality && (CRICKET_ACTIVITY_TYPES as readonly string[]).includes(modality)) {
      throw new ValidationAppError(
        `Modality '${modality}' belongs to Cricket Skill Training (/api/analytics/cricket), not Athletic Development Analytics.`
      );
    }

    const result = await getAthleticDevelopmentAnalytics({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      windowDays: scope.windowDays,
      filter: modality ? { modality } : undefined,
    });

    return NextResponse.json(
      {
        success: true,
        service: 'athletic_development_analytics',
        athleteId: result.athleteId,
        dataClass: result.dataClass,
        data: result.report,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
