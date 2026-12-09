import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import {
  AppError,
  ConflictAppError,
  DatabaseAppError,
  InternalServerAppError,
  NetworkAppError,
  TimeoutAppError,
  ValidationAppError,
  isAppError,
  type ErrorCategory,
} from './categories';
import {
  generateCorrelationId,
  logger,
  redactSensitiveText,
  resolveCurrentCorrelationId,
} from './logger';
import type { ActionResult } from '@/types';

/**
 * Classifies SQLite error codes and messages cleanly without leaking DB paths or raw SQL.
 */
export function classifySqliteError(err: unknown): AppError | null {
  if (!err || typeof err !== 'object') return null;
  const code = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : '';
  const msg = err instanceof Error ? err.message : '';
  const upper = `${code} ${msg}`.toUpperCase();

  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED' || upper.includes('SQLITE_BUSY') || upper.includes('DATABASE IS LOCKED')) {
    return new DatabaseAppError('Database is temporarily busy. Please retry in a moment.', {
      httpStatus: 503,
      code: 'SQLITE_BUSY',
      internalMessage: msg || code,
      cause: err,
    });
  }

  if (
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY' ||
    upper.includes('UNIQUE CONSTRAINT FAILED')
  ) {
    return new ConflictAppError('A matching record already exists.', {
      code: code || 'SQLITE_CONSTRAINT_UNIQUE',
      cause: err,
    });
  }

  if (
    code === 'SQLITE_CONSTRAINT_FOREIGNKEY' ||
    upper.includes('FOREIGN KEY CONSTRAINT FAILED')
  ) {
    return new ConflictAppError('Referenced record does not exist or cannot be removed while linked.', {
      code: code || 'SQLITE_CONSTRAINT_FOREIGNKEY',
      cause: err,
    });
  }

  if (
    code === 'SQLITE_CONSTRAINT_CHECK' ||
    code === 'SQLITE_CONSTRAINT_NOTNULL' ||
    upper.includes('CHECK CONSTRAINT FAILED') ||
    upper.includes('NOT NULL CONSTRAINT FAILED')
  ) {
    return new ValidationAppError('Provided values violate data integrity constraints.', {
      code: code || 'SQLITE_CONSTRAINT',
      cause: err,
    });
  }

  if (
    code.startsWith('SQLITE_') ||
    upper.includes('SQLITE_CANTOPEN') ||
    upper.includes('SQLITE_CORRUPT') ||
    upper.includes('SQLITE_NOTADB') ||
    upper.includes('SQLITE_IOERR') ||
    upper.includes('SQLITE_FULL')
  ) {
    return new DatabaseAppError('Database storage is temporarily unavailable.', {
      httpStatus: 503,
      code: code || 'SQLITE_ERROR',
      internalMessage: msg || code,
      cause: err,
    });
  }

  return null;
}

/**
 * Normalizes any thrown value into an `AppError` with safe client wording and exact HTTP status.
 */
export function normalizeUnknownError(
  err: unknown,
  fallbackSafeMessage = 'An unexpected error occurred.'
): AppError {
  if (isAppError(err)) {
    return err;
  }

  // Backward-compatible detection for legacy AuthenticationError or custom subclasses
  if (
    err instanceof Error &&
    (err.name === 'AuthenticationError' || (err as { code?: string }).code === 'AUTH_REQUIRED')
  ) {
    return new AppError(err.message, {
      category: 'AUTHENTICATION_ERROR',
      httpStatus: 401,
      safeMessage: 'Authentication required.',
      code: 'AUTH_REQUIRED',
      cause: err,
    });
  }

  if (err instanceof ZodError) {
    const firstMsg = err.issues[0]?.message || 'Validation failed.';
    return new ValidationAppError(firstMsg, { cause: err });
  }

  const sqliteMapped = classifySqliteError(err);
  if (sqliteMapped) {
    return sqliteMapped;
  }

  const errName = err instanceof Error ? err.name : '';
  const errCode = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
  const errMsg = err instanceof Error ? err.message : '';

  if (errName === 'AbortError' || errCode === 'ETIMEDOUT' || /timed out|timeout/i.test(errMsg)) {
    return new TimeoutAppError('The operation timed out. Please try again.', {
      internalMessage: errMsg || errName,
      cause: err,
    });
  }

  if (errCode === 'ECONNREFUSED' || errCode === 'ENOTFOUND' || errCode === 'ECONNRESET') {
    return new NetworkAppError('Upstream service is temporarily unreachable.', {
      httpStatus: 503,
      code: errCode,
      internalMessage: errMsg || errCode,
      cause: err,
    });
  }

  return new InternalServerAppError(fallbackSafeMessage, {
    internalMessage: err instanceof Error ? err.message : String(err),
    cause: err,
  });
}

