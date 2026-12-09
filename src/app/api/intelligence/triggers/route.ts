import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '@/lib/db';
import { NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { withObservedApi } from '@/lib/errors/request-context';
import { resolveAuthenticatedApiScope } from '@/lib/auth/api-scope';
import {
  getAuthenticatedUserFromRequest,
  requireAdminFromRequest,
  unauthorizedApiResponse,
} from '@/lib/auth/session';
import { parseJsonRequestBody } from '@/lib/security/http-guards';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
  rateLimitErrorResponse,
} from '@/lib/security/rate-limit';
import { isValidCalendarDate } from '@/lib/validation/schemas';
import type { BaselineDomain } from '@/services/analytics';
import {
  cancelBackgroundJob,
  enqueueBackgroundJob,
  getIntelligenceJobHistory,
  getIntelligenceScheduleStatus,
  processDueFailedJobRetries,
  processQueuedIntelligenceJobs,
  retryFailedIntelligenceJob,
  runDailyAnalysis,
  runDueIntelligenceSchedules,
  runWeeklyAnalysis,
  scheduleBackgroundWorkerDrain,
} from '@/services/intelligence';

export const dynamic = 'force-dynamic';

const VALID_TRIGGER_TYPES = new Set(['EVENT', 'DAILY', 'WEEKLY']);
const VALID_JOB_STATUSES = new Set(['pending', 'running', 'completed', 'failed', 'skipped']);
const VALID_ENQUEUE_KINDS = new Set([
  'daily',
  'weekly',
  'baseline_recalc',
  'ai_report',
  'ml_eval',
  'longitudinal_refresh',
  'relationship_eval',
  'outcome_eval',
  'personalization_refresh',
]);
const VALID_BASELINE_DOMAINS = new Set<BaselineDomain>(['cricket', 'athletic', 'recovery']);

