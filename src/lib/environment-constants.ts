import type { DataClass } from '@/types';
import { AuthorizationAppError } from '@/lib/errors/categories';

export const REAL_ATHLETE_ID = 'athlete-primary';
export const DEMO_ATHLETE_ID = 'demo-athlete-001';
export const ENV_COOKIE_NAME = 'elevn_env';

/**
 * Ensures analytics engines and exports never mix or process TEST or UNKNOWN records.
 */
export function assertAnalyticsDataClass(dataClass: DataClass): asserts dataClass is 'REAL' | 'DEMO' {
  if (dataClass !== 'REAL' && dataClass !== 'DEMO') {
    throw new AuthorizationAppError(
      `Analytics isolation violation: data_class '${dataClass}' is excluded from analytics.`
    );
  }
}
