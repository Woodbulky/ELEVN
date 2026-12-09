import { createHash } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { logger, redactSensitiveText, startDurationTimer } from '@/lib/errors/logger';
import { todayIsoDate, type AnalyticsDb } from '@/services/analytics';
import {
  dispatchStoredIntelligenceJob,
  extractJobPriority,
  getIsoWeekKey,
  recoverStaleRunningJobs,
  resolveCanonicalJobStatus,
  retryFailedIntelligenceJob,
  runDailyAnalysis,
  runWeeklyAnalysis,
  type CanonicalJobLifecycleStatus,
  type TriggerExecutionResult,
} from './triggers';
import { ensureScheduledDailyBackup } from '@/services/backup/backup-service';
import { applyBackupRetentionPolicy } from '@/services/backup/retention';
import type { DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export type ScheduleTriggerType = 'DAILY' | 'WEEKLY';

export interface EnsureSchedulesOptions {
  athleteId?: string;
  dataClass?: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  now?: Date;
  initialDueNow?: boolean;
}

export interface RunDueSchedulesOptions {
  athleteId?: string;
  dataClass?: DataClass;
  now?: Date;
  referenceDate?: string;
  timeZone?: string;
  force?: boolean;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  simulateFailure?: boolean;
}

export interface DueScheduleRunReport {
  checkedAt: string;
  schedulesEvaluated: number;
  executed: Array<{
    scheduleId: string;
    athleteId: string;
    dataClass: 'REAL' | 'DEMO';
    triggerType: ScheduleTriggerType;
    result: TriggerExecutionResult;
    scheduleAdvanced: boolean;
  }>;
  skippedActiveRetries: number;
  skippedUnchanged: number;
}

export interface RetryDueReport {
  checkedAt: string;
  eligibleCount: number;
  retried: Array<{
    jobId: string;
    triggerType: string;
    status: string;
    attemptCountAfter: number;
    errorMessage?: string;
  }>;
}

export interface QueueDrainReport {
  checkedAt: string;
  eligibleCount: number;
  processed: Array<{
    jobId: string;
    triggerType: string;
    eventName: string | null;
    priority: number;
    status: string;
    lifecycleStatus: CanonicalJobLifecycleStatus;
    durationMs?: number;
    errorMessage?: string;
  }>;
}

export interface IntelligenceJobRecordView {
  id: string;
  athleteId: string;
  dataClass: DataClass;
  triggerType: string;
  eventName: string | null;
  targetDomain: string;
  targetEntityId: string | null;
  periodKey: string;
  dedupeKey: string;
  status: string;
  lifecycleStatus: CanonicalJobLifecycleStatus;
  priority: number;
  retryable: boolean;
  attemptCount: number;
  maxAttempts: number;
  nextRetryAt: string | null;
  errorMessage: string | null;
  insightId: string | null;
  recommendationId: string | null;
  scheduledFor: string | null;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  createdAt: string;
  updatedAt: string;
  summary: Record<string, unknown> | null;
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function resolveDbPair(opts?: { sqlite?: Database.Database; db?: AnalyticsDb }) {
  const db = opts?.db ?? getDb();
  return {
    sqlite: resolveSqliteClient(db, opts?.sqlite),
    db,
  };
}

function isAllowedAnalyticsClass(dc: string): dc is 'REAL' | 'DEMO' {
  return dc === 'REAL' || dc === 'DEMO';
}

/**
 * Formats YYYY-MM-DD in the specified IANA timezone (default UTC).
 */
export function resolvePeriodDateInTimeZone(date: Date, timeZone = 'UTC'): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const y = parts.find((p) => p.type === 'year')?.value;
    const m = parts.find((p) => p.type === 'month')?.value;
    const d = parts.find((p) => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // Fall back safely to UTC when timezone string is unsupported
  }
  return date.toISOString().slice(0, 10);
}

/**
 * Computes a compact SHA-256 fingerprint over active athlete source records so periodic schedules
 * skip redundant full recalculation when no underlying athlete data changed.
 */
export function computeAthleteDataWatermark(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO'
): string {
  const summarizeRows = (rows: Array<{ updatedAt?: string | null; id: string }>) => {
    let maxUpd = '';
    for (const r of rows) {
      if (r.updatedAt && r.updatedAt > maxUpd) maxUpd = r.updatedAt;
    }
    return `${rows.length}:${maxUpd}`;
  };
  const matches = db
    .select({ id: schema.matches.id, updatedAt: schema.matches.updatedAt })
    .from(schema.matches)
    .where(and(eq(schema.matches.athleteId, athleteId), eq(schema.matches.dataClass, dataClass), eq(schema.matches.recordStatus, 'active')))
    .all();
  const sessions = db
    .select({ id: schema.activitySessions.id, updatedAt: schema.activitySessions.updatedAt })
    .from(schema.activitySessions)
    .where(and(eq(schema.activitySessions.athleteId, athleteId), eq(schema.activitySessions.dataClass, dataClass), eq(schema.activitySessions.recordStatus, 'active')))
    .all();
  const sleep = db
    .select({ id: schema.sleepRecords.id, updatedAt: schema.sleepRecords.updatedAt })
    .from(schema.sleepRecords)
    .where(and(eq(schema.sleepRecords.athleteId, athleteId), eq(schema.sleepRecords.dataClass, dataClass), eq(schema.sleepRecords.recordStatus, 'active')))
    .all();
  const recovery = db
    .select({ id: schema.recoveryRecords.id, updatedAt: schema.recoveryRecords.updatedAt })
    .from(schema.recoveryRecords)
    .where(and(eq(schema.recoveryRecords.athleteId, athleteId), eq(schema.recoveryRecords.dataClass, dataClass), eq(schema.recoveryRecords.recordStatus, 'active')))
    .all();
  const nutrition = db
    .select({ id: schema.nutritionRecords.id, updatedAt: schema.nutritionRecords.updatedAt })
    .from(schema.nutritionRecords)
    .where(and(eq(schema.nutritionRecords.athleteId, athleteId), eq(schema.nutritionRecords.dataClass, dataClass), eq(schema.nutritionRecords.recordStatus, 'active')))
    .all();
  const goals = db
    .select({ id: schema.athleteGoals.id, updatedAt: schema.athleteGoals.updatedAt })
    .from(schema.athleteGoals)
    .where(and(eq(schema.athleteGoals.athleteId, athleteId), eq(schema.athleteGoals.dataClass, dataClass), eq(schema.athleteGoals.recordStatus, 'active')))
    .all();

  const fingerprint = [
    summarizeRows(matches),
    summarizeRows(sessions),
    summarizeRows(sleep),
    summarizeRows(recovery),
    summarizeRows(nutrition),
    summarizeRows(goals),
  ].join('|');

  return createHash('sha256').update(fingerprint).digest('hex').slice(0, 16);
}

/**
 * Computes the next scheduled execution timestamp:
 * - DAILY: next calendar midnight + 5 minutes (`00:05:00`) in UTC (shifted cleanly for valid timeZone)
 * - WEEKLY: next Monday `00:15:00` in UTC
 */
export function computeNextDueIso(
  triggerType: ScheduleTriggerType,
  fromDate = new Date(),
  timeZone = 'UTC'
): string {
  const localYmd = resolvePeriodDateInTimeZone(fromDate, timeZone);
  const [y, m, d] = localYmd.split('-').map(Number);

  if (triggerType === 'DAILY') {
    return new Date(Date.UTC(y, m - 1, d + 1, 0, 5, 0, 0)).toISOString();
  }

  // Day of week (0 = Sunday .. 6 = Saturday) -> days until next Monday (1)
  const localMidnight = new Date(Date.UTC(y, m - 1, d));
  const dow = localMidnight.getUTCDay();
  const daysUntilMonday = dow === 0 ? 1 : dow === 1 ? 7 : 8 - dow;
  return new Date(Date.UTC(y, m - 1, d + daysUntilMonday, 0, 15, 0, 0)).toISOString();
}

// ─── Persistent Schedule Bootstrapping ──────────────────────────────────────

/**
 * Ensures active REAL and DEMO athletes have persistent DAILY and WEEKLY schedule
 * rows in `intelligence_schedules`. Strictly excludes TEST and UNKNOWN profiles.
 */
export function ensureDefaultSchedules(options: EnsureSchedulesOptions = {}) {
  if (options.dataClass !== undefined) {
    assertAnalyticsDataClass(options.dataClass);
  }
  const { db, sqlite } = resolveDbPair(options);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();

  return runWriteTransaction(sqlite, () => {
    const targets: Array<{ athleteId: string; dataClass: 'REAL' | 'DEMO' }> = [];

    if (options.athleteId && options.dataClass) {
      assertAnalyticsDataClass(options.dataClass);
      targets.push({ athleteId: options.athleteId, dataClass: options.dataClass });
    } else {
      const profiles = db
        .select()
        .from(schema.athletes)
        .where(eq(schema.athletes.recordStatus, 'active'))
        .all();

      for (const profile of profiles) {
        if (!isAllowedAnalyticsClass(profile.dataClass)) continue;
        if (options.athleteId && profile.id !== options.athleteId) continue;
        if (options.dataClass && profile.dataClass !== options.dataClass) continue;
        targets.push({ athleteId: profile.id, dataClass: profile.dataClass });
      }
    }

    const createdOrExisting: Array<typeof schema.intelligenceSchedules.$inferSelect> = [];
    const specs: Array<{ triggerType: ScheduleTriggerType; cronExpression: string }> = [
      { triggerType: 'DAILY', cronExpression: '5 0 * * *' },
      { triggerType: 'WEEKLY', cronExpression: '15 0 * * 1' },
    ];

    for (const target of targets) {
      for (const spec of specs) {
        const existing = db
          .select()
          .from(schema.intelligenceSchedules)
          .where(
            and(
              eq(schema.intelligenceSchedules.athleteId, target.athleteId),
              eq(schema.intelligenceSchedules.dataClass, target.dataClass),
              eq(schema.intelligenceSchedules.triggerType, spec.triggerType),
              eq(schema.intelligenceSchedules.recordStatus, 'active')
            )
          )
          .get();

        if (existing) {
          createdOrExisting.push(existing);
          continue;
        }

        const nextDueAt = options.initialDueNow
          ? nowIso
          : computeNextDueIso(spec.triggerType, now);

        const scheduleId = crypto.randomUUID();
        const newRow: typeof schema.intelligenceSchedules.$inferInsert = {
          id: scheduleId,
          athleteId: target.athleteId,
          triggerType: spec.triggerType,
          cronExpression: spec.cronExpression,
          enabled: 1,
          lastRunAt: null,
          lastRunPeriodKey: null,
          nextDueAt,
          lastJobId: null,
          dataClass: target.dataClass,
          recordStatus: 'active',
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        db.insert(schema.intelligenceSchedules).values(newRow).run();
        const inserted = db
          .select()
          .from(schema.intelligenceSchedules)
          .where(eq(schema.intelligenceSchedules.id, scheduleId))
          .get();
        if (inserted) createdOrExisting.push(inserted);
      }
    }

    return createdOrExisting;
  });
}

function advanceScheduleWatermark(
  db: AnalyticsDb,
  scheduleId: string,
  triggerType: ScheduleTriggerType,
  periodKey: string,
  jobId: string,
  now: Date,
  timeZone = 'UTC',
  sourceWatermark?: string
) {
  const nowIso = now.toISOString();
  if (sourceWatermark && jobId) {
    try {
      const prevJob = db
        .select({ resultSummaryJson: schema.intelligenceJobs.resultSummaryJson })
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.id, jobId))
        .get();
      if (prevJob?.resultSummaryJson) {
        const parsed = JSON.parse(prevJob.resultSummaryJson) as Record<string, unknown>;
        parsed._sourceWatermark = sourceWatermark;
        db.update(schema.intelligenceJobs)
          .set({ resultSummaryJson: JSON.stringify(parsed), updatedAt: nowIso })
          .where(eq(schema.intelligenceJobs.id, jobId))
          .run();
      }
    } catch {
      // Ignore metadata watermark annotation failures
    }
  }
  db.update(schema.intelligenceSchedules)
    .set({
      lastRunAt: nowIso,
      lastRunPeriodKey: periodKey,
      lastJobId: jobId,
      nextDueAt: computeNextDueIso(triggerType, now, timeZone),
      updatedAt: nowIso,
    })
    .where(eq(schema.intelligenceSchedules.id, scheduleId))
    .run();
}

