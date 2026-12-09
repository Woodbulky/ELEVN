import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { attachSessionCookie } from '@/lib/auth/session';
import { registerUserAccount } from '@/lib/auth/service';

export const dynamic = 'force-dynamic';

function extractClientRateKey(request: NextRequest, email: unknown): string {
  const fwd = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
  const normEmail = typeof email === 'string' ? email.trim().toLowerCase().slice(0, 80) : 'none';
  return `${fwd}:${normEmail}`;
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/auth/register', request, async () => {
    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;

    const rl = consumePersistentRateLimit({
      bucket: 'auth:register',
      key: extractClientRateKey(request, parsed.body.email),
      ...INTELLIGENCE_RATE_LIMITS.auth,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const res = registerUserAccount(parsed.body, {
      userAgent: request.headers.get('user-agent'),
    });
    if (!res.ok) {
      return NextResponse.json(
        {
          success: false,
          error: res.error,
          category: res.status === 409 ? 'CONFLICT' : 'VALIDATION_ERROR',
        },
        { status: res.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = NextResponse.json(
      {
        success: true,
        user: res.user,
        claimedLegacyAthlete: res.claimedLegacyAthlete,
        onboardingStatus: res.onboardingStatus,
      },
      { status: 201, headers: { 'Cache-Control': 'no-store' } }
    );
    return attachSessionCookie(response, request, res.cookieValue);
  });
}
