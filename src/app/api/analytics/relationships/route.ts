import { NextRequest, NextResponse } from 'next/server';
import { getPerformanceRelationships } from '@/services/analytics/performance-relationships';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import type { CricketContextFilter } from '@/services/analytics/cricket-performance';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import { enqueueBackgroundJob, scheduleBackgroundWorkerDrain } from '@/services/intelligence';
import {
  evaluateAndPersistRelationshipKB,
  getContextualRelationshipBundle,
} from '@/services/relationships';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/analytics/relationships', request, async () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rawMin = sp.get('minSamples');
    let minRequiredSampleSize: number | undefined;
    if (rawMin !== null && rawMin !== '') {
      const n = Number(rawMin);
      if (!Number.isInteger(n) || n < 3 || n > 50) {
        throw new ValidationAppError(`Invalid minSamples '${rawMin}'. Expected integer 3-50.`);
      }
      minRequiredSampleSize = n;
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

    const categoryFilter = sp.get('category')?.trim();
    const categoryCodeFilter = sp.get('categoryCode')?.trim().toUpperCase();
    const rawEffective = sp.get('effectiveAt')?.trim() || undefined;
    if (rawEffective && !isValidCalendarDate(rawEffective)) {
      throw new ValidationAppError('Invalid effectiveAt format. Expected YYYY-MM-DD.');
    }
    const includeExploratoryLags = sp.get('includeExploratoryLags') !== 'false';
    const includeMultivariable = sp.get('includeMultivariable') !== 'false';
    const includeHistory = sp.get('includeHistory') !== 'false';

    const result = await getPerformanceRelationships({
      env: scope.env,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: scope.referenceDate,
      windowDays: scope.windowDays,
      minRequiredSampleSize,
      cricketFilter,
    });

    const filteredRelationships = categoryFilter
      ? result.report.relationships.filter((r) => r.category === categoryFilter)
      : result.report.relationships;

    const contextualIntelligence = getContextualRelationshipBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: rawEffective || scope.referenceDate,
      cricketFilter,
      includeExploratoryLags,
      includeMultivariable,
      includeHistory,
    });

    if (categoryCodeFilter) {
      contextualIntelligence.evaluations = contextualIntelligence.evaluations.filter(
        (ev) => ev.categoryCode === categoryCodeFilter
      );
      contextualIntelligence.prioritizedFindings = contextualIntelligence.prioritizedFindings.filter(
        (ev) => ev.categoryCode === categoryCodeFilter
      );
    }

    return NextResponse.json(
      {
        success: true,
        service: 'performance_relationship_engine',
        athleteId: result.athleteId,
        dataClass: result.dataClass,
        data: {
          ...result.report,
          relationships: filteredRelationships,
          contextualIntelligence,
        },
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/analytics/relationships', request, async () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'relationships:write',
      key: `${scope.user.id}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.trigger,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;
    const body = parsed.body;

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : 'evaluate';
    if (action !== 'evaluate') {
      throw new ValidationAppError("Invalid action. Expected 'evaluate'.");
    }

    const rawEffective =
      typeof body.effectiveAt === 'string' && body.effectiveAt.trim()
        ? body.effectiveAt.trim()
        : undefined;
    if (rawEffective && !isValidCalendarDate(rawEffective)) {
      throw new ValidationAppError('Invalid effectiveAt format. Expected YYYY-MM-DD.');
    }

    const force = body.force === true;
    const runAsync = body.async === true;

    if (runAsync) {
      const queued = enqueueBackgroundJob({
        jobKind: 'relationship_eval',
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: rawEffective,
        forceNew: force,
      });
      scheduleBackgroundWorkerDrain({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      return NextResponse.json(
        {
          success: true,
          mode: 'queued',
          job: queued,
        },
        { status: 202, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const evaluated = evaluateAndPersistRelationshipKB({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: rawEffective,
      force,
    });

    return NextResponse.json(
      {
        success: true,
        mode: 'synchronous',
        jobId: evaluated.jobId,
        deduped: evaluated.deduped,
        snapshot: evaluated.snapshot,
        contextualIntelligence: evaluated.bundle,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
