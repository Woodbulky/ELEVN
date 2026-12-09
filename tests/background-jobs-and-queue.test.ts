import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';

import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { DEMO_ATHLETE_ID, REAL_ATHLETE_ID } from '@/lib/environment-constants';
import { registerUserAccount } from '@/lib/auth/service';
import type { AuthServiceDeps } from '@/lib/auth/service';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { ConflictAppError, NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import { setLogObserver, type StructuredLogEntry } from '@/lib/errors/logger';
import type { AnalyticsDb } from '@/services/analytics';
import { createMatchForScope } from '@/services/data/crud-service';
import {
  cancelBackgroundJob,
  computeAthleteDataWatermark,
  computeNextDueIso,
  dispatchStoredIntelligenceJob,
  enqueueBackgroundJob,
  ensureDefaultSchedules,
  executeJobById,
  getIntelligenceJobHistory,
  isTransientJobError,
  processDueFailedJobRetries,
  processQueuedIntelligenceJobs,
  recoverStaleRunningJobs,
  resolveCanonicalJobStatus,
  resolvePeriodDateInTimeZone,
  retryFailedIntelligenceJob,
  runDueIntelligenceSchedules,
  scheduleBackgroundWorkerDrain,
  startIntelligenceSchedulerDaemon,
  stopIntelligenceSchedulerDaemon,
} from '@/services/intelligence';
import { GET as getTriggersApi, POST as postTriggersApi } from '@/app/api/intelligence/triggers/route';
import type { DataClass } from '@/types';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-06-15T10:00:00.000Z';

function createMemDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const rawDb = drizzle(sqlite, { schema });
  const db = rawDb as unknown as AnalyticsDb;
  return { sqlite, db, rawDb };
}