export interface ApiErrorResponseOptions {
  operation: string;
  fallbackMessage?: string;
  correlationId?: string;
  context?: Record<string, unknown>;
  headers?: Record<string, string>;
}

/**
 * Logs structured diagnostics server-side and returns a standardized, non-leaking HTTP error payload.
 */
export function apiErrorResponse(err: unknown, opts: ApiErrorResponseOptions): NextResponse {
  const correlationId =
    opts.correlationId ?? resolveCurrentCorrelationId() ?? generateCorrelationId();
  const normalized = normalizeUnknownError(
    err,
    opts.fallbackMessage ?? 'An unexpected error occurred.'
  );

  const internalDetail =
    err instanceof Error
      ? redactSensitiveText(`${err.name}: ${err.message}`)
      : redactSensitiveText(String(err));

  if (normalized.httpStatus >= 500) {
    logger.error(opts.operation, internalDetail, {
      category: normalized.category,
      correlationId,
      error: err,
      context: { httpStatus: normalized.httpStatus, code: normalized.code, ...opts.context },
    });
  } else if (normalized.httpStatus !== 401) {
    logger.warn(opts.operation, internalDetail, {
      category: normalized.category,
      correlationId,
      error: err,
      context: { httpStatus: normalized.httpStatus, code: normalized.code, ...opts.context },
    });
  }

  const body: Record<string, unknown> = {
    success: false,
    error: normalized.safeMessage,
    category: normalized.category,
    correlationId,
  };
  if (normalized.fieldErrors && Object.keys(normalized.fieldErrors).length > 0) {
    body.fieldErrors = normalized.fieldErrors;
  }
  if (normalized.retryAfterSeconds !== undefined) {
    body.retryAfterSeconds = normalized.retryAfterSeconds;
  }

  const responseHeaders: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Correlation-Id': correlationId,
    ...(normalized.retryAfterSeconds !== undefined
      ? { 'Retry-After': String(normalized.retryAfterSeconds) }
      : {}),
    ...(opts.headers ?? {}),
  };

  return NextResponse.json(body, {
    status: normalized.httpStatus,
    headers: responseHeaders,
  });
}

export interface ActionErrorOptions {
  operation: string;
  fallbackMessage?: string;
  correlationId?: string;
  context?: Record<string, unknown>;
}

/**
 * Standard Server Action failure envelope preserving `ActionResult<T>` while adding
 * category, correlationId, and structured sanitized server logs.
 */
export function actionErrorResult<T>(err: unknown, opts: ActionErrorOptions): ActionResult<T> {
  const correlationId =
    opts.correlationId ?? resolveCurrentCorrelationId() ?? generateCorrelationId();
  const normalized = normalizeUnknownError(
    err,
    opts.fallbackMessage ?? 'Operation could not be completed.'
  );

  const internalDetail =
    err instanceof Error
      ? redactSensitiveText(`${err.name}: ${err.message}`)
      : redactSensitiveText(String(err));

  if (normalized.httpStatus >= 500) {
    logger.error(opts.operation, internalDetail, {
      category: normalized.category,
      correlationId,
      error: err,
      context: { code: normalized.code, ...opts.context },
    });
  } else if (normalized.httpStatus !== 401) {
    logger.warn(opts.operation, internalDetail, {
      category: normalized.category,
      correlationId,
      error: err,
      context: { code: normalized.code, ...opts.context },
    });
  }

  return {
    success: false,
    error: normalized.safeMessage,
    category: normalized.category as ErrorCategory,
    correlationId,
    ...(normalized.fieldErrors ? { fieldErrors: normalized.fieldErrors } : {}),
  };
}
