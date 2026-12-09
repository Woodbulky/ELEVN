import { NextRequest, NextResponse } from 'next/server';
import { ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { parseJsonRequestBody, verifySameOriginMutation } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import {
  actionImplementationSchema,
  learningPreferenceResetSchema,
  perceivedUsefulnessSchema,
  reviewDecisionConfirmationSchema,
} from '@/lib/validation/schemas';
import {
  confirmRecommendationReviewDecision,
  evaluateAndPersistOutcomeSnapshots,
  getOutcomeIntelligenceBundle,
  listHistoricalOutcomeSnapshots,
  recordActionImplementation,
  recordPerceivedUsefulnessFeedback,
  resetAthleteLearningPreferences,
} from '@/services/outcomes';
import { getDb, resolveSqliteClient } from '@/lib/db';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/intelligence/outcomes', request, () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const sp = request.nextUrl.searchParams;
    const includeHistory = sp.get('includeHistory') === '1';
    const recommendationId = sp.get('recommendationId')?.trim() || undefined;
    const rawLimit = sp.get('limit');
    const limit = rawLimit ? Number(rawLimit) : 40;
    if (rawLimit && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
      throw new ValidationAppError('Invalid limit. Expected integer 1-100.');
    }

    const bundle = getOutcomeIntelligenceBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: scope.referenceDate,
    });

    const history = includeHistory
      ? listHistoricalOutcomeSnapshots({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          recommendationId,
          limit,
        })
      : undefined;

    return NextResponse.json(
      {
        success: true,
        scope: {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          env: scope.env,
          referenceDate: scope.referenceDate,
        },
        bundle,
        ...(history ? { history } : {}),
      },
      { status: 200 }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/intelligence/outcomes', request, async () => {
    const originBlocked = verifySameOriginMutation(request);
    if (originBlocked) return originBlocked;

    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'intelligence_outcomes',
      key: `${scope.user.id}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      return rateLimitErrorResponse(rl.retryAfterSeconds);
    }

    const bodyResult = await parseJsonRequestBody(request);
    if (!bodyResult.ok) return bodyResult.response;
    const rawBody = bodyResult.body;

    const action = (rawBody as { action?: unknown }).action;

    if (action === 'record_implementation') {
      const parsed = actionImplementationSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid action implementation payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      const outcome = recordActionImplementation({
        ...parsed.data,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, outcome }, { status: 200 });
    }

    if (action === 'submit_feedback') {
      const parsed = perceivedUsefulnessSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid perceived usefulness feedback payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      const outcome = recordPerceivedUsefulnessFeedback({
        ...parsed.data,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, outcome }, { status: 200 });
    }

    if (action === 'confirm_review') {
      const parsed = reviewDecisionConfirmationSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid review decision confirmation payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      const outcome = confirmRecommendationReviewDecision({
        ...parsed.data,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, outcome }, { status: 200 });
    }

    if (action === 'evaluate_outcomes') {
      const result = evaluateAndPersistOutcomeSnapshots({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
        force: Boolean((rawBody as { force?: unknown }).force),
      });
      return NextResponse.json({ success: true, ...result }, { status: 200 });
    }

    if (action === 'reset_learning') {
      const parsed = learningPreferenceResetSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('confirmReset: true is required to reset learned preferences.');
      }
      const db = getDb();
      const sqlite = resolveSqliteClient(db);
      const reset = resetAthleteLearningPreferences({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        db,
        sqlite,
      });
      const bundle = getOutcomeIntelligenceBundle({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, reset, bundle }, { status: 200 });
    }

    throw new ValidationAppError(
      'Invalid action. Expected record_implementation, submit_feedback, confirm_review, evaluate_outcomes, or reset_learning.'
    );
  });
}
