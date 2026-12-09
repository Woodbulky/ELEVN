import { ERROR_HTTP_STATUS, isAppError, type ErrorCategory } from './categories';

export type LogLevel = 'DEBUG' | 'INFO' | 'WARN' | 'ERROR' | 'FATAL';

const LEVEL_PRIORITY: Record<LogLevel, number> = {
  DEBUG: 10,
  INFO: 20,
  WARN: 30,
  ERROR: 40,
  FATAL: 50,
};

const KNOWN_ERROR_CATEGORIES = new Set<string>(Object.keys(ERROR_HTTP_STATUS));

/**
 * Matches secret, credential, token, header, path, and explicit PII keys at any nesting depth.
 */
const STRICT_SECRET_KEY_PATTERN =
  /password|passcode|token|secret|cookie|authorization|apikey|api_key|groq|hash|salt|session_?(cookie|token|secret|data)|email|dob|date_?of_?birth|birth_?date|raw_?body|request_?body|headers?|private_?note|database_?url|db_?path|file_?path|backup_?path/i;

/**
 * Exact sensitive domain-payload/content keys (private athlete notes, raw health logs, chat bodies, SQL).
 * Kept distinct from safe numerical telemetry counters like `messageCount` or `queryCount`.
 */
const SENSITIVE_CONTENT_KEY_EXACT =
  /^(note|notes|privateNotes|message|messages|conversation|conversationMessages|chatHistory|prompt|content|nutrition|nutritionRecord|nutritionRecords|calories|proteinG|carbohydratesG|fatG|waterMl|recovery|recoveryRecord|recoveryRecords|sleep|sleepRecord|sleepRecords|fatigue|soreness|stress|weightKg|heightCm|phone|address|sql|sqlQuery|statement|payload|body|record|row|rows|profile|env|processEnv|credentials|userAgent)$/i;

export interface SerializedSafeError {
  name: string;
  message: string;
  code?: string;
  category?: ErrorCategory;
  httpStatus?: number;
}

export interface StructuredLogEntry {
  timestamp: string;
  level: LogLevel;
  environment: string;
  service: string;
  event: string;
  operation: string;
  correlationId: string;
  category?: ErrorCategory;
  durationMs?: number;
  message: string;
  error?: SerializedSafeError;
  context?: Record<string, unknown>;
}

export type LogObserver = (entry: StructuredLogEntry, formattedLine: string) => void;

const globalLoggerState = globalThis as unknown as {
  __elevnCorrelationResolver?: () => string | undefined;
  __elevnLogObserver?: LogObserver | null;
};

export function registerCorrelationResolver(resolver: () => string | undefined): void {
  globalLoggerState.__elevnCorrelationResolver = resolver;
}

export function resolveCurrentCorrelationId(): string | undefined {
  try {
    return globalLoggerState.__elevnCorrelationResolver?.();
  } catch {
    return undefined;
  }
}

/**
 * Test-only or diagnostic subscriber hook allowing verification without fragile stdout patching.
 */
export function setLogObserver(observer: LogObserver | null): void {
  globalLoggerState.__elevnLogObserver = observer;
}

export function resolveConfiguredMinLevel(): LogLevel {
  const raw = process.env.ELEVN_LOG_LEVEL?.trim().toUpperCase();
  if (raw === 'DEBUG' || raw === 'INFO' || raw === 'WARN' || raw === 'ERROR' || raw === 'FATAL') {
    return raw;
  }
  return process.env.NODE_ENV === 'production' ? 'INFO' : 'WARN';
}

export function resolveLogFormat(): 'json' | 'pretty' {
  const explicit = process.env.ELEVN_LOG_FORMAT?.trim().toLowerCase();
  if (explicit === 'json' || explicit === 'pretty') {
    return explicit;
  }
  return process.env.NODE_ENV === 'development' ? 'pretty' : 'json';
}

export function generateCorrelationId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID().slice(0, 12);
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Strips credentials, session tokens, Bearer headers, emails, SQL literal payloads,
 * and host file paths before logging or diagnostics so sensitive artifacts never leak.
 */
