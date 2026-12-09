import type Database from 'better-sqlite3';
import { and, eq, gt, isNull, ne, sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { z } from 'zod';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { AuthenticationAppError, DatabaseAppError } from '@/lib/errors/categories';
import { logger } from '@/lib/errors/logger';
import { classifySqliteError } from '@/lib/errors/normalize';
import { REAL_ATHLETE_ID } from '@/lib/environment-constants';
import { RESET_TOKEN_TTL_MS, SESSION_TTL_SECONDS } from './constants';
import {
  generateRandomToken,
  hashPassword,
  hashToken,
  runDummyPasswordCheck,
  signSessionToken,
  verifyPassword,
  verifySignedSessionCookie,
} from './crypto';

export type AuthDb = BetterSQLite3Database<typeof schema>;

export interface AuthenticatedUserView {
  id: string;
  sessionId: string;
  email: string;
  name: string;
  athleteId: string;
  role: string;
}

export interface AuthServiceDeps {
  db?: AuthDb;
  sqlite?: Database.Database;
}

export class AuthenticationError extends AuthenticationAppError {
  readonly statusCode = 401;
  constructor(message = 'Authentication required.') {
    super(message);
    this.name = 'AuthenticationError';
  }
}

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(160, 'Email must be 160 characters or fewer.');

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required.')
  .max(100, 'Name must be 100 characters or fewer.');

export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be 128 characters or fewer.')
  .refine((p) => /[A-Za-z]/.test(p) && /[0-9]/.test(p), {
    message: 'Password must include at least one letter and one number.',
  });

export const registerInputSchema = z.object({
  email: emailSchema,
  name: displayNameSchema,
  password: passwordSchema,
});

export const loginInputSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(128),
});

export const recoverRequestSchema = z.object({
  email: emailSchema,
});

export const recoverResetSchema = z.object({
  token: z.string().trim().min(16, 'Recovery token is invalid.').max(256),
  newPassword: passwordSchema,
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required.').max(128),
  newPassword: passwordSchema,
});

function resolvePair(deps?: AuthServiceDeps): { db: AuthDb; sqlite: Database.Database | null } {
  if (deps?.sqlite) {
    const db = (deps.db ?? drizzle(deps.sqlite, { schema })) as AuthDb;
    return { db, sqlite: deps.sqlite };
  }
  if (deps?.db) {
    const attached = (deps.db as { $client?: Database.Database }).$client;
    return { db: deps.db, sqlite: attached && typeof attached.transaction === 'function' ? attached : null };
  }
  const db = getDb() as unknown as AuthDb;
  return { db, sqlite: resolveSqliteClient(db) };
}

function issueSessionForUser(
  db: AuthDb,
  user: { id: string; email: string; name: string; athleteId: string; role: string },
  userAgent?: string | null
) {
  const rawToken = generateRandomToken(32);
  const tokenHash = hashToken(rawToken);
  const sessionId = crypto.randomUUID();
  const now = Date.now();
  const expiresAtMs = now + SESSION_TTL_SECONDS * 1000;
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(expiresAtMs).toISOString();

  db.insert(schema.userSessions)
    .values({
      id: sessionId,
      userId: user.id,
      tokenHash,
      expiresAt,
      revokedAt: null,
      userAgent: userAgent ? userAgent.slice(0, 250) : null,
      createdAt: nowIso,
      lastSeenAt: nowIso,
    })
    .run();

  return {
    cookieValue: signSessionToken(rawToken, expiresAtMs),
    expiresAt,
    sessionUser: {
      id: user.id,
      sessionId,
      email: user.email,
      name: user.name,
      athleteId: user.athleteId,
      role: user.role,
    } satisfies AuthenticatedUserView,
  };
}

/**
 * Registers a new user. When no user exists yet and `athlete-primary` is unclaimed,
 * the first registered user claims the existing `REAL` `athlete-primary` profile and data.
 * All subsequent users receive a newly created isolated `REAL` athlete profile.
 */
