import { createHash } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { auditDataQuality } from '@/lib/data-quality/service';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { ConflictAppError, isAppError, NotFoundAppError, TimeoutAppError, ValidationAppError } from '@/lib/errors/categories';
import { logger, redactSensitiveText } from '@/lib/errors/logger';
import { getDefaultAIProvider } from '@/lib/ai-provider';
import {
  generateAthleticFindingEvidence,
  generateMatchFindingEvidence,
  generateRecoveryFindingEvidence,
  getAthleticDevelopmentAnalytics,
  getCricketPerformanceAnalytics,
  getPerformanceRelationships,
  getPersonalBaselines,
  getSharedWellnessAnalytics,
  recalculateAffectedBaselines,
  roundTo,
  subtractDaysIso,
  todayIsoDate,
  type AnalyticsDb,
  type AthleticEvidenceMetric,
  type BaselineDomain,
  type RecoveryEvidenceMetric,
} from '@/services/analytics';
import {
  buildCandidateFromFinding,
  generateDailyRecommendation,
  generateImmediateRecommendation,
  generateWeeklyRecommendation,
  persistValidatedRecommendation,
} from './recommendation-engine';
import {
  ML_MODEL_CODE_VERSION,
  assessAthleteDataReadiness,
  buildMLBundleSnapshotForWorker,
  loadSourceBundleFromCache,
} from '@/services/ml';
import {
  LONGITUDINAL_MODEL_VERSION,
  getLongitudinalAthleteModel,
  type LongitudinalSnapshotSummary,
} from '@/services/longitudinal';
import {
  RELATIONSHIP_CALCULATION_VERSION,
  evaluateAndPersistRelationshipKB,
} from '@/services/relationships';
import {
  OUTCOME_CALCULATION_VERSION,
  evaluateAndPersistOutcomeSnapshots,
  getOutcomeIntelligenceBundle,
} from '@/services/outcomes';
import { buildUnifiedAthleteIntelligenceProfile } from '@/services/personalization';
import { CRICKET_ACTIVITY_TYPES, type DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export type TriggerType = 'EVENT' | 'DAILY' | 'WEEKLY';

export type CanonicalJobLifecycleStatus =
  | 'QUEUED'
  | 'RUNNING'
  | 'COMPLETED'
  | 'RETRYING'
  | 'FAILED'
  | 'CANCELLED';

export type BackgroundJobKind =
  | 'event'
  | 'daily'
  | 'weekly'
  | 'baseline_recalc'
  | 'ai_report'
  | 'ml_eval'
  | 'longitudinal_refresh'
  | 'relationship_eval'
  | 'outcome_eval'
  | 'personalization_refresh';

export type EventTriggerName =
  | 'match.created'
  | 'match.updated'
  | 'training.created'
  | 'training.updated'
  | 'sleep.upserted'
  | 'recovery.upserted'
  | 'nutrition.upserted';

export interface EventTriggerInput {
  eventName: EventTriggerName;
  athleteId: string;
  dataClass: DataClass;
  entityId: string;
  date: string;
  changedHint?: string; // e.g., activityType or primary updated field
  payloadFingerprint?: Record<string, unknown>;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  simulateFailure?: boolean;
  retryJobId?: string;
}

export interface ScheduledAnalysisInput {
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  simulateFailure?: boolean;
  retryJobId?: string;
}

export interface TriggerExecutionResult {
  jobId: string;
  deduplicated: boolean;
  status: 'completed' | 'failed' | 'skipped';
  triggerType: TriggerType;
  periodKey: string;
  dedupeKey: string;
  scopeMode: 'targeted_record_only' | 'daily_sweep' | 'weekly_sweep';
  insightId: string | null;
  recommendationId: string | null;
  confidenceLevel: string | null;
  confidenceScore: number | null;
  summary: Record<string, unknown>;
  errorMessage?: string;
}

// ─── Utilities ──────────────────────────────────────────────────────────────

export function getIsoWeekKey(dateStr: string): string {
  const dt = new Date(`${dateStr}T00:00:00.000Z`);
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function hashPayload(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? {})).digest('hex').slice(0, 16);
}

export function extractJobPriority(payloadJson: string | null | undefined): number {
  if (!payloadJson) return 2;
  try {
    const parsed = JSON.parse(payloadJson) as { _priority?: unknown };
    if (typeof parsed._priority === 'number' && Number.isFinite(parsed._priority)) {
      return parsed._priority;
    }
  } catch {
    // ignore invalid payload json
  }
  return 2;
}

export function resolveCanonicalJobStatus(row: {
  status: string;
  attemptCount: number;
  maxAttempts: number;
  resultSummaryJson?: string | null;
}): CanonicalJobLifecycleStatus {
  if (row.status === 'pending') return 'QUEUED';
  if (row.status === 'running') return 'RUNNING';
  if (row.status === 'completed') return 'COMPLETED';
  if (row.status === 'skipped') return 'CANCELLED';
  if (row.status === 'failed') {
    let explicitlyNonRetryable = false;
    if (row.resultSummaryJson) {
      try {
        const parsed = JSON.parse(row.resultSummaryJson) as { retryable?: unknown; permanentFailure?: unknown };
        if (parsed.retryable === false || parsed.permanentFailure === true) {
          explicitlyNonRetryable = true;
        }
      } catch {
        // ignore parse errors
      }
    }
    if (!explicitlyNonRetryable && row.attemptCount < row.maxAttempts) {
      return 'RETRYING';
    }
    return 'FAILED';
  }
  return 'FAILED';
}

export function isTransientJobError(err: unknown): boolean {
  if (isAppError(err)) {
    return (
      err.category === 'DATABASE_ERROR' ||
      err.category === 'TIMEOUT_ERROR' ||
      err.category === 'NETWORK_ERROR' ||
      err.category === 'RATE_LIMITED' ||
      err.category === 'EXTERNAL_SERVICE_ERROR'
    );
  }
  const code = typeof (err as { code?: unknown })?.code === 'string' ? (err as { code: string }).code : '';
  if (/SQLITE_BUSY|SQLITE_LOCKED|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|ERR_JOB_TIMEOUT/i.test(code)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (
    /simulated analysis job failure|timed out|timeout|busy|locked|rate limit|temporarily unavailable/i.test(
      msg
    )
  ) {
    return true;
  }
  if (
    err instanceof ConflictAppError ||
    err instanceof NotFoundAppError ||
    /validation|isolation violation|not configured/i.test(msg)
  ) {
    return false;
  }
  // Treat unexpected transient runtime failures as retryable up to maxAttempts
  return true;
}

function resolveDbPair(params: { db?: AnalyticsDb; sqlite?: Database.Database }): {
  db: AnalyticsDb;
  sqlite: Database.Database;
} {
  const db = (params.db ??
    (params.sqlite ? drizzle(params.sqlite, { schema }) : getDb())) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, params.sqlite);
  return { db, sqlite };
}

// ─── Deduplicating Insight Persistence ────────────────────────────────────────

function upsertInsightRecord(params: {
  db: AnalyticsDb;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  date: string;
  category: string;
  title: string;
  explanation: string;
  confidence: string;
  evidencePayload: unknown;
  insightDedupeKey: string;
  matchId?: string | null;
  sessionId?: string | null;
}): string {
  const { db } = params;
  const sqlite = resolveSqliteClient(db);
  const nowIso = new Date().toISOString();
  const evidenceJson = JSON.stringify(params.evidencePayload);

  return runWriteTransaction(sqlite, () => {
    const existingInsight = db
      .select()
      .from(schema.insights)
      .where(
        and(
          eq(schema.insights.athleteId, params.athleteId),
          eq(schema.insights.dataClass, params.dataClass),
          eq(schema.insights.dedupeKey, params.insightDedupeKey),
          eq(schema.insights.recordStatus, 'active')
        )
      )
      .get();

    if (existingInsight) {
      db.update(schema.insights)
        .set({
          date: params.date,
          category: params.category,
          title: params.title,
          explanation: params.explanation,
          confidence: params.confidence,
          evidence: evidenceJson,
          updatedAt: nowIso,
        })
        .where(eq(schema.insights.id, existingInsight.id))
        .run();
      return existingInsight.id;
    }

    const insightId = crypto.randomUUID();
    db.insert(schema.insights)
      .values({
        id: insightId,
        athleteId: params.athleteId,
        dataClass: params.dataClass,
        date: params.date,
        category: params.category,
        title: params.title,
        explanation: params.explanation,
        confidence: params.confidence,
        evidence: evidenceJson,
        status: 'active',
        dedupeKey: params.insightDedupeKey,
        matchId: params.matchId ?? null,
        sessionId: params.sessionId ?? null,
        source: 'system',
        recordStatus: 'active',
        recordedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    return insightId;
  });
}

// ─── Shared Job Runner (Handles Deduplication, Execution & Retries) ─────────

interface JobDescriptor {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  triggerType: TriggerType;
  eventName: string;
  targetDomain: string;
  targetEntityId: string | null;
  periodKey: string;
  dedupeKey: string;
  scopeMode: 'targeted_record_only' | 'daily_sweep' | 'weekly_sweep';
  payload?: unknown;
  simulateFailure?: boolean;
  retryJobId?: string;
}

async function runOrReuseIntelligenceJob(
  descJob: JobDescriptor,
  db: AnalyticsDb,
  sqlite: Database.Database,
  workerFn: () => Promise<{
    insightId: string | null;
    recommendationId: string | null;
    confidenceLevel: string | null;
    confidenceScore: number | null;
    summary: Record<string, unknown>;
  }>
): Promise<TriggerExecutionResult> {
  if (descJob.retryJobId) {
    return executeJobById(
      descJob.retryJobId,
      descJob.scopeMode,
      db,
      sqlite,
      workerFn,
      descJob.simulateFailure
    );
  }

  const jobId = runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, descJob.athleteId),
          eq(schema.intelligenceJobs.dataClass, descJob.dataClass),
          eq(schema.intelligenceJobs.dedupeKey, descJob.dedupeKey)
        )
      )
      .all()
      .find(j => j.status === 'pending' || j.status === 'running' || j.status === 'completed');

    if (existing) {
      return { deduplicated: true as const, existing };
    }

    const newJobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.insert(schema.intelligenceJobs)
      .values({
        id: newJobId,
        athleteId: descJob.athleteId,
        dataClass: descJob.dataClass,
        triggerType: descJob.triggerType,
        eventName: descJob.eventName,
        targetDomain: descJob.targetDomain,
        targetEntityId: descJob.targetEntityId,
        periodKey: descJob.periodKey,
        dedupeKey: descJob.dedupeKey,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: 3,
        payloadJson: descJob.payload !== undefined ? JSON.stringify(descJob.payload) : null,
        scheduledFor: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    return { deduplicated: false as const, jobId: newJobId };
  });

  if (jobId.deduplicated) {
    const existing = jobId.existing;
    let parsedSummary: Record<string, unknown> = {};
    try {
      if (existing.resultSummaryJson) parsedSummary = JSON.parse(existing.resultSummaryJson);
    } catch {
      parsedSummary = {};
    }
    return {
      jobId: existing.id,
      deduplicated: true,
      status: existing.status === 'completed' ? 'completed' : 'skipped',
      triggerType: descJob.triggerType,
      periodKey: descJob.periodKey,
      dedupeKey: descJob.dedupeKey,
      scopeMode: descJob.scopeMode,
      insightId: existing.insightId,
      recommendationId: existing.recommendationId,
      confidenceLevel: (parsedSummary.confidenceLevel as string | null) ?? null,
      confidenceScore: (parsedSummary.confidenceScore as number | null) ?? null,
      summary: { ...parsedSummary, deduplicatedFromJobId: existing.id },
    };
  }

  return executeJobById(jobId.jobId, descJob.scopeMode, db, sqlite, workerFn, descJob.simulateFailure);
}