// ─── Due Schedule Runner & Failed Job Retry Processor ───────────────────────

/**
 * Evaluates persistent SQLite schedules and executes any due DAILY or WEEKLY jobs.
 * Isolates REAL and DEMO strictly, prevents duplicate active jobs, and preserves
 * schedule watermarks without advancing if execution fails (allowing safe retry).
 */
export async function runDueIntelligenceSchedules(
  options: RunDueSchedulesOptions = {}
): Promise<DueScheduleRunReport> {
  if (options.dataClass !== undefined) {
    assertAnalyticsDataClass(options.dataClass);
  }
  const { db, sqlite } = resolveDbPair(options);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const timeZone = options.timeZone || 'UTC';
  const referenceDate = options.referenceDate ?? todayIsoDate(resolvePeriodDateInTimeZone(now, timeZone));

  ensureDefaultSchedules({
    athleteId: options.athleteId,
    dataClass: options.dataClass,
    sqlite,
    db,
    now,
  });

  const allSchedules = db
    .select()
    .from(schema.intelligenceSchedules)
    .where(
      and(
        eq(schema.intelligenceSchedules.enabled, 1),
        eq(schema.intelligenceSchedules.recordStatus, 'active')
      )
    )
    .all();

  const dueSchedules = allSchedules.filter(sched => {
    if (!isAllowedAnalyticsClass(sched.dataClass)) return false;
    if (options.athleteId && sched.athleteId !== options.athleteId) return false;
    if (options.dataClass && sched.dataClass !== options.dataClass) return false;
    if (!sched.nextDueAt) return true;
    return sched.nextDueAt <= nowIso;
  });

  const executed: DueScheduleRunReport['executed'] = [];
  let skippedActiveRetries = 0;
  let skippedUnchanged = 0;

  for (const sched of dueSchedules) {
    const triggerType = sched.triggerType as ScheduleTriggerType;
    const dataClass = sched.dataClass as 'REAL' | 'DEMO';
    const periodKey = triggerType === 'DAILY' ? referenceDate : getIsoWeekKey(referenceDate);
    const dedupeKey = `${triggerType}|${sched.athleteId}|${dataClass}|${periodKey}`;

    // If a failed job for this exact period is still queued for retry, let retry processor handle it
    // instead of creating another duplicate failed job entry.
    const pendingFailed = db
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.dedupeKey, dedupeKey))
      .all()
      .find(j => j.status === 'failed' && j.attemptCount < j.maxAttempts);

    if (pendingFailed) {
      skippedActiveRetries += 1;
      continue;
    }

    const currentWatermark = computeAthleteDataWatermark(db, sched.athleteId, dataClass);
    if (!options.force && !options.simulateFailure && sched.lastRunAt && sched.lastJobId) {
      const prevJob = db
        .select({
          status: schema.intelligenceJobs.status,
          resultSummaryJson: schema.intelligenceJobs.resultSummaryJson,
        })
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.id, sched.lastJobId))
        .get();
      if (prevJob?.status === 'completed' && prevJob.resultSummaryJson) {
        try {
          const parsedPrev = JSON.parse(prevJob.resultSummaryJson) as { _sourceWatermark?: unknown };
          if (parsedPrev._sourceWatermark === currentWatermark) {
            skippedUnchanged += 1;
            db.update(schema.intelligenceSchedules)
              .set({
                nextDueAt: computeNextDueIso(triggerType, now, timeZone),
                updatedAt: nowIso,
              })
              .where(eq(schema.intelligenceSchedules.id, sched.id))
              .run();
            logger.debug('scheduler.schedule.skipped_unchanged', 'Skipped scheduled run because athlete source data is unchanged', {
              athleteId: sched.athleteId,
              dataClass,
              triggerType,
              periodKey,
            });
            continue;
          }
        } catch {
          // Proceed normally if prior summary metadata is unparseable
        }
      }
    }

    try {
      const result =
        triggerType === 'DAILY'
          ? await runDailyAnalysis({
              athleteId: sched.athleteId,
              dataClass,
              referenceDate,
              sqlite,
              db,
              simulateFailure: options.simulateFailure,
            })
          : await runWeeklyAnalysis({
              athleteId: sched.athleteId,
              dataClass,
              referenceDate,
              sqlite,
              db,
              simulateFailure: options.simulateFailure,
            });

      let scheduleAdvanced = false;
      if (result.status === 'completed') {
        advanceScheduleWatermark(
          db,
          sched.id,
          triggerType,
          periodKey,
          result.jobId,
          now,
          timeZone,
          currentWatermark
        );
        scheduleAdvanced = true;
      } else {
        db.update(schema.intelligenceSchedules)
          .set({ lastJobId: result.jobId, updatedAt: nowIso })
          .where(eq(schema.intelligenceSchedules.id, sched.id))
          .run();
      }

      executed.push({
        scheduleId: sched.id,
        athleteId: sched.athleteId,
        dataClass,
        triggerType,
        result,
        scheduleAdvanced,
      });
    } catch (schedErr) {
      const errMsg = schedErr instanceof Error ? schedErr.message : 'Unexpected schedule execution failure';
      logger.error('scheduler.runScheduleItem', errMsg, {
        category: 'INTERNAL_SERVER_ERROR',
        context: { scheduleId: sched.id, athleteId: sched.athleteId, triggerType },
      });
      executed.push({
        scheduleId: sched.id,
        athleteId: sched.athleteId,
        dataClass,
        triggerType,
        scheduleAdvanced: false,
        result: {
          jobId: '',
          deduplicated: false,
          status: 'failed',
          triggerType,
          periodKey,
          dedupeKey,
          scopeMode: triggerType === 'DAILY' ? 'daily_sweep' : 'weekly_sweep',
          insightId: null,
          recommendationId: null,
          confidenceLevel: null,
          confidenceScore: null,
          summary: { error: errMsg },
          errorMessage: errMsg,
        },
      });
    }
  }

  return {
    checkedAt: nowIso,
    schedulesEvaluated: dueSchedules.length,
    executed,
    skippedActiveRetries,
    skippedUnchanged,
  };
}