export function registerUserAccount(
  input: unknown,
  options?: AuthServiceDeps & { userAgent?: string | null }
):
  | {
      ok: true;
      user: AuthenticatedUserView;
      cookieValue: string;
      expiresAt: string;
      claimedLegacyAthlete: boolean;
      onboardingStatus: 'not_started' | 'in_progress' | 'completed';
    }
  | { ok: false; status: number; error: string } {
  const parsed = registerInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message || 'Invalid registration fields.',
    };
  }

  const { email, name, password } = parsed.data;
  const { db, sqlite } = resolvePair(options);
  if (!sqlite) {
    throw new DatabaseAppError('Database transaction support unavailable for registration.');
  }
  const passwordHash = hashPassword(password);
  const userId = crypto.randomUUID();
  const nowIso = new Date().toISOString();

  let txResult:
    | { conflict: true }
    | {
        conflict: false;
        claimedLegacyAthlete: boolean;
        onboardingStatus: 'not_started' | 'in_progress' | 'completed';
        cookieValue: string;
        expiresAt: string;
        sessionUser: AuthenticatedUserView;
      };
  try {
    txResult = runWriteTransaction(sqlite, () => {
      const existingEmail = db
        .select({ id: schema.users.id })
        .from(schema.users)
        .where(eq(schema.users.email, email))
        .get();
      if (existingEmail) {
        return { conflict: true as const };
      }

      const userCountRow = db
        .select({ count: sql<number>`count(*)` })
        .from(schema.users)
        .get();
      const totalUsers = Number(userCountRow?.count ?? 0);

      let athleteId: string;
      let claimedLegacyAthlete = false;

      const legacyAthlete =
        totalUsers === 0
          ? db
              .select()
              .from(schema.athletes)
              .where(
                and(
                  eq(schema.athletes.id, REAL_ATHLETE_ID),
                  eq(schema.athletes.dataClass, 'REAL'),
                  isNull(schema.athletes.userId)
                )
              )
              .get()
          : undefined;

      let onboardingStatus: 'not_started' | 'in_progress' | 'completed' = 'not_started';
      if (legacyAthlete) {
        athleteId = legacyAthlete.id;
        claimedLegacyAthlete = true;
        onboardingStatus =
          legacyAthlete.onboardingStatus === 'completed' ||
          Boolean(legacyAthlete.playingRole && legacyAthlete.experienceLevel)
            ? 'completed'
            : 'in_progress';
        db.update(schema.athletes)
          .set({
            userId,
            name: legacyAthlete.name?.trim() ? legacyAthlete.name : name,
            onboardingStatus,
            onboardingStep: onboardingStatus === 'completed' ? 6 : legacyAthlete.onboardingStep,
            updatedAt: nowIso,
          })
          .where(eq(schema.athletes.id, legacyAthlete.id))
          .run();
      } else {
        athleteId = crypto.randomUUID();
        db.insert(schema.athletes)
          .values({
            id: athleteId,
            userId,
            name,
            onboardingStatus: 'not_started',
            onboardingStep: 1,
            dataClass: 'REAL',
            source: 'manual',
            recordStatus: 'active',
            recordedAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }

      const assignedRole = claimedLegacyAthlete ? 'admin' : 'athlete';

      db.insert(schema.users)
        .values({
          id: userId,
          email,
          name,
          passwordHash,
          athleteId,
          role: assignedRole,
          recordStatus: 'active',
          lastLoginAt: nowIso,
          passwordUpdatedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      const issued = issueSessionForUser(
        db,
        { id: userId, email, name, athleteId, role: assignedRole },
        options?.userAgent
      );
      return {
        conflict: false as const,
        claimedLegacyAthlete,
        onboardingStatus,
        ...issued,
      };
    });
  } catch (err) {
    const sqliteErr = classifySqliteError(err);
    if (sqliteErr?.httpStatus === 409) {
      logger.warn('auth.register.conflict', 'Registration rejected due to duplicate email', {
        category: 'CONFLICT',
      });
      return { ok: false, status: 409, error: 'An account with this email already exists.' };
    }
    throw err;
  }

  if (txResult.conflict) {
    logger.warn('auth.register.conflict', 'Registration rejected due to existing email', {
      category: 'CONFLICT',
    });
    return { ok: false, status: 409, error: 'An account with this email already exists.' };
  }

  logger.info('auth.register.success', 'User account registered cleanly', {
    context: {
      userId: txResult.sessionUser.id,
      athleteId: txResult.sessionUser.athleteId,
      role: txResult.sessionUser.role,
      claimedLegacyAthlete: txResult.claimedLegacyAthlete,
      onboardingStatus: txResult.onboardingStatus,
    },
  });

  return {
    ok: true,
    user: txResult.sessionUser,
    cookieValue: txResult.cookieValue,
    expiresAt: txResult.expiresAt,
    claimedLegacyAthlete: txResult.claimedLegacyAthlete,
    onboardingStatus: txResult.onboardingStatus,
  };
}

export type BootstrapAdminResult =
  | { status: 'disabled' }
  | { status: 'created' | 'promoted' | 'unchanged'; userId: string }
  | { status: 'invalid'; error: string };

/**
 * Ensures the admin account named by `ELEVN_ADMIN_EMAIL` exists with role `admin`.
 *
 * Runs at server startup, so the address is claimed before any visitor could register it
 * (registration does not verify email ownership). When the account does not exist it is created
 * with `ELEVN_ADMIN_PASSWORD` through the normal registration path. When it already exists it is
 * promoted to admin and its password is left untouched. Removing the env vars does not demote anyone.
 */
export type AdminBootstrapEnv = Partial<
  Record<'ELEVN_ADMIN_EMAIL' | 'ELEVN_ADMIN_PASSWORD' | 'ELEVN_ADMIN_NAME', string>
>;

export function ensureBootstrapAdminAccount(
  options?: AuthServiceDeps & { env?: AdminBootstrapEnv }
): BootstrapAdminResult {
  const env: AdminBootstrapEnv = options?.env ?? {
    ELEVN_ADMIN_EMAIL: process.env.ELEVN_ADMIN_EMAIL,
    ELEVN_ADMIN_PASSWORD: process.env.ELEVN_ADMIN_PASSWORD,
    ELEVN_ADMIN_NAME: process.env.ELEVN_ADMIN_NAME,
  };
  const rawEmail = env.ELEVN_ADMIN_EMAIL?.trim();
  const rawPassword = env.ELEVN_ADMIN_PASSWORD ?? '';
  if (!rawEmail) return { status: 'disabled' };

  const parsedEmail = emailSchema.safeParse(rawEmail);
  if (!parsedEmail.success) {
    return { status: 'invalid', error: 'ELEVN_ADMIN_EMAIL is not a valid email address.' };
  }
  const email = parsedEmail.data;
  const { db, sqlite } = resolvePair(options);
  if (!sqlite) {
    throw new DatabaseAppError('Database transaction support unavailable for admin bootstrap.');
  }

  const existing = db
    .select({ id: schema.users.id, role: schema.users.role })
    .from(schema.users)
    .where(eq(schema.users.email, email))
    .get();

  if (existing) {
    if (existing.role === 'admin') return { status: 'unchanged', userId: existing.id };
    db.update(schema.users)
      .set({ role: 'admin', updatedAt: new Date().toISOString() })
      .where(eq(schema.users.id, existing.id))
      .run();
    logger.info('auth.admin.bootstrap', 'Existing account promoted to admin from ELEVN_ADMIN_EMAIL', {
      context: { userId: existing.id, status: 'promoted' },
    });
    return { status: 'promoted', userId: existing.id };
  }

  const parsedPassword = passwordSchema.safeParse(rawPassword);
  if (!parsedPassword.success) {
    return {
      status: 'invalid',
      error: `ELEVN_ADMIN_PASSWORD is required to create the admin account: ${parsedPassword.error.issues[0]?.message ?? 'invalid password.'}`,
    };
  }

  const name = env.ELEVN_ADMIN_NAME?.trim() || email.split('@')[0].slice(0, 100) || 'Admin';
  const reg = registerUserAccount({ email, name, password: parsedPassword.data }, { db, sqlite });
  if (!reg.ok) {
    return { status: 'invalid', error: reg.error };
  }

  const nowIso = new Date().toISOString();
  runWriteTransaction(sqlite, () => {
    db.update(schema.users).set({ role: 'admin', updatedAt: nowIso }).where(eq(schema.users.id, reg.user.id)).run();
    // Registration issues a session for the browser that registered; none exists here, so revoke it.
    db.update(schema.userSessions)
      .set({ revokedAt: nowIso })
      .where(eq(schema.userSessions.id, reg.user.sessionId))
      .run();
  });
  logger.info('auth.admin.bootstrap', 'Admin account created from ELEVN_ADMIN_EMAIL', {
    context: { userId: reg.user.id, status: 'created' },
  });
  return { status: 'created', userId: reg.user.id };
}

export function loginUserAccount(
  input: unknown,
  options?: AuthServiceDeps & { userAgent?: string | null }
):
  | {
      ok: true;
      user: AuthenticatedUserView;
      cookieValue: string;
      expiresAt: string;
      onboardingStatus: 'not_started' | 'in_progress' | 'completed';
    }
  | { ok: false; status: number; error: string } {
  const parsed = loginInputSchema.safeParse(input);
  if (!parsed.success) {
    logger.warn('auth.login.failed', 'Login rejected due to malformed payload', {
      category: 'VALIDATION_ERROR',
      context: { reason: 'validation_failed' },
    });
    return { ok: false, status: 400, error: parsed.error.issues[0]?.message || 'Invalid credentials.' };
  }

  const { email, password } = parsed.data;
  const { db, sqlite } = resolvePair(options);

  const user = db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.email, email), eq(schema.users.recordStatus, 'active')))
    .get();

  if (!user) {
    runDummyPasswordCheck(password);
    logger.warn('auth.login.failed', 'Login failed for unknown or inactive account', {
      category: 'AUTHENTICATION_ERROR',
      context: { reason: 'invalid_credentials' },
    });
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  if (!verifyPassword(password, user.passwordHash)) {
    logger.warn('auth.login.failed', 'Login failed due to invalid credentials', {
      category: 'AUTHENTICATION_ERROR',
      context: { userId: user.id, reason: 'invalid_credentials' },
    });
    return { ok: false, status: 401, error: 'Invalid email or password.' };
  }

  const nowIso = new Date().toISOString();
  const commitLogin = () => {
    const upd = db
      .update(schema.users)
      .set({ lastLoginAt: nowIso, updatedAt: nowIso })
      .where(and(eq(schema.users.id, user.id), eq(schema.users.recordStatus, 'active')))
      .run();
    if (upd.changes !== 1) {
      throw new DatabaseAppError('Unable to finalize login session.');
    }

    return issueSessionForUser(
      db,
      {
        id: user.id,
        email: user.email,
        name: user.name,
        athleteId: user.athleteId,
        role: user.role,
      },
      options?.userAgent
    );
  };

  const issued = sqlite ? runWriteTransaction(sqlite, commitLogin) : commitLogin();

  const athleteRow = db
    .select({ onboardingStatus: schema.athletes.onboardingStatus, playingRole: schema.athletes.playingRole, experienceLevel: schema.athletes.experienceLevel })
    .from(schema.athletes)
    .where(and(eq(schema.athletes.id, issued.sessionUser.athleteId), eq(schema.athletes.dataClass, 'REAL')))
    .get();
  const onboardingStatus: 'not_started' | 'in_progress' | 'completed' =
    athleteRow?.onboardingStatus === 'completed' ||
    Boolean(athleteRow?.playingRole && athleteRow?.experienceLevel)
      ? 'completed'
      : athleteRow?.onboardingStatus === 'in_progress'
        ? 'in_progress'
        : 'not_started';

  logger.info('auth.login.success', 'User authenticated successfully', {
    context: {
      userId: issued.sessionUser.id,
      athleteId: issued.sessionUser.athleteId,
      role: issued.sessionUser.role,
      onboardingStatus,
    },
  });

  return {
    ok: true,
    user: issued.sessionUser,
    cookieValue: issued.cookieValue,
    expiresAt: issued.expiresAt,
    onboardingStatus,
  };
}

export function resolveAuthenticatedSession(
  rawCookieValue: string | undefined | null,
  options?: AuthServiceDeps & { nowMs?: number }
): AuthenticatedUserView | null {
  const nowMs = options?.nowMs ?? Date.now();
  const verified = verifySignedSessionCookie(rawCookieValue, nowMs);
  if (!verified) return null;

  const { db } = resolvePair(options);
  const nowIso = new Date(nowMs).toISOString();
  const tokenHash = hashToken(verified.token);

  const sess = db
    .select()
    .from(schema.userSessions)
    .where(
      and(
        eq(schema.userSessions.tokenHash, tokenHash),
        isNull(schema.userSessions.revokedAt),
        gt(schema.userSessions.expiresAt, nowIso)
      )
    )
    .get();

  if (!sess) return null;

  const user = db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.id, sess.userId), eq(schema.users.recordStatus, 'active')))
    .get();

  if (!user) return null;

  return {
    id: user.id,
    sessionId: sess.id,
    email: user.email,
    name: user.name,
    athleteId: user.athleteId,
    role: user.role,
  };
}

