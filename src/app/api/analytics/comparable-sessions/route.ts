import { NextRequest, NextResponse } from 'next/server';
import { getComparableSessionsForMatch } from '@/services/analytics/comparable-sessions';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';

export const dynamic = 'force-dynamic';

function parseStrictBoolParam(name: string, param: string | null, defaultVal: boolean): boolean {
  if (param === null || param === '') return defaultVal;
  const clean = param.trim().toLowerCase();
  if (clean === 'true') return true;
  if (clean === 'false') return false;
  throw new ValidationAppError(`Invalid ${name} '${param}'. Expected 'true' or 'false'.`);
}

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/comparable-sessions', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const matchId = sp.get('matchId')?.trim();
    if (!matchId) {
      throw new ValidationAppError('matchId query parameter is required.');
    }

    const rawK = sp.get('k');
    let k: number | undefined;
    if (rawK !== null && rawK !== '') {
      const n = Number(rawK);
      if (!Number.isInteger(n) || n < 1 || n > 25) {
        throw new ValidationAppError(`Invalid k '${rawK}'. Expected integer 1-25.`);
      }
      k = n;
    }

    const strictContext = parseStrictBoolParam('strictContext', sp.get('strictContext'), true);
    const historicalOnly = parseStrictBoolParam('historicalOnly', sp.get('historicalOnly'), true);
    const enableKNN = parseStrictBoolParam('enableKNN', sp.get('enableKNN'), true);

    const data = await getComparableSessionsForMatch({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      matchId,
      k,
      strictContext,
      historicalOnly,
      enableKNN,
    });

    return NextResponse.json(
      {
        success: true,
        service: 'comparable_session_engine',
        athleteId: data.athleteId,
        dataClass: data.dataClass,
        data: data.result,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