/**
 * Claims and executes queued (`status = 'pending'`) background jobs ordered by priority (`1..3`)
 * and oldest `scheduledFor` timestamp. Safely skips unsupported `TEST`/`UNKNOWN` classes.
 */
export async function processQueuedIntelligenceJobs(options: {
  athleteId?: string;
  dataClass?: DataClass;
  limit?: number;
  simulateFailure?: boolean;
  timeoutMs?: number;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
} = {}): Promise<QueueDrainReport> {
  if (options.dataClass !== undefined) {
    assertAnalyticsDataClass(options.dataClass);
  }
  const { db, sqlite } = resolveDbPair(options);
  const nowIso = new Date().toISOString();
  const limit = Math.min(100, Math.max(1, options.limit ?? 15));

  const pendingJobs = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.status, 'pending'))
    .all()
    .filter((job) => {
      if (!isAllowedAnalyticsClass(job.dataClass)) return false;
      if (options.athleteId && job.athleteId !== options.athleteId) return false;
      if (options.dataClass && job.dataClass !== options.dataClass) return false;
      return !job.scheduledFor || job.scheduledFor <= nowIso;
    })
    .sort((a, b) => {
      const pa = extractJobPriority(a.payloadJson);
      const pb = extractJobPriority(b.payloadJson);
      if (pa !== pb) return pa - pb;
      return (a.scheduledFor || '').localeCompare(b.scheduledFor || '');
    })
    .slice(0, limit);

  const processed: QueueDrainReport['processed'] = [];
  for (const job of pendingJobs) {
    if (globalForScheduler.__elevnIntelligenceScheduler?.shuttingDown) {
      break;
    }
    const prio = extractJobPriority(job.payloadJson);
    try {
      const res = await dispatchStoredIntelligenceJob(job.id, {
        sqlite,
        db,
        simulateFailure: options.simulateFailure,
        timeoutMs: options.timeoutMs,
      });
      const updated = db
        .select()
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.id, job.id))
        .get();
      processed.push({
        jobId: job.id,
        triggerType: job.triggerType,
        eventName: job.eventName,
        priority: prio,
        status: updated?.status ?? res.status,
        lifecycleStatus: updated ? resolveCanonicalJobStatus(updated) : 'COMPLETED',
        durationMs: updated?.durationMs ?? undefined,
        errorMessage: res.errorMessage,
      });
    } catch (err) {
      const msg = err instanceof Error ? redactSensitiveText(err.message) : 'Queue worker failed on job';
      logger.error('scheduler.processQueuedJob', msg, {
        category: 'INTERNAL_SERVER_ERROR',
        error: err,
        context: { jobId: job.id },
      });
      processed.push({
        jobId: job.id,
        triggerType: job.triggerType,
        eventName: job.eventName,
        priority: prio,
        status: 'failed',
        lifecycleStatus: 'FAILED',
        errorMessage: msg,
      });
    }
  }

  return {
    checkedAt: nowIso,
    eligibleCount: pendingJobs.length,
    processed,
  };
}

