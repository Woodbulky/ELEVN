import { NextRequest, NextResponse } from 'next/server';
import { getConfiguredPublicOrigin } from './public-origin';

/**
 * Normalizes expected request origin across local and proxied hosts cleanly.
 */
function resolveExpectedOrigins(request: NextRequest): Set<string> {
  const allowed = new Set<string>();
  const publicOrigin = getConfiguredPublicOrigin();
  if (publicOrigin) {
    allowed.add(publicOrigin);
  }
  const urlOrigin = request.nextUrl?.origin;
  if (urlOrigin && urlOrigin !== 'null') {
    allowed.add(urlOrigin.toLowerCase());
  }
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'http';
  for (const h of [request.headers.get('x-forwarded-host'), request.headers.get('host')]) {
    const host = h?.split(',')[0]?.trim();
    if (host) {
      allowed.add(`${proto}://${host}`.toLowerCase());
      allowed.add(`http://${host}`.toLowerCase());
      allowed.add(`https://${host}`.toLowerCase());
    }
  }
  return allowed;
}

/**
 * Blocks cross-origin state-changing requests (`Sec-Fetch-Site: cross-site`,
 * mismatched `Origin`, or mismatched `Referer`).
 */
export function verifySameOriginMutation(request: NextRequest): NextResponse | null {
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (fetchSite === 'cross-site') {
    return NextResponse.json(
      { success: false, error: 'Cross-origin state-changing request rejected.' },
      { status: 403 }
    );
  }

  const expectedOrigins = resolveExpectedOrigins(request);
  const rawOrigin = request.headers.get('origin')?.trim();
  if (rawOrigin) {
    if (rawOrigin === 'null') {
      return NextResponse.json(
        { success: false, error: 'Null Origin rejected for state-changing request.' },
        { status: 403 }
      );
    }
    try {
      const origin = new URL(rawOrigin).origin.toLowerCase();
      if (!expectedOrigins.has(origin)) {
        return NextResponse.json(
          { success: false, error: 'Origin mismatch on state-changing request.' },
          { status: 403 }
        );
      }
    } catch {
      return NextResponse.json(
        { success: false, error: 'Malformed Origin header.' },
        { status: 403 }
      );
    }
    return null;
  }

  const rawReferer = request.headers.get('referer')?.trim();
  if (rawReferer) {
    try {
      const refOrigin = new URL(rawReferer).origin.toLowerCase();
      if (!expectedOrigins.has(refOrigin)) {
        return NextResponse.json(
          { success: false, error: 'Referer origin mismatch on state-changing request.' },
          { status: 403 }
        );
      }
    } catch {
      return NextResponse.json(
        { success: false, error: 'Malformed Referer header.' },
        { status: 403 }
      );
    }
  }

  return null;
}

export type ParsedJsonRequestResult =
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; response: NextResponse };

/**
 * Enforces same-origin headers + strict `application/json` content-type + safe payload size
 * before parsing JSON on REST POST/PATCH handlers.
 */
export async function parseJsonRequestBody(
  request: NextRequest,
  opts?: { maxBytes?: number }
): Promise<ParsedJsonRequestResult> {
  const originErr = verifySameOriginMutation(request);
  if (originErr) {
    return { ok: false, response: originErr };
  }

  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() || '';
  if (contentType !== 'application/json') {
    return {
      ok: false,
      response: NextResponse.json(
        {
          success: false,
          error: 'Unsupported Content-Type. Expected application/json.',
        },
        { status: 415 }
      ),
    };
  }

  const maxBytes = opts?.maxBytes ?? 64 * 1024;
  const declaredLen = request.headers.get('content-length');
  if (declaredLen && /^\d+$/.test(declaredLen.trim()) && Number(declaredLen.trim()) > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Request payload too large.', category: 'VALIDATION_ERROR' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  let rawText = '';
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Failed to read request body.', category: 'VALIDATION_ERROR' },
        { status: 400, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  if (Buffer.byteLength(rawText, 'utf8') > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Request payload too large.', category: 'VALIDATION_ERROR' },
        { status: 413, headers: { 'Cache-Control': 'no-store' } }
      ),
    };
  }

  if (!rawText.trim()) {
    return { ok: true, body: {} };
  }

  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: NextResponse.json(
          { success: false, error: 'Expected a JSON object request body.' },
          { status: 400 }
        ),
      };
    }
    return { ok: true, body: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 }),
    };
  }
}