function seedAthleteWithMatches(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId = 'ath-bg-1',
  dataClass: DataClass = 'REAL'
) {
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: `Athlete ${athleteId}`,
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  const dates = ['2026-06-01', '2026-06-04', '2026-06-08', '2026-06-11', '2026-06-14'];
  dates.forEach((d, idx) => {
    const mId = `${athleteId}-m-${idx + 1}`;
    db.insert(schema.matches)
      .values({
        id: mId,
        athleteId,
        date: d,
        opponent: `XI ${idx + 1}`,
        format: 'T20',
        ballType: 'LEATHER',
        matchEnvironment: 'GROUND',
        pitchType: 'TURF',
        matchOvers: 20,
        dataClass,
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.battingPerformances)
      .values({
        id: `${mId}-bat`,
        matchId: mId,
        athleteId,
        date: d,
        runs: 32 + idx * 5,
        balls: 24 + idx * 2,
        fours: 3,
        sixes: 1,
        dismissal: 'Caught',
        dataClass,
        source: 'manual',
        recordStatus: 'active',
      })
      .run();
  });
}

describe('Background Processing & Job Queue Architecture (Prompt 32)', () => {
  it('enqueues priority-ordered jobs cleanly while preserving SQLite CHECK constraints', async () => {
    const { sqlite, db, rawDb } = createMemDb();
    seedAthleteWithMatches(rawDb, 'ath-bg-prio', 'REAL');

    const jLow = enqueueBackgroundJob({
      jobKind: 'baseline_recalc',
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      domains: ['cricket'],
      sqlite,
      db,
    });
    const jMed = enqueueBackgroundJob({
      jobKind: 'daily',
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });
    const jHigh = enqueueBackgroundJob({
      jobKind: 'event',
      eventName: 'match.created',
      entityId: 'ath-bg-prio-m-5',
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });

    assert.equal(jLow.status, 'pending');
    assert.equal(jLow.lifecycleStatus, 'QUEUED');
    assert.equal(jLow.priority, 3);
    assert.equal(jMed.priority, 2);
    assert.equal(jHigh.priority, 1);

    const jDup = enqueueBackgroundJob({
      jobKind: 'baseline_recalc',
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      domains: ['cricket'],
      sqlite,
      db,
    });
    assert.equal(jDup.deduplicated, true);
    assert.equal(jDup.jobId, jLow.jobId);

    const report = await processQueuedIntelligenceJobs({
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      sqlite,
      db,
    });

    assert.equal(report.eligibleCount, 3);
    assert.deepEqual(
      report.processed.map(p => p.priority),
      [1, 2, 3]
    );
    assert.ok(report.processed.every(p => p.lifecycleStatus === 'COMPLETED'));

    const history = getIntelligenceJobHistory({
      athleteId: 'ath-bg-prio',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(history.length, 3);
    assert.ok(history.every(h => h.lifecycleStatus === 'COMPLETED'));
    assert.ok(history.every(h => typeof h.durationMs === 'number' && h.durationMs >= 0));
  });

  it('prevents concurrent duplicate execution on the same queued job and supports ai_report', async () => {
    const { sqlite, db, rawDb } = createMemDb();
    seedAthleteWithMatches(rawDb, 'ath-bg-conc', 'REAL');

    const aiJob = enqueueBackgroundJob({
      jobKind: 'ai_report',
      athleteId: 'ath-bg-conc',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });
    assert.equal(aiJob.lifecycleStatus, 'QUEUED');

    const [r1, r2] = await Promise.all([
      dispatchStoredIntelligenceJob(aiJob.jobId, { sqlite, db }),
      dispatchStoredIntelligenceJob(aiJob.jobId, { sqlite, db }),
    ]);

    const nonDedupCount = [r1, r2].filter(r => !r.deduplicated).length;
    assert.equal(nonDedupCount, 1);

    const insights = rawDb
      .select()
      .from(schema.insights)
      .where(eq(schema.insights.athleteId, 'ath-bg-conc'))
      .all();
    assert.equal(insights.length, 1);
    assert.ok((insights[0].explanation ?? insights[0].title).length > 0);
  });

  it('distinguishes transient vs permanent errors, respects maxAttempts, and guards execution timeouts', async () => {
    assert.equal(isTransientJobError(new Error('SQLITE_BUSY: database is locked')), true);
    assert.equal(isTransientJobError(new Error('ERR_JOB_TIMEOUT exceeded')), true);
    assert.equal(isTransientJobError(new ValidationAppError('Invalid match format')), false);
    assert.equal(isTransientJobError(new ConflictAppError('Optimistic lock conflict')), false);

    const { sqlite, db, rawDb } = createMemDb();
    seedAthleteWithMatches(rawDb, 'ath-bg-retry', 'REAL');

    const perm = enqueueBackgroundJob({
      jobKind: 'daily',
      athleteId: 'ath-bg-retry',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      forceNew: true,
      sqlite,
      db,
    });

    await executeJobById(
      perm.jobId,
      'daily_sweep',
      db,
      sqlite,
      async () => {
        throw new ValidationAppError('Permanent schema invariant mismatch');
      },
      false
    );

    const permRow = rawDb
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, perm.jobId))
      .get()!;
    assert.equal(permRow.status, 'failed');
    assert.equal(permRow.nextRetryAt, null);
    assert.equal(resolveCanonicalJobStatus(permRow), 'FAILED');

    await assert.rejects(
      () => retryFailedIntelligenceJob(perm.jobId, { sqlite, db }),
      ConflictAppError
    );

    const slow = enqueueBackgroundJob({
      jobKind: 'daily',
      athleteId: 'ath-bg-retry',
      dataClass: 'REAL',
      referenceDate: '2026-06-16',
      maxAttempts: 2,
      forceNew: true,
      sqlite,
      db,
    });

    await executeJobById(
      slow.jobId,
      'daily_sweep',
      db,
      sqlite,
      async () => {
        await new Promise(resolve => setTimeout(resolve, 120));
        return {
          insightId: null,
          recommendationId: null,
          confidenceLevel: null,
          confidenceScore: null,
          summary: {},
        };
      },
      false,
      { timeoutMs: 25 }
    );

    const slowRow1 = rawDb
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, slow.jobId))
      .get()!;
    assert.equal(slowRow1.status, 'failed');
    assert.equal(resolveCanonicalJobStatus(slowRow1), 'RETRYING');
    assert.ok(slowRow1.nextRetryAt);

    await executeJobById(
      slow.jobId,
      'daily_sweep',
      db,
      sqlite,
      async () => {
        await new Promise(resolve => setTimeout(resolve, 120));
        return {
          insightId: null,
          recommendationId: null,
          confidenceLevel: null,
          confidenceScore: null,
          summary: {},
        };
      },
      false,
      { timeoutMs: 25 }
    );

    const slowRow2 = rawDb
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, slow.jobId))
      .get()!;
    assert.equal(slowRow2.attemptCount, 2);
    assert.equal(slowRow2.nextRetryAt, null);
    assert.equal(resolveCanonicalJobStatus(slowRow2), 'FAILED');
  });

  it('recovers stale running jobs, cancels queued/failed jobs, and rejects completed/foreign cancellations', async () => {
    const { sqlite, db, rawDb } = createMemDb();
    seedAthleteWithMatches(rawDb, 'ath-bg-cancel', 'REAL');

    const qJob = enqueueBackgroundJob({
      jobKind: 'baseline_recalc',
      athleteId: 'ath-bg-cancel',
      dataClass: 'REAL',
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });

    const staleId = 'stale-running-job-1';
    const oldStart = new Date(Date.now() - 45 * 60_000).toISOString();
    rawDb
      .insert(schema.intelligenceJobs)
      .values({
        id: staleId,
        athleteId: 'ath-bg-cancel',
        dataClass: 'REAL',
        triggerType: 'DAILY',
        eventName: 'schedule.daily',
        targetDomain: 'daily_summary',
        periodKey: '2026-06-10',
        dedupeKey: 'DAILY|ath-bg-cancel|REAL|2026-06-10|stale',
        status: 'running',
        attemptCount: 1,
        maxAttempts: 3,
        scheduledFor: oldStart,
        startedAt: oldStart,
        createdAt: oldStart,
        updatedAt: oldStart,
      })
      .run();

    // Test both implicit { sqlite } wrapper and state transition to RETRYING
    const recovered = recoverStaleRunningJobs({ sqlite, staleThresholdMs: 10 * 60_000 });
    assert.ok(recovered.jobIds.includes(staleId));
    const recoveredRow = rawDb
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, staleId))
      .get()!;
    assert.equal(recoveredRow.status, 'failed');
    assert.equal(resolveCanonicalJobStatus(recoveredRow), 'RETRYING');

    assert.throws(
      () =>
        cancelBackgroundJob({
          jobId: qJob.jobId,
          athleteId: 'other-athlete',
          dataClass: 'REAL',
          sqlite,
          db,
        }),
      NotFoundAppError
    );

    const cancelled = cancelBackgroundJob({
      jobId: qJob.jobId,
      athleteId: 'ath-bg-cancel',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(cancelled.lifecycleStatus, 'CANCELLED');

    const cancelledRow = rawDb
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, qJob.jobId))
      .get()!;
    assert.equal(cancelledRow.status, 'skipped');
    assert.equal(resolveCanonicalJobStatus(cancelledRow), 'CANCELLED');

    const futureNow = new Date(Date.now() + 120_000);
    await processDueFailedJobRetries({ sqlite, db, now: futureNow });
    assert.throws(
      () =>
        cancelBackgroundJob({
          jobId: staleId,
          athleteId: 'ath-bg-cancel',
          dataClass: 'REAL',
          sqlite,
          db,
        }),
      ConflictAppError
    );
  });

  it('resolves timezone period dates, skips unchanged periodic runs cleanly, and supports graceful daemon shutdown', async () => {
    const { sqlite, db, rawDb } = createMemDb();
    seedAthleteWithMatches(rawDb, 'ath-bg-sched', 'REAL');

    const istDate = resolvePeriodDateInTimeZone(new Date('2026-06-15T20:00:00.000Z'), 'Asia/Kolkata');
    assert.equal(istDate, '2026-06-16');

    const nextDailyIso = computeNextDueIso('DAILY', new Date('2026-06-15T10:00:00.000Z'), 'UTC');
    assert.equal(nextDailyIso, '2026-06-16T00:05:00.000Z');

    const wmBefore = computeAthleteDataWatermark(db, 'ath-bg-sched', 'REAL');
    assert.equal(typeof wmBefore, 'string');
    assert.ok(wmBefore.length >= 16);

    const sweepTime = new Date('2026-06-15T10:00:00.000Z');
    ensureDefaultSchedules({
      athleteId: 'ath-bg-sched',
      dataClass: 'REAL',
      initialDueNow: true,
      now: sweepTime,
      sqlite,
      db,
    });

    const firstSweep = await runDueIntelligenceSchedules({
      athleteId: 'ath-bg-sched',
      dataClass: 'REAL',
      now: sweepTime,
      referenceDate: '2026-06-15',
      sqlite,
      db,
    });
    assert.equal(firstSweep.executed.length, 2);

    rawDb
      .update(schema.intelligenceSchedules)
      .set({ nextDueAt: '2026-06-15T09:00:00.000Z' })
      .where(eq(schema.intelligenceSchedules.athleteId, 'ath-bg-sched'))
      .run();

    const unchangedSweep = await runDueIntelligenceSchedules({
      athleteId: 'ath-bg-sched',
      dataClass: 'REAL',
      now: sweepTime,
      referenceDate: '2026-06-16',
      sqlite,
      db,
    });
    assert.equal(unchangedSweep.skippedUnchanged, 2);
    assert.equal(unchangedSweep.executed.length, 0);

    const started = startIntelligenceSchedulerDaemon(60_000);
    assert.equal(typeof started, 'boolean');
    await stopIntelligenceSchedulerDaemon(1_000);
  });

  it('keeps CRUD save path non-blocking when asyncBackground is enabled and drains queued jobs afterwards', async () => {
    const ctx = setupIsolatedTestAuthDb('elevn-bg-crud');
    try {
      const created = await createMatchForScope(
        {
          date: '2026-06-18',
          ownTeamName: 'ELEVN Strikers',
          opponent: 'Async Express XI',
          format: 'T20',
          matchEnvironment: 'GROUND',
          venue: 'Main Oval',
          result: 'WON',
          ballType: 'LEATHER',
          pitchType: 'TURF',
          matchOvers: 20,
          batting: { runs: 48, balls: 30, fours: 5, sixes: 2, dismissal: 'Caught' },
        },
        { athleteId: REAL_ATHLETE_ID, dataClass: 'REAL', asyncBackground: true }
      );

      assert.equal(created.success, true);
      if (!created.success) throw new Error('Expected createMatchForScope to succeed');
      assert.ok(created.data.match.id);

      const jobsBeforeDrain = ctx.db
        .select()
        .from(schema.intelligenceJobs)
        .where(eq(schema.intelligenceJobs.athleteId, REAL_ATHLETE_ID))
        .all();

      assert.ok(jobsBeforeDrain.length >= 2);
      assert.ok(jobsBeforeDrain.some(j => j.eventName === 'match.created' && j.status === 'pending'));
      assert.ok(
        jobsBeforeDrain.some(j => j.eventName === 'baselines.recalculate' && j.status === 'pending')
      );

      const drained = await processQueuedIntelligenceJobs({
        athleteId: REAL_ATHLETE_ID,
        dataClass: 'REAL',
      });
      assert.ok(drained.processed.length >= 2);
      assert.ok(drained.processed.every(p => p.lifecycleStatus === 'COMPLETED'));
    } finally {
      await stopIntelligenceSchedulerDaemon(500);
      ctx.cleanup();
    }
  });

  it('enforces auth, admin/cron-secret protection on cron_tick, and avoids leaking secrets in logs or responses', async () => {
    const ctx = setupIsolatedTestAuthDb('elevn-bg-api');
    const prevSecret = process.env.ELEVN_CRON_SECRET;
    const prevLogLevel = process.env.ELEVN_LOG_LEVEL;
    process.env.ELEVN_CRON_SECRET = 'super-secret-cron-token-xyz-123';
    process.env.ELEVN_LOG_LEVEL = 'INFO';
    const capturedLogs: StructuredLogEntry[] = [];
    setLogObserver(entry => {
      capturedLogs.push(entry);
    });

    try {
      const authDeps: AuthServiceDeps = {
        db: ctx.db as unknown as AuthServiceDeps['db'],
        sqlite: ctx.sqlite,
      };
      const memberReg = registerUserAccount(
        {
          name: 'Member User',
          email: 'member-bg@elevn.local',
          password: 'Password123',
        },
        authDeps
      );
      if (!memberReg.ok) throw new Error(memberReg.error);

      ctx.db
        .update(schema.users)
        .set({ role: 'admin' })
        .where(eq(schema.users.id, ctx.user.id))
        .run();
      ctx.db
        .update(schema.users)
        .set({ role: 'member' })
        .where(eq(schema.users.id, memberReg.user.id))
        .run();

      const unauthRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'cron_tick' }),
        })
      );
      assert.equal(unauthRes.status, 401);

      const forbiddenRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE_NAME}=${memberReg.cookieValue}`,
          },
          body: JSON.stringify({ action: 'cron_tick' }),
        })
      );
      assert.equal(forbiddenRes.status, 403);

      const cronRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-cron-secret': 'super-secret-cron-token-xyz-123',
          },
          body: JSON.stringify({ action: 'cron_tick', timeZone: 'UTC', limit: 5 }),
        })
      );
      assert.equal(cronRes.status, 200);
      const cronBody = await cronRes.json();
      assert.equal(cronBody.success, true);

      const secretNotForEnqueue = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-cron-secret': 'super-secret-cron-token-xyz-123',
          },
          body: JSON.stringify({ action: 'enqueue', jobKind: 'ai_report' }),
        })
      );
      assert.equal(secretNotForEnqueue.status, 401);

      const enqRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({
            action: 'enqueue',
            jobKind: 'baseline_recalc',
            domains: ['cricket'],
            env: 'demo',
            forceNew: true,
          }),
        })
      );
      assert.equal(enqRes.status, 202);
      const enqJson = await enqRes.json();
      assert.equal(enqJson.job.lifecycleStatus, 'QUEUED');

      const cancelRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({
            action: 'cancel_job',
            jobId: enqJson.job.jobId,
            env: 'demo',
          }),
        })
      );
      assert.equal(cancelRes.status, 200);
      const cancelJson = await cancelRes.json();
      assert.equal(cancelJson.result.lifecycleStatus, 'CANCELLED');

      const crossCancel = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({
            action: 'cancel_job',
            jobId: enqJson.job.jobId,
            env: 'real',
          }),
        })
      );
      assert.equal(crossCancel.status, 404);

      const getHist = await getTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers?env=demo&limit=10', {
          headers: { cookie: ctx.cookieHeader },
        })
      );
      assert.equal(getHist.status, 200);
      const getHistJson = (await getHist.json()) as { jobs: Array<{ id: string }> };
      assert.ok(Array.isArray(getHistJson.jobs));
      assert.ok(getHistJson.jobs.some(j => j.id === enqJson.job.jobId));

      const serializedLogs = JSON.stringify(capturedLogs);
      assert.equal(serializedLogs.includes('super-secret-cron-token-xyz-123'), false);
      assert.equal(JSON.stringify(getHistJson).includes('super-secret-cron-token-xyz-123'), false);
      assert.ok(capturedLogs.some(e => e.event === 'intelligence.job.enqueued'));
      assert.ok(capturedLogs.some(e => e.event === 'intelligence.job.cancelled'));

      const adminCronRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({ action: 'cron_tick', limit: 5 }),
        })
      );
      assert.equal(adminCronRes.status, 200);

      assert.notEqual(DEMO_ATHLETE_ID, REAL_ATHLETE_ID);

      // Invalid enqueue payloads reject cleanly with 400
      const badKindRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({ action: 'enqueue', jobKind: 'unknown_kind', env: 'demo' }),
        })
      );
      assert.equal(badKindRes.status, 400);

      const badPrioRes = await postTriggersApi(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: ctx.cookieHeader },
          body: JSON.stringify({
            action: 'enqueue',
            jobKind: 'baseline_recalc',
            priority: 99,
            env: 'demo',
          }),
        })
      );
      assert.equal(badPrioRes.status, 400);

      // Concurrent multi-scope scheduleBackgroundWorkerDrain executes both REAL and DEMO scopes
      enqueueBackgroundJob({
        jobKind: 'baseline_recalc',
        athleteId: REAL_ATHLETE_ID,
        dataClass: 'REAL',
        domains: ['cricket'],
        forceNew: true,
      });
      enqueueBackgroundJob({
        jobKind: 'baseline_recalc',
        athleteId: DEMO_ATHLETE_ID,
        dataClass: 'DEMO',
        domains: ['cricket'],
        forceNew: true,
      });
      scheduleBackgroundWorkerDrain({ athleteId: REAL_ATHLETE_ID, dataClass: 'REAL', delayMs: 5 });
      scheduleBackgroundWorkerDrain({ athleteId: DEMO_ATHLETE_ID, dataClass: 'DEMO', delayMs: 5 });
      await new Promise(resolve => setTimeout(resolve, 250));
      const realJobsAfterDrain = getIntelligenceJobHistory({
        athleteId: REAL_ATHLETE_ID,
        dataClass: 'REAL',
        limit: 5,
      });
      const demoJobsAfterDrain = getIntelligenceJobHistory({
        athleteId: DEMO_ATHLETE_ID,
        dataClass: 'DEMO',
        limit: 5,
      });
      assert.ok(realJobsAfterDrain.some(j => j.eventName === 'baselines.recalculate' && j.lifecycleStatus === 'COMPLETED'));
      assert.ok(demoJobsAfterDrain.some(j => j.eventName === 'baselines.recalculate' && j.lifecycleStatus === 'COMPLETED'));
    } finally {
      setLogObserver(null);
      await stopIntelligenceSchedulerDaemon(500);
      if (prevSecret === undefined) {
        delete process.env.ELEVN_CRON_SECRET;
      } else {
        process.env.ELEVN_CRON_SECRET = prevSecret;
      }
      if (prevLogLevel === undefined) {
        delete process.env.ELEVN_LOG_LEVEL;
      } else {
        process.env.ELEVN_LOG_LEVEL = prevLogLevel;
      }
      ctx.cleanup();
    }
  });
});