/**
 * Finds failed intelligence jobs whose backoff timestamp (`nextRetryAt`) is due
 * and retries them safely within `maxAttempts`. Updates corresponding DAILY/WEEKLY
 * schedules when a previously failed scheduled run recovers.
 */
export async function processDueFailedJobRetries(options: {
  athleteId?: string;
  dataClass?: DataClass;
  now?: Date;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  limit?: number;
} = {}): Promise<RetryDueReport> {
  if (options.dataClass !== undefined) {
    assertAnalyticsDataClass(options.dataClass);
  }
  const { db, sqlite } = resolveDbPair(options);
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const limit = options.limit ?? 20;

  const failedJobs = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.status, 'failed'))
    .all()
    .filter(job => {
      if (!isAllowedAnalyticsClass(job.dataClass)) return false;
      if (options.athleteId && job.athleteId !== options.athleteId) return false;
      if (options.dataClass && job.dataClass !== options.dataClass) return false;
      if (resolveCanonicalJobStatus(job) !== 'RETRYING') return false;
      if (job.attemptCount >= job.maxAttempts) return false;
      return !job.nextRetryAt || job.nextRetryAt <= nowIso;
    })
    .sort((a, b) => extractJobPriority(a.payloadJson) - extractJobPriority(b.payloadJson))
    .slice(0, limit);

  const retried: RetryDueReport['retried'] = [];

  for (const job of failedJobs) {
    try {
      const res = await retryFailedIntelligenceJob(job.id, { sqlite, db });
      const refreshed = db
        .select()
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.id, job.id))
        .get();

      // If a DAILY/WEEKLY schedule recovered via retry, advance its watermark now.
      if (res.status === 'completed' && (job.triggerType === 'DAILY' || job.triggerType === 'WEEKLY')) {
        const sched = db
          .select()
          .from(schema.intelligenceSchedules)
          .where(
            and(
              eq(schema.intelligenceSchedules.athleteId, job.athleteId),
              eq(schema.intelligenceSchedules.dataClass, job.dataClass),
              eq(schema.intelligenceSchedules.triggerType, job.triggerType),
              eq(schema.intelligenceSchedules.recordStatus, 'active')
            )
          )
          .get();

        if (sched && sched.lastRunPeriodKey !== job.periodKey) {
          advanceScheduleWatermark(
            db,
            sched.id,
            job.triggerType as ScheduleTriggerType,
            job.periodKey,
            job.id,
            now
          );
        }
      }

      retried.push({
        jobId: job.id,
        triggerType: job.triggerType,
        status: refreshed?.status ?? res.status,
        attemptCountAfter: refreshed?.attemptCount ?? job.attemptCount + 1,
        errorMessage: res.errorMessage,
      });
    } catch (jobErr) {
      const errMsg = jobErr instanceof Error ? jobErr.message : 'Retry attempt threw unexpected error';
      logger.error('scheduler.retryJobItem', errMsg, {
        category: 'INTERNAL_SERVER_ERROR',
        context: { jobId: job.id, triggerType: job.triggerType },
      });
      retried.push({
        jobId: job.id,
        triggerType: job.triggerType,
        status: 'failed',
        attemptCountAfter: job.attemptCount,
        errorMessage: errMsg,
      });
    }
  }

  return {
    checkedAt: nowIso,
    eligibleCount: failedJobs.length,
    retried,
  };
}

