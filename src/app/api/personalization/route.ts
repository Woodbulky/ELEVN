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
  athleteMemoryActionSchema,
  inferredPreferenceDecisionSchema,
  isValidCalendarDate,
  personalizationPreferencesPatchSchema,
  personalizationResetSchema,
  roleTransitionConfirmationSchema,
} from '@/lib/validation/schemas';
import {
  buildUnifiedAthleteIntelligenceProfile,
  confirmAthleteRoleTransition,
  getAthleteRoleAtDate,
  manageAthleteMemoryItem,
  manageInferredPreferenceDecision,
  PERSONALIZATION_PRIORITY_HIERARCHY,
  resetAthletePersonalizationPreferences,
  saveAthleteExplicitPreferences,
} from '@/services/personalization';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/personalization', request, () => {
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const sp = request.nextUrl.searchParams;
    const roleAtDate = sp.get('roleAtDate')?.trim();
    if (roleAtDate && !isValidCalendarDate(roleAtDate)) {
      throw new ValidationAppError('Invalid roleAtDate query parameter; expected YYYY-MM-DD.');
    }

    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      effectiveAt: scope.referenceDate,
    });

    const historicalRoleAtDate = roleAtDate
      ? getAthleteRoleAtDate(
          profile.identityContext.roleHistory,
          profile.identityContext.currentCompetitiveRole,
          roleAtDate
        )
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
        priorityHierarchy: PERSONALIZATION_PRIORITY_HIERARCHY,
        profile,
        ...(historicalRoleAtDate ? { historicalRoleAtDate } : {}),
      },
      { status: 200 }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/personalization', request, async () => {
    const originBlocked = verifySameOriginMutation(request);
    if (originBlocked) return originBlocked;

    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'personalization_profile',
      key: `${scope.user.id}:${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.onboarding,
    });
    if (!rl.allowed) {
      return rateLimitErrorResponse(rl.retryAfterSeconds);
    }

    const bodyRes = await parseJsonRequestBody(request);
    if (!bodyRes.ok) return bodyRes.response;
    const rawBody = bodyRes.body;
    const action = rawBody.action;

    if (action === 'update_preferences') {
      const parsed = personalizationPreferencesPatchSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid personalization preference update payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      saveAthleteExplicitPreferences({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        patch: parsed.data,
      });
      const profile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, profile }, { status: 200 });
    }

    if (action === 'confirm_role') {
      const parsed = roleTransitionConfirmationSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid role transition confirmation payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      confirmAthleteRoleTransition({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        ...parsed.data,
      });
      const profile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, profile }, { status: 200 });
    }

    if (action === 'manage_memory') {
      const parsed = athleteMemoryActionSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid athlete memory operation payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      manageAthleteMemoryItem({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        action: parsed.data.memoryAction,
        memoryId: parsed.data.memoryId,
        category: parsed.data.category,
        statement: parsed.data.statement,
        expiresAt: parsed.data.expiresAt,
      });
      const profile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, profile }, { status: 200 });
    }

    if (action === 'review_inferred') {
      const parsed = inferredPreferenceDecisionSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('Invalid inferred preference confirmation payload.', {
          fieldErrors: parsed.error.flatten().fieldErrors as Record<string, string[]>,
        });
      }
      manageInferredPreferenceDecision({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        ...parsed.data,
      });
      const profile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, profile }, { status: 200 });
    }

    if (action === 'reset_preferences') {
      const parsed = personalizationResetSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new ValidationAppError('confirmReset: true is required to reset personalization.');
      }
      resetAthletePersonalizationPreferences({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        clearOptionalMemories: parsed.data.clearOptionalMemories,
      });
      const profile = buildUnifiedAthleteIntelligenceProfile({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        effectiveAt: scope.referenceDate,
      });
      return NextResponse.json({ success: true, profile }, { status: 200 });
    }

    throw new ValidationAppError(
      'Invalid action. Expected update_preferences, confirm_role, manage_memory, review_inferred, or reset_preferences.'
    );
  });
}