export async function executeJobById(
  jobId: string,
  scopeMode: 'targeted_record_only' | 'daily_sweep' | 'weekly_sweep',
  db: AnalyticsDb,
  sqlite: Database.Database,
  workerFn: () => Promise<{
    insightId: string | null;
    recommendationId: string | null;
    confidenceLevel: string | null;
    confidenceScore: number | null;
    summary: Record<string, unknown>;
  }>,
  simulateFailure = false,
  execOptions?: { timeoutMs?: number }
): Promise<TriggerExecutionResult> {
  const job = db.select().from(schema.intelligenceJobs).where(eq(schema.intelligenceJobs.id, jobId)).get();
  if (!job) throw new NotFoundAppError(`Intelligence job '${jobId}' not found.`);

  const startMs = Date.now();
  const startIso = new Date().toISOString();
  const nextAttempt = job.attemptCount + 1;

  // Atomic conditional guard prevents duplicate concurrent execution across ticks/workers
  const claim = db
    .update(schema.intelligenceJobs)
    .set({
      status: 'running',
      attemptCount: nextAttempt,
      startedAt: startIso,
      errorMessage: null,
      updatedAt: startIso,
    })
    .where(
      and(
        eq(schema.intelligenceJobs.id, jobId),
        inArray(schema.intelligenceJobs.status, ['pending', 'failed'])
      )
    )
    .run();

  if (claim.changes !== 1) {
    return {
      jobId,
      deduplicated: true,
      status: job.status === 'completed' ? 'completed' : 'skipped',
      triggerType: job.triggerType as TriggerType,
      periodKey: job.periodKey,
      dedupeKey: job.dedupeKey,
      scopeMode,
      insightId: job.insightId,
      recommendationId: job.recommendationId,
      confidenceLevel: null,
      confidenceScore: null,
      summary: { skippedReason: `Job is already in '${job.status}' state.` },
    };
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  try {
    if (simulateFailure) {
      throw new Error('Simulated analysis job failure for retry verification.');
    }

    const timeoutMs = execOptions?.timeoutMs ?? 30_000;
    const res =
      timeoutMs > 0
        ? await Promise.race([
            workerFn(),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => {
                reject(
                  new TimeoutAppError(`Intelligence job exceeded ${timeoutMs}ms execution timeout.`, {
                    code: 'ERR_JOB_TIMEOUT',
                  })
                );
              }, timeoutMs);
              timeoutHandle.unref?.();
            }),
          ])
        : await workerFn();
    const doneIso = new Date().toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    const storedSummary = {
      ...res.summary,
      scopeMode,
      confidenceLevel: res.confidenceLevel,
      confidenceScore: res.confidenceScore,
    };

    db.update(schema.intelligenceJobs)
      .set({
        status: 'completed',
        insightId: res.insightId,
        recommendationId: res.recommendationId,
        resultSummaryJson: JSON.stringify(storedSummary),
        completedAt: doneIso,
        durationMs,
        nextRetryAt: null,
        errorMessage: null,
        updatedAt: doneIso,
      })
      .where(eq(schema.intelligenceJobs.id, jobId))
      .run();

    logger.info('intelligence.job.completed', 'Intelligence job completed', {
      event: 'intelligence.job.completed',
      durationMs,
      context: {
        jobId,
        triggerType: job.triggerType,
        scopeMode,
        hasInsight: Boolean(res.insightId),
        hasRecommendation: Boolean(res.recommendationId),
        confidenceLevel: res.confidenceLevel,
      },
    });

    return {
      jobId,
      deduplicated: false,
      status: 'completed',
      triggerType: job.triggerType as TriggerType,
      periodKey: job.periodKey,
      dedupeKey: job.dedupeKey,
      scopeMode,
      insightId: res.insightId,
      recommendationId: res.recommendationId,
      confidenceLevel: res.confidenceLevel,
      confidenceScore: res.confidenceScore,
      summary: storedSummary,
    };
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : 'Unknown intelligence job error';
    const errMsg = redactSensitiveText(rawMsg);
    const failIso = new Date().toISOString();
    const durationMs = Math.max(1, Date.now() - startMs);
    // Exponential backoff retry schedule: +30s, +120s, +300s (only for transient errors)
    const backoffSeconds = [30, 120, 300][Math.min(2, nextAttempt - 1)];
    const transient = isTransientJobError(error);
    const canRetry = transient && nextAttempt < job.maxAttempts;
    const nextRetryAt = canRetry
      ? new Date(Date.now() + backoffSeconds * 1000).toISOString()
      : null;

    logger.warn('intelligence.job.failed', errMsg, {
      event: 'intelligence.job.failed',
      category: isAppError(error) ? error.category : 'INTERNAL_SERVER_ERROR',
      durationMs,
      error,
      context: {
        jobId,
        triggerType: job.triggerType,
        attempt: nextAttempt,
        maxAttempts: job.maxAttempts,
        transient,
        canRetry,
      },
    });

    const failureSummary = {
      error: errMsg,
      retryable: transient,
      permanentFailure: !transient,
      canRetry,
      nextRetryAt,
      failedAt: failIso,
    };
    try {
      db.update(schema.intelligenceJobs)
        .set({
          status: 'failed',
          errorMessage: errMsg,
          resultSummaryJson: JSON.stringify(failureSummary),
          nextRetryAt,
          durationMs,
          updatedAt: failIso,
        })
        .where(eq(schema.intelligenceJobs.id, jobId))
        .run();
    } catch (persistErr) {
      logger.error(
        'intelligence.job.persistFailure',
        persistErr instanceof Error ? persistErr.message : 'Unable to record failed job state',
        { category: 'DATABASE_ERROR', context: { jobId } }
      );
    }

    return {
      jobId,
      deduplicated: false,
      status: 'failed',
      triggerType: job.triggerType as TriggerType,
      periodKey: job.periodKey,
      dedupeKey: job.dedupeKey,
      scopeMode,
      insightId: null,
      recommendationId: null,
      confidenceLevel: null,
      confidenceScore: null,
      summary: failureSummary,
      errorMessage: errMsg,
    };
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

/**
 * Transitions stale interrupted `'running'` jobs (e.g. after unexpected process crash)
 * into `'failed'` state so bounded retries or manual inspection can recover them safely.
 */
export function recoverStaleRunningJobs(options: {
  staleThresholdMs?: number;
  now?: Date;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
} = {}): { recoveredCount: number; jobIds: string[] } {
  const { db } = resolveDbPair(options);
  const now = options.now ?? new Date();
  const staleThresholdMs = options.staleThresholdMs ?? 5 * 60_000;
  const cutoffIso = new Date(now.getTime() - staleThresholdMs).toISOString();
  const nowIso = now.toISOString();

  const runningJobs = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.status, 'running'))
    .all();

  const recoveredIds: string[] = [];
  for (const job of runningJobs) {
    const referenceTs = job.startedAt ?? job.updatedAt ?? job.createdAt ?? nowIso;
    if (referenceTs > cutoffIso) continue;

    const canRetry = job.attemptCount < job.maxAttempts;
    const nextRetryAt = canRetry ? new Date(now.getTime() + 30_000).toISOString() : null;
    const errMsg = 'Job interrupted before completion (recovered after process restart or stall).';
    const upd = db
      .update(schema.intelligenceJobs)
      .set({
        status: 'failed',
        errorMessage: errMsg,
        resultSummaryJson: JSON.stringify({ error: errMsg, canRetry, nextRetryAt, failedAt: nowIso }),
        nextRetryAt,
        updatedAt: nowIso,
      })
      .where(and(eq(schema.intelligenceJobs.id, job.id), eq(schema.intelligenceJobs.status, 'running')))
      .run();

    if (upd.changes === 1) {
      recoveredIds.push(job.id);
      logger.warn('intelligence.job.recoveredStale', errMsg, {
        category: 'INTERNAL_SERVER_ERROR',
        context: { jobId: job.id, triggerType: job.triggerType, canRetry },
      });
    }
  }

  return { recoveredCount: recoveredIds.length, jobIds: recoveredIds };
}

// ─── 1. EVENT-DRIVEN TRIGGER (Targeted Record + Relevant Context Only) ──────

