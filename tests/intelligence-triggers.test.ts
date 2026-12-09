import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  dispatchEventIntelligenceTrigger,
  ensureDefaultSchedules,
  getIntelligenceJobHistory,
  getIntelligenceScheduleStatus,
  getIsoWeekKey,
  processDueFailedJobRetries,
  retryFailedIntelligenceJob,
  runDailyAnalysis,
  runDueIntelligenceSchedules,
  runWeeklyAnalysis,
} from '@/services/intelligence';
import { GET as getTriggersApi, POST as postTriggersApi } from '@/app/api/intelligence/triggers/route';
import type { DataClass, TrainingDomain } from '@/types';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-05-15T10:00:00.000Z';

function createTestDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedAthlete(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId: string,
  dataClass: DataClass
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
}

function seedRichAthleteHistory(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId = 'ath-trig-1',
  dataClass: 'REAL' | 'DEMO' = 'REAL'
) {
  seedAthlete(db, athleteId, dataClass);

  // Seed 6 Leather T20 Ground matches across 2 weeks + 2 days
  const matchDates = [
    '2026-05-02',
    '2026-05-04',
    '2026-05-06',
    '2026-05-09',
    '2026-05-11',
    '2026-05-14',
  ];
  const runs = [28, 34, 31, 46, 52, 64];
  const balls = [24, 27, 25, 31, 33, 38];

  matchDates.forEach((date, i) => {
    const matchId = `m-${athleteId}-${i + 1}`;
    db.insert(schema.matches)
      .values({
        id: matchId,
        athleteId,
        dataClass,
        date,
        opponent: `XI ${i + 1}`,
        format: 'T20',
        matchEnvironment: 'Ground',
        ballType: 'Leather',
        pitchType: 'Turf',
        matchOvers: 20,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.battingPerformances)
      .values({
        id: `bat-${matchId}`,
        matchId,
        athleteId,
        dataClass,
        date,
        runs: runs[i],
        balls: balls[i],
        fours: 4 + (i % 3),
        sixes: i >= 3 ? 2 : 1,
        dismissal: i === 5 ? 'not_out' : 'caught',
        battingPosition: 3,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.bowlingPerformances)
      .values({
        id: `bowl-${matchId}`,
        matchId,
        athleteId,
        dataClass,
        date,
        overs: 4.0,
        runsConceded: 26 + (i % 5),
        wickets: i % 2 === 0 ? 2 : 1,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  });

  // Seed training sessions (Gym, Running, Cricket Skill) over previous & current week
  const trainingRows: Array<{
    id: string;
    date: string;
    type: string;
    domain: TrainingDomain;
    modality: string;
    dur: number;
    rpe: number;
    volumeKg: number | null;
    distMeters: number | null;
  }> = [
    { id: 't-1', date: '2026-05-03', type: 'Gym / Strength', domain: 'PHYSICAL', modality: 'gym', dur: 60, rpe: 7, volumeKg: 3200, distMeters: null },
    { id: 't-2', date: '2026-05-05', type: 'Running / Endurance', domain: 'PHYSICAL', modality: 'running', dur: 35, rpe: 6, volumeKg: null, distMeters: 5500 },
    { id: 't-3', date: '2026-05-07', type: 'Nets / Batting Practice', domain: 'CRICKET_SKILL', modality: 'batting', dur: 75, rpe: 6, volumeKg: null, distMeters: null },
    { id: 't-4', date: '2026-05-10', type: 'Gym / Strength', domain: 'PHYSICAL', modality: 'gym', dur: 70, rpe: 8, volumeKg: 4100, distMeters: null },
    { id: 't-5', date: '2026-05-12', type: 'Running / Endurance', domain: 'PHYSICAL', modality: 'running', dur: 40, rpe: 7, volumeKg: null, distMeters: 6400 },
    { id: 't-6', date: '2026-05-15', type: 'Nets / Batting Practice', domain: 'CRICKET_SKILL', modality: 'batting', dur: 90, rpe: 7, volumeKg: null, distMeters: null },
    { id: 't-7', date: '2026-05-15', type: 'Gym / Strength', domain: 'PHYSICAL', modality: 'gym', dur: 55, rpe: 7, volumeKg: 3600, distMeters: null },
  ];

  for (const t of trainingRows) {
    const sessId = `${athleteId}-${t.id}`;
    db.insert(schema.activitySessions)
      .values({
        id: sessId,
        athleteId,
        dataClass,
        date: t.date,
        durationMinutes: t.dur,
        activityType: t.type,
        trainingDomain: t.domain,
        intensity: t.rpe >= 7 ? 'high' : 'moderate',
        rpe: t.rpe,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    if (t.domain === 'CRICKET_SKILL') {
      db.insert(schema.cricketSkillTraining)
        .values({
          id: `skill-${sessId}`,
          sessionId: sessId,
          athleteId,
          dataClass,
          date: t.date,
          durationMinutes: t.dur,
          rpe: t.rpe,
          skillType: 'batting',
          drillFocus: 'batting_nets',
          source: 'manual',
          recordStatus: 'active',
          measurementUnits: '{}',
          recordedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    } else {
      db.insert(schema.physicalTraining)
        .values({
          id: `phys-${sessId}`,
          sessionId: sessId,
          athleteId,
          dataClass,
          date: t.date,
          modality: t.modality,
          durationMinutes: t.dur,
          rpe: t.rpe,
          totalVolumeKg: t.volumeKg,
          distanceMeters: t.distMeters,
          source: 'manual',
          recordStatus: 'active',
          measurementUnits: '{}',
          recordedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        })
        .run();
    }
  }

  // Sleep & Recovery across both weeks
  const wellnessDates = ['2026-05-04', '2026-05-06', '2026-05-09', '2026-05-11', '2026-05-14', '2026-05-15'];
  wellnessDates.forEach((date, i) => {
    db.insert(schema.sleepRecords)
      .values({
        id: `${athleteId}-slp-${i}`,
        athleteId,
        dataClass,
        date,
        durationHours: 7.1 + i * 0.25,
        quality: 4,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.recoveryRecords)
      .values({
        id: `${athleteId}-rec-${i}`,
        athleteId,
        dataClass,
        date,
        energy: 4,
        fatigue: 2,
        soreness: 2,
        stress: 2,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  });

  // Nutrition records (intentional missing fatG/fiberG on 2026-05-15 to verify completeness tracking)
  db.insert(schema.nutritionRecords)
    .values({
      id: `${athleteId}-nut-1`,
      athleteId,
      dataClass,
      date: '2026-05-14',
      mealType: 'daily_total',
      calories: 2550,
      proteinG: 145,
      carbohydratesG: 310,
      fatG: 75,
      fiberG: 32,
      waterMl: 3100,
      source: 'manual',
      recordStatus: 'active',
      measurementUnits: '{}',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.nutritionRecords)
    .values({
      id: `${athleteId}-nut-2`,
      athleteId,
      dataClass,
      date: '2026-05-15',
      mealType: 'daily_total',
      calories: 2400,
      proteinG: 138,
      carbohydratesG: 290,
      waterMl: 2800,
      source: 'manual',
      recordStatus: 'active',
      measurementUnits: '{}',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

describe('ELEVN Three Intelligence Triggers Engine', () => {
  it('runs targeted record-only EVENT analysis on match, training, sleep, recovery & nutrition without full historical sweep', async () => {
    const { sqlite, db } = createTestDb();
    seedRichAthleteHistory(db, 'ath-trig-1', 'REAL');

    // 1. Match created event
    const matchRes = await dispatchEventIntelligenceTrigger({
      eventName: 'match.created',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'm-ath-trig-1-6',
      date: '2026-05-14',
      changedHint: 'T20',
      payloadFingerprint: { runs: 64, updatedAt: 'v1' },
      sqlite,
      db,
    });
    assert.equal(matchRes.status, 'completed');
    assert.equal(matchRes.triggerType, 'EVENT');
    assert.equal(matchRes.scopeMode, 'targeted_record_only');
    assert.equal(matchRes.summary.fullHistoricalSweepSkipped, true);
    assert.ok(matchRes.insightId);
    assert.ok(matchRes.recommendationId);

    // 2. Physical training updated event
    const physRes = await dispatchEventIntelligenceTrigger({
      eventName: 'training.updated',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'ath-trig-1-t-7',
      date: '2026-05-15',
      changedHint: 'Gym / Strength',
      payloadFingerprint: { durationMinutes: 55, rpe: 7 },
      sqlite,
      db,
    });
    assert.equal(physRes.status, 'completed');
    assert.equal(physRes.scopeMode, 'targeted_record_only');
    assert.equal(physRes.summary.domain, 'athletic');

    // 3. Cricket skill training created event
    const skillRes = await dispatchEventIntelligenceTrigger({
      eventName: 'training.created',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'ath-trig-1-t-6',
      date: '2026-05-15',
      changedHint: 'Nets / Batting Practice',
      payloadFingerprint: { durationMinutes: 90, rpe: 7 },
      sqlite,
      db,
    });
    assert.equal(skillRes.status, 'completed');
    assert.equal(skillRes.summary.domain, 'cricket_skill');
    assert.equal(skillRes.summary.fullHistoricalSweepSkipped, true);

    // 4. Sleep & Recovery upsert events
    const sleepRes = await dispatchEventIntelligenceTrigger({
      eventName: 'sleep.upserted',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'ath-trig-1-slp-5',
      date: '2026-05-15',
      changedHint: 'sleep',
      payloadFingerprint: { durationHours: 8.35 },
      sqlite,
      db,
    });
    assert.equal(sleepRes.status, 'completed');
    assert.equal(sleepRes.summary.domain, 'sleep');

    const recovRes = await dispatchEventIntelligenceTrigger({
      eventName: 'recovery.upserted',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'ath-trig-1-rec-5',
      date: '2026-05-15',
      changedHint: 'recovery',
      payloadFingerprint: { energy: 4, fatigue: 2 },
      sqlite,
      db,
    });
    assert.equal(recovRes.status, 'completed');
    assert.equal(recovRes.summary.domain, 'recovery');

    // 5. Nutrition upsert event (tracks missing macros explicitly instead of zero-filling)
    const nutRes = await dispatchEventIntelligenceTrigger({
      eventName: 'nutrition.upserted',
      athleteId: 'ath-trig-1',
      dataClass: 'REAL',
      entityId: 'ath-trig-1-nut-2',
      date: '2026-05-15',
      changedHint: 'daily_total',
      payloadFingerprint: { calories: 2400, proteinG: 138 },
      sqlite,
      db,
    });
    assert.equal(nutRes.status, 'completed');
    assert.equal(nutRes.summary.domain, 'nutrition');
    assert.equal(nutRes.summary.caloriesLogged, 2400);
    assert.ok(Array.isArray(nutRes.summary.missingFields));
    assert.ok((nutRes.summary.missingFields as string[]).includes('fatG'));
  });

  it('executes DAILY scheduled analysis with workload, sleep, recovery, nutrition completeness & trends', async () => {
    const { sqlite, db } = createTestDb();
    seedRichAthleteHistory(db, 'ath-daily', 'DEMO');

    const dailyRes = await runDailyAnalysis({
      athleteId: 'ath-daily',
      dataClass: 'DEMO',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });

    assert.equal(dailyRes.status, 'completed');
    assert.equal(dailyRes.triggerType, 'DAILY');
    assert.equal(dailyRes.scopeMode, 'daily_sweep');
    assert.ok(dailyRes.insightId);
    assert.ok(dailyRes.recommendationId);

    const summary = dailyRes.summary as {
      referenceDate: string;
      dailyActivity: {
        sessionCount: number;
        cricketSkillMinutesToday: number;
        physicalMinutesToday: number;
        dailyLoadAU: number;
      };
      sleepAndRecovery: { latestSleepHours: number };
      nutritionCompleteness: { loggedToday: boolean; missingFieldsToday: string[] };
      relevantTrends: { sleepDuration7d: unknown };
    };
    assert.equal(summary.referenceDate, '2026-05-15');
    assert.equal(summary.dailyActivity.sessionCount, 2); // t-6 (90m) + t-7 (55m)
    assert.equal(summary.dailyActivity.cricketSkillMinutesToday, 90);
    assert.equal(summary.dailyActivity.physicalMinutesToday, 55);
    assert.ok(summary.dailyActivity.dailyLoadAU > 0);
    assert.ok(summary.sleepAndRecovery.latestSleepHours > 0);
    assert.equal(summary.nutritionCompleteness.loggedToday, true);
    assert.ok(Array.isArray(summary.nutritionCompleteness.missingFieldsToday));
    assert.ok(summary.nutritionCompleteness.missingFieldsToday.includes('fatG'));
    assert.ok(summary.relevantTrends.sleepDuration7d);
  });

  it('executes WEEKLY scheduled analysis comparing current vs previous week and historical correlations', async () => {
    const { sqlite, db } = createTestDb();
    seedRichAthleteHistory(db, 'ath-weekly', 'REAL');

    const weeklyRes = await runWeeklyAnalysis({
      athleteId: 'ath-weekly',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });

    assert.equal(weeklyRes.status, 'completed');
    assert.equal(weeklyRes.triggerType, 'WEEKLY');
    assert.equal(weeklyRes.scopeMode, 'weekly_sweep');
    assert.equal(weeklyRes.periodKey, getIsoWeekKey('2026-05-15'));
    assert.ok(weeklyRes.insightId);
    assert.ok(weeklyRes.recommendationId);

    const summary = weeklyRes.summary as {
      cricketPerformanceThisWeek: { contextsCount: number };
      athleticDevelopmentThisWeek: { sessions: number };
      trainingVolume: { thisWeekTotalMinutes: number; lastWeekTotalMinutes: number };
      changesFromPreviousWeek: { totalTrainingDurationMinutesDelta: number };
      recoverySleepNutrition: { nutritionDaysLogged: number };
      historicalComparisons: { anchorEvidenceSummary: { whatHappened: unknown } };
    };
    assert.ok(summary.cricketPerformanceThisWeek.contextsCount >= 1);
    assert.ok(summary.athleticDevelopmentThisWeek.sessions >= 3);
    assert.ok(summary.trainingVolume.thisWeekTotalMinutes > summary.trainingVolume.lastWeekTotalMinutes);
    assert.ok(summary.changesFromPreviousWeek.totalTrainingDurationMinutesDelta > 0);
    assert.ok(summary.recoverySleepNutrition.nutritionDaysLogged >= 2);
    assert.ok(summary.historicalComparisons.anchorEvidenceSummary.whatHappened);
  });

  it('prevents duplicate jobs and duplicate insights/recommendations on repeated triggers', async () => {
    const { sqlite, db } = createTestDb();
    seedRichAthleteHistory(db, 'ath-dedupe', 'REAL');

    // Identical EVENT triggers deduplicate to 1 job & 1 insight/recommendation
    const e1 = await dispatchEventIntelligenceTrigger({
      eventName: 'match.created',
      athleteId: 'ath-dedupe',
      dataClass: 'REAL',
      entityId: 'm-ath-dedupe-6',
      date: '2026-05-14',
      changedHint: 'T20',
      payloadFingerprint: { runs: 64 },
      sqlite,
      db,
    });
    const e2 = await dispatchEventIntelligenceTrigger({
      eventName: 'match.created',
      athleteId: 'ath-dedupe',
      dataClass: 'REAL',
      entityId: 'm-ath-dedupe-6',
      date: '2026-05-14',
      changedHint: 'T20',
      payloadFingerprint: { runs: 64 },
      sqlite,
      db,
    });
    assert.equal(e1.deduplicated, false);
    assert.equal(e2.deduplicated, true);
    assert.equal(e2.jobId, e1.jobId);

    // Same-day DAILY deduplicates
    const d1 = await runDailyAnalysis({ athleteId: 'ath-dedupe', dataClass: 'REAL', referenceDate: '2026-05-15', sqlite, db });
    const d2 = await runDailyAnalysis({ athleteId: 'ath-dedupe', dataClass: 'REAL', referenceDate: '2026-05-15', sqlite, db });
    assert.equal(d1.deduplicated, false);
    assert.equal(d2.deduplicated, true);
    assert.equal(d2.jobId, d1.jobId);

    // Same-week WEEKLY deduplicates even on next day within same ISO week (2026-05-15 Fri & 2026-05-16 Sat)
    const w1 = await runWeeklyAnalysis({ athleteId: 'ath-dedupe', dataClass: 'REAL', referenceDate: '2026-05-15', sqlite, db });
    const w2 = await runWeeklyAnalysis({ athleteId: 'ath-dedupe', dataClass: 'REAL', referenceDate: '2026-05-16', sqlite, db });
    assert.equal(w1.deduplicated, false);
    assert.equal(w2.deduplicated, true);
    assert.equal(w2.jobId, w1.jobId);

    const allJobs = getIntelligenceJobHistory({ athleteId: 'ath-dedupe', dataClass: 'REAL', sqlite, db });
    assert.equal(allJobs.length, 3);

    const insightCount = (sqlite.prepare(`SELECT COUNT(*) AS cnt FROM insights WHERE athlete_id = 'ath-dedupe'`).get() as { cnt: number }).cnt;
    const recCount = (sqlite.prepare(`SELECT COUNT(*) AS cnt FROM recommendations WHERE athlete_id = 'ath-dedupe'`).get() as { cnt: number }).cnt;
    assert.equal(insightCount, 3);
    assert.equal(recCount, 3);

    // TEST and UNKNOWN classifications are rejected strictly
    await assert.rejects(
      () =>
        runDailyAnalysis({
          athleteId: 'ath-dedupe',
          dataClass: 'TEST' as unknown as 'REAL',
          referenceDate: '2026-05-15',
          sqlite,
          db,
        }),
      /Analytics isolation violation/
    );
  });

  it('persists failed jobs, protects schedule watermarks, enforces backoff & retries safely within maxAttempts', async () => {
    const { sqlite, db } = createTestDb();
    seedRichAthleteHistory(db, 'ath-retry', 'REAL');

    // Seed an immediately due schedule
    const initialTime = new Date('2026-05-15T06:00:00.000Z');
    ensureDefaultSchedules({
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      sqlite,
      db,
      now: initialTime,
      initialDueNow: true,
    });

    // Simulate transient failure during scheduled execution
    const failRun = await runDueIntelligenceSchedules({
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      now: initialTime,
      referenceDate: '2026-05-15',
      simulateFailure: true,
      sqlite,
      db,
    });

    assert.equal(failRun.schedulesEvaluated, 2);
    assert.equal(failRun.executed.length, 2);
    assert.equal(failRun.executed[0].result.status, 'failed');
    assert.equal(failRun.executed[0].scheduleAdvanced, false);

    // Schedule watermark must NOT advance after failed run
    const schedAfterFail = getIntelligenceScheduleStatus({ athleteId: 'ath-retry', dataClass: 'REAL', sqlite, db });
    for (const s of schedAfterFail) {
      assert.equal(s.lastRunPeriodKey, null);
    }

    // Subsequent cron poll while retries remain pending skips spawning duplicate failed jobs
    const duplicateCronCheck = await runDueIntelligenceSchedules({
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      now: new Date('2026-05-15T06:00:10.000Z'),
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });
    assert.equal(duplicateCronCheck.skippedActiveRetries, 2);
    assert.equal(duplicateCronCheck.executed.length, 0);

    // Retrying BEFORE backoff timestamp (+10s < +30s) yields 0 due retries
    const tooEarlyRetry = await processDueFailedJobRetries({
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      now: new Date('2026-05-15T06:00:10.000Z'),
      sqlite,
      db,
    });
    assert.equal(tooEarlyRetry.eligibleCount, 0);

    // Retrying AFTER backoff elapses succeeds and advances both DAILY & WEEKLY watermarks!
    const futureRetryNow = new Date(Date.now() + 120_000);
    const recovered = await processDueFailedJobRetries({
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      now: futureRetryNow,
      sqlite,
      db,
    });
    assert.equal(recovered.eligibleCount, 2);
    assert.ok(recovered.retried.every(r => r.status === 'completed' && r.attemptCountAfter === 2));

    const schedAfterRecovery = getIntelligenceScheduleStatus({ athleteId: 'ath-retry', dataClass: 'REAL', sqlite, db });
    const dailySched = schedAfterRecovery.find(s => s.triggerType === 'DAILY')!;
    const weeklySched = schedAfterRecovery.find(s => s.triggerType === 'WEEKLY')!;
    assert.equal(dailySched.lastRunPeriodKey, '2026-05-15');
    assert.equal(weeklySched.lastRunPeriodKey, getIsoWeekKey('2026-05-15'));

    // Completed job cannot be retried
    await assert.rejects(
      () => retryFailedIntelligenceJob(recovered.retried[0].jobId, { sqlite, db }),
      /Cannot retry job/
    );

    // Max attempts guard: fail an event job 3 times -> 4th attempt rejected unless force: true
    const maxFail1 = await dispatchEventIntelligenceTrigger({
      eventName: 'sleep.upserted',
      athleteId: 'ath-retry',
      dataClass: 'REAL',
      entityId: 'ath-retry-slp-1',
      date: '2026-05-06',
      simulateFailure: true,
      sqlite,
      db,
    });
    await retryFailedIntelligenceJob(maxFail1.jobId, { simulateFailure: true, sqlite, db });
    await retryFailedIntelligenceJob(maxFail1.jobId, { simulateFailure: true, sqlite, db });

    await assert.rejects(
      () => retryFailedIntelligenceJob(maxFail1.jobId, { sqlite, db }),
      /exceeded maximum retry attempts/
    );

    const forcedSuccess = await retryFailedIntelligenceJob(maxFail1.jobId, {
      force: true,
      simulateFailure: false,
      sqlite,
      db,
    });
    assert.equal(forcedSuccess.status, 'completed');
  });

  it('excludes TEST and UNKNOWN athletes from persistent scheduling and protects /api/intelligence/triggers', async () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-real', 'REAL');
    seedAthlete(db, 'ath-demo', 'DEMO');
    seedAthlete(db, 'ath-test', 'TEST');
    seedAthlete(db, 'ath-unk', 'UNKNOWN');

    const schedules = ensureDefaultSchedules({ sqlite, db });
    assert.equal(schedules.length, 4); // 2 athletes (REAL + DEMO) * 2 (DAILY + WEEKLY)
    assert.ok(schedules.every(s => s.dataClass === 'REAL' || s.dataClass === 'DEMO'));

    // API isolation checks (authenticated session)
    const auth = setupIsolatedTestAuthDb('trig-api');
    try {
      const getBadClass = await getTriggersApi(
        new NextRequest('http://localhost/api/intelligence/triggers?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getBadClass.status, 403);

      const getBadEnv = await getTriggersApi(
        new NextRequest('http://localhost/api/intelligence/triggers?env=sandbox', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getBadEnv.status, 400);

      const postBadClass = await postTriggersApi(
        new NextRequest('http://localhost/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ action: 'daily', dataClass: 'UNKNOWN' }),
        })
      );
      assert.equal(postBadClass.status, 403);

      const postBadAction = await postTriggersApi(
        new NextRequest('http://localhost/api/intelligence/triggers', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ action: 'sweep_everything', env: 'demo' }),
        })
      );
      assert.equal(postBadAction.status, 400);
    } finally {
      auth.cleanup();
    }
  });
});