export function redactSensitiveText(input: string): string {
  return input
    .replace(/gsk_[A-Za-z0-9_-]{8,}/g, '[redacted_groq_key]')
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}(?:\.[A-Za-z0-9_-]*)?/g, '[redacted_jwt]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted_token]')
    .replace(/elevn_session=[^;\s]+/gi, 'elevn_session=[redacted]')
    .replace(/(?:authorization|x-api-key|cookie|set-cookie)\s*[:=]\s*[^\n;]+/gi, '[redacted_header]')
    .replace(
      /\b(token|secret|password|passcode|apikey|api_key|groq_api_key)=([^\s&;"']+)/gi,
      '$1=[redacted]'
    )
    .replace(/([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/g, '[redacted_email]')
    .replace(/VALUES\s*\([^)]+\)/gi, 'VALUES ([redacted_values])')
    .replace(/(WHERE\s+[^;\n]{1,120}?=\s*)'[^']*'/gi, "$1'[redacted]'")
    .replace(/[A-Za-z]:\\(?:[^\\\s"']+[\\/])+/g, '[redacted_path]\\')
    .replace(/\/(?:Users|home|var|etc|tmp|app|opt|root)\/[^\s"']+/g, '[redacted_path]')
    .slice(0, 600);
}

function isSensitiveKey(key: string): boolean {
  return STRICT_SECRET_KEY_PATTERN.test(key) || SENSITIVE_CONTENT_KEY_EXACT.test(key);
}

function sanitizeValue(key: string, value: unknown, depth = 0): unknown {
  if (isSensitiveKey(key)) {
    return '[redacted]';
  }
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSensitiveText(value).slice(0, 240);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (value instanceof Error) {
    return serializeSafeError(value);
  }
  if (Array.isArray(value)) {
    return `[array(${value.length})]`;
  }
  if (typeof value === 'object') {
    if (depth >= 2) {
      return '[object]';
    }
    const nested: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 12);
    for (const [nk, nv] of entries) {
      if (nv === undefined) continue;
      nested[nk] = sanitizeValue(nk, nv, depth + 1);
    }
    return Object.keys(nested).length > 0 ? nested : '[object]';
  }
  return String(value).slice(0, 120);
}

export function sanitizeLogContext(
  context?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!context) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(context)) {
    if (v === undefined) continue;
    clean[k] = sanitizeValue(k, v, 0);
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

export function serializeSafeError(err: unknown): SerializedSafeError | undefined {
  if (err === undefined || err === null) return undefined;
  if (isAppError(err)) {
    return {
      name: err.name || 'AppError',
      message: redactSensitiveText(err.message || err.safeMessage).slice(0, 300),
      ...(err.code ? { code: err.code } : {}),
      category: err.category,
      httpStatus: err.httpStatus,
    };
  }
  if (err instanceof Error) {
    const errWithCode = err as Error & { code?: unknown };
    const code = typeof errWithCode.code === 'string' ? errWithCode.code : undefined;
    return {
      name: err.name || 'Error',
      message: redactSensitiveText(err.message || 'Error').slice(0, 300),
      ...(code ? { code } : {}),
    };
  }
  return {
    name: 'UnknownError',
    message: redactSensitiveText(String(err)).slice(0, 240),
  };
}

function deriveServiceAndEvent(operation: string, explicitService?: string, explicitEvent?: string) {
  let derivedService = operation || 'elevn';
  let derivedEvent = operation || 'log';
  if (operation.startsWith('API ')) {
    derivedService = 'api';
    derivedEvent = operation.slice(4);
  } else {
    const dotIdx = operation.indexOf('.');
    if (dotIdx > 0) {
      derivedService = operation.slice(0, dotIdx);
      derivedEvent = operation.slice(dotIdx + 1);
    }
  }
  return {
    service: explicitService || derivedService,
    event: explicitEvent || derivedEvent,
  };
}

export function formatStructuredLogEntry(
  entry: StructuredLogEntry,
  mode: 'json' | 'pretty' = resolveLogFormat()
): string {
  if (mode === 'json') {
    return JSON.stringify(entry);
  }
  const metaParts: string[] = [
    `cid=${entry.correlationId}`,
    `env=${entry.environment}`,
  ];
  if (entry.durationMs !== undefined) metaParts.push(`dur=${entry.durationMs}ms`);
  if (entry.category) metaParts.push(`cat=${entry.category}`);
  if (entry.error) {
    metaParts.push(`err=${entry.error.name}${entry.error.code ? `(${entry.error.code})` : ''}`);
  }
  if (entry.context) {
    metaParts.push(`ctx=${JSON.stringify(entry.context)}`);
  }
  return `[${entry.timestamp}] ${entry.level.padEnd(5)} [${entry.service}:${entry.event}] ${metaParts.join(' ')} — ${entry.message}`;
}

export interface LogEventParams {
  level: LogLevel;
  operation: string;
  message: string;
  service?: string;
  event?: string;
  category?: ErrorCategory;
  correlationId?: string;
  durationMs?: number;
  error?: unknown;
  context?: Record<string, unknown>;
}

export interface LogMethodOptions {
  service?: string;
  event?: string;
  category?: ErrorCategory;
  correlationId?: string;
  durationMs?: number;
  error?: unknown;
  context?: Record<string, unknown>;
}

function normalizeMethodArgs(
  arg?: LogMethodOptions | Record<string, unknown>,
  correlationId?: string
): LogMethodOptions {
  if (!arg) {
    return correlationId ? { correlationId } : {};
  }
  const candidate = arg as LogMethodOptions;
  const looksStructured =
    'context' in candidate ||
    'durationMs' in candidate ||
    'error' in candidate ||
    'service' in candidate ||
    'event' in candidate ||
    ('category' in candidate && typeof candidate.category === 'string' && KNOWN_ERROR_CATEGORIES.has(candidate.category));

  if (looksStructured) {
    return {
      ...candidate,
      correlationId: candidate.correlationId ?? correlationId,
    };
  }
  return {
    context: arg as Record<string, unknown>,
    correlationId,
  };
}

export function logEvent(params: LogEventParams): void {
  const minLevel = resolveConfiguredMinLevel();
  if (LEVEL_PRIORITY[params.level] < LEVEL_PRIORITY[minLevel]) {
    return;
  }

  const { service, event } = deriveServiceAndEvent(params.operation, params.service, params.event);
  const resolvedCorrelationId =
    params.correlationId ?? resolveCurrentCorrelationId() ?? generateCorrelationId();
  const safeError = params.error !== undefined ? serializeSafeError(params.error) : undefined;
  const safeDuration =
    typeof params.durationMs === 'number' && Number.isFinite(params.durationMs)
      ? Number(params.durationMs.toFixed(2))
      : undefined;

  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level: params.level,
    environment: process.env.NODE_ENV || 'development',
    service,
    event,
    operation: params.operation,
    correlationId: resolvedCorrelationId,
    ...(params.category ?? (params.level === 'ERROR' || params.level === 'FATAL' ? 'INTERNAL_SERVER_ERROR' : undefined)
      ? { category: params.category ?? 'INTERNAL_SERVER_ERROR' }
      : {}),
    ...(safeDuration !== undefined ? { durationMs: safeDuration } : {}),
    message: redactSensitiveText(params.message),
    ...(safeError ? { error: safeError } : {}),
    ...(params.context ? { context: sanitizeLogContext(params.context) } : {}),
  };

  const line = formatStructuredLogEntry(entry);
  globalLoggerState.__elevnLogObserver?.(entry, line);

  if (params.level === 'ERROR' || params.level === 'FATAL') {
    console.error(line);
  } else if (params.level === 'WARN') {
    console.warn(line);
  } else if (params.level === 'INFO') {
    console.info(line);
  } else {
    console.debug(line);
  }
}

export function startDurationTimer(): () => number {
  const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return () => {
    const end = typeof performance !== 'undefined' ? performance.now() : Date.now();
    return Number((end - start).toFixed(2));
  };
}

export const logger = {
  debug(
    operation: string,
    message: string,
    contextOrOpts?: LogMethodOptions | Record<string, unknown>,
    correlationId?: string
  ) {
    logEvent({ level: 'DEBUG', operation, message, ...normalizeMethodArgs(contextOrOpts, correlationId) });
  },
  info(
    operation: string,
    message: string,
    contextOrOpts?: LogMethodOptions | Record<string, unknown>,
    correlationId?: string
  ) {
    logEvent({ level: 'INFO', operation, message, ...normalizeMethodArgs(contextOrOpts, correlationId) });
  },
  warn(operation: string, message: string, opts?: LogMethodOptions | Record<string, unknown>, correlationId?: string) {
    logEvent({ level: 'WARN', operation, message, ...normalizeMethodArgs(opts, correlationId) });
  },
  error(operation: string, message: string, opts?: LogMethodOptions | Record<string, unknown>, correlationId?: string) {
    logEvent({ level: 'ERROR', operation, message, ...normalizeMethodArgs(opts, correlationId) });
  },
  fatal(operation: string, message: string, opts?: LogMethodOptions | Record<string, unknown>, correlationId?: string) {
    logEvent({ level: 'FATAL', operation, message, ...normalizeMethodArgs(opts, correlationId) });
  },
  perf(
    operation: string,
    durationMs: number,
    context?: Record<string, unknown>,
    opts?: { slowWarnThresholdMs?: number; correlationId?: string; message?: string }
  ) {
    const rounded = Number(durationMs.toFixed(2));
    const isSlow = opts?.slowWarnThresholdMs !== undefined && rounded >= opts.slowWarnThresholdMs;
    logEvent({
      level: isSlow ? 'WARN' : 'DEBUG',
      operation,
      durationMs: rounded,
      correlationId: opts?.correlationId,
      message: opts?.message ?? `${operation} completed in ${rounded}ms`,
      context,
    });
  },
};
