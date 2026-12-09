import { NextRequest, NextResponse } from 'next/server';
import {
  PUBLIC_API_PATHS,
  PUBLIC_PAGE_PATHS,
  SESSION_COOKIE_NAME,
  parseSessionCookieParts,
} from '@/lib/auth/constants';
import { getConfiguredPublicOrigin } from '@/lib/security/public-origin';

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyCookieInMiddleware(rawCookie: string | undefined): Promise<boolean> {
  const parsed = parseSessionCookieParts(rawCookie);
  if (!parsed) return false;
  if (parsed.expiresAtMs <= Date.now()) return false;

  const secret = process.env.ELEVN_AUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (!secret || secret.length < 32) {
    // Fallback when secret is Node-file-backed: Node handlers/actions enforce full HMAC + SQLite session lookup.
    return true;
  }

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sigBuf = await crypto.subtle.sign(
      'HMAC',
      key,
      encoder.encode(`${parsed.token}.${parsed.expiresAtMs}`)
    );
    const sigHex = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return timingSafeHexEqual(sigHex, parsed.hmac);
  } catch {
    return false;
  }
}

const CORRELATION_ID_HEADER_RE = /^[A-Za-z0-9_-]{6,36}$/;

function resolveEdgeCorrelationId(request: NextRequest): string {
  const incoming =
    request.headers.get('x-correlation-id')?.trim() ||
    request.headers.get('x-request-id')?.trim();
  if (incoming && CORRELATION_ID_HEADER_RE.test(incoming)) {
    return incoming;
  }
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().slice(0, 12);
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function middleware(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Behind a public front door (ELEVN_PUBLIC_URL), redirects must point at that URL, not this server's own host.
  const redirectBase = getConfiguredPublicOrigin() ?? request.url;
  const correlationId = resolveEdgeCorrelationId(request);
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set('x-correlation-id', correlationId);

  const nextWithCorrelation = () => {
    const res = NextResponse.next({ request: { headers: forwardedHeaders } });
    res.headers.set('X-Correlation-Id', correlationId);
    return res;
  };

  if (
    pathname.startsWith('/_next/') ||
    pathname.startsWith('/icons/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/sw.js' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/favicon.ico' ||
    pathname === '/robots.txt'
  ) {
    return nextWithCorrelation();
  }

  const isPublicApi = PUBLIC_API_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  if (isPublicApi) {
    return nextWithCorrelation();
  }

  const isPublicPage = PUBLIC_PAGE_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const hasValidToken = await verifyCookieInMiddleware(rawCookie);

  if (isPublicPage) {
    // A signed cookie can outlive its server-side session (expired, revoked, or the database was
    // reset, e.g. a Render Free restart). Pages detect that and send the user to /login?expired=1:
    // clear the dead cookie and show the login form instead of bouncing back to "/" in a loop.
    if (pathname === '/login' && request.nextUrl.searchParams.get('expired') === '1') {
      const res = nextWithCorrelation();
      if (rawCookie) res.cookies.delete(SESSION_COOKIE_NAME);
      return res;
    }
    if (hasValidToken && (pathname === '/login' || pathname === '/register')) {
      const redir = NextResponse.redirect(new URL('/', redirectBase));
      redir.headers.set('X-Correlation-Id', correlationId);
      return redir;
    }
    return nextWithCorrelation();
  }

  if (!hasValidToken) {
    if (pathname.startsWith('/api/')) {
      const res = NextResponse.json(
        { success: false, error: 'Authentication required.', category: 'AUTHENTICATION_ERROR', correlationId },
        { status: 401, headers: { 'Cache-Control': 'no-store', 'X-Correlation-Id': correlationId } }
      );
      if (rawCookie) res.cookies.delete(SESSION_COOKIE_NAME);
      return res;
    }

    const nextTarget = `${pathname}${search || ''}`;
    const loginUrl = new URL('/login', redirectBase);
    if (nextTarget && nextTarget !== '/') {
      loginUrl.searchParams.set('next', nextTarget);
    }
    const res = NextResponse.redirect(loginUrl);
    res.headers.set('X-Correlation-Id', correlationId);
    if (rawCookie) res.cookies.delete(SESSION_COOKIE_NAME);
    return res;
  }

  return nextWithCorrelation();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.webmanifest|apple-touch-icon.png|icons/).*)'],
};
