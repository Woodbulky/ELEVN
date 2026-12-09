'use server';

import { getSqlite } from '@/lib/db';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getActiveScope } from '@/lib/environment';
import { auditDataQuality, type DataQualityReport } from '@/lib/data-quality/service';
import type { ActionResult } from '@/types';

export async function getDataQualityReport(): Promise<ActionResult<DataQualityReport>> {
  try {
    const sqlite = getSqlite();
    const scope = await getActiveScope();
    const report = auditDataQuality(sqlite, scope.athleteId, scope.dataClass);
    return { success: true, data: report };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getDataQualityReport',
      fallbackMessage: 'Failed to generate data quality report.',
    });
  }
}