// ─── Inspection Helpers (History & Schedules) ───────────────────────────────

export function getIntelligenceJobHistory(options: {
  athleteId?: string;
  dataClass: DataClass;
  limit?: number;
  triggerType?: string;
  status?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): IntelligenceJobRecordView[] {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolveDbPair(options);
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));

  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.dataClass, options.dataClass))
    .orderBy(desc(schema.intelligenceJobs.createdAt))
    .all()
    .filter(r => {
      if (options.athleteId && r.athleteId !== options.athleteId) return false;
      if (options.triggerType && r.triggerType !== options.triggerType) return false;
      if (options.status && r.status !== options.status) return false;
      return true;
    })
    .slice(0, limit);

  return rows.map(row => {
    let summary: Record<string, unknown> | null = null;
    if (row.resultSummaryJson) {
      try {
        summary = JSON.parse(row.resultSummaryJson) as Record<string, unknown>;
      } catch {
        summary = null;
      }
    }
    const canonical = resolveCanonicalJobStatus(row);
    return {
      id: row.id,
      athleteId: row.athleteId,
      dataClass: row.dataClass as DataClass,
      triggerType: row.triggerType,
      eventName: row.eventName,
      targetDomain: row.targetDomain,
      targetEntityId: row.targetEntityId,
      periodKey: row.periodKey,
      dedupeKey: row.dedupeKey,
      status: row.status,
      lifecycleStatus: canonical,
      priority: extractJobPriority(row.payloadJson),
      retryable: canonical === 'RETRYING',
      attemptCount: row.attemptCount,
      maxAttempts: row.maxAttempts,
      nextRetryAt: row.nextRetryAt,
      errorMessage: row.errorMessage ? redactSensitiveText(row.errorMessage) : null,
      insightId: row.insightId,
      recommendationId: row.recommendationId,
      scheduledFor: row.scheduledFor,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      durationMs: row.durationMs,
      createdAt: row.createdAt ?? '',
      updatedAt: row.updatedAt ?? '',
      summary,
    };
  });
}

