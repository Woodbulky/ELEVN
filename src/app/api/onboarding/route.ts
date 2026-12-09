import { NextRequest, NextResponse } from 'next/server';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from '@/lib/auth/session';
import { apiErrorResponse } from '@/lib/errors/normalize';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import {
  completeOnboardingForScope,
  dismissGuidanceForScope,
  getOnboardingStateForScope,
  saveOnboardingStepForScope,
} from '@/services/onboarding/onboarding-service';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/onboarding', request, async () => {
    try {
      const scope = resolveAuthenticatedApiScope(request);
      if (!scope.ok) return scope.response;

      const state = getOnboardingStateForScope({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        userId: scope.user.id,
      });
      return NextResponse.json(
        { success: true, data: state },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    } catch (error) {
      return apiErrorResponse(error, {
        operation: 'API GET /api/onboarding',
        fallbackMessage: 'Failed to load onboarding state.',
      });
    }
  });
}

export async function PATCH(request: NextRequest) {
  return withObservedApi('/api/onboarding', request, async () => {
    try {
      if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
      const parsed = await parseJsonRequestBody(request);
      if (!parsed.ok) return parsed.response;

      const scope = resolveAuthenticatedApiScope(request, parsed.body);
      if (!scope.ok) return scope.response;

      const rl = consumePersistentRateLimit({
        bucket: 'onboarding:write',
        key: `${scope.user.id}:${scope.athleteId}`,
        ...INTELLIGENCE_RATE_LIMITS.onboarding,
      });
      if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

      if (parsed.body.action === 'dismiss_guidance') {
        const state = dismissGuidanceForScope({
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          userId: scope.user.id,
        });
        return NextResponse.json(
          { success: true, data: state },
          { status: 200, headers: { 'Cache-Control': 'no-store' } }
        );
      }

      const state = saveOnboardingStepForScope(
        {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          userId: scope.user.id,
        },
        parsed.body
      );
      return NextResponse.json(
        { success: true, data: state },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    } catch (error) {
      return apiErrorResponse(error, {
        operation: 'API PATCH /api/onboarding',
        fallbackMessage: 'Failed to save onboarding step.',
      });
    }
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/onboarding', request, async () => {
    try {
      if (!getAuthenticatedUserFromRequest(request)) return unauthorizedApiResponse();
      const parsed = await parseJsonRequestBody(request);
      if (!parsed.ok) return parsed.response;

      const scope = resolveAuthenticatedApiScope(request, parsed.body);
      if (!scope.ok) return scope.response;

      const rl = consumePersistentRateLimit({
        bucket: 'onboarding:complete',
        key: `${scope.user.id}:${scope.athleteId}`,
        ...INTELLIGENCE_RATE_LIMITS.onboarding,
      });
      if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

      const state = completeOnboardingForScope(
        {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          userId: scope.user.id,
        },
        parsed.body
      );
      return NextResponse.json(
        { success: true, data: state },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    } catch (error) {
      return apiErrorResponse(error, {
        operation: 'API POST /api/onboarding',
        fallbackMessage: 'Failed to complete onboarding.',
      });
    }
  });
}
