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
  captureLongitudinalSnapshot,
  getLongitudinalAthleteModel,
  listLongitudinalSnapshots,
  saveDevelopmentPhaseNote,
  type LongitudinalTimescaleId,
} from '@/services/longitudinal';

export const dynamic = 'force-dynamic';

const VALID_TIMESCALES = new Set<LongitudinalTimescaleId>([
  '7d',
  '14d',
  '28d',
  '30d',
  '90d',
  '6m',
  '12m',
  'all',
]);

export async function GET(request: NextRequest) {
  return withObservedApi('/api/longitudinal', request, () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const sp = request.nextUrl.searchParams;
    const rawEffective = sp.get('effectiveAt')?.trim() || undefined;
    if (rawEffective && !isValidCalendarDate(rawEffective)) {
      throw new ValidationAppError('Invalid effectiveAt format. Expected YYYY-MM-DD.');
    }

    const rawScale = sp.get('timescale')?.trim() || '90d';
    if (!VALID_TIMESCALES.has(rawScale as LongitudinalTimescaleId)) {
      throw new ValidationAppError('Invalid timescale parameter.');
    }

    const rawMode = sp.get('mode')?.trim() || 'auto';
    if (rawMode !== 'auto' && rawMode !== 'as_known_snapshot' && rawMode !== 'retrospective') {
      throw new ValidationAppError('Invalid mode. Expected auto, as_known_snapshot, or retrospective.');
    }

    const state = getLongitudinalAthleteModel({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: rawEffective,
      timescale: rawScale as LongitudinalTimescaleId,
      mode: rawMode,
    });
    const snapshots = listLongitudinalSnapshots({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 10,
    });

    return NextResponse.json(
      {
        success: true,
        environment: { mode: scope.env, dataClass: scope.dataClass },
        state,
        snapshots,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/longitudinal', request, async () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'longitudinal:write',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.trigger,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'snapshot';

    if (action === 'phase_note') {
      const phaseId = typeof body.phaseId === 'string' ? body.phaseId.trim() : '';
      const note = typeof body.note === 'string' ? body.note : '';
      const saved = saveDevelopmentPhaseNote({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        phaseId,
        note,
      });
      const state = getLongitudinalAthleteModel({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      return NextResponse.json(
        {
          success: true,
          action,
          saved,
          state,
        },
        { headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action !== 'snapshot') {
      throw new ValidationAppError("Invalid action. Expected 'snapshot' or 'phase_note'.");
    }

    const rawEffective =
      typeof body.effectiveAt === 'string' && body.effectiveAt.trim()
        ? body.effectiveAt.trim()
        : undefined;
    if (rawEffective && !isValidCalendarDate(rawEffective)) {
      throw new ValidationAppError('Invalid effectiveAt format. Expected YYYY-MM-DD.');
    }

    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 120)
        : 'manual_review';
    const force = body.force === true;
    const runAsync = body.async === true;

    if (runAsync) {
      const job = enqueueBackgroundJob({
        jobKind: 'longitudinal_refresh',
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: rawEffective,
        changedHint: reason,
        forceNew: force,
      });
      scheduleBackgroundWorkerDrain({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      const state = getLongitudinalAthleteModel({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: rawEffective,
      });
      const snapshots = listLongitudinalSnapshots({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        limit: 10,
      });
      return NextResponse.json(
        {
          success: true,
          queued: true,
          jobId: job.jobId,
          deduped: job.deduplicated,
          lifecycleStatus: job.lifecycleStatus,
          state,
          snapshots,
        },
        { status: 202, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const captured = captureLongitudinalSnapshot({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: rawEffective,
      reason,
      force,
    });
    const snapshots = listLongitudinalSnapshots({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 10,
    });

    return NextResponse.json(
      {
        success: true,
        queued: false,
        jobId: captured.jobId,
        deduped: captured.deduped,
        snapshot: captured.snapshot,
        state: captured.state,
        snapshots,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