export async function dispatchEventIntelligenceTrigger(
  input: EventTriggerInput
): Promise<TriggerExecutionResult> {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const digest = hashPayload({
    eventName: input.eventName,
    entityId: input.entityId,
    date: input.date,
    changedHint: input.changedHint ?? null,
    payload: input.payloadFingerprint ?? null,
  });

  let targetDomain: string;
  if (input.eventName.startsWith('match')) {
    targetDomain = 'cricket';
  } else if (input.eventName.startsWith('training')) {
    const sess = db
      .select({ trainingDomain: schema.activitySessions.trainingDomain })
      .from(schema.activitySessions)
      .where(eq(schema.activitySessions.id, input.entityId))
      .get();
    const isCricketSkill =
      sess?.trainingDomain === 'CRICKET_SKILL' ||
      (!!input.changedHint &&
        ((CRICKET_ACTIVITY_TYPES as readonly string[]).includes(input.changedHint) ||
          /net|cricket|batting|bowling|fielding|keeping/i.test(input.changedHint)));
    targetDomain = isCricketSkill ? 'cricket_skill' : 'athletic';
  } else if (input.eventName.startsWith('nutrition')) {
    targetDomain = 'nutrition';
  } else {
    targetDomain = 'recovery';
  }

  const dedupeKey = `EVENT|${input.athleteId}|${input.dataClass}|${targetDomain}|${input.entityId}|${digest}`;

  return runOrReuseIntelligenceJob(
    {
      athleteId: input.athleteId,
      dataClass: input.dataClass,
      triggerType: 'EVENT',
      eventName: input.eventName,
      targetDomain,
      targetEntityId: input.entityId,
      periodKey: input.date,
      dedupeKey,
      scopeMode: 'targeted_record_only',
      payload: {
        eventName: input.eventName,
        entityId: input.entityId,
        date: input.date,
        changedHint: input.changedHint ?? null,
        payloadFingerprint: input.payloadFingerprint ?? null,
      },
      simulateFailure: input.simulateFailure,
      retryJobId: input.retryJobId,
    },
    db,
    sqlite,
    async () => {
      if (targetDomain === 'cricket') {
        const { finding } = await generateMatchFindingEvidence({
          athleteId: input.athleteId,
          dataClass: input.dataClass,
          matchId: input.entityId,
          db,
          sqlite,
        });
        const insightId = upsertInsightRecord({
          db,
          athleteId: input.athleteId,
          dataClass,
          date: input.date,
          category: finding.evidence.currentMetric.name.includes('bowling') ? 'bowling' : 'batting',
          title: finding.communication.whatHappened.slice(0, 120),
          explanation: `${finding.communication.whatChanged} ${finding.communication.supportingEvidence}`,
          confidence: finding.confidence.level,
          evidencePayload: { finding, scopeMode: 'targeted_record_only' },
          insightDedupeKey: `insight|EVENT|${input.athleteId}|${dataClass}|match|${input.entityId}`,
          matchId: input.entityId,
        });

        const recOutcome = await generateImmediateRecommendation({
          athleteId: input.athleteId,
          dataClass,
          target: 'match',
          entityId: input.entityId,
          date: input.date,
          insightId,
          sqlite,
          db,
        });

        return {
          insightId,
          recommendationId: recOutcome.recommendationId,
          confidenceLevel: finding.confidence.level,
          confidenceScore: finding.confidence.score,
          summary: {
            domain: 'cricket',
            evaluatedEntity: `match:${input.entityId}`,
            fullHistoricalSweepSkipped: true,
            findingId: finding.evidence.observation.findingId,
            whatChanged: finding.communication.whatChanged,
            recommendationSuppressedReason: recOutcome.suppressedReason,
          },
        };
      }

      if (targetDomain === 'athletic') {
        const hint = (input.changedHint || '').toLowerCase();
        const chosenMetric: AthleticEvidenceMetric =
          hint.includes('gym') || hint.includes('strength')
            ? 'strength_volume_kg'
            : hint.includes('run') || hint.includes('sprint')
              ? 'running_pace_min_per_km'
              : hint.includes('cond')
                ? 'conditioning_duration_minutes'
                : hint.includes('mob')
                  ? 'mobility_duration_minutes'
                  : 'physical_daily_load';

        const { finding } = await generateAthleticFindingEvidence({
          athleteId: input.athleteId,
          dataClass: input.dataClass,
          metric: chosenMetric,
          referenceDate: input.date,
          db,
          sqlite,
        });
        const insightId = upsertInsightRecord({
          db,
          athleteId: input.athleteId,
          dataClass,
          date: input.date,
          category: 'training',
          title: `Athletic Session Update — ${finding.evidence.currentMetric.label}`,
          explanation: `${finding.communication.whatChanged} ${finding.communication.confidenceAssessment}`,
          confidence: finding.confidence.level,
          evidencePayload: { finding, scopeMode: 'targeted_record_only' },
          insightDedupeKey: `insight|EVENT|${input.athleteId}|${dataClass}|session|${input.entityId}`,
          sessionId: input.entityId,
        });

        const recOutcome = await generateImmediateRecommendation({
          athleteId: input.athleteId,
          dataClass,
          target: 'training',
          entityId: input.entityId,
          date: input.date,
          activityHint: input.changedHint,
          insightId,
          sqlite,
          db,
        });

        return {
          insightId,
          recommendationId: recOutcome.recommendationId,
          confidenceLevel: finding.confidence.level,
          confidenceScore: finding.confidence.score,
          summary: {
            domain: 'athletic',
            evaluatedEntity: `training:${input.entityId}`,
            metric: chosenMetric,
            fullHistoricalSweepSkipped: true,
            recommendationSuppressedReason: recOutcome.suppressedReason,
          },
        };
      }

      if (targetDomain === 'cricket_skill') {
        // Targeted 28-day cricket skill window only (no full match/athletic sweep)
        const { report } = await getCricketPerformanceAnalytics({
          athleteId: input.athleteId,
          dataClass: input.dataClass,
          referenceDate: input.date,
          windowDays: 28,
          db,
        });
        const unscoped = report.unscopedSkillTraining;
        const insightId = upsertInsightRecord({
          db,
          athleteId: input.athleteId,
          dataClass,
          date: input.date,
          category: 'training',
          title: `Cricket Skill Training Logged (${input.changedHint || 'skill'})`,
          explanation: `28d skill workload updated (${unscoped.sessionCount} unscoped + ${report.cohorts.reduce((s, c) => s + c.skillTraining.sessionCount, 0)} context-tagged session(s)).`,
          confidence: unscoped.sessionCount >= 5 ? 'moderate' : 'low',
          evidencePayload: { unscopedSkillTraining: unscoped, scopeMode: 'targeted_record_only' },
          insightDedupeKey: `insight|EVENT|${input.athleteId}|${dataClass}|session|${input.entityId}`,
          sessionId: input.entityId,
        });

        const recOutcome = await generateImmediateRecommendation({
          athleteId: input.athleteId,
          dataClass,
          target: 'training',
          entityId: input.entityId,
          date: input.date,
          activityHint: input.changedHint,
          insightId,
          sqlite,
          db,
        });

        return {
          insightId,
          recommendationId: recOutcome.recommendationId,
          confidenceLevel: unscoped.sessionCount >= 5 ? 'moderate' : 'low',
          confidenceScore: null,
          summary: {
            domain: 'cricket_skill',
            evaluatedEntity: `cricket_skill:${input.entityId}`,
            fullHistoricalSweepSkipped: true,
            recommendationSuppressedReason: recOutcome.suppressedReason,
          },
        };
      }

      if (targetDomain === 'nutrition') {
        // Targeted 14-day nutrition analytics only
        const { report } = await getSharedWellnessAnalytics({
          athleteId: input.athleteId,
          dataClass: input.dataClass,
          referenceDate: input.date,
          windowDays: 14,
          db,
        });
        const nut = report.nutrition;
        const entityNut = db
          .select()
          .from(schema.nutritionRecords)
          .where(eq(schema.nutritionRecords.id, input.entityId))
          .get();
        const trackedFields: Array<[string, number | null | undefined]> = [
          ['calories', entityNut?.calories],
          ['proteinG', entityNut?.proteinG],
          ['carbohydratesG', entityNut?.carbohydratesG],
          ['fatG', entityNut?.fatG],
          ['fiberG', entityNut?.fiberG],
          ['waterMl', entityNut?.waterMl],
        ];
        const missingFields = trackedFields.filter(([, v]) => v == null).map(([k]) => k);
        const confidence = nut.daysLogged >= 5 ? 'moderate' : 'insufficient';
        const insightId = upsertInsightRecord({
          db,
          athleteId: input.athleteId,
          dataClass,
          date: input.date,
          category: 'general',
          title: `Nutrition Log Updated (${input.date})`,
          explanation: `14-day logged nutrition coverage: ${nut.daysLogged} day(s); mean calories ${nut.dailyCaloriesKcal.mean ?? '—'} kcal, protein ${nut.dailyProteinG.mean ?? '—'} g.`,
          confidence,
          evidencePayload: { nutrition: nut, missingFields, scopeMode: 'targeted_record_only' },
          insightDedupeKey: `insight|EVENT|${input.athleteId}|${dataClass}|nutrition|${input.date}`,
        });

        return {
          insightId,
          recommendationId: null,
          confidenceLevel: confidence,
          confidenceScore: null,
          summary: {
            domain: 'nutrition',
            evaluatedEntity: `nutrition:${input.entityId}`,
            caloriesLogged: entityNut?.calories ?? null,
            missingFields,
            daysLogged14d: nut.daysLogged,
            fullHistoricalSweepSkipped: true,
          },
        };
      }

      // Recovery / Sleep event -> targeted 7d/28d recovery finding
      const recMetric: RecoveryEvidenceMetric = input.eventName.startsWith('sleep')
        ? 'sleep_duration_hours'
        : 'fatigue';
      const { finding } = await generateRecoveryFindingEvidence({
        athleteId: input.athleteId,
        dataClass: input.dataClass,
        metric: recMetric,
        referenceDate: input.date,
        db,
        sqlite,
      });
      const category = input.eventName.startsWith('sleep') ? 'sleep' : 'recovery';
      const insightId = upsertInsightRecord({
        db,
        athleteId: input.athleteId,
        dataClass,
        date: input.date,
        category,
        title: `${finding.evidence.currentMetric.label} Updated (${input.date})`,
        explanation: `${finding.communication.whatChanged} ${finding.communication.confidenceAssessment}`,
        confidence: finding.confidence.level,
        evidencePayload: { finding, scopeMode: 'targeted_record_only' },
        insightDedupeKey: `insight|EVENT|${input.athleteId}|${dataClass}|${recMetric}|${input.date}`,
      });

      const built = buildCandidateFromFinding({
        finding,
        recommendationType: 'daily',
        category,
        db,
        athleteId: input.athleteId,
        dataClass,
        insightId,
        dedupePrefix: `rec|daily|${input.athleteId}|${dataClass}|${input.date}`,
      });
      const recOutcome = built.spec
        ? persistValidatedRecommendation(built.spec, {
            athleteId: input.athleteId,
            dataClass,
            date: input.date,
            sqlite,
            db,
          })
        : null;

      return {
        insightId,
        recommendationId: recOutcome?.recommendationId ?? null,
        confidenceLevel: finding.confidence.level,
        confidenceScore: finding.confidence.score,
        summary: {
          domain: category,
          evaluatedEntity: `${input.eventName}:${input.entityId}`,
          metric: recMetric,
          fullHistoricalSweepSkipped: true,
          recommendationSuppressedReason: recOutcome?.suppressedReason ?? built.suppressedReason,
        },
      };
    }
  );
}

