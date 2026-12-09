'use server';

import { cookies, headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { getDb, schema } from '@/lib/db';
import { and, eq, sql } from 'drizzle-orm';
import { ValidationAppError } from '@/lib/errors/categories';
import { logger } from '@/lib/errors/logger';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  DEMO_ATHLETE_ID,
  ENV_COOKIE_NAME,
  getOptionalActiveScope,
} from '@/lib/environment';
import { requireAuthenticatedUser } from '@/lib/auth/session';
import { isDemoModeAllowed, isHttpsCookieForced } from '@/lib/env';
import type { ActionResult, EnvironmentMode } from '@/types';

export async function switchEnvironment(mode: EnvironmentMode): Promise<ActionResult<{ mode: EnvironmentMode }>> {
  try {
    await requireAuthenticatedUser();
    if (mode !== 'real' && mode !== 'demo') {
      throw new ValidationAppError("Invalid environment mode. Expected 'real' or 'demo'.");
    }
    if (mode === 'demo' && !isDemoModeAllowed()) {
      throw new ValidationAppError('Demo sandbox mode is disabled in this environment.');
    }
    const cookieStore = await cookies();
    const headerStore = await headers();
    const forwardedProto = headerStore.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
    const isHttps = forwardedProto === 'https' || isHttpsCookieForced();
    cookieStore.set(ENV_COOKIE_NAME, mode, {
      httpOnly: true,
      sameSite: 'lax',
      secure: isHttps,
      path: '/',
      maxAge: 60 * 60 * 24 * 30,
    });
    revalidatePath('/', 'layout');
    return { success: true, data: { mode } };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.switchEnvironment',
      fallbackMessage: 'Failed to switch environment.',
    });
  }
}

export interface ClassificationCounts {
  REAL: number;
  DEMO: number;
  TEST: number;
  UNKNOWN: number;
}

export interface EnvironmentStateSummary {
  authenticated: boolean;
  mode: EnvironmentMode;
  dataClass: 'REAL' | 'DEMO';
  athleteId: string;
  athleteName: string;
  userEmail: string | null;
  userName: string | null;
  userRole: string | null;
  demoModeEnabled: boolean;
  matchCountsByClass: ClassificationCounts;
  degraded?: boolean;
}

function makeEmptyEnvState(): EnvironmentStateSummary {
  return {
    authenticated: false,
    mode: 'real',
    dataClass: 'REAL',
    athleteId: '',
    athleteName: '',
    userEmail: null,
    userName: null,
    userRole: null,
    demoModeEnabled: isDemoModeAllowed(),
    matchCountsByClass: { REAL: 0, DEMO: 0, TEST: 0, UNKNOWN: 0 },
  };
}

export async function getEnvironmentState(): Promise<EnvironmentStateSummary> {
  try {
    const scope = await getOptionalActiveScope();
    if (!scope) {
      return makeEmptyEnvState();
    }

    const db = getDb();

    const activeAthlete = db
      .select({ name: schema.athletes.name })
      .from(schema.athletes)
      .where(
        and(
          eq(schema.athletes.id, scope.athleteId),
          eq(schema.athletes.dataClass, scope.dataClass),
          eq(schema.athletes.recordStatus, 'active')
        )
      )
      .get();

    const realCountRow = db
      .select({ count: sql<number>`count(*)` })
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.athleteId, scope.userRealAthleteId),
          eq(schema.matches.dataClass, 'REAL'),
          eq(schema.matches.recordStatus, 'active')
        )
      )
      .get();

    const demoCountRow = db
      .select({ count: sql<number>`count(*)` })
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.athleteId, DEMO_ATHLETE_ID),
          eq(schema.matches.dataClass, 'DEMO'),
          eq(schema.matches.recordStatus, 'active')
        )
      )
      .get();

    const matchCountsByClass: ClassificationCounts = {
      REAL: Number(realCountRow?.count ?? 0),
      DEMO: Number(demoCountRow?.count ?? 0),
      TEST: 0,
      UNKNOWN: 0,
    };

    return {
      authenticated: true,
      mode: scope.mode,
      dataClass: scope.dataClass,
      athleteId: scope.athleteId,
      athleteName:
        activeAthlete?.name ||
        (scope.mode === 'demo' ? 'Demo Athlete' : scope.userName || 'Real Athlete'),
      userEmail: scope.userEmail,
      userName: scope.userName,
      userRole: scope.userRole,
      demoModeEnabled: isDemoModeAllowed(),
      matchCountsByClass,
    };
  } catch (error) {
    logger.error(
      'actions.getEnvironmentState',
      error instanceof Error ? error.message : 'Unable to resolve environment state',
      { category: 'DATABASE_ERROR' }
    );
    return { ...makeEmptyEnvState(), degraded: true };
  }
}
