import { NextRequest, NextResponse } from 'next/server';
import { apiErrorResponse } from '@/lib/errors/normalize';
import { withObservedApi } from '@/lib/errors/request-context';
import { verifySameOriginMutation } from '@/lib/security/http-guards';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { clearSessionCookieOnResponse } from '@/lib/auth/session';
import { revokeSessionByCookie } from '@/lib/auth/service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  return withObservedApi('/api/auth/logout', request, async () => {
    try {
      const originErr = verifySameOriginMutation(request);
      if (originErr) return originErr;

      const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
      revokeSessionByCookie(rawCookie);

      const response = NextResponse.json(
        { success: true },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
      return clearSessionCookieOnResponse(response, request);
    } catch (error) {
      // Still clear client session cookie while accurately surfacing server revocation failure
      const errRes = apiErrorResponse(error, {
        operation: 'API /api/auth/logout POST',
        fallbackMessage: 'Session cookie cleared, but server session revocation failed.',
      });
      return clearSessionCookieOnResponse(errRes, request);
    }
  });
}
