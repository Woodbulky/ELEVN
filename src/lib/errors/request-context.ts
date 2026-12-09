import { AsyncLocalStorage } from 'node:async_hooks';
import { NextRequest, NextResponse } from 'next/server';
import {
  generateCorrelationId,
  logger,
  registerCorrelationResolver,
  startDurationTimer,
} from './logger';
import { apiErrorResponse } from './normalize';

export interface RequestCorrelationStore {
  correlationId: string;
  method?: string;
  route?: string;
}

const CORRELATION_ID_SAFE_RE = /^[A-Za-z0-9_-]{6,36}$/;

const globalRequestContext = globalThis as unknown as {
  __elevnRequestAls?: AsyncLocalStorage<RequestCorrelationStore>;
};

const requestStorage =
  globalRequestContext.__elevnRequestAls ??
  (globalRequestContext.__elevnRequestAls = new AsyncLocalStorage<RequestCorrelationStore>());

registerCorrelationResolver(() => requestStorage.getStore()?.correlationId);

export function getActiveCorrelationId(): string | undefined {
  return requestStorage.getStore()?.correlationId;
}

export function extractSafeCorrelationId(
  headers?: { get(name: string): string | null } | null
): string {
  const raw =
    headers?.get('x-correlation-id')?.trim() ||
    headers?.get('x-request-id')?.trim();
  if (raw && CORRELATION_ID_SAFE_RE.test(raw)) {
    return raw;
  }
  return generateCorrelationId();
}

export function runWithRequestContext<T>(
  ctx: RequestCorrelationStore,
  fn: () => T
): T {
  return requestStorage.run(ctx, fn);
}

/**
 * Wraps a Next.js App Router API handler with request-ID propagation,
 * execution duration timing, standardized correlation headers, and safe error logging.
 */
export async function withObservedApi(
  route: string,
  request: NextRequest,
  handler: (correlationId: string) => Promise<NextResponse> | NextResponse
): Promise<NextResponse> {
  const correlationId = extractSafeCorrelationId(request.headers);
  const method = request.method || 'GET';
  const elapsed = startDurationTimer();

  return runWithRequestContext({ correlationId, method, route }, async () => {
    let response: NextResponse;
    try {
      response = await handler(correlationId);
    } catch (err) {
      response = apiErrorResponse(err, {
        operation: `API ${method} ${route}`,
        correlationId,
        fallbackMessage: 'Request could not be completed.',
      });
    }

    const durationMs = elapsed();
    if (!response.headers.has('X-Correlation-Id')) {
      response.headers.set('X-Correlation-Id', correlationId);
    }
    if (!response.headers.has('Cache-Control')) {
      response.headers.set('Cache-Control', 'no-store');
    }

    const status = response.status;
    if (status === 401) {
      logger.warn('api.request', `${method} ${route} -> ${status}`, {
        service: 'api',
        event: 'request.unauthorized',
        category: 'AUTHENTICATION_ERROR',
        correlationId,
        durationMs,
        context: { method, route, status },
      });
    } else if (status === 403) {
      logger.warn('api.request', `${method} ${route} -> ${status}`, {
        service: 'api',
        event: 'request.forbidden',
        category: 'AUTHORIZATION_ERROR',
        correlationId,
        durationMs,
        context: { method, route, status },
      });
    } else if (status >= 400) {
      logger.info('api.request', `${method} ${route} -> ${status}`, {
        service: 'api',
        event: 'request.completed_error',
        correlationId,
        durationMs,
        context: { method, route, status },
      });
    } else {
      logger.info('api.request', `${method} ${route} -> ${status}`, {
        service: 'api',
        event: 'request.completed',
        correlationId,
        durationMs,
        context: { method, route, status },
      });
    }

    return response;
  });
}