// ─── 2. DAILY SCHEDULED ANALYSIS ────────────────────────────────────────────

export async function runDailyAnalysis(
  input: ScheduledAnalysisInput
): Promise<TriggerExecutionResult> {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);
  const dedupeKey = `DAILY|${input.athleteId}|${input.dataClass}|${referenceDate}`;

  return runOrReuseIntelligenceJob(
    {
      athleteId: input.athleteId,
      dataClass: input.dataClass,
      triggerType: 'DAILY',
      eventName: 'schedule.daily',
      targetDomain: 'daily_summary',
      targetEntityId: referenceDate,
      periodKey: referenceDate,
      dedupeKey,
      scopeMode: 'daily_sweep',
      payload: { referenceDate },
      simulateFailure: input.simulateFailure,
      retryJobId: input.retryJobId,
    },
    db,
    sqlite,
    async () => {
      const [athleticRes, cricketRes, wellnessRes, baselinesRes, sleepFindingRes] = await Promise.all([
        getAthleticDevelopmentAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 28, db }),
        getCricketPerformanceAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 28, db }),
        getSharedWellnessAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 7, db }),
        getPersonalBaselines({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, db }),
        generateRecoveryFindingEvidence({ athleteId: input.athleteId, dataClass: input.dataClass, metric: 'sleep_duration_hours', referenceDate, db, sqlite }),
      ]);

      const quality = auditDataQuality(sqlite, input.athleteId, input.dataClass);

      // Daily activity snapshot strictly on referenceDate
      const sessionsToday = db
        .select()
        .from(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.athleteId, input.athleteId),
            eq(schema.activitySessions.dataClass, input.dataClass),
            eq(schema.activitySessions.date, referenceDate),
            eq(schema.activitySessions.recordStatus, 'active')
          )
        )
        .all();

      const cricketWorkload7d = cricketRes.report.cohorts.reduce(
        (sum, c) => sum + (c.skillTraining.totalTrainingLoad ?? 0),
        cricketRes.report.unscopedSkillTraining.totalTrainingLoad ?? 0
      );
      const physicalWorkload7d = athleticRes.report.loadAndDuration.trainingLoad.load7d;
      const totalCombinedWorkload7d = cricketWorkload7d + physicalWorkload7d;
      const nutDomain = quality.domainCompleteness.find(d => d.domain === 'nutrition');

      const relevantTrends = {
        sleepDuration7d: baselinesRes.report.recovery.sleep[0]?.windows['7d']?.trendDirection ?? 'insufficient_data',
        fatigue7d: baselinesRes.report.recovery.fatigue[0]?.windows['7d']?.trendDirection ?? 'insufficient_data',
        energy7d: baselinesRes.report.recovery.energy[0]?.windows['7d']?.trendDirection ?? 'insufficient_data',
        physicalLoad28d: baselinesRes.report.athleticDevelopment.physicalWorkload[0]?.windows['28d']?.trendDirection ?? 'insufficient_data',
      };

      const nutToday = db
        .select()
        .from(schema.nutritionRecords)
        .where(
          and(
            eq(schema.nutritionRecords.athleteId, input.athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass),
            eq(schema.nutritionRecords.date, referenceDate),
            eq(schema.nutritionRecords.recordStatus, 'active')
          )
        )
        .all();

      const missingFieldsToday = nutToday.length
        ? (
            [
              ['calories', nutToday.some(n => n.calories != null)],
              ['proteinG', nutToday.some(n => n.proteinG != null)],
              ['carbohydratesG', nutToday.some(n => n.carbohydratesG != null)],
              ['fatG', nutToday.some(n => n.fatG != null)],
              ['fiberG', nutToday.some(n => n.fiberG != null)],
              ['waterMl', nutToday.some(n => n.waterMl != null)],
            ] as Array<[string, boolean]>
          )
            .filter(([, present]) => !present)
            .map(([k]) => k)
        : ['calories', 'proteinG', 'carbohydratesG', 'fatG', 'fiberG', 'waterMl'];

      const latestSleep = db
        .select()
        .from(schema.sleepRecords)
        .where(
          and(
            eq(schema.sleepRecords.athleteId, input.athleteId),
            eq(schema.sleepRecords.dataClass, dataClass),
            eq(schema.sleepRecords.date, referenceDate),
            eq(schema.sleepRecords.recordStatus, 'active')
          )
        )
        .get();

      const cricketSkillMinutesToday = sessionsToday
        .filter(s => s.trainingDomain === 'CRICKET_SKILL')
        .reduce((sum, s) => sum + s.durationMinutes, 0);
      const physicalMinutesToday = sessionsToday
        .filter(s => s.trainingDomain !== 'CRICKET_SKILL')
        .reduce((sum, s) => sum + s.durationMinutes, 0);
      const dailyLoadAU = sessionsToday.reduce(
        (sum, s) => sum + (s.rpe != null ? s.rpe * s.durationMinutes : 0),
        0
      );

      const dailySummaryPayload = {
        referenceDate,
        dailyActivity: {
          sessionCount: sessionsToday.length,
          totalMinutes: sessionsToday.reduce((s, x) => s + x.durationMinutes, 0),
          cricketSkillMinutesToday,
          physicalMinutesToday,
          dailyLoadAU,
          modalities: sessionsToday.map(s => s.activityType),
        },
        workload: {
          trainingWorkload7d: totalCombinedWorkload7d,
          cricketWorkload7d,
          physicalWorkload7d,
          physicalAcwr: athleticRes.report.loadAndDuration.trainingLoad.acwr,
          physicalAcwrClass: athleticRes.report.loadAndDuration.trainingLoad.acwrClassification,
        },
        sleepAndRecovery: {
          latestSleepHours: latestSleep?.durationHours ?? null,
          sleep7dMeanHours: wellnessRes.report.sleep.durationHours.mean,
          energy7dMean: wellnessRes.report.recovery.energy.mean,
          fatigue7dMean: wellnessRes.report.recovery.fatigue.mean,
          soreness7dMean: wellnessRes.report.recovery.soreness.mean,
          stress7dMean: wellnessRes.report.recovery.stress.mean,
        },
        nutritionCompleteness: {
          loggedToday: nutToday.length > 0,
          missingFieldsToday,
          daysLogged7d: wellnessRes.report.nutrition.daysLogged,
          completenessPercent: nutDomain?.completenessPercent ?? 0,
        },
        relevantTrends,
        evidencePackage: sleepFindingRes.finding,
      };

      const confidence = sleepFindingRes.finding.confidence;
      const acwrNote =
        athleticRes.report.loadAndDuration.trainingLoad.acwr != null
          ? `Physical ACWR ${athleticRes.report.loadAndDuration.trainingLoad.acwr}`
          : 'Physical ACWR pending 28d history';

      const insightId = upsertInsightRecord({
        db,
        athleteId: input.athleteId,
        dataClass,
        date: referenceDate,
        category: 'general',
        title: `Daily Intelligence Digest (${referenceDate})`,
        explanation: `7d workload: Cricket ${cricketWorkload7d}, Physical ${physicalWorkload7d} (${acwrNote}). Sleep 7d avg: ${wellnessRes.report.sleep.durationHours.mean ?? '—'}h. Nutrition completeness: ${nutDomain?.completenessPercent ?? 0}%.`,
        confidence: confidence.level,
        evidencePayload: dailySummaryPayload,
        insightDedupeKey: `insight|DAILY|${input.athleteId}|${input.dataClass}|${referenceDate}`,
      });

      const recOutcome = await generateDailyRecommendation({
        athleteId: input.athleteId,
        dataClass,
        referenceDate,
        insightId,
        sqlite,
        db,
      });

      return {
        insightId,
        recommendationId: recOutcome.recommendationId,
        confidenceLevel: recOutcome.recommendation?.confidence ?? confidence.level,
        confidenceScore: recOutcome.recommendation?.confidenceScore ?? confidence.score,
        summary: {
          ...dailySummaryPayload,
          recommendationSuppressedReason: recOutcome.suppressedReason,
        },
      };
    }
  );
}

// ─── 3. WEEKLY SCHEDULED ANALYSIS ───────────────────────────────────────────