export function getIntelligenceScheduleStatus(options: {
  athleteId?: string;
  dataClass: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}) {
  assertAnalyticsDataClass(options.dataClass);
  const { db, sqlite } = resolveDbPair(options);

  ensureDefaultSchedules({
    athleteId: options.athleteId,
    dataClass: options.dataClass,
    sqlite,
    db,
  });

  return db
    .select()
    .from(schema.intelligenceSchedules)
    .where(
      and(
        eq(schema.intelligenceSchedules.dataClass, options.dataClass),
        eq(schema.intelligenceSchedules.recordStatus, 'active')
      )
    )
    .all()
    .filter(s => !options.athleteId || s.athleteId === options.athleteId);
}

// ─── Persistent Background Scheduler Daemon ─────────────────────────────────

interface SchedulerDaemonState {
  intervalHandle: ReturnType<typeof setInterval> | null;
  startupHandle: ReturnType<typeof setTimeout> | null;
  drainHandle: ReturnType<typeof setTimeout> | null;
  pendingDrainScope?: { athleteId?: string; dataClass?: DataClass } | null;
  runningTick: boolean;
  shuttingDown: boolean;
  activeTickPromise: Promise<void> | null;
  intervalMs: number;
}

const globalForScheduler = globalThis as typeof globalThis & {
  __elevnIntelligenceScheduler?: SchedulerDaemonState;
};

