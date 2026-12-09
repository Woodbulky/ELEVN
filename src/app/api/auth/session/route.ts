import { NextRequest, NextResponse } from 'next/server';
import { withObservedApi } from '@/lib/errors/request-context';
import { getAuthenticatedUserFromRequest } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  return withObservedApi('/api/auth/session', request, () => {
    const user = getAuthenticatedUserFromRequest(request);
    if (!user) {
      return NextResponse.json(
        { success: true, authenticated: false, user: null },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }
    return NextResponse.json(
      { success: true, authenticated: true, user },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}
