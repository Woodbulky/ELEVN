import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import { enqueueBackgroundJob, scheduleBackgroundWorkerDrain } from '@/services/intelligence';
import {
  evaluateAndPersistAthleteMLPipeline,
  getAthleteMLFoundationBundle,
  listAthleteMLRegistryHistory,
} from '@/services/ml';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/ml', request, () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const sp = request.nextUrl.searchParams;
    const rawRef = sp.get('referenceDate')?.trim();
    if (rawRef && !isValidCalendarDate(rawRef)) {
      throw new ValidationAppError('Invalid referenceDate format. Expected YYYY-MM-DD.');
    }

    const bundle = getAthleteMLFoundationBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: rawRef,
    });
    const history = listAthleteMLRegistryHistory({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 8,
    });

    return NextResponse.json(
      {
        success: true,
        environment: { mode: scope.env, dataClass: scope.dataClass },
        bundle,
        history,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/ml', request, async () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'ml:evaluate',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.trigger,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;

    const rawRef =
      typeof parsed.body.referenceDate === 'string' && parsed.body.referenceDate.trim()
        ? parsed.body.referenceDate.trim()
        : undefined;
    if (rawRef && !isValidCalendarDate(rawRef)) {
      throw new ValidationAppError('Invalid referenceDate format. Expected YYYY-MM-DD.');
    }

    const forceRecompute = parsed.body.forceRecompute === true;
    const runAsync = parsed.body.async === true;

    if (runAsync) {
      const queuedJob = enqueueBackgroundJob({
        jobKind: 'ml_eval',
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: rawRef,
        forceNew: forceRecompute,
      });
      scheduleBackgroundWorkerDrain({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      const bundle = getAthleteMLFoundationBundle({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: rawRef,
      });
      const history = listAthleteMLRegistryHistory({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        limit: 8,
      });

      return NextResponse.json(
        {
          success: true,
          queued: true,
          environment: { mode: scope.env, dataClass: scope.dataClass },
          jobId: queuedJob.jobId,
          deduped: queuedJob.deduplicated,
          lifecycleStatus: queuedJob.lifecycleStatus,
          bundle,
          history,
        },
        { status: 202, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const outcome = evaluateAndPersistAthleteMLPipeline({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: rawRef,
      forceRecompute,
    });

    const history = listAthleteMLRegistryHistory({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 8,
    });

    return NextResponse.json(
      {
        success: true,
        queued: false,
        environment: { mode: scope.env, dataClass: scope.dataClass },
        jobId: outcome.jobId,
        deduped: outcome.deduped,
        bundle: outcome.bundle,
        history,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