/**
 * Schedules a non-blocking single-process background worker pass to drain recently enqueued
 * `pending` jobs without delaying HTTP/Server Action responses.
 */
export function scheduleBackgroundWorkerDrain(options?: {
  athleteId?: string;
  dataClass?: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  delayMs?: number;
}): void {
  const state = globalForScheduler.__elevnIntelligenceScheduler ?? {
    intervalHandle: null,
    startupHandle: null,
    drainHandle: null,
    pendingDrainScope: null,
    runningTick: false,
    shuttingDown: false,
    activeTickPromise: null,
    intervalMs: 60_000,
  };
  globalForScheduler.__elevnIntelligenceScheduler = state;

  if (state.shuttingDown) return;

  // If a drain is already pending and a second scope/athlete enqueues within the
  // coalescing window, broaden the drain scope to cover all queued REAL/DEMO jobs.
  if (state.drainHandle) {
    const prev = state.pendingDrainScope;
    if (
      prev &&
      (prev.athleteId !== options?.athleteId || prev.dataClass !== options?.dataClass)
    ) {
      state.pendingDrainScope = {};
    }
    return;
  }

  state.pendingDrainScope =
    options?.athleteId || options?.dataClass
      ? { athleteId: options?.athleteId, dataClass: options?.dataClass }
      : {};

  const delayMs = options?.delayMs ?? 15;
  const handle = setTimeout(() => {
    const drainScope = state.pendingDrainScope ?? {};
    state.drainHandle = null;
    state.pendingDrainScope = null;
    void processQueuedIntelligenceJobs({
      athleteId: drainScope.athleteId,
      dataClass: drainScope.dataClass,
      sqlite: options?.sqlite,
      db: options?.db,
      limit: 25,
    }).catch((err) => {
      logger.error('scheduler.backgroundDrain', err instanceof Error ? err.message : 'Background worker drain failed', {
        category: 'INTERNAL_SERVER_ERROR',
        error: err,
      });
    });
  }, delayMs);
  handle.unref?.();
  state.drainHandle = handle;
}

