import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { logger } from '@/lib/errors/logger';

/**
 * Persistent sliding-window rate limiter backed by atomic JSON file storage.
 *
 * @remarks
 * Uses local file persistence instead of SQLite tables to preserve the zero-schema-change
 * remediation constraint while surviving single-process server restarts. Horizontally scaled
 * multi-instance deployments must replace this adapter with Redis or shared database storage.
 */

export interface RateLimitConfig {
  bucket: string;
  key: string;
  maxRequests: number;
  windowMs: number;
  storePath?: string;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAtIso: string;
}

export const INTELLIGENCE_RATE_LIMITS = {
  chat: { maxRequests: 30, windowMs: 5 * 60 * 1000 },
  recommendation: { maxRequests: 25, windowMs: 5 * 60 * 1000 },
  trigger: { maxRequests: 30, windowMs: 5 * 60 * 1000 },
  auth: { maxRequests: 15, windowMs: 5 * 60 * 1000 },
  exportData: { maxRequests: 20, windowMs: 5 * 60 * 1000 },
  backupAdmin: { maxRequests: 20, windowMs: 5 * 60 * 1000 },
  onboarding: { maxRequests: 60, windowMs: 5 * 60 * 1000 },
} as const;

type RateLimitStoreData = Record<string, number[]>;

function getDefaultStorePath(): string {
  const envPath = process.env.ELEVN_RATE_LIMIT_STORE?.trim();
  return envPath || path.join(process.cwd(), '.elevn-rate-limit.json');
}

function readStoreSafe(filePath: string): RateLimitStoreData {
  try {
    if (!fs.existsSync(filePath)) return {};
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      logger.warn('rateLimit.readStore', 'Malformed rate-limit store structure; resetting window store', {
        category: 'INTERNAL_SERVER_ERROR',
      });
      return {};
    }
    const normalized: RateLimitStoreData = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        normalized[k] = v.filter((item): item is number => typeof item === 'number' && Number.isFinite(item));
      }
    }
    return normalized;
  } catch (err) {
    logger.warn(
      'rateLimit.readStore',
      err instanceof Error ? err.message : 'Failed reading rate-limit store',
      { category: 'INTERNAL_SERVER_ERROR' }
    );
    return {};
  }
}

function writeStoreSafe(filePath: string, data: RateLimitStoreData): void {
  const nonce = crypto.randomBytes(4).toString('hex');
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${nonce}.tmp`;
  const payload = JSON.stringify(data);
  try {
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(tmpPath, payload, 'utf8');
    try {
      fs.renameSync(tmpPath, filePath);
    } catch {
      // Fallback for Windows transient file-lock rename contention
      fs.writeFileSync(filePath, payload, 'utf8');
      if (fs.existsSync(tmpPath)) {
        try {
          fs.unlinkSync(tmpPath);
        } catch {
          // Ignore best-effort tmp cleanup
        }
      }
    }
  } catch (err) {
    logger.warn(
      'rateLimit.writeStore',
      err instanceof Error ? err.message : 'Unable to persist rate-limit store',
      { category: 'INTERNAL_SERVER_ERROR' }
    );
    if (fs.existsSync(tmpPath)) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
    }
  }
}

export function consumePersistentRateLimit(config: RateLimitConfig): RateLimitResult {
  const now = Date.now();
  const windowStart = now - config.windowMs;
  const storePath = config.storePath ?? getDefaultStorePath();
  const storeKey = `${config.bucket}:${config.key}`;

  const store = readStoreSafe(storePath);

  // Prune stale entries across buckets so store size remains bounded
  for (const [k, entries] of Object.entries(store)) {
    const recent = entries.filter(ts => ts > now - 60 * 60 * 1000);
    if (recent.length === 0) {
      delete store[k];
    } else {
      store[k] = recent;
    }
  }

  const activeTimestamps = (store[storeKey] ?? []).filter(ts => ts > windowStart).sort((a, b) => a - b);

  if (activeTimestamps.length >= config.maxRequests) {
    const oldestRelevant = activeTimestamps[0];
    const retryAfterMs = Math.max(1000, oldestRelevant + config.windowMs - now);
    const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
    return {
      allowed: false,
      limit: config.maxRequests,
      remaining: 0,
      retryAfterSeconds,
      resetAtIso: new Date(oldestRelevant + config.windowMs).toISOString(),
    };
  }

  activeTimestamps.push(now);
  store[storeKey] = activeTimestamps;
  writeStoreSafe(storePath, store);

  const resetAnchor = activeTimestamps[0] ?? now;
  return {
    allowed: true,
    limit: config.maxRequests,
    remaining: Math.max(0, config.maxRequests - activeTimestamps.length),
    retryAfterSeconds: 0,
    resetAtIso: new Date(resetAnchor + config.windowMs).toISOString(),
  };
}

export function rateLimitErrorResponse(retryAfterSeconds: number): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: `Rate limit exceeded. Please wait ${retryAfterSeconds}s before retrying.`,
      category: 'RATE_LIMITED',
      retryAfterSeconds,
    },
    {
      status: 429,
      headers: {
        'Retry-After': String(retryAfterSeconds),
        'Cache-Control': 'no-store',
      },
    }
  );
}
