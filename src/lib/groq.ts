/**
 * ELEVN — Groq Client & Resilient Invocation Layer
 *
 * Server-only. Never import this in client components.
 * The API key is read from GROQ_API_KEY environment variable.
 */

import Groq from 'groq-sdk';
import { logger, redactSensitiveText, startDurationTimer } from '@/lib/errors/logger';
import type { ErrorCategory } from '@/lib/errors/categories';

let _client: Groq | null = null;
let _cachedApiKey: string | null = null;

export type GroqFailureKind =
  | 'UNCONFIGURED'
  | 'AUTH_INVALID'
  | 'RATE_LIMITED'
  | 'TIMEOUT'
  | 'NETWORK_ERROR'
  | 'MODEL_UNAVAILABLE'
  | 'CONTEXT_TOO_LARGE'
  | 'EMPTY_RESPONSE'
  | 'MALFORMED_RESPONSE'
  | 'UNEXPECTED_STRUCTURE'
  | 'UPSTREAM_UNAVAILABLE'
  | 'UNKNOWN';

export interface ClassifiedGroqError {
  kind: GroqFailureKind;
  category: ErrorCategory;
  safeUserMessage: string;
  retryable: boolean;
  retryAfterSeconds?: number;
}

export const GROQ_DEFAULT_TIMEOUT_MS = 18_000;

export function getGroqClient(): Groq {
  const apiKey = process.env.GROQ_API_KEY?.trim();
  if (!apiKey || apiKey === 'your_groq_api_key_here') {
    throw new Error('GROQ_API_KEY is not configured. Add it to .env.local');
  }
  if (!_client || _cachedApiKey !== apiKey) {
    _client = new Groq({
      apiKey,
      timeout: GROQ_DEFAULT_TIMEOUT_MS,
      maxRetries: 1,
    });
    _cachedApiKey = apiKey;
  }
  return _client;
}

export function isGroqConfigured(): boolean {
  const key = process.env.GROQ_API_KEY?.trim();
  return !!key && key !== 'your_groq_api_key_here';
}

export function classifyGroqError(err: unknown): ClassifiedGroqError {
  const status =
    typeof (err as { status?: unknown })?.status === 'number'
      ? (err as { status: number }).status
      : typeof (err as { statusCode?: unknown })?.statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : null;
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
  const name = err instanceof Error ? err.name : '';
  const rawMsg = err instanceof Error ? redactSensitiveText(err.message) : '';
  const lower = rawMsg.toLowerCase();

  if (lower.includes('not configured')) {
    return {
      kind: 'UNCONFIGURED',
      category: 'EXTERNAL_SERVICE_ERROR',
      safeUserMessage: 'AI narrative service is not configured; displaying verified deterministic analysis.',
      retryable: false,
    };
  }

  if (status === 401 || status === 403 || lower.includes('invalid api key') || lower.includes('authentication')) {
    return {
      kind: 'AUTH_INVALID',
      category: 'EXTERNAL_SERVICE_ERROR',
      safeUserMessage: 'AI explanation service credentials could not be verified; deterministic analysis remains available.',
      retryable: false,
    };
  }

  if (status === 429 || lower.includes('rate limit') || lower.includes('too many requests')) {
    return {
      kind: 'RATE_LIMITED',
      category: 'RATE_LIMITED',
      safeUserMessage: 'AI explanation capacity is temporarily busy. Deterministic evidence is shown; please retry shortly.',
      retryable: true,
      retryAfterSeconds: 15,
    };
  }

  if (
    name === 'AbortError' ||
    name === 'APIConnectionTimeoutError' ||
    status === 408 ||
    status === 504 ||
    code === 'ETIMEDOUT' ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      kind: 'TIMEOUT',
      category: 'TIMEOUT_ERROR',
      safeUserMessage: 'AI explanation timed out; full deterministic analytics and evidence are preserved below.',
      retryable: true,
    };
  }

  if (
    status === 413 ||
    lower.includes('context_length_exceeded') ||
    lower.includes('context length') ||
    lower.includes('too large') ||
    lower.includes('maximum context')
  ) {
    return {
      kind: 'CONTEXT_TOO_LARGE',
      category: 'EXTERNAL_SERVICE_ERROR',
      safeUserMessage: 'Prompt context exceeded AI model limits; displaying deterministic validated evidence.',
      retryable: false,
    };
  }

  if (status === 404 || lower.includes('model_not_found') || lower.includes('model') && lower.includes('unavailable')) {
    return {
      kind: 'MODEL_UNAVAILABLE',
      category: 'EXTERNAL_SERVICE_ERROR',
      safeUserMessage: 'AI explanation model is temporarily unavailable; displaying deterministic evidence.',
      retryable: true,
    };
  }

  if (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNRESET' ||
    code === 'EAI_AGAIN' ||
    lower.includes('network') ||
    lower.includes('fetch failed') ||
    lower.includes('connection error')
  ) {
    return {
      kind: 'NETWORK_ERROR',
      category: 'NETWORK_ERROR',
      safeUserMessage: 'Unable to reach AI explanation service over the network; verified analytics are preserved.',
      retryable: true,
    };
  }

  if (status && status >= 500 || lower.includes('503') || lower.includes('service unavailable')) {
    return {
      kind: 'UPSTREAM_UNAVAILABLE',
      category: 'EXTERNAL_SERVICE_ERROR',
      safeUserMessage: 'AI explanation service is temporarily unavailable; verified analytics are shown below.',
      retryable: true,
    };
  }

  return {
    kind: 'UNKNOWN',
    category: 'EXTERNAL_SERVICE_ERROR',
    safeUserMessage: 'AI explanation is temporarily unavailable; verified deterministic analysis is preserved.',
    retryable: true,
  };
}

export async function runWithGroqTimeout<T>(
  operation: string,
  fn: () => Promise<T>,
  timeoutMs = GROQ_DEFAULT_TIMEOUT_MS
): Promise<T> {
  const elapsed = startDurationTimer();
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const result = await Promise.race([
      fn(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          const timeoutErr = new Error('Groq request timed out.');
          timeoutErr.name = 'AbortError';
          reject(timeoutErr);
        }, timeoutMs);
      }),
    ]);
    logger.info('ai.groq.request', 'Groq upstream request succeeded cleanly', {
      durationMs: elapsed(),
      context: { subOperation: operation },
    });
    return result;
  } catch (err) {
    const classified = classifyGroqError(err);
    logger.warn(operation, err instanceof Error ? err.message : 'Groq call failed', {
      category: classified.category,
      durationMs: elapsed(),
      error: err,
      context: { kind: classified.kind, retryable: classified.retryable },
    });
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
