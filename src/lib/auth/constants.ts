export const SESSION_COOKIE_NAME = 'elevn_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const RESET_TOKEN_TTL_MS = 15 * 60 * 1000; // 15 minutes

export const PUBLIC_PAGE_PATHS = ['/login', '/register', '/recover', '/offline'] as const;

export const PUBLIC_API_PATHS = [
  '/api/health',
  '/api/auth/login',
  '/api/auth/register',
  '/api/auth/logout',
  '/api/auth/recover',
  '/api/auth/session',
] as const;

export interface ParsedSessionToken {
  token: string;
  expiresAtMs: number;
  hmac: string;
}

export function parseSessionCookieParts(raw: string | undefined | null): ParsedSessionToken | null {
  if (!raw || typeof raw !== 'string') return null;
  const parts = raw.trim().split('.');
  if (parts.length !== 3) return null;
  const [token, expRaw, hmac] = parts;
  if (!/^[A-Za-z0-9_-]{24,128}$/.test(token)) return null;
  if (!/^\d{10,16}$/.test(expRaw)) return null;
  if (!/^[a-f0-9]{64}$/i.test(hmac)) return null;
  const expiresAtMs = Number(expRaw);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= 0) return null;
  return { token, expiresAtMs, hmac: hmac.toLowerCase() };
}
