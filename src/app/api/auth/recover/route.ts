import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { requestPasswordReset, resetPasswordWithToken } from '@/lib/auth/service';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  return withObservedApi('/api/auth/recover', request, async () => {
    const parsed = await parseJsonRequestBody(request);
    if (!parsed.ok) return parsed.response;

    const fwd = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const rl = consumePersistentRateLimit({
      bucket: 'auth:recover',
      key: fwd,
      ...INTELLIGENCE_RATE_LIMITS.auth,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    const action =
      typeof parsed.body.action === 'string' ? parsed.body.action.trim().toLowerCase() : 'request';

    if (action === 'request') {
      const res = requestPasswordReset(parsed.body);
      if (!res.ok) {
        return NextResponse.json(
          { success: false, error: res.error, category: 'VALIDATION_ERROR' },
          { status: res.status, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      // Never return _serverToken over HTTP JSON
      return NextResponse.json(
        { success: true, message: res.message },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'reset') {
      const res = resetPasswordWithToken(parsed.body);
      if (!res.ok) {
        return NextResponse.json(
          { success: false, error: res.error, category: 'VALIDATION_ERROR' },
          { status: res.status, headers: { 'Cache-Control': 'no-store' } }
        );
      }
      return NextResponse.json(
        { success: true, message: res.message },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: "Invalid action. Expected 'request' or 'reset'.",
        category: 'VALIDATION_ERROR',
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
