'use server';

import { and, eq } from 'drizzle-orm';
import { getDb, schema } from '@/lib/db';
import { NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getActiveScope } from '@/lib/environment';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import type { BaselineDomain } from '@/services/analytics';
import {
  cancelBackgroundJob,
  enqueueBackgroundJob,
  getIntelligenceJobHistory,
  getIntelligenceScheduleStatus,
  processQueuedIntelligenceJobs,
  retryFailedIntelligenceJob,
  runDailyAnalysis,
  runWeeklyAnalysis,
  scheduleBackgroundWorkerDrain,
  type EnqueueBackgroundJobResult,
  type IntelligenceJobRecordView,
  type QueueDrainReport,
  type TriggerExecutionResult,
} from '@/services/intelligence';
import { revalidateAppPaths } from '@/lib/navigation/revalidate';
import type { ActionResult } from '@/types';

const VALID_TRIGGER_TYPES = new Set(['EVENT', 'DAILY', 'WEEKLY']);
const VALID_JOB_STATUSES = new Set(['pending', 'running', 'completed', 'failed', 'skipped']);
const VALID_ENQUEUE_KINDS = new Set(['daily', 'weekly', 'baseline_recalc', 'ai_report']);
const VALID_BASELINE_DOMAINS = new Set<BaselineDomain>(['cricket', 'athletic', 'recovery']);

export async function triggerDailyIntelligenceNow(
  referenceDate?: string
): Promise<ActionResult<TriggerExecutionResult>> {
  try {
    if (referenceDate && !isValidCalendarDate(referenceDate)) {
      throw new ValidationAppError(`Invalid referenceDate '${referenceDate}'. Expected YYYY-MM-DD.`);
    }
    const scope = await getActiveScope();
    const result = await runDailyAnalysis({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate,
    });
    if (result.status === 'failed') {
      return {
        success: false,
        error: result.errorMessage || 'Daily intelligence analysis failed.',
        category: 'INTERNAL_SERVER_ERROR',
      };
    }
    revalidateAppPaths(['/', '/insights', '/performance', '/report']);
    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.triggerDailyIntelligenceNow',
      fallbackMessage: 'Failed to run daily intelligence analysis.',
    });
  }
}

export async function triggerWeeklyIntelligenceNow(
  referenceDate?: string
): Promise<ActionResult<TriggerExecutionResult>> {
  try {
    if (referenceDate && !isValidCalendarDate(referenceDate)) {
      throw new ValidationAppError(`Invalid referenceDate '${referenceDate}'. Expected YYYY-MM-DD.`);
    }
    const scope = await getActiveScope();
    const result = await runWeeklyAnalysis({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate,
    });
    if (result.status === 'failed') {
      return {
        success: false,
        error: result.errorMessage || 'Weekly intelligence analysis failed.',
        category: 'INTERNAL_SERVER_ERROR',
      };
    }
    revalidateAppPaths(['/', '/insights', '/performance', '/report']);
    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.triggerWeeklyIntelligenceNow',
      fallbackMessage: 'Failed to run weekly intelligence analysis.',
    });
  }
}

export async function retryFailedJobAction(
  jobId: string,
  force = false
): Promise<ActionResult<TriggerExecutionResult>> {
  try {
    if (!jobId || !jobId.trim()) {
      throw new ValidationAppError('Job ID is required.');
    }
    const db = getDb();
    const scope = await getActiveScope();
    const job = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.id, jobId),
          eq(schema.intelligenceJobs.athleteId, scope.athleteId),
          eq(schema.intelligenceJobs.dataClass, scope.dataClass)
        )
      )
      .get();

    if (!job) {
      throw new NotFoundAppError('Intelligence job not found in active environment.');
    }

    const result = await retryFailedIntelligenceJob(jobId, { force });
    if (result.status === 'failed') {
      return {
        success: false,
        error: result.errorMessage || 'Intelligence job retry failed.',
        category: 'INTERNAL_SERVER_ERROR',
      };
    }
    revalidateAppPaths(['/', '/insights', '/performance', '/report']);
    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.retryFailedJobAction',
      fallbackMessage: 'Failed to retry intelligence job.',
    });
  }
}

