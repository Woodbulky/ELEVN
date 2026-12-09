import type { ErrorCategory } from './categories';

export interface SafeFetchResult<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
  category: ErrorCategory | null;
  retryAfterSeconds: number | null;
  isTimeout: boolean;
  isNetworkError: boolean;
}

function mapStatusFallbackMessage(status: number, retryAfterSeconds: number | null): {
  message: string;
  category: ErrorCategory;
} {
  if (status === 400) return { message: 'Invalid request values. Please check your entries.', category: 'VALIDATION_ERROR' };
  if (status === 401) return { message: 'Your session has expired. Please sign in again.', category: 'AUTHENTICATION_ERROR' };
  if (status === 403) return { message: 'You do not have permission to perform this action.', category: 'AUTHORIZATION_ERROR' };
  if (status === 404) return { message: 'The requested record could not be found.', category: 'NOT_FOUND' };
  if (status === 409) return { message: 'This change conflicts with current record state. Refresh and try again.', category: 'CONFLICT' };
  if (status === 413) return { message: 'The submitted payload exceeds allowed size limits.', category: 'VALIDATION_ERROR' };
  if (status === 415) return { message: 'Unsupported request format.', category: 'VALIDATION_ERROR' };
  if (status === 422) return { message: 'The request could not be completed with the current state.', category: 'VALIDATION_ERROR' };
  if (status === 429) {
    return {
      message: retryAfterSeconds
        ? `Too many requests. Please wait ${retryAfterSeconds}s and try again.`
        : 'Too many requests. Please wait briefly and try again.',
      category: 'RATE_LIMITED',
    };
  }
  if (status === 502) return { message: 'An upstream service returned an invalid response. Please try again.', category: 'EXTERNAL_SERVICE_ERROR' };
  if (status === 503) return { message: 'Service is temporarily unavailable. Please retry in a moment.', category: 'DATABASE_ERROR' };
  if (status === 504) return { message: 'The request timed out on the server. Please try again.', category: 'TIMEOUT_ERROR' };
  return { message: 'An unexpected server error occurred. Please try again.', category: 'INTERNAL_SERVER_ERROR' };
}

/**
 * Guards user-facing error text on client screens against raw paths, SQLite codes, or stack dumps.
 */
