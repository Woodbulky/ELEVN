import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  calculateChronologicalEWMA,
  calculateMean,
  calculatePercentile,
  calculatePercentileRank,
  calculateRollingAverage,
  calculateStdDev,
  computeAllPersonalBaselines,
  computeWindowBaselineAndTrend,
  detectTrendDirection,
  getPersistedBaselines,
  recalculateAffectedBaselines,
} from '@/services/analytics/personal-baseline-engine';
import { GET as getBaselinesApi } from '@/app/api/analytics/baselines/route';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import type {
  BattingPerformance,
  BowlingPerformance,
  FieldingPerformance,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';

const NOW = '2026-04-30T10:00:00.000Z';

function baseMeta(athleteId = 'ath-1', dataClass: 'REAL' | 'DEMO' = 'REAL') {
  return {
    athleteId,
    dataClass,
    source: 'manual' as const,
    recordStatus: 'active' as const,
    measurementUnits: '{}',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: NOW,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

describe('Personal Baseline Statistical Primitives & Trend Math', () => {
  it('calculates exact mean, median, percentiles, stdDev, rolling average, and chronological EWMA', () => {
    const vals = [10, 20, 30, 40, 50];
    const sorted = [...vals].sort((a, b) => a - b);

    assert.equal(calculateMean(vals), 30);
    assert.equal(calculatePercentile(sorted, 50), 30);
    assert.equal(calculatePercentile(sorted, 25), 20);
    assert.equal(calculatePercentile(sorted, 75), 40);
    assert.equal(calculatePercentileRank(sorted, 50), 90);
    assert.equal(calculatePercentileRank(sorted, 30), 50);

    // stdDev = sqrt((400 + 100 + 0 + 100 + 400)/5) = sqrt(200) = 14.142...
    assert.equal(calculateStdDev(vals, 30), 14.14);
    assert.equal(calculateStdDev([42], 42), null);

    // Trailing 3 rolling average of [10, 20, 30, 40, 50] = (30+40+50)/3 = 40
    assert.equal(calculateRollingAverage(vals, 3), 40);

    // Hand-computed chronological EWMA with alpha = 0.5 on [10, 20, 40]:
    // E0 = 10; E1 = 0.5*20 + 0.5*10 = 15; E2 = 0.5*40 + 0.5*15 = 27.5
    assert.equal(calculateChronologicalEWMA([10, 20, 40], 0.5), 27.5);
  });

  it('respects metric polarity when detecting trend direction', () => {
    // Batting SR rising -> improving
    assert.deepEqual(
      detectTrendDirection([100, 115, 130, 145], 122.5, 16.77, 'higher_is_better'),
      { rawTrend: 'increasing', trendDirection: 'improving' }
    );

    // Bowling economy falling -> improving
    assert.deepEqual(
      detectTrendDirection([9.0, 7.5, 6.5, 5.2], 7.05, 1.39, 'lower_is_better'),
      { rawTrend: 'decreasing', trendDirection: 'improving' }
    );

    // Fatigue rising -> declining
    assert.deepEqual(
      detectTrendDirection([3, 5, 7, 9], 6, 2.24, 'lower_is_better'),
      { rawTrend: 'increasing', trendDirection: 'declining' }
    );

    // Flat constant series -> stable
    assert.deepEqual(
      detectTrendDirection([7, 7, 7, 7], 7, 0, 'higher_is_better'),
      { rawTrend: 'stable', trendDirection: 'stable' }
    );

    // Insufficient data (< 3 points)
    assert.deepEqual(
      detectTrendDirection([7, 8], 7.5, 0.5, 'higher_is_better'),
      { rawTrend: 'insufficient_data', trendDirection: 'insufficient_data' }
    );
  });
});

describe('7d / 14d / 28d Windows, Percentage Deviation & Insufficient Historical Data', () => {
  it('computes accurate 7d, 14d, and 28d windows with sample size and historical period', () => {
    const observations = [
      { date: '2026-04-02', value: 6.0 }, // inside 28d (2026-04-03..2026-04-30)? -> Wait: 30 - 27 = 2026-04-03! Let's verify exact cutoff!
      { date: '2026-04-05', value: 6.5 }, // in 28d
      { date: '2026-04-12', value: 7.0 }, // in 28d
      { date: '2026-04-18', value: 7.5 }, // in 14d & 28d
      { date: '2026-04-21', value: 8.0 }, // in 14d & 28d
      { date: '2026-04-25', value: 8.2 }, // in 7d, 14d & 28d
      { date: '2026-04-27', value: 8.4 }, // in 7d, 14d & 28d
      { date: '2026-04-30', value: 8.6 }, // in 7d, 14d & 28d
    ];

    const w7 = computeWindowBaselineAndTrend({
      metric: 'recovery:sleep_duration_hours',
      label: 'Sleep Duration (hours)',
      domain: 'recovery',
      unit: 'hours',
      polarity: 'higher_is_better',
      observations,
      window: '7d',
      referenceDate: '2026-04-30',
    });

    assert.equal(w7.periodStart, '2026-04-24');
    assert.equal(w7.periodEnd, '2026-04-30');
    assert.equal(w7.sampleSize, 3);
    assert.equal(w7.sufficient, true);
    assert.equal(w7.sufficiency, 'emerging');
    assert.equal(w7.mean, 8.4);
    assert.equal(w7.median, 8.4);
    assert.equal(w7.currentValue, 8.6);
    assert.equal(w7.percentDeviation, 2.4); // (8.6 - 8.4) / 8.4 = +2.38%

    const w14 = computeWindowBaselineAndTrend({
      metric: 'recovery:sleep_duration_hours',
      label: 'Sleep Duration (hours)',
      domain: 'recovery',
      unit: 'hours',
      polarity: 'higher_is_better',
      observations,
      window: '14d',
      referenceDate: '2026-04-30',
    });
    assert.equal(w14.periodStart, '2026-04-17');
    assert.equal(w14.sampleSize, 5);

    const w28 = computeWindowBaselineAndTrend({
      metric: 'recovery:sleep_duration_hours',
      label: 'Sleep Duration (hours)',
      domain: 'recovery',
      unit: 'hours',
      polarity: 'higher_is_better',
      observations,
      window: '28d',
      referenceDate: '2026-04-30',
    });
    assert.equal(w28.periodStart, '2026-04-03');
    assert.equal(w28.sampleSize, 7); // 2026-04-02 cleanly excluded from 28d!
    assert.equal(w28.sufficiency, 'moderate');
    assert.equal(w28.trendDirection, 'improving');
  });

  it('handles insufficient historical data without fabricating summary baselines', () => {
    const resZero = computeWindowBaselineAndTrend({
      metric: 'recovery:energy',
      label: 'Energy Rating',
      domain: 'recovery',
      unit: 'scale_1_10',
      polarity: 'higher_is_better',
      observations: [],
      window: '7d',
      referenceDate: '2026-04-30',
    });
    assert.equal(resZero.sufficient, false);
    assert.equal(resZero.sufficiency, 'insufficient');
    assert.equal(resZero.sampleSize, 0);
    assert.equal(resZero.mean, null);
    assert.equal(resZero.stdDev, null);
    assert.equal(resZero.ewma, null);
    assert.equal(resZero.trendDirection, 'insufficient_data');

    const resTwo = computeWindowBaselineAndTrend({
      metric: 'recovery:energy',
      label: 'Energy Rating',
      domain: 'recovery',
      unit: 'scale_1_10',
      polarity: 'higher_is_better',
      observations: [
        { date: '2026-04-28', value: 7 },
        { date: '2026-04-29', value: 8 },
      ],
      window: '7d',
      referenceDate: '2026-04-30',
    });
    assert.equal(resTwo.sufficient, false);
    assert.equal(resTwo.sampleSize, 2);
    assert.equal(resTwo.currentValue, 8);
    assert.equal(resTwo.mean, null);
    assert.equal(resTwo.percentDeviation, null);
    assert.equal(resTwo.trendDirection, 'insufficient_data');
  });
});

describe('Cricket Context Separation, Athletic Domains & Recovery Baselines', () => {
  it('computes domain baselines cleanly and isolates cricket baselines to compatible contexts only', () => {
    const mkMatch = (id: string, date: string, ballType: string, env: string, format: string, overs: number): Match => ({
      ...baseMeta(),
      id,
      date,
      startTime: null,
      opponent: `Opp-${id}`,
      format,
      venue: 'Ground',
      matchType: 'League',
      result: 'WON',
      notes: null,
      energyRating: 8,
      fatigueRating: 3,
      confidenceRating: 8,
      matchIntensity: 7,
      ownTeamName: 'ELEVN XI',
      ballType,
      customBallType: null,
      pitchType: 'TURF',
      matchOvers: overs,
      matchEnvironment: env,
    });

    const matches: Match[] = [
      mkMatch('m1', '2026-04-10', 'LEATHER', 'GROUND', 'T20', 20),
      mkMatch('m2', '2026-04-17', 'LEATHER', 'GROUND', 'T20', 20),
      mkMatch('m3', '2026-04-24', 'LEATHER', 'GROUND', 'T20', 20),
      mkMatch('m4', '2026-04-26', 'TENNIS', 'BOX_TURF', 'LIMITED_OVERS', 8), // incompatible context!
    ];

    const battingPerformances: BattingPerformance[] = [
      { ...baseMeta(), id: 'b1', matchId: 'm1', date: '2026-04-10', runs: 30, balls: 25, fours: 3, sixes: 1, battingPosition: 3, dismissal: 'Caught' },
      { ...baseMeta(), id: 'b2', matchId: 'm2', date: '2026-04-17', runs: 45, balls: 30, fours: 5, sixes: 2, battingPosition: 3, dismissal: 'Not Out' },
      { ...baseMeta(), id: 'b3', matchId: 'm3', date: '2026-04-24', runs: 60, balls: 35, fours: 6, sixes: 3, battingPosition: 3, dismissal: 'Caught' },
      { ...baseMeta(), id: 'b4', matchId: 'm4', date: '2026-04-26', runs: 22, balls: 8, fours: 2, sixes: 2, battingPosition: 2, dismissal: 'Bowled' },
    ];

    const bowlingPerformances: BowlingPerformance[] = [
      { ...baseMeta(), id: 'bw1', matchId: 'm1', date: '2026-04-10', overs: 4, runsConceded: 32, wickets: 1, maidens: 0, wides: 1, noBalls: 0 },
      { ...baseMeta(), id: 'bw2', matchId: 'm2', date: '2026-04-17', overs: 4, runsConceded: 24, wickets: 2, maidens: 0, wides: 0, noBalls: 0 },
      { ...baseMeta(), id: 'bw3', matchId: 'm3', date: '2026-04-24', overs: 4, runsConceded: 20, wickets: 3, maidens: 1, wides: 0, noBalls: 0 },
    ];

    const fieldingPerformances: FieldingPerformance[] = [
      { ...baseMeta(), id: 'f1', matchId: 'm1', date: '2026-04-10', catches: 1, runOuts: 0, stumpings: 0, errors: 0 },
      { ...baseMeta(), id: 'f2', matchId: 'm2', date: '2026-04-17', catches: 2, runOuts: 0, stumpings: 0, errors: 0 },
      { ...baseMeta(), id: 'f3', matchId: 'm3', date: '2026-04-24', catches: 1, runOuts: 1, stumpings: 0, errors: 1 },
    ];

    const physicalTraining: PhysicalTraining[] = [
      { ...baseMeta(), id: 'g1', sessionId: 's1', goalId: null, date: '2026-04-15', modality: 'gym', durationMinutes: 60, intensity: 'High', rpe: 8, distanceMeters: null, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: 12, totalVolumeKg: 4000, notes: null },
      { ...baseMeta(), id: 'g2', sessionId: 's2', goalId: null, date: '2026-04-20', modality: 'gym', durationMinutes: 65, intensity: 'High', rpe: 8, distanceMeters: null, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: 14, totalVolumeKg: 4400, notes: null },
      { ...baseMeta(), id: 'g3', sessionId: 's3', goalId: null, date: '2026-04-26', modality: 'gym', durationMinutes: 70, intensity: 'High', rpe: 9, distanceMeters: null, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: 15, totalVolumeKg: 4800, notes: null },
      { ...baseMeta(), id: 'r1', sessionId: 's4', goalId: null, date: '2026-04-16', modality: 'running', durationMinutes: 30, intensity: 'Moderate', rpe: 6, distanceMeters: 5000, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: null, totalVolumeKg: null, notes: null },
      { ...baseMeta(), id: 'r2', sessionId: 's5', goalId: null, date: '2026-04-22', modality: 'running', durationMinutes: 28, intensity: 'Moderate', rpe: 7, distanceMeters: 5000, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: null, totalVolumeKg: null, notes: null },
      { ...baseMeta(), id: 'r3', sessionId: 's6', goalId: null, date: '2026-04-28', modality: 'running', durationMinutes: 26, intensity: 'High', rpe: 7, distanceMeters: 5000, elevationGainMeters: null, avgHeartRateBpm: null, maxHeartRateBpm: null, activeCaloriesKcal: null, strainScore: null, setsCompleted: null, totalVolumeKg: null, notes: null },
    ];

    const recoveryRecords: RecoveryRecord[] = [
      { ...baseMeta(), id: 'rc1', date: '2026-04-26', energy: 6, fatigue: 6, soreness: 5, stress: 4, restingHrBpm: null, hrvMs: null, readinessScore: null, spo2Pct: null, notes: null },
      { ...baseMeta(), id: 'rc2', date: '2026-04-28', energy: 7, fatigue: 5, soreness: 4, stress: 3, restingHrBpm: null, hrvMs: null, readinessScore: null, spo2Pct: null, notes: null },
      { ...baseMeta(), id: 'rc3', date: '2026-04-30', energy: 8, fatigue: 3, soreness: 3, stress: 2, restingHrBpm: null, hrvMs: null, readinessScore: null, spo2Pct: null, notes: null },
    ];

    const sleepRecords: SleepRecord[] = [
      { ...baseMeta(), id: 'sl1', date: '2026-04-26', durationHours: 6.5, quality: 3, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 'sl2', date: '2026-04-28', durationHours: 7.5, quality: 4, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 'sl3', date: '2026-04-30', durationHours: 8.5, quality: 5, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
    ];

    const report = computeAllPersonalBaselines(
      {
        matches,
        battingPerformances,
        bowlingPerformances,
        fieldingPerformances,
        physicalTraining,
        activitySessions: [],
        sleepRecords,
        recoveryRecords,
      },
      { referenceDate: '2026-04-30' }
    );

    // Cricket context isolation
    assert.equal(report.cricket.incompatibleContextsDetected, true);
    assert.equal(report.cricket.mixedBaselinesSuppressed, true);
    assert.equal(report.cricket.byContext.length, 2);

    const leather = report.cricket.byContext.find(c => c.context.ballType === 'LEATHER')!;
    const runs28 = leather.batting.find(m => m.label === 'Batting Runs')!.windows['28d'];
    // Leather T20 runs only [30, 45, 60] (never polluted with Tennis 22!) -> mean = 45
    assert.equal(runs28.sampleSize, 3);
    assert.equal(runs28.mean, 45);
    assert.equal(runs28.trendDirection, 'improving');

    const econ28 = leather.bowling.find(m => m.label === 'Bowling Economy')!.windows['28d'];
    // Economy falling [8.0, 6.0, 5.0] -> mean 6.33, trendDirection = improving
    assert.equal(econ28.sampleSize, 3);
    assert.equal(econ28.trendDirection, 'improving');

    const tennis = report.cricket.byContext.find(c => c.context.ballType === 'TENNIS')!;
    assert.equal(tennis.batting[0].windows['28d'].sufficient, false); // Only 1 match in Tennis context!

    // Athletic strength & running pace baselines
    const gymVol28 = report.athleticDevelopment.strengthTraining
      .find(m => m.metric === 'athletic:strength_volume_kg')!.windows['28d'];
    assert.equal(gymVol28.mean, 4400);
    assert.equal(gymVol28.trendDirection, 'improving');

    const runPace28 = report.athleticDevelopment.running
      .find(m => m.metric === 'athletic:running_pace_min_per_km')!.windows['28d'];
    assert.equal(runPace28.sampleSize, 3);
    // Pace improving from 6.0 -> 5.6 -> 5.2 min/km
    assert.equal(runPace28.mean, 5.6);
    assert.equal(runPace28.trendDirection, 'improving');

    // Recovery separate baselines
    const fatigue7 = report.recovery.fatigue[0].windows['7d'];
    assert.equal(fatigue7.sampleSize, 3);
    assert.equal(fatigue7.trendDirection, 'improving'); // Fatigue dropping 6 -> 5 -> 3
    const sleep7 = report.recovery.sleep[0].windows['7d'];
    assert.equal(sleep7.mean, 7.5);
  });
});

describe('Persisted Baselines Recalculation on Historical Edit & Delete', () => {
  it('recalculates affected baselines in SQLite when historical records are edited or deleted while keeping unrelated domains intact', async () => {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    sqlite.prepare(`INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name) VALUES (?, 'REAL', 'manual', 'active', ?, ?, ?)`).run('ath-real', NOW, NOW, 'Baseline Tester');

    // Insert 3 compatible Leather T20 matches
    for (const [idx, runs] of [[1, 20], [2, 30], [3, 40]] as const) {
      const mId = `m-${idx}`;
      const d = `2026-04-0${idx * 2}`;
      sqlite.prepare(`INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result) VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(mId, 'ath-real', NOW, NOW, d, `Opp ${idx}`, 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Ground', 'WON');
      sqlite.prepare(`INSERT INTO batting_performances (id, match_id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, runs, balls, fours, sixes, dismissal) VALUES (?, ?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?)`).run(`b-${idx}`, mId, 'ath-real', NOW, NOW, d, runs, 20, 2, 0, 'Caught');
    }

    // Insert 3 sleep records
    for (const [idx, hrs] of [[1, 7.0], [2, 7.5], [3, 8.0]] as const) {
      sqlite.prepare(`INSERT INTO sleep_records (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, duration_hours, quality) VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?)`).run(`sl-${idx}`, 'ath-real', NOW, NOW, `2026-04-2${idx}`, hrs, 4);
    }

    await recalculateAffectedBaselines({
      domains: ['cricket', 'recovery'],
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-30',
      sqlite,
      db,
    });

    const initialCricket = (await getPersistedBaselines({ athleteId: 'ath-real', dataClass: 'REAL', domain: 'cricket', window: 'all', db })).baselines;
    const runsRowBefore = initialCricket.find(r => r.metric.startsWith('cricket:batting_runs@'))!;
    assert.equal(runsRowBefore.sampleCount, 3);
    assert.equal(runsRowBefore.mean, 30);

    const sleepBefore = (await getPersistedBaselines({ athleteId: 'ath-real', dataClass: 'REAL', domain: 'recovery', window: 'all', db })).baselines
      .find(r => r.metric === 'recovery:sleep_duration_hours')!;
    assert.equal(sleepBefore.mean, 7.5);
    const sleepRowIdBefore = sleepBefore.id;

    // 1. Edit historical match b-3 runs: 40 -> 70 -> recalculate cricket ONLY
    db.update(schema.battingPerformances).set({ runs: 70 }).where(eq(schema.battingPerformances.id, 'b-3')).run();
    await recalculateAffectedBaselines({
      domains: ['cricket'],
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-30',
      sqlite,
      db,
    });

    const runsRowAfterEdit = (await getPersistedBaselines({ athleteId: 'ath-real', dataClass: 'REAL', domain: 'cricket', window: 'all', db })).baselines
      .find(r => r.metric.startsWith('cricket:batting_runs@'))!;
    assert.equal(runsRowAfterEdit.mean, 40); // (20 + 30 + 70) / 3 = 40

    // Unrelated domain ('recovery') preserved untouched!
    const sleepUnchanged = (await getPersistedBaselines({ athleteId: 'ath-real', dataClass: 'REAL', domain: 'recovery', window: 'all', db })).baselines
      .find(r => r.metric === 'recovery:sleep_duration_hours')!;
    assert.equal(sleepUnchanged.id, sleepRowIdBefore);

    // 2. Delete one historical sleep record -> remaining sampleCount drops below 3 -> persisted baseline flips cleanly to insufficient (mean = null)
    db.delete(schema.sleepRecords).where(eq(schema.sleepRecords.id, 'sl-1')).run();
    await recalculateAffectedBaselines({
      domains: ['recovery'],
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-30',
      sqlite,
      db,
    });

    const sleepAfterDelete = (await getPersistedBaselines({ athleteId: 'ath-real', dataClass: 'REAL', domain: 'recovery', window: 'all', db })).baselines
      .find(r => r.metric === 'recovery:sleep_duration_hours')!;
    assert.equal(sleepAfterDelete.sampleCount, 2);
    assert.equal(sleepAfterDelete.mean, null);
  });

  it('enforces query validation and data classification boundaries on GET /api/analytics/baselines', async () => {
    const auth = setupIsolatedTestAuthDb('baselines-api');
    try {
      const badDomain = await getBaselinesApi(
        new NextRequest('http://localhost:3000/api/analytics/baselines?domain=invalid', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badDomain.status, 400);

      const badWindow = await getBaselinesApi(
        new NextRequest('http://localhost:3000/api/analytics/baselines?window=90d', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badWindow.status, 400);

      const blockedTest = await getBaselinesApi(
        new NextRequest('http://localhost:3000/api/analytics/baselines?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(blockedTest.status, 403);
    } finally {
      auth.cleanup();
    }
  });
});