export async function runWeeklyAnalysis(
  input: ScheduledAnalysisInput
): Promise<TriggerExecutionResult> {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);
  const prevWeekEnd = subtractDaysIso(referenceDate, 7);
  const weekKey = getIsoWeekKey(referenceDate);
  const dedupeKey = `WEEKLY|${input.athleteId}|${input.dataClass}|${weekKey}`;

  return runOrReuseIntelligenceJob(
    {
      athleteId: input.athleteId,
      dataClass: input.dataClass,
      triggerType: 'WEEKLY',
      eventName: 'schedule.weekly',
      targetDomain: 'weekly_summary',
      targetEntityId: weekKey,
      periodKey: weekKey,
      dedupeKey,
      scopeMode: 'weekly_sweep',
      payload: { referenceDate, prevWeekEnd, weekKey },
      simulateFailure: input.simulateFailure,
      retryJobId: input.retryJobId,
    },
    db,
    sqlite,
    async () => {
      const [
        cricketThis,
        cricketPrev,
        athleticThis,
        athleticPrev,
        wellnessThis,
        wellnessPrev,
        relationshipsRes,
        baselinesRes,
      ] = await Promise.all([
        getCricketPerformanceAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 7, db }),
        getCricketPerformanceAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate: prevWeekEnd, windowDays: 7, db }),
        getAthleticDevelopmentAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 7, db }),
        getAthleticDevelopmentAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate: prevWeekEnd, windowDays: 7, db }),
        getSharedWellnessAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, windowDays: 7, db }),
        getSharedWellnessAnalytics({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate: prevWeekEnd, windowDays: 7, db }),
        getPerformanceRelationships({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, db }),
        getPersonalBaselines({ athleteId: input.athleteId, dataClass: input.dataClass, referenceDate, db }),
      ]);

      // Pick strongest finding for confidence anchor: latest match in week else athletic weekly load finding
      const latestWeekMatch = db
        .select()
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.athleteId, input.athleteId),
            eq(schema.matches.dataClass, input.dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .orderBy(desc(schema.matches.date))
        .all()
        .find(m => m.date >= subtractDaysIso(referenceDate, 6) && m.date <= referenceDate);

      const anchorFinding = latestWeekMatch
        ? (await generateMatchFindingEvidence({ athleteId: input.athleteId, dataClass: input.dataClass, matchId: latestWeekMatch.id, db, sqlite })).finding
        : (await generateAthleticFindingEvidence({ athleteId: input.athleteId, dataClass: input.dataClass, metric: 'physical_daily_load', window: '7d', referenceDate, db, sqlite })).finding;

      const safeDelta = (curr: number | null, prev: number | null, decimals = 2): number | null =>
        curr != null && prev != null ? roundTo(curr - prev, decimals) : null;

      const thisPhysMin = athleticThis.report.loadAndDuration.trainingDuration.totalMinutes;
      const prevPhysMin = athleticPrev.report.loadAndDuration.trainingDuration.totalMinutes;
      const thisSkillMin =
        cricketThis.report.unscopedSkillTraining.totalDurationMinutes +
        cricketThis.report.cohorts.reduce((s, c) => s + c.skillTraining.totalDurationMinutes, 0);
      const prevSkillMin =
        cricketPrev.report.unscopedSkillTraining.totalDurationMinutes +
        cricketPrev.report.cohorts.reduce((s, c) => s + c.skillTraining.totalDurationMinutes, 0);

      const changesFromPreviousWeek = {
        totalTrainingDurationMinutesDelta: thisPhysMin + thisSkillMin - (prevPhysMin + prevSkillMin),
        physicalLoadDelta: safeDelta(
          athleticThis.report.loadAndDuration.trainingLoad.totalLoad,
          athleticPrev.report.loadAndDuration.trainingLoad.totalLoad,
          0
        ),
        avgSleepHoursDelta: safeDelta(
          wellnessThis.report.sleep.durationHours.mean,
          wellnessPrev.report.sleep.durationHours.mean,
          2
        ),
        avgFatigueDelta: safeDelta(
          wellnessThis.report.recovery.fatigue.mean,
          wellnessPrev.report.recovery.fatigue.mean,
          2
        ),
        avgCaloriesDelta: safeDelta(
          wellnessThis.report.nutrition.dailyCaloriesKcal.mean,
          wellnessPrev.report.nutrition.dailyCaloriesKcal.mean,
          1
        ),
      };

      const weeklyPayload = {
        weekKey,
        period: { start: subtractDaysIso(referenceDate, 6), end: referenceDate },
        previousPeriod: { start: subtractDaysIso(prevWeekEnd, 6), end: prevWeekEnd },
        cricketPerformanceThisWeek: {
          contextsCount: cricketThis.report.cohorts.length,
          mixedAggregateSuppressed: cricketThis.report.mixedAggregateSuppressed,
          cohorts: cricketThis.report.cohorts.map(c => ({
            context: c.context.contextLabel,
            matches: c.matchCount,
            battingAverage: c.batting.battingAverage,
            strikeRate: c.batting.strikeRate,
            economy: c.bowling.economy,
            wickets: c.bowling.totalWickets,
          })),
        },
        athleticDevelopmentThisWeek: {
          sessions: athleticThis.report.loadAndDuration.totalSessions,
          gymSessions: athleticThis.report.gym.sessionCount,
          runningKm: athleticThis.report.running.totalDistanceKm,
          runningPace: athleticThis.report.running.avgPaceFormatted,
          physicalLoad: athleticThis.report.loadAndDuration.trainingLoad.totalLoad,
        },
        trainingVolume: {
          thisWeekTotalMinutes: thisPhysMin + thisSkillMin,
          lastWeekTotalMinutes: prevPhysMin + prevSkillMin,
          thisWeekSkillMinutes: thisSkillMin,
          thisWeekPhysicalMinutes: thisPhysMin,
        },
        recoverySleepNutrition: {
          sleepMeanHours: wellnessThis.report.sleep.durationHours.mean,
          energyMean: wellnessThis.report.recovery.energy.mean,
          fatigueMean: wellnessThis.report.recovery.fatigue.mean,
          nutritionDaysLogged: wellnessThis.report.nutrition.daysLogged,
          caloriesMean: wellnessThis.report.nutrition.dailyCaloriesKcal.mean,
        },
        historicalComparisons: {
          adequateRelationshipsCount: relationshipsRes.report.adequateRelationshipsCount,
          cricketBaselineContextsCount: baselinesRes.report.cricket.byContext.length,
          anchorEvidenceSummary: anchorFinding.communication,
        },
        changesFromPreviousWeek,
      };

      const confidence = anchorFinding.confidence;
      const insightId = upsertInsightRecord({
        db,
        athleteId: input.athleteId,
        dataClass,
        date: referenceDate,
        category: 'general',
        title: `Weekly Intelligence Summary (${weekKey})`,
        explanation: `Week ${weekKey}: ${thisPhysMin + thisSkillMin} training mins (${
          changesFromPreviousWeek.totalTrainingDurationMinutesDelta >= 0 ? '+' : ''
        }${changesFromPreviousWeek.totalTrainingDurationMinutesDelta} vs prior wk), ${
          cricketThis.report.cohorts.length
        } cricket context(s), sleep avg ${wellnessThis.report.sleep.durationHours.mean ?? '—'}h, ${
          relationshipsRes.report.adequateRelationshipsCount
        } statistically adequate relationships.`,
        confidence: confidence.level,
        evidencePayload: weeklyPayload,
        insightDedupeKey: `insight|WEEKLY|${input.athleteId}|${input.dataClass}|${weekKey}`,
        matchId: latestWeekMatch?.id ?? null,
      });

      const recOutcome = await generateWeeklyRecommendation({
        athleteId: input.athleteId,
        dataClass,
        referenceDate,
        weekKey,
        insightId,
        sqlite,
        db,
      });

      return {
        insightId,
        recommendationId: recOutcome.recommendationId,
        confidenceLevel: recOutcome.recommendation?.confidence ?? confidence.level,
        confidenceScore: recOutcome.recommendation?.confidenceScore ?? confidence.score,
        summary: {
          ...weeklyPayload,
          recommendationSuppressedReason: recOutcome.suppressedReason,
        },
      };
    }
  );
}

// ─── Safe Failed Job Retry ──────────────────────────────────────────────────

export interface RetryJobOptions {
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  simulateFailure?: boolean;
  force?: boolean;
  timeoutMs?: number;
}

export interface BackgroundJobExtensionDefinition {
  readonly domainKey: string;
  readonly eventName: string;
  validatePayload(payload: Record<string, unknown>): void;
  execute(ctx: {
    jobId: string;
    athleteId: string;
    dataClass: 'REAL' | 'DEMO';
    referenceDate: string;
    payload: Record<string, unknown>;
    sqlite: Database.Database;
    db: AnalyticsDb;
  }): Promise<Record<string, unknown>> | Record<string, unknown>;
}

const _testOnlyJobExtensions = new Map<string, BackgroundJobExtensionDefinition>();

/**
 * Allows isolated architecture tests (POC F) to verify job payload validation,
 * athlete ownership, idempotency, and failure retry handling without adding
 * permanent unapproved job types to production queues.
 */
export function registerTestOnlyBackgroundJobExtension(
  def: BackgroundJobExtensionDefinition
): () => void {
  if (!def.domainKey.startsWith('test_ext_')) {
    throw new ValidationAppError('Test job extension domainKey must start with test_ext_.');
  }
  _testOnlyJobExtensions.set(def.domainKey, def);
  return () => {
    _testOnlyJobExtensions.delete(def.domainKey);
  };
}

export interface EnqueueBackgroundJobInput {
  jobKind: BackgroundJobKind;
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  eventName?: EventTriggerName;
  entityId?: string;
  changedHint?: string;
  payloadFingerprint?: Record<string, unknown>;
  domains?: BaselineDomain[];
  priority?: number;
  maxAttempts?: number;
  forceNew?: boolean;
  testExtensionDomain?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}

export interface EnqueueBackgroundJobResult {
  jobId: string;
  deduplicated: boolean;
  status: string;
  lifecycleStatus: CanonicalJobLifecycleStatus;
  priority: number;
  triggerType: TriggerType;
  eventName: string;
  periodKey: string;
  dedupeKey: string;
}

/**
 * Enqueues a persistent SQLite background job cleanly (`status = 'pending'`) without
 * executing heavy analytical/AI work synchronously on the caller's request path.
 */