export function revokeSessionByCookie(
  rawCookieValue: string | undefined | null,
  options?: AuthServiceDeps
): void {
  const parsed = verifySignedSessionCookie(rawCookieValue);
  if (!parsed) {
    logger.debug('auth.logout', 'Logout invoked without valid active session cookie', { revoked: false });
    return;
  }
  const { db } = resolvePair(options);
  const tokenHash = hashToken(parsed.token);
  const res = db
    .update(schema.userSessions)
    .set({ revokedAt: new Date().toISOString() })
    .where(and(eq(schema.userSessions.tokenHash, tokenHash), isNull(schema.userSessions.revokedAt)))
    .run();
  logger.info('auth.logout', 'Session terminated cleanly', {
    revoked: res.changes > 0,
  });
}

export function requestPasswordReset(
  input: unknown,
  options?: AuthServiceDeps
):
  | { ok: true; message: string; issued: boolean; _serverToken?: string }
  | { ok: false; status: number; error: string } {
  const parsed = recoverRequestSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues[0]?.message || 'Invalid email.' };
  }

  const { db, sqlite } = resolvePair(options);
  if (!sqlite) {
    throw new DatabaseAppError('Database transaction support unavailable.');
  }
  const user = db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.email, parsed.data.email), eq(schema.users.recordStatus, 'active')))
    .get();

  const genericMsg =
    'If an account matches that email, a single-use 15-minute recovery request has been recorded.';

  if (!user) {
    return { ok: true, message: genericMsg, issued: false };
  }

  const rawToken = generateRandomToken(24);
  const tokenHash = hashToken(rawToken);
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + RESET_TOKEN_TTL_MS).toISOString();

  runWriteTransaction(sqlite, () => {
    // Invalidate earlier unused reset tokens for this user
    db.update(schema.passwordResetTokens)
      .set({ usedAt: nowIso })
      .where(and(eq(schema.passwordResetTokens.userId, user.id), isNull(schema.passwordResetTokens.usedAt)))
      .run();

    db.insert(schema.passwordResetTokens)
      .values({
        id: crypto.randomUUID(),
        userId: user.id,
        tokenHash,
        expiresAt,
        usedAt: null,
        createdAt: nowIso,
      })
      .run();
  });

  logger.info('auth.requestPasswordReset', 'Password recovery token generated', {
    userId: user.id,
    expiresAt,
  });

  return { ok: true, message: genericMsg, issued: true, _serverToken: rawToken };
}