/**
 * Starts the in-process persistent scheduler loop once per Node.js process.
 * Polls SQLite `intelligence_schedules`, queued `intelligence_jobs`, and failed retries
 * using unref()'d timers so scripts and tests exit cleanly without dangling handles.
 * Note: Suitable for long-lived single-node servers (`next start`); serverless/multi-instance
 * deployments should invoke the protected `/api/intelligence/triggers` cron endpoint externally.
 */
export function startIntelligenceSchedulerDaemon(intervalMs = 60_000): boolean {
  const existing = globalForScheduler.__elevnIntelligenceScheduler;
  if (existing?.intervalHandle) {
    return false;
  }

  const state: SchedulerDaemonState = {
    intervalHandle: null,
    startupHandle: null,
    drainHandle: null,
    runningTick: false,
    shuttingDown: false,
    activeTickPromise: null,
    intervalMs,
  };
  globalForScheduler.__elevnIntelligenceScheduler = state;

  const tick = async () => {
    if (state.runningTick || state.shuttingDown) return;
    state.runningTick = true;
    const tickTimer = startDurationTimer();
    const runWork = (async () => {
      try {
        try {
          recoverStaleRunningJobs();
        } catch (err) {
          logger.error('scheduler.recoverStale', err instanceof Error ? err.message : 'Stale job recovery failed', {
            category: 'INTERNAL_SERVER_ERROR',
            error: err,
          });
        }

        try {
          await processQueuedIntelligenceJobs({ limit: 15 });
        } catch (err) {
          logger.error('scheduler.processQueue', err instanceof Error ? err.message : 'Queued job worker pass failed', {
            category: 'INTERNAL_SERVER_ERROR',
            error: err,
          });
        }

        try {
          await runDueIntelligenceSchedules();
        } catch (err) {
          logger.error('scheduler.runDueSchedules', err instanceof Error ? err.message : 'Due schedules pass failed', {
            category: 'INTERNAL_SERVER_ERROR',
            error: err,
          });
        }

        try {
          await processDueFailedJobRetries();
        } catch (err) {
          logger.error('scheduler.retryFailedJobs', err instanceof Error ? err.message : 'Retry queue pass failed', {
            category: 'INTERNAL_SERVER_ERROR',
            error: err,
          });
        }

        try {
          const dailyBackup = await ensureScheduledDailyBackup();
          if (dailyBackup.created && process.env.ELEVN_AUTO_BACKUP_RETENTION !== 'false') {
            applyBackupRetentionPolicy({ dryRun: false });
          }
        } catch (err) {
          logger.error('scheduler.dailyBackup', err instanceof Error ? err.message : 'Scheduled backup tick failed', {
            category: 'DATABASE_ERROR',
            error: err,
          });
        }
        logger.perf('scheduler.tick', tickTimer());
      } finally {
        state.runningTick = false;
        state.activeTickPromise = null;
      }
    })();
    state.activeTickPromise = runWork;
    await runWork;
  };

  // Bootstrap schedule rows eagerly in SQLite without blocking request handling
  try {
    ensureDefaultSchedules();
  } catch (error) {
    logger.error('scheduler.bootstrap', error instanceof Error ? error.message : 'Schedule bootstrap error', {
      category: 'DATABASE_ERROR',
    });
  }

  state.startupHandle = setTimeout(() => {
    void tick();
  }, 2_000);
  state.startupHandle.unref?.();

  state.intervalHandle = setInterval(() => {
    void tick();
  }, intervalMs);
  state.intervalHandle.unref?.();

  return true;
}

/**
 * Stops the background scheduler daemon cleanly and waits (bounded) for any active worker
 * tick to finish before shutting down.
 */
export async function stopIntelligenceSchedulerDaemon(waitForActiveMs = 5_000): Promise<void> {
  const existing = globalForScheduler.__elevnIntelligenceScheduler;
  if (!existing) return;
  existing.shuttingDown = true;
  if (existing.startupHandle) {
    clearTimeout(existing.startupHandle);
    existing.startupHandle = null;
  }
  if (existing.drainHandle) {
    clearTimeout(existing.drainHandle);
    existing.drainHandle = null;
  }
  if (existing.intervalHandle) {
    clearInterval(existing.intervalHandle);
    existing.intervalHandle = null;
  }
  if (existing.activeTickPromise && waitForActiveMs > 0) {
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      existing.activeTickPromise.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitForActiveMs);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
  }
  globalForScheduler.__elevnIntelligenceScheduler = undefined;
}