export function enqueueBackgroundJob(
  input: EnqueueBackgroundJobInput
): EnqueueBackgroundJobResult {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);

  let triggerType: TriggerType = 'DAILY';
  let eventName = 'schedule.daily';
  let targetDomain = 'daily_summary';
  let targetEntityId: string | null = referenceDate;
  let periodKey = referenceDate;
  let priority = input.priority ?? 2;
  let dedupeKey = '';
  let payload: Record<string, unknown> = { referenceDate };

  if (input.testExtensionDomain) {
    const ext = _testOnlyJobExtensions.get(input.testExtensionDomain);
    if (!ext) {
      throw new ValidationAppError(`Unregistered test job extension '${input.testExtensionDomain}'.`);
    }
    const rawExtPayload = input.payloadFingerprint ?? {};
    ext.validatePayload(rawExtPayload);
    triggerType = 'EVENT';
    eventName = ext.eventName;
    targetDomain = ext.domainKey;
    targetEntityId = input.entityId?.trim() || referenceDate;
    priority = input.priority ?? 3;
    const digest = hashPayload({ domain: ext.domainKey, entityId: targetEntityId, referenceDate, rawExtPayload });
    dedupeKey = input.forceNew
      ? `EXT_TEST|${input.athleteId}|${dataClass}|${ext.domainKey}|${digest}|${Date.now()}`
      : `EXT_TEST|${input.athleteId}|${dataClass}|${ext.domainKey}|${digest}`;
    payload = { _priority: priority, referenceDate, testExtensionDomain: ext.domainKey, extPayload: rawExtPayload };
  } else if (input.jobKind === 'event') {
    const evt = input.eventName ?? 'match.updated';
    const entityId = input.entityId?.trim() || referenceDate;
    triggerType = 'EVENT';
    eventName = evt;
    priority = input.priority ?? 1;
    if (evt.startsWith('match')) {
      targetDomain = 'cricket';
    } else if (evt.startsWith('training')) {
      const hint = input.changedHint ?? '';
      const isSkill =
        (CRICKET_ACTIVITY_TYPES as readonly string[]).includes(hint) ||
        /net|cricket|batting|bowling|fielding|keeping/i.test(hint);
      targetDomain = isSkill ? 'cricket_skill' : 'athletic';
    } else if (evt.startsWith('nutrition')) {
      targetDomain = 'nutrition';
    } else {
      targetDomain = 'recovery';
    }
    targetEntityId = entityId;
    const digest = hashPayload({
      eventName: evt,
      entityId,
      date: referenceDate,
      changedHint: input.changedHint ?? null,
      payload: input.payloadFingerprint ?? null,
    });
    dedupeKey = `EVENT|${input.athleteId}|${dataClass}|${targetDomain}|${entityId}|${digest}`;
    payload = {
      _priority: priority,
      eventName: evt,
      entityId,
      date: referenceDate,
      changedHint: input.changedHint ?? null,
      payloadFingerprint: input.payloadFingerprint ?? null,
    };
  } else if (input.jobKind === 'weekly') {
    const weekKey = getIsoWeekKey(referenceDate);
    triggerType = 'WEEKLY';
    eventName = 'schedule.weekly';
    targetDomain = 'weekly_summary';
    targetEntityId = weekKey;
    periodKey = weekKey;
    priority = input.priority ?? 2;
    dedupeKey = input.forceNew
      ? `WEEKLY|${input.athleteId}|${dataClass}|${weekKey}|${Date.now()}`
      : `WEEKLY|${input.athleteId}|${dataClass}|${weekKey}`;
    payload = { _priority: priority, referenceDate, prevWeekEnd: subtractDaysIso(referenceDate, 7), weekKey };
  } else if (input.jobKind === 'baseline_recalc') {
    const domains: BaselineDomain[] =
      input.domains && input.domains.length > 0
        ? Array.from(new Set(input.domains))
        : ['cricket', 'athletic', 'recovery'];
    triggerType = 'EVENT';
    eventName = 'baselines.recalculate';
    targetDomain = 'baselines';
    targetEntityId = domains.join(',');
    priority = input.priority ?? 3;
    const digest = hashPayload({ domains, referenceDate, fp: input.payloadFingerprint ?? null });
    dedupeKey = input.forceNew
      ? `BASELINES|${input.athleteId}|${dataClass}|${digest}|${Date.now()}`
      : `BASELINES|${input.athleteId}|${dataClass}|${digest}`;
    payload = { _priority: priority, domains, referenceDate };
  } else if (input.jobKind === 'ai_report') {
    const weekKey = getIsoWeekKey(referenceDate);
    triggerType = 'WEEKLY';
    eventName = 'ai.report';
    targetDomain = 'ai_report';
    targetEntityId = referenceDate;
    periodKey = weekKey;
    priority = input.priority ?? 2;
    dedupeKey = input.forceNew
      ? `AI_REPORT|${input.athleteId}|${dataClass}|${referenceDate}|${Date.now()}`
      : `AI_REPORT|${input.athleteId}|${dataClass}|${referenceDate}`;
    payload = { _priority: priority, referenceDate, weekKey };
  } else if (input.jobKind === 'ml_eval') {
    const source = loadSourceBundleFromCache(db, input.athleteId, dataClass, referenceDate);
    const readiness = assessAthleteDataReadiness(source);
    const watermark = readiness.watermark;
    triggerType = 'EVENT';
    eventName = 'ml.evaluate';
    targetDomain = 'ml_foundation';
    targetEntityId = watermark;
    periodKey = referenceDate;
    priority = input.priority ?? 3;
    dedupeKey = input.forceNew
      ? `ML_EVAL|${input.athleteId}|${dataClass}|${watermark}|${Date.now()}`
      : `ML_EVAL|${input.athleteId}|${dataClass}|${watermark}`;
    payload = {
      _priority: priority,
      modelVersion: ML_MODEL_CODE_VERSION,
      watermark,
      referenceDate,
    };
  } else if (input.jobKind === 'longitudinal_refresh') {
    const state = getLongitudinalAthleteModel({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt: referenceDate,
      db,
      sqlite,
    });
    const watermark = state.datasetWatermark;
    triggerType = 'EVENT';
    eventName = 'longitudinal.snapshot';
    targetDomain = 'longitudinal_snapshot';
    targetEntityId = watermark;
    periodKey = referenceDate;
    priority = input.priority ?? 3;
    dedupeKey = input.forceNew
      ? `LONGITUDINAL|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}|${Date.now()}`
      : `LONGITUDINAL|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}`;
    payload = {
      _priority: priority,
      modelVersion: LONGITUDINAL_MODEL_VERSION,
      effectiveAt: referenceDate,
      reason: input.changedHint ?? 'background_refresh',
      watermark,
    };
  } else if (input.jobKind === 'relationship_eval') {
    const res = evaluateAndPersistRelationshipKB({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt: referenceDate,
      db,
      sqlite,
    });
    const watermark = res.bundle.datasetWatermark;
    triggerType = 'EVENT';
    eventName = 'relationships.evaluated';
    targetDomain = 'relationship_kb';
    targetEntityId = watermark;
    periodKey = referenceDate;
    priority = input.priority ?? 3;
    dedupeKey = input.forceNew
      ? `REL_KB_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}|${Date.now()}`
      : `REL_KB_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}`;
    payload = {
      _priority: priority,
      calculationVersion: RELATIONSHIP_CALCULATION_VERSION,
      effectiveAt: referenceDate,
      watermark,
    };
  } else if (input.jobKind === 'outcome_eval') {
    const bundle = getOutcomeIntelligenceBundle({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt: referenceDate,
      db,
      sqlite,
    });
    const watermark = bundle.datasetWatermark;
    triggerType = 'EVENT';
    eventName = 'outcomes.evaluated';
    targetDomain = 'outcome_eval';
    targetEntityId = watermark;
    periodKey = referenceDate;
    priority = input.priority ?? 3;
    dedupeKey = input.forceNew
      ? `OUTCOME_EVAL_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}|${Date.now()}`
      : `OUTCOME_EVAL_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}`;
    payload = {
      _priority: priority,
      calculationVersion: OUTCOME_CALCULATION_VERSION,
      effectiveAt: referenceDate,
      watermark,
    };
  } else if (input.jobKind === 'personalization_refresh') {
    const profile = buildUnifiedAthleteIntelligenceProfile({
      athleteId: input.athleteId,
      dataClass,
      effectiveAt: referenceDate,
      db,
      sqlite,
    });
    const watermark = profile.datasetWatermark;
    triggerType = 'EVENT';
    eventName = 'personalization.refreshed';
    targetDomain = 'personalization_profile';
    targetEntityId = watermark;
    periodKey = referenceDate;
    priority = input.priority ?? 3;
    dedupeKey = input.forceNew
      ? `PERS_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}|${Date.now()}`
      : `PERS_JOB|${input.athleteId}|${dataClass}|${referenceDate}|${watermark}`;
    payload = {
      _priority: priority,
      effectiveAt: referenceDate,
      watermark,
    };
  } else {
    triggerType = 'DAILY';
    eventName = 'schedule.daily';
    targetDomain = 'daily_summary';
    targetEntityId = referenceDate;
    priority = input.priority ?? 2;
    dedupeKey = input.forceNew
      ? `DAILY|${input.athleteId}|${dataClass}|${referenceDate}|${Date.now()}`
      : `DAILY|${input.athleteId}|${dataClass}|${referenceDate}`;
    payload = { _priority: priority, referenceDate };
  }

  return runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, input.athleteId),
          eq(schema.intelligenceJobs.dataClass, dataClass),
          eq(schema.intelligenceJobs.dedupeKey, dedupeKey)
        )
      )
      .all()
      .find((j) => j.status === 'pending' || j.status === 'running' || j.status === 'completed');

    if (existing) {
      return {
        jobId: existing.id,
        deduplicated: true,
        status: existing.status,
        lifecycleStatus: resolveCanonicalJobStatus(existing),
        priority: extractJobPriority(existing.payloadJson),
        triggerType: existing.triggerType as TriggerType,
        eventName: existing.eventName ?? eventName,
        periodKey: existing.periodKey,
        dedupeKey: existing.dedupeKey,
      };
    }

    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    db.insert(schema.intelligenceJobs)
      .values({
        id: jobId,
        athleteId: input.athleteId,
        dataClass,
        triggerType,
        eventName,
        targetDomain,
        targetEntityId,
        periodKey,
        dedupeKey,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: Math.max(1, Math.min(5, input.maxAttempts ?? 3)),
        payloadJson: JSON.stringify(payload),
        scheduledFor: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    logger.info('intelligence.job.enqueued', 'Enqueued background intelligence job', {
      event: 'intelligence.job.enqueued',
      context: {
        jobId,
        athleteId: input.athleteId,
        dataClass,
        jobKind: input.jobKind,
        priority,
      },
    });

    return {
      jobId,
      deduplicated: false,
      status: 'pending',
      lifecycleStatus: 'QUEUED',
      priority,
      triggerType,
      eventName,
      periodKey,
      dedupeKey,
    };
  });
}