export async function fetchIntelligenceJobsAndSchedules(options?: {
  limit?: number;
  triggerType?: string;
  status?: string;
}): Promise<
  ActionResult<{
    jobs: IntelligenceJobRecordView[];
    schedules: ReturnType<typeof getIntelligenceScheduleStatus>;
  }>
> {
  try {
    if (options?.limit !== undefined && (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 200)) {
      throw new ValidationAppError('Invalid limit. Expected integer between 1 and 200.');
    }
    const cleanTrigger = options?.triggerType?.trim().toUpperCase();
    if (cleanTrigger && !VALID_TRIGGER_TYPES.has(cleanTrigger)) {
      throw new ValidationAppError("Invalid triggerType. Expected 'EVENT', 'DAILY', or 'WEEKLY'.");
    }
    const cleanStatus = options?.status?.trim().toLowerCase();
    if (cleanStatus && !VALID_JOB_STATUSES.has(cleanStatus)) {
      throw new ValidationAppError('Invalid job status filter.');
    }

    const scope = await getActiveScope();
    const schedules = getIntelligenceScheduleStatus({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const jobs = getIntelligenceJobHistory({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: options?.limit,
      triggerType: cleanTrigger,
      status: cleanStatus,
    });
    return { success: true, data: { jobs, schedules } };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.fetchIntelligenceJobsAndSchedules',
      fallbackMessage: 'Failed to fetch intelligence trigger state.',
    });
  }
}

export async function enqueueBackgroundJobAction(input: {
  jobKind: 'daily' | 'weekly' | 'baseline_recalc' | 'ai_report';
  referenceDate?: string;
  domains?: BaselineDomain[];
  forceNew?: boolean;
}): Promise<ActionResult<EnqueueBackgroundJobResult>> {
  try {
    const cleanKind = typeof input?.jobKind === 'string' ? input.jobKind.trim().toLowerCase() : '';
    if (!VALID_ENQUEUE_KINDS.has(cleanKind)) {
      throw new ValidationAppError(
        "Invalid jobKind. Expected 'daily', 'weekly', 'baseline_recalc', or 'ai_report'."
      );
    }
    if (input.referenceDate && !isValidCalendarDate(input.referenceDate)) {
      throw new ValidationAppError(`Invalid referenceDate '${input.referenceDate}'. Expected YYYY-MM-DD.`);
    }
    let cleanDomains: BaselineDomain[] | undefined;
    if (input.domains !== undefined) {
      if (!Array.isArray(input.domains) || input.domains.length === 0) {
        throw new ValidationAppError('domains must be a non-empty array when provided.');
      }
      cleanDomains = input.domains.map((domain) => {
        if (!VALID_BASELINE_DOMAINS.has(domain)) {
          throw new ValidationAppError("Invalid domain. Expected 'cricket', 'athletic', or 'recovery'.");
        }
        return domain;
      });
    }

    const scope = await getActiveScope();
    const job = enqueueBackgroundJob({
      jobKind: cleanKind as 'daily' | 'weekly' | 'baseline_recalc' | 'ai_report',
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      referenceDate: input.referenceDate,
      domains: cleanDomains,
      forceNew: input.forceNew === true,
    });

    scheduleBackgroundWorkerDrain({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });

    return { success: true, data: job };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.enqueueBackgroundJobAction',
      fallbackMessage: 'Failed to enqueue background analysis job.',
    });
  }
}

export async function cancelBackgroundJobAction(
  jobId: string
): Promise<ActionResult<{ jobId: string; status: 'skipped'; lifecycleStatus: 'CANCELLED' }>> {
  try {
    if (!jobId || !jobId.trim()) {
      throw new ValidationAppError('Job ID is required.');
    }
    const scope = await getActiveScope();
    const result = cancelBackgroundJob({
      jobId: jobId.trim(),
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.cancelBackgroundJobAction',
      fallbackMessage: 'Failed to cancel background job.',
    });
  }
}

export async function processAthleteQueueAction(
  limit = 15
): Promise<ActionResult<QueueDrainReport>> {
  try {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new ValidationAppError('Invalid limit. Expected integer between 1 and 100.');
    }
    const scope = await getActiveScope();
    const report = await processQueuedIntelligenceJobs({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit,
    });
    return { success: true, data: report };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.processAthleteQueueAction',
      fallbackMessage: 'Failed to process background analysis queue.',
    });
  }
}
