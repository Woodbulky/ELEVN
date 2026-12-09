import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { getAuthenticatedUserFromRequest, unauthorizedApiResponse } from '@/lib/auth/session';
import { changeUserPassword } from '@/lib/auth/service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  return withObservedApi('/api/auth/password', request, async () => {
    const user = getAuthenticatedUserFromRequest(request);
    if (!user) return unauthorizedApiResponse();

    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;

    const rl = consumePersistentRateLimit({
      bucket: 'auth:password',
      key: user.id,
      ...INTELLIGENCE_RATE_LIMITS.auth,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const res = changeUserPassword(user.id, user.sessionId, parsed.body);
    if (!res.ok) {
      return NextResponse.json(
        {
          success: false,
          error: res.error,
          category: res.status === 401 ? 'AUTHENTICATION_ERROR' : 'VALIDATION_ERROR',
        },
        { status: res.status, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { success: true, message: res.message },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
