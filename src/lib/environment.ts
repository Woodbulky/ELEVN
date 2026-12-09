import { cache } from 'react';
import { cookies } from 'next/headers';
import type { EnvironmentMode } from '@/types';
import { AuthenticationError } from '@/lib/auth/service';
import { getAuthenticatedUserFromCookies } from '@/lib/auth/session';
import { isDemoModeAllowed } from '@/lib/env';
import {
  DEMO_ATHLETE_ID,
  ENV_COOKIE_NAME,
  REAL_ATHLETE_ID,
  assertAnalyticsDataClass,
} from './environment-constants';

export { REAL_ATHLETE_ID, DEMO_ATHLETE_ID, ENV_COOKIE_NAME, assertAnalyticsDataClass };

export interface ActiveScope {
  mode: EnvironmentMode;
  athleteId: string;
  userRealAthleteId: string;
  dataClass: 'REAL' | 'DEMO';
  userId: string;
  userEmail: string;
  userName: string;
  userRole: string;
}

/**
 * Resolves the active environment mode from request cookies.
 * Defaults strictly to 'real' outside request scope or when unset.
 */
export async function getActiveEnvironmentMode(): Promise<EnvironmentMode> {
  if (!isDemoModeAllowed()) {
    return 'real';
  }
  try {
    const cookieStore = await cookies();
    const raw = cookieStore.get(ENV_COOKIE_NAME)?.value;
    return raw === 'demo' ? 'demo' : 'real';
  } catch {
    return 'real';
  }
}

/**
 * Resolves the authenticated user's strict athlete and data_class isolation boundary,
 * or returns null if the current request has no valid active session.
 */
export const getOptionalActiveScope = cache(async (): Promise<ActiveScope | null> => {
  const user = await getAuthenticatedUserFromCookies();
  if (!user) return null;

  const mode = await getActiveEnvironmentMode();
  if (mode === 'demo') {
    return {
      mode: 'demo',
      athleteId: DEMO_ATHLETE_ID,
      userRealAthleteId: user.athleteId,
      dataClass: 'DEMO',
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      userRole: user.role,
    };
  }
  return {
    mode: 'real',
    athleteId: user.athleteId,
    userRealAthleteId: user.athleteId,
    dataClass: 'REAL',
    userId: user.id,
    userEmail: user.email,
    userName: user.name,
    userRole: user.role,
  };
});

/**
 * Requires an authenticated user and returns their strict athlete & data_class boundary.
 * Throws AuthenticationError (HTTP 401 semantics) when unauthenticated.
 */
export async function getActiveScope(): Promise<ActiveScope> {
  const scope = await getOptionalActiveScope();
  if (!scope) {
    throw new AuthenticationError('Authentication required.');
  }
  return scope;
}

// `assertAnalyticsDataClass` is re-exported from ./environment-constants above.