function isValidCronSecretHeader(request: NextRequest): boolean {
  const configured = process.env.ELEVN_CRON_SECRET?.trim();
  if (!configured) return false;
  const provided = request.headers.get('x-cron-secret')?.trim();
  if (!provided) return false;
  const expectedBuf = Buffer.from(configured, 'utf8');
  const actualBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function parseOptionalQueueLimit(rawLimit: unknown): number | undefined {
  if (rawLimit === undefined) return undefined;
  if (typeof rawLimit !== 'number' || !Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100) {
    throw new ValidationAppError('Invalid limit. Expected integer between 1 and 100.');
  }
  return rawLimit;
}

export async function GET(request: NextRequest) {
  return withObservedApi('/api/intelligence/triggers', request, () => {
    const sp = request.nextUrl.searchParams;
    const scope = resolveAuthenticatedApiScope(request);
    if (!scope.ok) return scope.response;

    const rawLimit = sp.get('limit');
    const limit = rawLimit ? Number(rawLimit) : 50;
    if (rawLimit && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
      throw new ValidationAppError(`Invalid limit '${rawLimit}'. Expected integer 1-200.`);
    }

    const triggerType = sp.get('triggerType')?.trim().toUpperCase() || undefined;
    if (triggerType && !VALID_TRIGGER_TYPES.has(triggerType)) {
      throw new ValidationAppError("Invalid triggerType. Expected 'EVENT', 'DAILY', or 'WEEKLY'.");
    }

    const status = sp.get('status')?.trim().toLowerCase() || undefined;
    if (status && !VALID_JOB_STATUSES.has(status)) {
      throw new ValidationAppError(
        "Invalid status. Expected 'pending', 'running', 'completed', 'failed', or 'skipped'."
      );
    }

    const schedules = getIntelligenceScheduleStatus({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    const jobs = getIntelligenceJobHistory({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit,
      triggerType,
      status,
    });

    return NextResponse.json(
      {
        success: true,
        scope: {
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
          env: scope.env,
        },
        schedules,
        jobs,
      },
      { status: 200, headers: { 'Cache-Control': 'no-store' } }
    );
  });
}

export async function POST(request: NextRequest) {
  return withObservedApi('/api/intelligence/triggers', request, async () => {
    const hasUserSession = Boolean(getAuthenticatedUserFromRequest(request));
    const hasCronSecret = isValidCronSecretHeader(request);
    if (!hasUserSession && !hasCronSecret) return unauthorizedApiResponse();

    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) return parsedBody.response;
    const body = parsedBody.body;

    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    const simulateFailure =
      process.env.NODE_ENV !== 'production' && body.simulateFailure === true;

    if (action === 'cron_tick') {
      if (!hasCronSecret) {
        const adminCheck = requireAdminFromRequest(request);
        if (!adminCheck.ok) return adminCheck.response;
      }

      const cronRateLimit = consumePersistentRateLimit({
        bucket: 'intelligence:cron-tick',
        key: 'global',
        ...INTELLIGENCE_RATE_LIMITS.trigger,
      });
      if (!cronRateLimit.allowed) return rateLimitErrorResponse(cronRateLimit.retryAfterSeconds);

      let timeZone: string | undefined;
      if (typeof body.timeZone === 'string' && body.timeZone.trim()) {
        const tzCandidate = body.timeZone.trim();
        try {
          new Intl.DateTimeFormat(undefined, { timeZone: tzCandidate });
          timeZone = tzCandidate;
        } catch {
          throw new ValidationAppError(`Invalid timeZone '${tzCandidate}'. Expected a valid IANA time zone.`);
        }
      }

      const queueLimit = parseOptionalQueueLimit(body.limit) ?? 25;
      const schedules = await runDueIntelligenceSchedules({
        timeZone,
        force: body.force === true,
        simulateFailure,
      });
      const queue = await processQueuedIntelligenceJobs({
        limit: queueLimit,
        simulateFailure,
      });
      const retries = await processDueFailedJobRetries({});

      return NextResponse.json(
        {
          success: true,
          action,
          schedules,
          queue,
          retries,
        },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const scope = resolveAuthenticatedApiScope(request, body);
    if (!scope.ok) return scope.response;

    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:trigger-api',
      key: `${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.trigger,
    });
    if (!rl.allowed) return rateLimitErrorResponse(rl.retryAfterSeconds);

    if (action === 'enqueue') {
      const jobKindRaw = typeof body.jobKind === 'string' ? body.jobKind.trim().toLowerCase() : '';
      if (!VALID_ENQUEUE_KINDS.has(jobKindRaw)) {
        throw new ValidationAppError(
          "Invalid jobKind. Expected one of: 'daily', 'weekly', 'baseline_recalc', 'ai_report', 'ml_eval', 'longitudinal_refresh', 'relationship_eval'."
        );
      }

      const referenceDate =
        typeof body.referenceDate === 'string' && body.referenceDate.trim()
          ? body.referenceDate.trim()
          : scope.referenceDate;
      if (referenceDate && !isValidCalendarDate(referenceDate)) {
        throw new ValidationAppError(`Invalid referenceDate '${referenceDate}'. Expected YYYY-MM-DD.`);
      }

      let domains: BaselineDomain[] | undefined;
      if (body.domains !== undefined) {
        if (!Array.isArray(body.domains) || body.domains.length === 0) {
          throw new ValidationAppError('domains must be a non-empty array when provided.');
        }
        const validated: BaselineDomain[] = [];
        for (const item of body.domains) {
          if (typeof item !== 'string' || !VALID_BASELINE_DOMAINS.has(item as BaselineDomain)) {
            throw new ValidationAppError("Invalid domain. Expected 'cricket', 'athletic', or 'recovery'.");
          }
          validated.push(item as BaselineDomain);
        }
        domains = validated;
      }

      let priority: number | undefined;
      if (body.priority !== undefined) {
        if (typeof body.priority !== 'number' || !Number.isInteger(body.priority) || body.priority < 1 || body.priority > 5) {
          throw new ValidationAppError('Invalid priority. Expected integer between 1 and 5.');
        }
        priority = body.priority;
      }

      const job = enqueueBackgroundJob({
        jobKind: jobKindRaw as 'daily' | 'weekly' | 'baseline_recalc' | 'ai_report' | 'ml_eval' | 'longitudinal_refresh' | 'relationship_eval',
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate,
        domains,
        priority,
        forceNew: body.forceNew === true,
      });

      scheduleBackgroundWorkerDrain({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });

      return NextResponse.json(
        { success: true, action, job },
        { status: 202, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'process_queue') {
      const queueLimit = parseOptionalQueueLimit(body.limit) ?? 15;
      const report = await processQueuedIntelligenceJobs({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        limit: queueLimit,
        simulateFailure,
      });
      return NextResponse.json(
        { success: true, action, report },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'cancel_job') {
      const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
      if (!jobId) {
        throw new ValidationAppError('jobId is required for action "cancel_job".');
      }
      const result = cancelBackgroundJob({
        jobId,
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      return NextResponse.json(
        { success: true, action, result },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'daily') {
      const result = await runDailyAnalysis({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
        simulateFailure,
      });
      return NextResponse.json(
        { success: result.status !== 'failed', action, result, ...(result.status === 'failed' ? { error: 'Daily intelligence analysis failed; retry scheduled.' } : {}) },
        { status: result.status === 'failed' ? 500 : 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'weekly') {
      const result = await runWeeklyAnalysis({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
        simulateFailure,
      });
      return NextResponse.json(
        { success: result.status !== 'failed', action, result, ...(result.status === 'failed' ? { error: 'Weekly intelligence analysis failed; retry scheduled.' } : {}) },
        { status: result.status === 'failed' ? 500 : 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'due_schedules') {
      const report = await runDueIntelligenceSchedules({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        referenceDate: scope.referenceDate,
        simulateFailure,
      });
      return NextResponse.json(
        { success: true, action, report },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'retry_due_jobs') {
      const report = await processDueFailedJobRetries({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
      });
      return NextResponse.json(
        { success: true, action, report },
        { status: 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    if (action === 'retry_job') {
      const jobId = typeof body.jobId === 'string' ? body.jobId.trim() : '';
      if (!jobId) {
        throw new ValidationAppError('jobId is required for action "retry_job".');
      }

      const db = getDb();
      const job = db
        .select()
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.id, jobId))
        .get();

      if (!job || job.dataClass !== scope.dataClass || job.athleteId !== scope.athleteId) {
        throw new NotFoundAppError(`Intelligence job '${jobId}' not found.`);
      }

      const result = await retryFailedIntelligenceJob(jobId, {
        force: body.force === true,
        simulateFailure,
      });
      return NextResponse.json(
        { success: result.status !== 'failed', action, result },
        { status: result.status === 'failed' ? 500 : 200, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    throw new ValidationAppError(
      "Invalid action. Expected one of: 'enqueue', 'process_queue', 'cancel_job', 'daily', 'weekly', 'due_schedules', 'retry_job', 'retry_due_jobs', 'cron_tick'."
    );
  });
}
