export type ErrorCategory =
  | 'VALIDATION_ERROR'
  | 'AUTHENTICATION_ERROR'
  | 'AUTHORIZATION_ERROR'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'DATABASE_ERROR'
  | 'EXTERNAL_SERVICE_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT_ERROR'
  | 'INTERNAL_SERVER_ERROR';

export const ERROR_HTTP_STATUS: Record<ErrorCategory, number> = {
  VALIDATION_ERROR: 400,
  AUTHENTICATION_ERROR: 401,
  AUTHORIZATION_ERROR: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  DATABASE_ERROR: 503,
  EXTERNAL_SERVICE_ERROR: 502,
  NETWORK_ERROR: 503,
  TIMEOUT_ERROR: 504,
  INTERNAL_SERVER_ERROR: 500,
};

export interface AppErrorOptions {
  category: ErrorCategory;
  httpStatus?: number;
  safeMessage?: string;
  code?: string;
  fieldErrors?: Record<string, string[]>;
  retryAfterSeconds?: number;
  exposeToClient?: boolean;
  cause?: unknown;
}

export class AppError extends Error {
  readonly category: ErrorCategory;
  readonly httpStatus: number;
  readonly safeMessage: string;
  readonly code?: string;
  readonly fieldErrors?: Record<string, string[]>;
  readonly retryAfterSeconds?: number;
  readonly exposeToClient: boolean;

  constructor(message: string, opts: AppErrorOptions) {
    super(message, opts.cause !== undefined ? { cause: opts.cause } : undefined);
    this.name = new.target.name;
    this.category = opts.category;
    this.httpStatus = opts.httpStatus ?? ERROR_HTTP_STATUS[opts.category];
    this.safeMessage = opts.safeMessage ?? message;
    this.code = opts.code;
    this.fieldErrors = opts.fieldErrors;
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.exposeToClient = opts.exposeToClient ?? true;
  }
}

export class ValidationAppError extends AppError {
  constructor(
    message: string,
    opts?: { fieldErrors?: Record<string, string[]>; code?: string; httpStatus?: number; cause?: unknown }
  ) {
    super(message, {
      category: 'VALIDATION_ERROR',
      httpStatus: opts?.httpStatus ?? 400,
      safeMessage: message,
      code: opts?.code ?? 'INVALID_REQUEST',
      fieldErrors: opts?.fieldErrors,
      cause: opts?.cause,
    });
  }
}

export class BusinessValidationError extends AppError {
  constructor(
    message: string,
    opts?: { fieldErrors?: Record<string, string[]>; code?: string; cause?: unknown }
  ) {
    super(message, {
      category: 'VALIDATION_ERROR',
      httpStatus: 422,
      safeMessage: message,
      code: opts?.code ?? 'UNPROCESSABLE_ENTITY',
      fieldErrors: opts?.fieldErrors,
      cause: opts?.cause,
    });
  }
}

export class AuthenticationAppError extends AppError {
  constructor(message = 'Authentication required.', opts?: { code?: string; cause?: unknown }) {
    super(message, {
      category: 'AUTHENTICATION_ERROR',
      httpStatus: 401,
      safeMessage: message,
      code: opts?.code ?? 'AUTH_REQUIRED',
      cause: opts?.cause,
    });
  }
}

export class AuthorizationAppError extends AppError {
  constructor(message = 'Access denied.', opts?: { code?: string; cause?: unknown }) {
    super(message, {
      category: 'AUTHORIZATION_ERROR',
      httpStatus: 403,
      safeMessage: message,
      code: opts?.code ?? 'FORBIDDEN',
      cause: opts?.cause,
    });
  }
}

export class NotFoundAppError extends AppError {
  constructor(message = 'Requested resource was not found.', opts?: { code?: string; cause?: unknown }) {
    super(message, {
      category: 'NOT_FOUND',
      httpStatus: 404,
      safeMessage: message,
      code: opts?.code ?? 'NOT_FOUND',
      cause: opts?.cause,
    });
  }
}

export class ConflictAppError extends AppError {
  constructor(message = 'Request conflicts with existing state.', opts?: { code?: string; cause?: unknown }) {
    super(message, {
      category: 'CONFLICT',
      httpStatus: 409,
      safeMessage: message,
      code: opts?.code ?? 'CONFLICT',
      cause: opts?.cause,
    });
  }
}

export class RateLimitAppError extends AppError {
  constructor(retryAfterSeconds: number, message?: string) {
    const wait = Math.max(1, Math.ceil(retryAfterSeconds));
    const resolvedMsg = message ?? `Rate limit exceeded. Please wait ${wait}s before retrying.`;
    super(resolvedMsg, {
      category: 'RATE_LIMITED',
      httpStatus: 429,
      safeMessage: resolvedMsg,
      code: 'RATE_LIMITED',
      retryAfterSeconds: wait,
    });
  }
}

export class DatabaseAppError extends AppError {
  constructor(
    safeMessage = 'A database error occurred while processing this request.',
    opts?: { httpStatus?: number; code?: string; internalMessage?: string; cause?: unknown }
  ) {
    super(opts?.internalMessage ?? safeMessage, {
      category: 'DATABASE_ERROR',
      httpStatus: opts?.httpStatus ?? 503,
      safeMessage,
      code: opts?.code ?? 'DATABASE_ERROR',
      exposeToClient: false,
      cause: opts?.cause,
    });
  }
}

export class ExternalServiceAppError extends AppError {
  constructor(
    safeMessage = 'External AI service is temporarily unavailable.',
    opts?: { httpStatus?: number; code?: string; retryAfterSeconds?: number; internalMessage?: string; cause?: unknown }
  ) {
    super(opts?.internalMessage ?? safeMessage, {
      category: 'EXTERNAL_SERVICE_ERROR',
      httpStatus: opts?.httpStatus ?? 502,
      safeMessage,
      code: opts?.code ?? 'EXTERNAL_SERVICE_ERROR',
      retryAfterSeconds: opts?.retryAfterSeconds,
      exposeToClient: false,
      cause: opts?.cause,
    });
  }
}

export class NetworkAppError extends AppError {
  constructor(
    safeMessage = 'Upstream service is temporarily unreachable.',
    opts?: { httpStatus?: number; code?: string; internalMessage?: string; cause?: unknown }
  ) {
    super(opts?.internalMessage ?? safeMessage, {
      category: 'NETWORK_ERROR',
      httpStatus: opts?.httpStatus ?? 503,
      safeMessage,
      code: opts?.code ?? 'NETWORK_ERROR',
      exposeToClient: false,
      cause: opts?.cause,
    });
  }
}

export class TimeoutAppError extends AppError {
  constructor(
    safeMessage = 'The operation timed out. Please try again.',
    opts?: { code?: string; internalMessage?: string; cause?: unknown }
  ) {
    super(opts?.internalMessage ?? safeMessage, {
      category: 'TIMEOUT_ERROR',
      httpStatus: 504,
      safeMessage,
      code: opts?.code ?? 'TIMEOUT_ERROR',
      exposeToClient: false,
      cause: opts?.cause,
    });
  }
}

export class InternalServerAppError extends AppError {
  constructor(
    safeMessage = 'An unexpected internal error occurred.',
    opts?: { code?: string; internalMessage?: string; cause?: unknown }
  ) {
    super(opts?.internalMessage ?? safeMessage, {
      category: 'INTERNAL_SERVER_ERROR',
      httpStatus: 500,
      safeMessage,
      code: opts?.code ?? 'INTERNAL_SERVER_ERROR',
      exposeToClient: false,
      cause: opts?.cause,
    });
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
