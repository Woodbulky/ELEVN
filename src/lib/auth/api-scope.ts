import { NextRequest, NextResponse } from 'next/server';
import { parseCommonAnalyticsQuery } from '@/services/analytics/api-helpers';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import { DEMO_ATHLETE_ID, ENV_COOKIE_NAME } from '@/lib/environment-constants';
import { isDemoModeAllowed } from '@/lib/env';
import { logger } from '@/lib/errors/logger';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from './session';
import type { AuthenticatedUserView } from './service';

export type ApiResolvedScope =
  | {
      ok: true;
      user: AuthenticatedUserView;
      athleteId: string;
      dataClass: 'REAL' | 'DEMO';
      env: 'real' | 'demo';
      referenceDate?: string;
      windowDays?: number;
    }
  | { ok: false; response: NextResponse };

/**
 * Canonical REST API auth + isolation resolver:
 * 1. Verifies valid HMAC-signed & active SQLite session cookie (HTTP 401 if missing/expired/revoked).
 * 2. Enforces strict REAL/DEMO isolation (HTTP 403 on TEST/UNKNOWN, HTTP 400 on unrecognized/conflicting values).
 * 3. Never accepts client-supplied athleteId; binds REAL strictly to `user.athleteId` and DEMO to `demo-athlete-001`.
 */
export function resolveAuthenticatedApiScope(
  request: NextRequest,
  body?: Record<string, unknown>
): ApiResolvedScope {
  const user = getAuthenticatedUserFromRequest(request);
  if (!user) {
    return { ok: false, response: unauthorizedApiResponse() };
  }

  const common = parseCommonAnalyticsQuery(request.nextUrl.searchParams);
  if (!common.ok) return common;

  const bodyDataClass = typeof body?.dataClass === 'string' ? body.dataClass.trim() : undefined;
  if (bodyDataClass) {
    const upper = bodyDataClass.toUpperCase();
    if (upper === 'TEST' || upper === 'UNKNOWN') {
      logger.warn('auth.scope.forbidden', 'Analytics API blocked forbidden dataClass in request body', {
        category: 'AUTHORIZATION_ERROR',
        context: { userId: user.id, attemptedDataClass: upper },
      });
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Analytics isolation violation: data_class '${bodyDataClass}' is excluded from analytics.`,
            category: 'AUTHORIZATION_ERROR',
          },
          { status: 403, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    if (upper !== 'REAL' && upper !== 'DEMO') {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid dataClass '${bodyDataClass}'. Expected 'REAL' or 'DEMO'.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
  }

  const bodyEnv = typeof body?.env === 'string' ? body.env.trim().toLowerCase() : undefined;
  if (bodyEnv && bodyEnv !== 'real' && bodyEnv !== 'demo') {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: `Invalid env '${bodyEnv}'. Expected 'real' or 'demo'.`,
          category: 'VALIDATION_ERROR',
        },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  if (bodyDataClass && bodyEnv) {
    const expected = bodyDataClass.toUpperCase() === 'DEMO' ? 'demo' : 'real';
    if (bodyEnv !== expected) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Conflicting scope parameters: env='${bodyEnv}' conflicts with dataClass='${bodyDataClass}'.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
  }

  let referenceDate = common.referenceDate;
  if (typeof body?.referenceDate === 'string' && body.referenceDate.trim() !== '') {
    const candidate = body.referenceDate.trim();
    if (!isValidCalendarDate(candidate)) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            success: false,
            error: `Invalid referenceDate '${body.referenceDate}'. Expected YYYY-MM-DD.`,
            category: 'VALIDATION_ERROR',
          },
          { status: 400, headers: { 'Cache-Control': 'no-store' } }
        ),
      };
    }
    referenceDate = candidate;
  }

  const cookieEnv = request.cookies.get(ENV_COOKIE_NAME)?.value === 'demo' ? 'demo' : 'real';
  const env: 'real' | 'demo' =
    common.env ??
    (bodyEnv as 'real' | 'demo' | undefined) ??
    (bodyDataClass ? (bodyDataClass.toUpperCase() === 'DEMO' ? 'demo' : 'real') : undefined) ??
    cookieEnv;

  if (env === 'demo' && !isDemoModeAllowed()) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: 'Demo sandbox mode is disabled in this environment.',
          category: 'AUTHORIZATION_ERROR',
        },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  return {
    ok: true,
    user,
    athleteId: env === 'demo' ? DEMO_ATHLETE_ID : user.athleteId,
    dataClass: env === 'demo' ? 'DEMO' : 'REAL',
    env,
    referenceDate,
    windowDays: common.windowDays,
  };
}