async function runBaselineRecalculationWorker(params: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  domains: BaselineDomain[];
  referenceDate: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const res = await recalculateAffectedBaselines({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    domains: params.domains,
    referenceDate: params.referenceDate,
    sqlite: params.sqlite,
  });
  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: {
      domain: 'baselines',
      recalculatedDomains: res.recalculatedDomains,
      rowsPersisted: res.rowsPersisted,
    },
  };
}

async function runAiReportWorker(params: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  weekKey: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const [cricketRes, athleticRes, wellnessRes, relationshipsRes] = await Promise.all([
    getCricketPerformanceAnalytics({
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      referenceDate: params.referenceDate,
      windowDays: 28,
      db: params.db,
    }),
    getAthleticDevelopmentAnalytics({
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      referenceDate: params.referenceDate,
      windowDays: 28,
      db: params.db,
    }),
    getSharedWellnessAnalytics({
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      referenceDate: params.referenceDate,
      windowDays: 14,
      db: params.db,
    }),
    getPerformanceRelationships({
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      referenceDate: params.referenceDate,
      db: params.db,
    }),
  ]);

  const matchCount = cricketRes.report.cohorts.reduce((s, c) => s + c.matchCount, 0);
  const physLoad28d = athleticRes.report.loadAndDuration.trainingLoad.load28d;
  const acwr = athleticRes.report.loadAndDuration.trainingLoad.acwr;
  const sleepMean = wellnessRes.report.sleep.durationHours.mean;
  const adequateRelCount = relationshipsRes.report.adequateRelationshipsCount;

  const deterministicExplanation =
    `Background 28-day synthesis (${params.referenceDate}): ${matchCount} match(es) across ${cricketRes.report.cohorts.length} context(s), 28d physical load ${physLoad28d} (ACWR ${acwr ?? 'pending'}), 14d mean sleep ${sleepMean ?? '—'}h, and ${adequateRelCount} statistically adequate relationship(s). Observational metrics only; not causal proof.`;

  let finalExplanation = deterministicExplanation;
  let groqUsed = false;
  const aiProvider = getDefaultAIProvider();
  if (aiProvider.isConfigured()) {
    try {
      const groundedFacts = {
        referenceDate: params.referenceDate,
        matchCount,
        contextCount: cricketRes.report.cohorts.length,
        physLoad28d,
        acwr,
        sleepMean,
        adequateRelCount,
      };
      const completion = await aiProvider.generateCompletion({
        operation: 'intelligence.job.aiReport',
        messages: [
          {
            role: 'system',
            content:
              'Summarize ONLY the provided validated athlete performance metrics in 2 concise non-causal sentences. Do not invent numbers.',
          },
          { role: 'user', content: JSON.stringify(groundedFacts) },
        ],
        temperature: 0.2,
        maxTokens: 220,
      });
      const raw = completion.content;
      if (raw && raw.length >= 20) {
        finalExplanation = raw.slice(0, 600);
        groqUsed = true;
      }
    } catch {
      // Deterministic grounded fallback already prepared cleanly
    }
  }

  const confidenceLevel = matchCount >= 5 ? 'moderate' : matchCount > 0 ? 'low' : 'insufficient';
  const insightId = upsertInsightRecord({
    db: params.db,
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    date: params.referenceDate,
    category: 'general',
    title: `Performance Intelligence Brief (${params.referenceDate})`,
    explanation: finalExplanation,
    confidence: confidenceLevel,
    evidencePayload: {
      referenceDate: params.referenceDate,
      matchCount,
      physLoad28d,
      acwr,
      sleepMean,
      adequateRelCount,
      groqUsed,
    },
    insightDedupeKey: `insight|AI_REPORT|${params.athleteId}|${params.dataClass}|${params.referenceDate}`,
  });

  return {
    insightId,
    recommendationId: null,
    confidenceLevel,
    confidenceScore: null,
    summary: {
      domain: 'ai_report',
      matchCount,
      groqUsed,
      referenceDate: params.referenceDate,
    },
  };
}

async function runMLFoundationWorker(params: {
  jobId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const bundle = buildMLBundleSnapshotForWorker({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    referenceDate: params.referenceDate,
    db: params.db,
    sqlite: params.sqlite,
  });

  // Ensure targetEntityId matches the computed datasetWatermark cleanly
  params.db
    .update(schema.intelligenceJobs)
    .set({ targetEntityId: bundle.datasetWatermark, updatedAt: new Date().toISOString() })
    .where(eq(schema.intelligenceJobs.id, params.jobId))
    .run();

  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: bundle as unknown as Record<string, unknown>,
  };
}

async function runLongitudinalRefreshWorker(params: {
  jobId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  reason: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const state = getLongitudinalAthleteModel({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    effectiveAt: params.referenceDate,
    mode: 'retrospective',
    db: params.db,
    sqlite: params.sqlite,
  });
  const storedState = { ...state, reconstructionMode: 'as_known_snapshot' as const };
  const allWindow = storedState.timescales.all;
  const nowIso = new Date().toISOString();
  const summary: LongitudinalSnapshotSummary = {
    jobId: params.jobId,
    effectiveAt: params.referenceDate,
    capturedAt: nowIso,
    mode: 'as_known_snapshot',
    watermark: storedState.datasetWatermark,
    modelVersion: LONGITUDINAL_MODEL_VERSION,
    reason: params.reason,
    headlineMetrics: {
      matchesCount: allWindow.contributingMatches,
      sessionsCount: allWindow.contributingTrainingSessions,
      activeGoalsCount: storedState.goalsSummary.activeCount,
      pbCount: storedState.personalBests.length,
      strengthCount: storedState.strengths.length,
      opportunityCount: storedState.developmentOpportunities.length,
    },
  };

  params.db
    .update(schema.intelligenceJobs)
    .set({ targetEntityId: storedState.datasetWatermark, updatedAt: nowIso })
    .where(eq(schema.intelligenceJobs.id, params.jobId))
    .run();

  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: { summary, state: storedState } as unknown as Record<string, unknown>,
  };
}

async function runRelationshipEvalWorker(params: {
  jobId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const res = evaluateAndPersistRelationshipKB({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    effectiveAt: params.referenceDate,
    force: true,
    db: params.db,
    sqlite: params.sqlite,
  });

  params.db
    .update(schema.intelligenceJobs)
    .set({ targetEntityId: res.bundle.datasetWatermark, updatedAt: new Date().toISOString() })
    .where(eq(schema.intelligenceJobs.id, params.jobId))
    .run();

  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: { snapshot: res.snapshot } as unknown as Record<string, unknown>,
  };
}

async function runOutcomeEvalWorker(params: {
  jobId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const res = evaluateAndPersistOutcomeSnapshots({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    effectiveAt: params.referenceDate,
    force: false,
    db: params.db,
    sqlite: params.sqlite,
  });

  params.db
    .update(schema.intelligenceJobs)
    .set({ targetEntityId: res.bundle.datasetWatermark, updatedAt: new Date().toISOString() })
    .where(eq(schema.intelligenceJobs.id, params.jobId))
    .run();

  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: {
      summaryCounts: res.bundle.summaryCounts,
      persistedSnapshotsCount: res.persistedSnapshotsCount,
      skippedUnchangedCount: res.skippedUnchangedCount,
      datasetWatermark: res.bundle.datasetWatermark,
    } as unknown as Record<string, unknown>,
  };
}

async function runPersonalizationRefreshWorker(params: {
  jobId: string;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate: string;
  sqlite: Database.Database;
  db: AnalyticsDb;
}) {
  const profile = buildUnifiedAthleteIntelligenceProfile({
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    effectiveAt: params.referenceDate,
    db: params.db,
    sqlite: params.sqlite,
  });

  params.db
    .update(schema.intelligenceJobs)
    .set({ targetEntityId: profile.datasetWatermark, updatedAt: new Date().toISOString() })
    .where(eq(schema.intelligenceJobs.id, params.jobId))
    .run();

  return {
    insightId: null,
    recommendationId: null,
    confidenceLevel: null,
    confidenceScore: null,
    summary: {
      maturityLevel: profile.maturity.level,
      conflictsCount: profile.conflicts.length,
      datasetWatermark: profile.datasetWatermark,
    } as unknown as Record<string, unknown>,
  };
}

/**
 * Cancels a pending or failed job cleanly (`status = 'skipped'`, `lifecycleStatus = 'CANCELLED'`),
 * strictly enforcing athlete and environment ownership.
 */
