import { NextRequest, NextResponse } from 'next/server';
import {
  BASELINE_WINDOWS,
  getPersistedBaselines,
  getPersonalBaselines,
  type BaselineDomain,
  type BaselineWindow,
} from '@/services/analytics/personal-baseline-engine';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import type { CricketContextFilter } from '@/services/analytics/cricket-performance';

export const dynamic = 'force-dynamic';

const VALID_DOMAINS = new Set(['cricket', 'athletic', 'recovery', 'all']);

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/baselines', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rawDomain = sp.get('domain')?.toLowerCase() || 'all';
    if (!VALID_DOMAINS.has(rawDomain)) {
      throw new ValidationAppError(
        `Invalid domain '${rawDomain}'. Expected cricket, athletic, recovery, or all.`
      );
    }
    const domain = rawDomain as BaselineDomain | 'all';

    const rawWindow = sp.get('window')?.toLowerCase();
    if (rawWindow && !(BASELINE_WINDOWS as readonly string[]).includes(rawWindow)) {
      throw new ValidationAppError(
        `Invalid window '${rawWindow}'. Expected 7d, 14d, 28d, or all.`
      );
    }

    const rawPersisted = sp.get('persisted')?.toLowerCase();
    if (rawPersisted !== undefined && rawPersisted !== 'true' && rawPersisted !== 'false') {
      throw new ValidationAppError(`Invalid persisted '${rawPersisted}'. Expected 'true' or 'false'.`);
    }

    if (rawPersisted === 'true') {
      const persisted = await getPersistedBaselines({
        env: scope.env,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        domain,
        window: rawWindow as BaselineWindow | undefined,
      });
      return NextResponse.json(
        {
          success: true,
          service: 'personal_baseline_and_trend_engine',
          mode: 'persisted',
          athleteId: persisted.athleteId,
          dataClass: persisted.dataClass,
          data: persisted.baselines,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const rawMin = sp.get('minSamples');
    let minSamplesRequired: number | undefined;
    if (rawMin !== null && rawMin !== '') {
      const n = Number(rawMin);
      if (!Number.isInteger(n) || n < 2 || n > 30) {
        throw new ValidationAppError(`Invalid minSamples '${rawMin}'. Expected integer 2-30.`);
      }
      minSamplesRequired = n;
    }

    const rawOvers = sp.get('matchOvers');
    let matchOvers: number | undefined;
    if (rawOvers !== null && rawOvers !== '') {
      const n = Number(rawOvers);
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw new ValidationAppError(`Invalid matchOvers '${rawOvers}'. Expected integer 1-100.`);
      }
      matchOvers = n;
    }

    const cricketFilter: CricketContextFilter = {};
    if (sp.get('ballType')) cricketFilter.ballType = sp.get('ballType');
    if (sp.get('matchEnvironment')) cricketFilter.matchEnvironment = sp.get('matchEnvironment');
    if (sp.get('format')) cricketFilter.format = sp.get('format');
    if (sp.get('pitchType')) cricketFilter.pitchType = sp.get('pitchType');
    if (sp.get('contextSignature')) cricketFilter.contextSignature = sp.get('contextSignature');
    if (matchOvers !== undefined) cricketFilter.matchOvers = matchOvers;

    const result = await getPersonalBaselines({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      domain,
      minSamplesRequired,
      cricketFilter,
    });

    return NextResponse.json(
      {
        success: true,
        service: 'personal_baseline_and_trend_engine',
        mode: 'live',
        athleteId: result.athleteId,
        dataClass: result.dataClass,
        data: result.report,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