export function resetPasswordWithToken(
  input: unknown,
  options?: AuthServiceDeps
): { ok: true; message: string } | { ok: false; status: number; error: string } {
  const parsed = recoverResetSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message || 'Invalid reset token or password.',
    };
  }

  const { db, sqlite } = resolvePair(options);
  if (!sqlite) {
    throw new DatabaseAppError('Database transaction support unavailable.');
  }
  const tokenHash = hashToken(parsed.data.token);
  const nowIso = new Date().toISOString();

  const result = runWriteTransaction(sqlite, () => {
    const tokenRow = db
      .select()
      .from(schema.passwordResetTokens)
      .where(
        and(
          eq(schema.passwordResetTokens.tokenHash, tokenHash),
          isNull(schema.passwordResetTokens.usedAt),
          gt(schema.passwordResetTokens.expiresAt, nowIso)
        )
      )
      .get();

    if (!tokenRow) {
      return { valid: false as const };
    }

    const newHash = hashPassword(parsed.data.newPassword);

    const tokUpd = db
      .update(schema.passwordResetTokens)
      .set({ usedAt: nowIso })
      .where(and(eq(schema.passwordResetTokens.id, tokenRow.id), isNull(schema.passwordResetTokens.usedAt)))
      .run();
    if (tokUpd.changes !== 1) {
      return { valid: false as const };
    }

    const usrUpd = db
      .update(schema.users)
      .set({
        passwordHash: newHash,
        passwordUpdatedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(and(eq(schema.users.id, tokenRow.userId), eq(schema.users.recordStatus, 'active')))
      .run();
    if (usrUpd.changes !== 1) {
      throw new DatabaseAppError('Unable to update account password.');
    }

    // Immediately invalidate all active sessions across devices after password recovery
    db.update(schema.userSessions)
      .set({ revokedAt: nowIso })
      .where(and(eq(schema.userSessions.userId, tokenRow.userId), isNull(schema.userSessions.revokedAt)))
      .run();

    return { valid: true as const };
  });

  if (!result.valid) {
    logger.warn('auth.password.reset_failed', 'Password reset attempted with invalid or expired token', {
      category: 'AUTHENTICATION_ERROR',
    });
    return { ok: false, status: 400, error: 'Recovery token is invalid or has expired.' };
  }

  logger.info('auth.password.reset_success', 'Account password reset and prior sessions revoked');
  return {
    ok: true,
    message: 'Password updated cleanly. All previous sessions have been invalidated; please sign in.',
  };
}

export function changeUserPassword(
  userId: string,
  currentSessionId: string,
  input: unknown,
  options?: AuthServiceDeps
): { ok: true; message: string } | { ok: false; status: number; error: string } {
  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      status: 400,
      error: parsed.error.issues[0]?.message || 'Invalid password input.',
    };
  }

  const { db, sqlite } = resolvePair(options);
  if (!sqlite) {
    throw new DatabaseAppError('Database transaction support unavailable.');
  }
  const user = db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.id, userId), eq(schema.users.recordStatus, 'active')))
    .get();

  if (!user || !verifyPassword(parsed.data.currentPassword, user.passwordHash)) {
    logger.warn('auth.password.change_failed', 'Password change rejected due to incorrect current password', {
      category: 'AUTHENTICATION_ERROR',
      context: { userId },
    });
    return { ok: false, status: 401, error: 'Current password is incorrect.' };
  }

  const nowIso = new Date().toISOString();
  const newHash = hashPassword(parsed.data.newPassword);

  runWriteTransaction(sqlite, () => {
    const usrUpd = db
      .update(schema.users)
      .set({
        passwordHash: newHash,
        passwordUpdatedAt: nowIso,
        updatedAt: nowIso,
      })
      .where(and(eq(schema.users.id, user.id), eq(schema.users.recordStatus, 'active')))
      .run();
    if (usrUpd.changes !== 1) {
      throw new DatabaseAppError('Unable to update account credentials.');
    }

    db.update(schema.userSessions)
      .set({ revokedAt: nowIso })
      .where(
        and(
          eq(schema.userSessions.userId, user.id),
          ne(schema.userSessions.id, currentSessionId),
          isNull(schema.userSessions.revokedAt)
        )
      )
      .run();
  });

  logger.info('auth.password.changed', 'User password updated cleanly and sibling sessions revoked', {
    userId,
  });
  return { ok: true, message: 'Password updated cleanly.' };
}
