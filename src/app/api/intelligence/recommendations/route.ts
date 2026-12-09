import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq } from 'drizzle-orm';
import { getDb, schema } from '@/lib/db';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from '@/lib/auth/session';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import { recommendationFeedbackSchema } from '@/lib/validation/schemas';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import {
  evaluateDecisionSupportBundle,
  type RecommendationFeedbackCategory,
} from '@/services/decisions';
import {
  evaluateAndPersistDecisionBundle,
  generateDailyRecommendation,
  generateImmediateRecommendation,
  generateWeeklyRecommendation,
  listStructuredRecommendations,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence';
import {
  RECOMMENDATION_STATUSES,
  type RecommendationStatus,
  type RecommendationType,
} from '@/types';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/intelligence/recommendations', request, () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rawType = sp.get('type')?.trim().toLowerCase();
    let recType: RecommendationType | undefined;
    if (rawType) {
      if (rawType !== 'immediate' && rawType !== 'daily' && rawType !== 'weekly') {
        throw new ValidationAppError(
          `Invalid type '${rawType}'. Expected immediate, daily, or weekly.`
        );
      }
      recType = rawType;
    }

    const rawStatus = sp.get('status')?.trim().toLowerCase();
    let recStatus: RecommendationStatus | undefined;
    if (rawStatus) {
      if (!(RECOMMENDATION_STATUSES as readonly string[]).includes(rawStatus)) {
        throw new ValidationAppError(
          `Invalid status '${rawStatus}'. Expected new, accepted, dismissed, in_progress, completed, or deferred.`
        );
      }
      recStatus = rawStatus as RecommendationStatus;
    }

    const rawLimit = sp.get('limit');
    const limit = rawLimit ? Number(rawLimit) : 40;
    if (rawLimit && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      throw new ValidationAppError(`Invalid limit '${rawLimit}'. Expected integer 1-100.`);
    }

    const recommendations = listStructuredRecommendations({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      recommendationType: recType,
      status: recStatus,
      limit,
    });

    const includeDecisionSupport = sp.get('includeBundle') !== '0';
    const decisionSupport = includeDecisionSupport
      ? evaluateDecisionSupportBundle({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          effectiveAt: scope.referenceDate,
        })
      : undefined;

    return NextResponse.json(
      {
        success: true,
        scope: {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          env: scope.env,
        },
        recommendations,
        decisionSupport,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/intelligence/recommendations', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:rec-api',
      key: `${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const rawType = typeof body.type === 'string' ? body.type.trim().toLowerCase() : '';
    if (
      rawType !== 'immediate' &&
      rawType !== 'daily' &&
      rawType !== 'weekly' &&
      rawType !== 'decision_audit'
    ) {
      throw new ValidationAppError(
        "Invalid recommendation type. Expected 'immediate', 'daily', 'weekly', or 'decision_audit'."
      );
    }

    if (rawType === 'decision_audit') {
      const result = evaluateAndPersistDecisionBundle({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
        persistTopN: body.persistTopN === 0 ? 0 : 2,
      });
      return NextResponse.json(
        {
          success: true,
          type: 'decision_audit',
          bundle: result.bundle,
          persistedRecommendations: result.persistedRecommendations,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (rawType === 'daily') {
      const outcome = await generateDailyRecommendation({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json(
        { success: true, type: 'daily', outcome },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (rawType === 'weekly') {
      const outcome = await generateWeeklyRecommendation({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
      });
      return NextResponse.json(
        { success: true, type: 'weekly', outcome },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // Immediate
    const rawTarget = body.target;
    if (rawTarget !== undefined && rawTarget !== null && rawTarget !== 'match' && rawTarget !== 'training') {
      throw new ValidationAppError("Invalid target. Expected 'match' or 'training'.");
    }

    const db = getDb();
    let target: 'match' | 'training' | null =
      rawTarget === 'training' ? 'training' : rawTarget === 'match' ? 'match' : null;
    let entityId = typeof body.entityId === 'string' ? body.entityId.trim() : '';
    let date = scope.referenceDate || '';
    let activityHint: string | null = null;

    if (!entityId) {
      const latestMatch = db
        .select()
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.athleteId, scope.athleteId),
            eq(schema.matches.dataClass, scope.dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .orderBy(desc(schema.matches.date), desc(schema.matches.createdAt))
        .get();

      const latestSess = db
        .select()
        .from(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.athleteId, scope.athleteId),
            eq(schema.activitySessions.dataClass, scope.dataClass),
            eq(schema.activitySessions.recordStatus, 'active')
          )
        )
        .orderBy(desc(schema.activitySessions.date), desc(schema.activitySessions.createdAt))
        .get();

      if (!latestMatch && !latestSess) {
        return NextResponse.json(
          {
            success: true,
            type: 'immediate',
            outcome: {
              generated: false,
              suppressedReason: 'insufficient_evidence',
              recommendationId: null,
              recommendation: null,
              feedbackContextApplied: ['No matches or training sessions logged yet.'],
            },
          },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const useMatch = latestMatch && (!latestSess || latestMatch.date >= latestSess.date);
      target = useMatch ? 'match' : 'training';
      entityId = useMatch ? latestMatch!.id : latestSess!.id;
      date = useMatch ? latestMatch!.date : latestSess!.date;
      activityHint = useMatch ? latestMatch!.format : latestSess!.activityType;
    } else {
      const allowMatch = !target || target === 'match';
      const allowTraining = !target || target === 'training';

      const m = allowMatch
        ? db
            .select()
            .from(schema.matches)
            .where(
              and(
                eq(schema.matches.id, entityId),
                eq(schema.matches.athleteId, scope.athleteId),
                eq(schema.matches.dataClass, scope.dataClass),
                eq(schema.matches.recordStatus, 'active')
              )
            )
            .get()
        : undefined;

      if (m) {
        target = 'match';
        date = date || m.date;
        activityHint = m.format;
      } else {
        const s = allowTraining
          ? db
              .select()
              .from(schema.activitySessions)
              .where(
                and(
                  eq(schema.activitySessions.id, entityId),
                  eq(schema.activitySessions.athleteId, scope.athleteId),
                  eq(schema.activitySessions.dataClass, scope.dataClass),
                  eq(schema.activitySessions.recordStatus, 'active')
                )
              )
              .get()
          : undefined;
        if (!s) {
          return NextResponse.json(
            {
              success: false,
              error: `Entity '${entityId}' not found in active scope.`,
              category: 'NOT_FOUND',
            },
            { status: 404, headers: { 'Cache-Control': 'no-store' } }
          );
        }
        target = 'training';
        date = date || s.date;
        activityHint = s.activityType;
      }
    }

    const outcome = await generateImmediateRecommendation({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      target: target === 'training' ? 'training' : 'match',
      entityId,
      date: date || new Date().toISOString().slice(0, 10),
      activityHint,
      db,
    });
    return NextResponse.json(
      { success: true, type: 'immediate', outcome },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function PATCH(request: NextRequest) {
  return withObservedApi('/api/intelligence/recommendations', request, async () => {
    if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const rawStatus =
      typeof body.status === 'string' ? body.status.trim().toLowerCase() : body.status;
    const parsed = recommendationFeedbackSchema.safeParse({
      recommendationId: body.recommendationId,
      status: rawStatus,
      userFeedbackNote: body.userFeedbackNote,
      expectedUpdatedAt: body.expectedUpdatedAt,
      feedbackCategory: body.feedbackCategory,
      selectedAlternativeId: body.selectedAlternativeId,
      deferredUntil: body.deferredUntil,
    });
    if (!parsed.success) {
      throw new ValidationAppError(
        parsed.error.issues[0]?.message || 'Invalid recommendation status update payload.'
      );
    }

    const updated = updateRecommendationStatusAndFeedback({
      recommendationId: parsed.data.recommendationId,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      status: parsed.data.status as RecommendationStatus,
      userFeedbackNote: parsed.data.userFeedbackNote ?? undefined,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
      feedbackCategory: parsed.data.feedbackCategory as RecommendationFeedbackCategory | null | undefined,
      selectedAlternativeId: parsed.data.selectedAlternativeId,
      deferredUntil: parsed.data.deferredUntil,
    });

    return NextResponse.json(
      { success: true, recommendation: updated },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