export function cancelBackgroundJob(options: {
  jobId: string;
  athleteId: string;
  dataClass: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): { jobId: string; status: 'skipped'; lifecycleStatus: 'CANCELLED' } {
  assertAnalyticsDataClass(options.dataClass);
  const { db, sqlite } = resolveDbPair(options);

  return runWriteTransaction(sqlite, () => {
    const job = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.id, options.jobId),
          eq(schema.intelligenceJobs.athleteId, options.athleteId),
          eq(schema.intelligenceJobs.dataClass, options.dataClass)
        )
      )
      .get();

    if (!job) {
      throw new NotFoundAppError(`Intelligence job '${options.jobId}' not found.`);
    }
    if (job.status === 'running' || job.status === 'completed') {
      throw new ConflictAppError(
        `Cannot cancel job '${options.jobId}' because it is already '${job.status}'.`
      );
    }
    const nowIso = new Date().toISOString();
    const upd = db
      .update(schema.intelligenceJobs)
      .set({
        status: 'skipped',
        nextRetryAt: null,
        errorMessage: 'Cancelled by user.',
        resultSummaryJson: JSON.stringify({
          cancelledByUser: true,
          cancelledAt: nowIso,
          retryable: false,
        }),
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(schema.intelligenceJobs.id, job.id),
          inArray(schema.intelligenceJobs.status, ['pending', 'failed'])
        )
      )
      .run();

    if (upd.changes !== 1) {
      throw new ConflictAppError('Job state changed concurrently before cancellation.');
    }

    logger.info('intelligence.job.cancelled', 'Background intelligence job cancelled', {
      event: 'intelligence.job.cancelled',
      context: { jobId: job.id, athleteId: options.athleteId, dataClass: options.dataClass },
    });

    return { jobId: job.id, status: 'skipped' as const, lifecycleStatus: 'CANCELLED' as const };
  });
}

/**
 * Executes a queued (`pending`) or retryable (`failed`) job row by ID across all supported job kinds.
 */
export async function dispatchStoredIntelligenceJob(
  jobId: string,
  options: RetryJobOptions = {}
): Promise<TriggerExecutionResult> {
  const { db, sqlite } = resolveDbPair(options);
  const job = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.id, jobId))
    .get();

  if (!job) {
    throw new NotFoundAppError(`Intelligence job '${jobId}' not found.`);
  }
  assertAnalyticsDataClass(job.dataClass as DataClass);
  const dataClass = job.dataClass as 'REAL' | 'DEMO';

  let parsedPayload: Record<string, unknown> = {};
  if (job.payloadJson) {
    try {
      parsedPayload = JSON.parse(job.payloadJson) as Record<string, unknown>;
    } catch {
      parsedPayload = {};
    }
  }

  if (job.eventName === 'baselines.recalculate' || job.targetDomain === 'baselines') {
    const domains = Array.isArray(parsedPayload.domains)
      ? (parsedPayload.domains as BaselineDomain[])
      : (['cricket', 'athletic', 'recovery'] as BaselineDomain[]);
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string' ? parsedPayload.referenceDate : job.periodKey;
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runBaselineRecalculationWorker({
          athleteId: job.athleteId,
          dataClass,
          domains,
          referenceDate,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 20_000 }
    );
  }

  if (job.eventName === 'ai.report' || job.targetDomain === 'ai_report') {
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string' ? parsedPayload.referenceDate : todayIsoDate();
    const weekKey =
      typeof parsedPayload.weekKey === 'string' ? parsedPayload.weekKey : job.periodKey;
    return executeJobById(
      job.id,
      'weekly_sweep',
      db,
      sqlite,
      () =>
        runAiReportWorker({
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          weekKey,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 45_000 }
    );
  }

  if (job.eventName === 'ml.evaluate' || job.targetDomain === 'ml_foundation') {
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string' ? parsedPayload.referenceDate : job.periodKey;
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runMLFoundationWorker({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 30_000 }
    );
  }

  if (job.eventName === 'longitudinal.snapshot' || job.targetDomain === 'longitudinal_snapshot') {
    const referenceDate =
      typeof parsedPayload.effectiveAt === 'string' ? parsedPayload.effectiveAt : job.periodKey;
    const reason =
      typeof parsedPayload.reason === 'string' ? parsedPayload.reason : 'background_refresh';
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runLongitudinalRefreshWorker({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          reason,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 30_000 }
    );
  }

  if (job.eventName === 'relationships.evaluated' || job.targetDomain === 'relationship_kb') {
    const referenceDate =
      typeof parsedPayload.effectiveAt === 'string' ? parsedPayload.effectiveAt : job.periodKey;
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runRelationshipEvalWorker({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 30_000 }
    );
  }

  if (job.eventName === 'outcomes.evaluated') {
    const referenceDate =
      typeof parsedPayload.effectiveAt === 'string' ? parsedPayload.effectiveAt : job.periodKey;
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runOutcomeEvalWorker({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 30_000 }
    );
  }

  if (job.eventName === 'personalization.refreshed' || job.targetDomain === 'personalization_profile') {
    const referenceDate =
      typeof parsedPayload.effectiveAt === 'string' ? parsedPayload.effectiveAt : job.periodKey;
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      () =>
        runPersonalizationRefreshWorker({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          sqlite,
          db,
        }),
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 30_000 }
    );
  }

  if (job.targetDomain && _testOnlyJobExtensions.has(job.targetDomain)) {
    const ext = _testOnlyJobExtensions.get(job.targetDomain)!;
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string' ? parsedPayload.referenceDate : job.periodKey;
    const extPayload =
      parsedPayload.extPayload && typeof parsedPayload.extPayload === 'object'
        ? (parsedPayload.extPayload as Record<string, unknown>)
        : {};
    return executeJobById(
      job.id,
      'targeted_record_only',
      db,
      sqlite,
      async () => {
        const res = await ext.execute({
          jobId: job.id,
          athleteId: job.athleteId,
          dataClass,
          referenceDate,
          payload: extPayload,
          sqlite,
          db,
        });
        return {
          insightId: null,
          recommendationId: null,
          confidenceLevel: null,
          confidenceScore: null,
          summary: res,
        };
      },
      options.simulateFailure,
      { timeoutMs: options.timeoutMs ?? 15_000 }
    );
  }

  if (job.triggerType === 'DAILY') {
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string' ? parsedPayload.referenceDate : job.periodKey;
    return runDailyAnalysis({
      athleteId: job.athleteId,
      dataClass,
      referenceDate,
      sqlite,
      db,
      simulateFailure: options.simulateFailure,
      retryJobId: job.id,
    });
  }

  if (job.triggerType === 'WEEKLY') {
    const referenceDate =
      typeof parsedPayload.referenceDate === 'string'
        ? parsedPayload.referenceDate
        : todayIsoDate();
    return runWeeklyAnalysis({
      athleteId: job.athleteId,
      dataClass,
      referenceDate,
      sqlite,
      db,
      simulateFailure: options.simulateFailure,
      retryJobId: job.id,
    });
  }

  const eventName = (
    typeof parsedPayload.eventName === 'string' ? parsedPayload.eventName : job.eventName ?? 'match.updated'
  ) as EventTriggerName;
  const entityId =
    typeof parsedPayload.entityId === 'string'
      ? parsedPayload.entityId
      : job.targetEntityId ?? job.id;
  const date =
    typeof parsedPayload.date === 'string' ? parsedPayload.date : job.periodKey;
  const changedHint =
    typeof parsedPayload.changedHint === 'string' ? parsedPayload.changedHint : undefined;
  const payloadFingerprint =
    parsedPayload.payloadFingerprint && typeof parsedPayload.payloadFingerprint === 'object'
      ? (parsedPayload.payloadFingerprint as Record<string, unknown>)
      : undefined;

  return dispatchEventIntelligenceTrigger({
    eventName,
    athleteId: job.athleteId,
    dataClass,
    entityId,
    date,
    changedHint,
    payloadFingerprint,
    sqlite,
    db,
    simulateFailure: options.simulateFailure,
    retryJobId: job.id,
  });
}

/**
 * Safely retries a failed intelligence job using its stored trigger type and payload.
 * Enforces maxAttempts & transient-failure eligibility unless `force: true` is passed,
 * rejects non-failed jobs, and guards against superseded duplicate completions.
 */
export async function retryFailedIntelligenceJob(
  jobId: string,
  options: RetryJobOptions = {}
): Promise<TriggerExecutionResult> {
  const { db } = resolveDbPair(options);
  const job = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.id, jobId))
    .get();

  if (!job) {
    throw new NotFoundAppError(`Intelligence job '${jobId}' not found.`);
  }
  if (job.status !== 'failed') {
    throw new ConflictAppError(`Cannot retry job '${jobId}' because its status is '${job.status}'.`);
  }
  assertAnalyticsDataClass(job.dataClass as DataClass);

  const canonicalStatus = resolveCanonicalJobStatus(job);
  if (!options.force && canonicalStatus === 'FAILED' && job.attemptCount < job.maxAttempts) {
    throw new ConflictAppError(
      `Intelligence job '${jobId}' failed permanently and is not eligible for automatic retry.`
    );
  }
  if (!options.force && job.attemptCount >= job.maxAttempts) {
    throw new ConflictAppError(
      `Intelligence job '${jobId}' exceeded maximum retry attempts (${job.attemptCount}/${job.maxAttempts}).`
    );
  }

  // If another active/completed job with the same dedupeKey already ran, mark this failed row skipped.
  const existingWinner = db
    .select()
    .from(schema.intelligenceJobs)
    .where(eq(schema.intelligenceJobs.dedupeKey, job.dedupeKey))
    .all()
    .find(j => j.id !== job.id && (j.status === 'pending' || j.status === 'running' || j.status === 'completed'));

  if (existingWinner) {
    const nowIso = new Date().toISOString();
    db.update(schema.intelligenceJobs)
      .set({
        status: 'skipped',
        nextRetryAt: null,
        errorMessage: `Superseded by completed/active job '${existingWinner.id}'.`,
        updatedAt: nowIso,
      })
      .where(eq(schema.intelligenceJobs.id, job.id))
      .run();

    return {
      jobId: existingWinner.id,
      deduplicated: true,
      status: existingWinner.status === 'completed' ? 'completed' : 'skipped',
      triggerType: existingWinner.triggerType as TriggerType,
      periodKey: existingWinner.periodKey,
      dedupeKey: existingWinner.dedupeKey,
      scopeMode:
        existingWinner.triggerType === 'DAILY'
          ? 'daily_sweep'
          : existingWinner.triggerType === 'WEEKLY'
            ? 'weekly_sweep'
            : 'targeted_record_only',
      insightId: existingWinner.insightId,
      recommendationId: existingWinner.recommendationId,
      confidenceLevel: null,
      confidenceScore: null,
      summary: { supersededJobId: job.id, winnerJobId: existingWinner.id },
    };
  }

  return dispatchStoredIntelligenceJob(job.id, options);
}