export function getSafeUiErrorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim()) {
    const clean = err.trim();
    if (/SQLITE_|ENOENT|EACCES|EPERM|C:\\|\/Users\/|at\s+[A-Za-z0-9_.]+\s+\(/i.test(clean)) {
      return fallback;
    }
    return clean;
  }
  if (err instanceof Error && err.message.trim()) {
    const clean = err.message.trim();
    if (/SQLITE_|ENOENT|EACCES|EPERM|C:\\|\/Users\/|at\s+[A-Za-z0-9_.]+\s+\(|Failed to fetch|NetworkError/i.test(clean)) {
      return fallback;
    }
    return clean;
  }
  return fallback;
}

export function formatActionFailure(
  res: { error?: string; fieldErrors?: Record<string, string[]> },
  fallback: string
): string {
  const base = getSafeUiErrorMessage(res.error, fallback);
  if (!res.fieldErrors) return base;
  const entries = Object.entries(res.fieldErrors)
    .map(([, msgs]) => msgs.join(', '))
    .filter(Boolean);
  if (entries.length === 0) return base;
  return `${base}: ${entries.join('; ')}`;
}

export async function safeFetchJson<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
  opts?: { timeoutMs?: number }
): Promise<SafeFetchResult<T>> {
  const timeoutMs = opts?.timeoutMs ?? 15_000;
  const controller = new AbortController();
  const externalSignal = init?.signal;

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const abortFromExternal = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      return {
        ok: false,
        status: 0,
        data: null,
        error: 'Request cancelled.',
        category: 'NETWORK_ERROR',
        retryAfterSeconds: null,
        isTimeout: false,
        isNetworkError: true,
      };
    }
    externalSignal.addEventListener('abort', abortFromExternal, { once: true });
  }

  try {
    const res = await fetch(url, { ...init, signal: controller.signal });
    const rawRetry = res.headers.get('retry-after');
    const retryAfterHeader = rawRetry && /^\d+$/.test(rawRetry.trim()) ? Number(rawRetry.trim()) : null;

    let parsed: Record<string, unknown> | null = null;
    try {
      const text = await res.text();
      if (text.trim()) {
        const candidate = JSON.parse(text);
        if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
          parsed = candidate as Record<string, unknown>;
        }
      }
    } catch {
      parsed = null;
    }

    if (res.ok && parsed && parsed.success !== false) {
      return {
        ok: true,
        status: res.status,
        data: parsed as T,
        error: null,
        category: null,
        retryAfterSeconds: null,
        isTimeout: false,
        isNetworkError: false,
      };
    }

    const retryFromBody =
      parsed && typeof parsed.retryAfterSeconds === 'number' ? parsed.retryAfterSeconds : retryAfterHeader;
    const mapped = mapStatusFallbackMessage(res.status || 500, retryFromBody);
    const serverMsg =
      parsed && typeof parsed.error === 'string' && parsed.error.trim()
        ? getSafeUiErrorMessage(parsed.error, mapped.message)
        : mapped.message;
    const category =
      parsed && typeof parsed.category === 'string'
        ? (parsed.category as ErrorCategory)
        : mapped.category;

    return {
      ok: false,
      status: res.status,
      data: parsed as T | null,
      error: serverMsg,
      category,
      retryAfterSeconds: retryFromBody,
      isTimeout: res.status === 504,
      isNetworkError: false,
    };
  } catch {
    if (timedOut) {
      return {
        ok: false,
        status: 504,
        data: null,
        error: 'Request timed out. Check your connection and try again.',
        category: 'TIMEOUT_ERROR',
        retryAfterSeconds: null,
        isTimeout: true,
        isNetworkError: true,
      };
    }
    return {
      ok: false,
      status: 0,
      data: null,
      error: 'Unable to reach ELEVN server. Check that the service is running and try again.',
      category: 'NETWORK_ERROR',
      retryAfterSeconds: null,
      isTimeout: false,
      isNetworkError: true,
    };
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', abortFromExternal);
    }
  }
}

/**
 * Downloads an attachment (`JSON`, `CSV`, or `.db`) via fetch so auth, permission,
 * rate-limit, or server errors stay inside the current UI instead of navigating to raw JSON.
 */
export async function safeFetchBlobDownload(
  url: string,
  fallbackFilename: string,
  opts?: { timeoutMs?: number }
): Promise<{ ok: true; filename: string } | { ok: false; error: string; status: number }> {
  const timeoutMs = opts?.timeoutMs ?? 30_000;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const res = await fetch(url, { method: 'GET', signal: controller.signal });
    const rawRetry = res.headers.get('retry-after');
    const retryAfter = rawRetry && /^\d+$/.test(rawRetry.trim()) ? Number(rawRetry.trim()) : null;

    if (!res.ok) {
      const mapped = mapStatusFallbackMessage(res.status, retryAfter);
      let serverError = mapped.message;
      try {
        const text = await res.text();
        if (text.trim()) {
          const parsed = JSON.parse(text) as { error?: unknown };
          if (typeof parsed.error === 'string' && parsed.error.trim()) {
            serverError = getSafeUiErrorMessage(parsed.error, mapped.message);
          }
        }
      } catch {
        // Keep status-mapped error
      }
      return { ok: false, error: serverError, status: res.status };
    }

    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';\s]+)/i);
    const filename = match?.[1] ? decodeURIComponent(match[1]) : fallbackFilename;

    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);

    return { ok: true, filename };
  } catch {
    return {
      ok: false,
      status: timedOut ? 504 : 0,
      error: timedOut
        ? 'Download timed out. Please try again.'
        : 'Download failed due to a network error. Please try again.',
    };
  } finally {
    clearTimeout(timer);
  }
}
