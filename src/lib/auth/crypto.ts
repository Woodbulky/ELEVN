import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { logger } from '@/lib/errors/logger';
import { parseSessionCookieParts, type ParsedSessionToken } from './constants';

let cachedFallbackSecret: string | null = null;

function resolveAuthSecret(): string {
  const fromEnv = process.env.ELEVN_AUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (fromEnv && fromEnv.length < 32) {
    logger.warn('auth.resolveSecret', 'Configured ELEVN_AUTH_SECRET is shorter than 32 chars and ignored.', {
      category: 'CONFIGURATION_ERROR' as never,
    });
  }
  if (fromEnv && fromEnv.length >= 32) {
    return fromEnv;
  }
  if (cachedFallbackSecret) {
    return cachedFallbackSecret;
  }
  const secretPath = path.join(process.cwd(), '.elevn-auth-secret');
  try {
    if (fs.existsSync(secretPath)) {
      const existing = fs.readFileSync(secretPath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedFallbackSecret = existing;
        return existing;
      }
    }
    const generated = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
    cachedFallbackSecret = generated;
    return generated;
  } catch (err) {
    logger.warn(
      'auth.resolveSecret',
      err instanceof Error ? `Secret persistence unavailable (${err.name}); using ephemeral CSPRNG fallback` : 'Using ephemeral fallback secret',
      { category: 'INTERNAL_SERVER_ERROR' }
    );
    // Ephemeral CSPRNG fallback strictly if filesystem is read-only
    cachedFallbackSecret = crypto.randomBytes(32).toString('hex');
    return cachedFallbackSecret;
  }
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  try {
    if (typeof storedHash !== 'string') return false;
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') {
      return false;
    }
    const [, salt, derivedHex] = parts;
    if (!salt || !derivedHex || derivedHex.length % 2 !== 0 || !/^[a-f0-9]+$/i.test(derivedHex)) {
      return false;
    }
    const expectedBuf = Buffer.from(derivedHex, 'hex');
    if (expectedBuf.length === 0) return false;
    const actualBuf = crypto.scryptSync(password, salt, expectedBuf.length, { N: 16384, r: 8, p: 1 });
    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(actualBuf, expectedBuf);
  } catch {
    return false;
  }
}

/**
 * Constant-time dummy scrypt work so invalid email logins do not leak existence via timing.
 */
export function runDummyPasswordCheck(password: string): void {
  crypto.scryptSync(password, '00000000000000000000000000000000', 64, { N: 16384, r: 8, p: 1 });
}

export function generateRandomToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function signSessionToken(rawToken: string, expiresAtMs: number): string {
  const secret = resolveAuthSecret();
  const payload = `${rawToken}.${expiresAtMs}`;
  const hmac = crypto.createHmac('sha256', secret).update(payload, 'utf8').digest('hex');
  return `${payload}.${hmac}`;
}

export function verifySignedSessionCookie(
  cookieValue: string | undefined | null,
  nowMs = Date.now()
): ParsedSessionToken | null {
  const parsed = parseSessionCookieParts(cookieValue);
  if (!parsed) return null;
  if (parsed.expiresAtMs <= nowMs) return null;

  const secret = resolveAuthSecret();
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(`${parsed.token}.${parsed.expiresAtMs}`, 'utf8')
    .digest('hex');

  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(parsed.hmac, 'hex');
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) return null;

  return parsed;
}
