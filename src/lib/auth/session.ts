import { cache } from 'react';
import { cookies, headers } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { DatabaseAppError, isAppError } from '@/lib/errors/categories';
import { isHttpsCookieForced } from '@/lib/env';
import { logger } from '@/lib/errors/logger';
import { classifySqliteError } from '@/lib/errors/normalize';
import { SESSION_COOKIE_NAME, SESSION_TTL_SECONDS } from './constants';
import {
  AuthenticationError,
  resolveAuthenticatedSession,
  type AuthenticatedUserView,
  type AuthServiceDeps,
} from './service';

export function isHttpsRequest(headersObj?: { get(name: string): string | null }): boolean {
  if (isHttpsCookieForced()) return true;
  if (!headersObj) return false;
  const proto = headersObj.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return proto === 'https';
}

async function readAuthenticatedUserFromCookiesUncached(
  deps?: AuthServiceDeps
): Promise<AuthenticatedUserView | null> {
  let rawCookie: string | undefined;
  try {
    const cookieStore = await cookies();
    rawCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  } catch {
    // Expected outside an active Next.js request scope (e.g., direct server action calls in tests)
    return null;
  }

  if (!rawCookie) return null;

  try {
    return resolveAuthenticatedSession(rawCookie, deps);
  } catch (err) {
    const mapped = classifySqliteError(err);
    if (mapped || (isAppError(err) && err.category === 'DATABASE_ERROR')) {
      logger.error('auth.getAuthenticatedUserFromCookies', err instanceof Error ? err.message : 'Session DB failure', {
        category: 'DATABASE_ERROR',
      });
      throw mapped ?? err;
    }
    logger.warn('auth.getAuthenticatedUserFromCookies', err instanceof Error ? err.message : 'Session lookup failed', {
      category: 'AUTHENTICATION_ERROR',
    });
    return null;
  }
}

const getAuthenticatedUserFromCookiesCached = cache(() =>
  readAuthenticatedUserFromCookiesUncached()
);

export async function getAuthenticatedUserFromCookies(
  deps?: AuthServiceDeps
): Promise<AuthenticatedUserView | null> {
  if (deps !== undefined) {
    return readAuthenticatedUserFromCookiesUncached(deps);
  }
  return getAuthenticatedUserFromCookiesCached();
}

export function getAuthenticatedUserFromRequest(
  request: NextRequest,
  deps?: AuthServiceDeps
): AuthenticatedUserView | null {
  const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!rawCookie) return null;
  try {
    const user = resolveAuthenticatedSession(rawCookie, deps);
    if (!user) {
      logger.debug('auth.session.invalid', 'Session cookie invalid, expired, or revoked');
    }
    return user;
  } catch (err) {
    const mapped = classifySqliteError(err);
    if (mapped || (isAppError(err) && err.category === 'DATABASE_ERROR')) {
      logger.error('auth.getAuthenticatedUserFromRequest', err instanceof Error ? err.message : 'Session DB failure', {
        category: 'DATABASE_ERROR',
        error: err,
      });
      throw mapped ?? (err instanceof DatabaseAppError ? err : new DatabaseAppError('Session store temporarily unavailable.'));
    }
    return null;
  }
}

export async function requireAuthenticatedUser(
  deps?: AuthServiceDeps
): Promise<AuthenticatedUserView> {
  const user = await getAuthenticatedUserFromCookies(deps);
  if (!user) {
    throw new AuthenticationError('Authentication required.');
  }
  return user;
}

export function unauthorizedApiResponse(message = 'Authentication required.'): NextResponse {
  return NextResponse.json(
    { success: false, error: message },
    {
      status: 401,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}

export function forbiddenApiResponse(message = 'Administrator access required.'): NextResponse {
  return NextResponse.json(
    { success: false, error: message },
    {
      status: 403,
      headers: {
        'Cache-Control': 'no-store',
      },
    }
  );
}

export function requireAdminFromRequest(
  request: NextRequest,
  deps?: AuthServiceDeps
): { ok: true; user: AuthenticatedUserView } | { ok: false; response: NextResponse } {
  const user = getAuthenticatedUserFromRequest(request, deps);
  if (!user) {
    return { ok: false, response: unauthorizedApiResponse() };
  }
  if (user.role !== 'admin') {
    logger.warn('auth.authorization.forbidden', 'Non-admin user denied access to admin backup endpoint', {
      category: 'AUTHORIZATION_ERROR',
      context: { userId: user.id, role: user.role },
    });
    return {
      ok: false,
      response: forbiddenApiResponse(
        'Administrator privileges are required for full-database backup management.'
      ),
    };
  }
  return { ok: true, user };
}

export async function setSessionCookieOnServer(cookieValue: string): Promise<void> {
  const cookieStore = await cookies();
  const hdrs = await headers();
  cookieStore.set(SESSION_COOKIE_NAME, cookieValue, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(hdrs),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
}

export async function clearSessionCookieOnServer(): Promise<void> {
  const cookieStore = await cookies();
  const hdrs = await headers();
  cookieStore.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(hdrs),
    path: '/',
    maxAge: 0,
  });
}

export function attachSessionCookie(
  response: NextResponse,
  request: NextRequest,
  cookieValue: string
): NextResponse {
  response.cookies.set(SESSION_COOKIE_NAME, cookieValue, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(request.headers),
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export function clearSessionCookieOnResponse(
  response: NextResponse,
  request: NextRequest
): NextResponse {
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: isHttpsRequest(request.headers),
    path: '/',
    maxAge: 0,
  });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}
