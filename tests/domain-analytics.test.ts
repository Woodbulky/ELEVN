import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  computeSharedWellnessAnalytics,
  getSharedWellnessAnalytics,
} from '@/services/analytics/shared-wellness';
import {
  computeCricketPerformanceAnalytics,
  getCricketPerformanceAnalytics,
} from '@/services/analytics/cricket-performance';
import {
  computeAthleticDevelopmentAnalytics,
  extractExerciseEntries,
  formatPaceMinPerKm,
  getAthleticDevelopmentAnalytics,
} from '@/services/analytics/athletic-development';
import { GET as getCricketApi } from '@/app/api/analytics/cricket/route';
import { GET as getAthleticApi } from '@/app/api/analytics/athletic/route';
import { GET as getWellnessApi } from '@/app/api/analytics/wellness/route';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Match,
  NutritionRecord,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';

const NOW = '2026-04-10T10:00:00.000Z';

function baseMeta() {
  return {
    athleteId: 'ath-1',
    dataClass: 'REAL' as const,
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

describe('Shared Wellness Analytics (Independent Metrics, No Arbitrary Combined Score)', () => {
  it('computes sleep, energy, fatigue, soreness, stress, and nutrition without synthetic scores or zero substitution', () => {
    const sleepRecords: SleepRecord[] = [
      { ...baseMeta(), id: 's1', date: '2026-04-05', durationHours: 6.0, quality: 3, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 's2', date: '2026-04-06', durationHours: 6.5, quality: 3, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 's3', date: '2026-04-08', durationHours: 8.0, quality: 4, bedtime: null, wakeTime: null, deepSleepMinutes: 95, remSleepMinutes: 100, lightSleepMinutes: 285, sleepEfficiencyPct: 92, sleepScore: null, notes: null },
      { ...baseMeta(), id: 's4', date: '2026-04-10', durationHours: 8.5, quality: 5, bedtime: null, wakeTime: null, deepSleepMinutes: 105, remSleepMinutes: 110, lightSleepMinutes: 295, sleepEfficiencyPct: 94, sleepScore: null, notes: null },
    ];

    const recoveryRecords: RecoveryRecord[] = [
      { ...baseMeta(), id: 'r1', date: '2026-04-09', energy: 7, fatigue: null, soreness: 4, stress: 3, restingHrBpm: 54, hrvMs: 78, readinessScore: null, spo2Pct: 98, notes: null },
      { ...baseMeta(), id: 'r2', date: '2026-04-10', energy: 8, fatigue: 3, soreness: null, stress: 2, restingHrBpm: 52, hrvMs: 84, readinessScore: null, spo2Pct: 99, notes: null },
    ];

    const nutritionRecords: NutritionRecord[] = [
      { ...baseMeta(), id: 'n1', date: '2026-04-09', mealType: 'breakfast', calories: 600, proteinG: null, carbohydratesG: 80, fatG: 15, fiberG: null, waterMl: 500, notes: null },
      { ...baseMeta(), id: 'n2', date: '2026-04-09', mealType: 'dinner', calories: 900, proteinG: 50, carbohydratesG: 90, fatG: 25, fiberG: null, waterMl: 1000, notes: null },
      { ...baseMeta(), id: 'n3', date: '2026-04-10', mealType: 'daily_total', calories: 2100, proteinG: null, carbohydratesG: null, fatG: null, fiberG: null, waterMl: 2500, notes: null },
    ];

    const report = computeSharedWellnessAnalytics(
      { sleepRecords, recoveryRecords, nutritionRecords },
      { referenceDate: '2026-04-10' }
    );

    assert.equal(report.sleep.durationHours.mean, 7.25);
    assert.equal(report.sleep.durationHours.trend, 'improving');
    assert.equal(report.sleep.stages.recordsWithStages, 2);

    // Fatigue & soreness count only recorded days (1 each, never padded with 5 or 0)
    assert.equal(report.recovery.energy.count, 2);
    assert.equal(report.recovery.energy.mean, 7.5);
    assert.equal(report.recovery.fatigue.count, 1);
    assert.equal(report.recovery.fatigue.mean, 3);
    assert.equal(report.recovery.soreness.count, 1);
    assert.equal(report.recovery.soreness.mean, 4);
    assert.equal('overallScore' in report.recovery, false);
    assert.equal('compositeScore' in report, false);

    // Nutrition aggregates breakfast+dinner on 2026-04-09 (1500 kcal) and keeps proteinG average across ONLY 1 logged day (50g, not 25g)
    assert.equal(report.nutrition.daysLogged, 2);
    assert.equal(report.nutrition.dailyCaloriesKcal.mean, 1800);
    assert.equal(report.nutrition.dailyProteinG.count, 1);
    assert.equal(report.nutrition.dailyProteinG.mean, 50);
    assert.equal(report.nutrition.dailyFiberG.mean, null);
  });
});

describe('Service A: Cricket Performance Analytics (Context Separation & Pure Stats)', () => {
  const mkMatch = (
    id: string,
    date: string,
    format: string,
    ballType: string,
    matchEnvironment: string,
    pitchType: string,
    matchOvers: number,
    result = 'WON'
  ): Match => ({
    ...baseMeta(),
    id,
    date,
    startTime: null,
    opponent: `Opponent-${id}`,
    format,
    venue: 'Arena',
    matchType: 'League',
    result,
    notes: null,
    energyRating: 8,
    fatigueRating: 4,
    confidenceRating: 8,
    matchIntensity: 7,
    ownTeamName: 'ELEVN XI',
    ballType,
    customBallType: null,
    pitchType,
    matchOvers,
    matchEnvironment,
  });

  it('separates incompatible cricket contexts and suppresses mixed aggregates unless filtered to one cohort', () => {
    const matches: Match[] = [
      mkMatch('m1', '2026-04-01', 'T20', 'LEATHER', 'GROUND', 'TURF', 20, 'WON'),
      mkMatch('m2', '2026-04-05', 'T20', 'LEATHER', 'GROUND', 'TURF', 20, 'LOST'),
      mkMatch('m3', '2026-04-07', 'LIMITED_OVERS', 'TENNIS', 'BOX_TURF', 'MATTING', 8, 'WON'),
    ];

    const battingPerformances: BattingPerformance[] = [
      { ...baseMeta(), id: 'b1', matchId: 'm1', date: '2026-04-01', runs: 50, balls: 25, fours: 6, sixes: 2, battingPosition: 3, dismissal: 'Not Out' },
      { ...baseMeta(), id: 'b2', matchId: 'm2', date: '2026-04-05', runs: 30, balls: 25, fours: 3, sixes: 1, battingPosition: 3, dismissal: 'Caught' },
      { ...baseMeta(), id: 'b3', matchId: 'm3', date: '2026-04-07', runs: 24, balls: 10, fours: 2, sixes: 2, battingPosition: 2, dismissal: 'Bowled' },
    ];

    const bowlingPerformances: BowlingPerformance[] = [
      { ...baseMeta(), id: 'bw1', matchId: 'm1', date: '2026-04-01', overs: 4.0, runsConceded: 24, wickets: 2, maidens: 0, wides: 1, noBalls: 0 },
      { ...baseMeta(), id: 'bw2', matchId: 'm2', date: '2026-04-05', overs: 4.3, runsConceded: 27, wickets: 3, maidens: 0, wides: 0, noBalls: 1 },
      { ...baseMeta(), id: 'bw3', matchId: 'm3', date: '2026-04-07', overs: 2.0, runsConceded: 22, wickets: 1, maidens: 0, wides: 0, noBalls: 0 },
    ];

    const fieldingPerformances: FieldingPerformance[] = [
      { ...baseMeta(), id: 'f1', matchId: 'm1', date: '2026-04-01', catches: 2, runOuts: 1, stumpings: 0, errors: 0 },
      { ...baseMeta(), id: 'f2', matchId: 'm2', date: '2026-04-05', catches: 0, runOuts: 0, stumpings: 0, errors: 1 },
    ];

    const cricketSkillTraining: CricketSkillTraining[] = [
      {
        ...baseMeta(),
        id: 'sk1',
        sessionId: 'as1',
        goalId: null,
        date: '2026-04-03',
        skillType: 'batting',
        drillFocus: 'Powerplay lofted shots',
        durationMinutes: 60,
        rpe: 7,
        ballsFaced: 120,
        oversBowled: null,
        catchesTaken: null,
        qualityRating: 8,
        ballType: 'LEATHER',
        customBallType: null,
        pitchType: 'TURF',
        matchEnvironment: 'GROUND',
        format: 'T20',
        targetOvers: 20,
        notes: null,
      },
      {
        ...baseMeta(),
        id: 'sk2',
        sessionId: 'as2',
        goalId: null,
        date: '2026-04-06',
        skillType: 'bowling',
        drillFocus: 'Death yorkers',
        durationMinutes: 45,
        rpe: null, // Unrated session -> must NOT fabricate RPE=5 load!
        ballsFaced: null,
        oversBowled: 4.2,
        catchesTaken: null,
        qualityRating: null,
        ballType: null,
        customBallType: null,
        pitchType: null,
        matchEnvironment: null,
        format: null,
        targetOvers: null,
        notes: null,
      },
    ];

    const dataset = {
      matches,
      battingPerformances,
      bowlingPerformances,
      fieldingPerformances,
      cricketSkillTraining,
      activitySessions: [],
      sharedWellness: { sleepRecords: [], recoveryRecords: [], nutritionRecords: [] },
    };

    // Unfiltered query across incompatible contexts (Leather Ground T20 vs Tennis Box-Turf 8-ov)
    const unfiltered = computeCricketPerformanceAnalytics(dataset, { referenceDate: '2026-04-10' });
    assert.equal(unfiltered.incompatibleContextsDetected, true);
    assert.equal(unfiltered.mixedAggregateSuppressed, true);
    assert.equal(unfiltered.selectedCohort, null);
    assert.equal(unfiltered.cohorts.length, 2);

    const leatherCohort = unfiltered.cohorts.find(c => c.context.ballType === 'LEATHER')!;
    assert.equal(leatherCohort.matchCount, 2);
    // Batting: 50* + 30 = 80 runs, 1 dismissal -> avg = 80.00, SR = 80/50 * 100 = 160.00
    assert.equal(leatherCohort.batting.battingAverage, 80);
    assert.equal(leatherCohort.batting.strikeRate, 160);
    assert.equal(leatherCohort.batting.totalBoundaries, 12); // 6+2+3+1
    assert.equal(leatherCohort.batting.boundaryFrequencyPct, 24); // 12/50 = 24%
    assert.equal(leatherCohort.batting.ballsPerBoundary, 4.17);
    // Bowling: 4.0 + 4.3 = 8.3 overs (51 balls), 51 runs conceded -> exact econ 6.00, SR 10.2, 5 wickets, best 3/27
    assert.equal(leatherCohort.bowling.totalOvers, 8.3);
    assert.equal(leatherCohort.bowling.totalWickets, 5);
    assert.equal(leatherCohort.bowling.economy, 6);
    assert.equal(leatherCohort.bowling.bowlingStrikeRate, 10.2);
    assert.equal(leatherCohort.bowling.bestFigures, '3/27');
    assert.equal(leatherCohort.bowling.threeWicketHauls, 1);
    // Fielding
    assert.equal(leatherCohort.fielding.totalCatches, 2);
    assert.equal(leatherCohort.fielding.totalRunOuts, 1);
    assert.equal(leatherCohort.fielding.totalErrors, 1);
    assert.equal(leatherCohort.fielding.cleanFieldingMatchRatePct, 50);
    // Match consistency
    assert.equal(leatherCohort.consistency.batting.runsMean, 40);
    assert.equal(leatherCohort.consistency.batting.twentyPlusRatePct, 100);
    assert.equal(leatherCohort.consistency.bowling.wicketTakingMatchRatePct, 100);
    // Scoped skill training
    assert.equal(leatherCohort.skillTraining.sessionCount, 1);
    assert.equal(leatherCohort.skillTraining.totalTrainingLoad, 420);
    assert.equal(leatherCohort.skillTraining.totalBallsFaced, 120);

    // Unscoped skill training preserves unrated session without inventing RPE=5 load
    assert.equal(unfiltered.unscopedSkillTraining.sessionCount, 1);
    assert.equal(unfiltered.unscopedSkillTraining.unratedSessionCount, 1);
    assert.equal(unfiltered.unscopedSkillTraining.totalTrainingLoad, null);
    assert.equal(unfiltered.unscopedSkillTraining.totalOversBowled, 4.2);

    // Filtering down to compatible context lifts suppression
    const filtered = computeCricketPerformanceAnalytics(dataset, {
      referenceDate: '2026-04-10',
      filter: { ballType: 'TENNIS', matchEnvironment: 'BOX_TURF' },
    });
    assert.equal(filtered.incompatibleContextsDetected, false);
    assert.equal(filtered.mixedAggregateSuppressed, false);
    assert.ok(filtered.selectedCohort !== null);
    assert.equal(filtered.selectedCohort!.matchCount, 1);
    assert.equal(filtered.selectedCohort!.batting.strikeRate, 240);
  });
});

describe('Service B: Athletic Development Analytics (Separate Physical Domains & Progression)', () => {
  it('computes gym volume, parsed exercise progression, running pace, conditioning, mobility, and physical load cleanly', () => {
    const physicalTraining: PhysicalTraining[] = [
      {
        ...baseMeta(),
        id: 'p1',
        sessionId: 'a1',
        goalId: null,
        date: '2026-04-02',
        modality: 'gym',
        durationMinutes: 60,
        intensity: 'High',
        rpe: 8,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: 138,
        maxHeartRateBpm: 164,
        activeCaloriesKcal: 420,
        strainScore: null,
        setsCompleted: 15,
        totalVolumeKg: 4200,
        notes: 'Back Squat 4x5 @ 80kg; Bench Press 3x8 @ 60kg',
      },
      {
        ...baseMeta(),
        id: 'p2',
        sessionId: 'a2',
        goalId: null,
        date: '2026-04-09',
        modality: 'gym',
        durationMinutes: 65,
        intensity: 'High',
        rpe: 8,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: 142,
        maxHeartRateBpm: 168,
        activeCaloriesKcal: 460,
        strainScore: null,
        setsCompleted: 16,
        totalVolumeKg: 4800,
        notes: 'Back Squat 4x5 @ 90kg; Bench Press 3x8 @ 65kg',
      },
      {
        ...baseMeta(),
        id: 'p3',
        sessionId: 'a3',
        goalId: null,
        date: '2026-04-04',
        modality: 'running',
        durationMinutes: 40,
        intensity: 'Moderate',
        rpe: 7,
        distanceMeters: 8000,
        elevationGainMeters: 45,
        avgHeartRateBpm: 156,
        maxHeartRateBpm: 175,
        activeCaloriesKcal: 510,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: 'Tempo road run',
      },
      {
        ...baseMeta(),
        id: 'p4',
        sessionId: 'a4',
        goalId: null,
        date: '2026-04-08',
        modality: 'running',
        durationMinutes: 30,
        intensity: 'Low',
        rpe: null, // Unrated run lacking distance
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: 'Recovery jog (watch battery died)',
      },
      {
        ...baseMeta(),
        id: 'p5',
        sessionId: 'a5',
        goalId: null,
        date: '2026-04-06',
        modality: 'conditioning',
        durationMinutes: 45,
        intensity: 'Very High',
        rpe: 9,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: 168,
        maxHeartRateBpm: 186,
        activeCaloriesKcal: 560,
        strainScore: 16.5,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: 'Shuttle sprints',
      },
      {
        ...baseMeta(),
        id: 'p6',
        sessionId: 'a6',
        goalId: null,
        date: '2026-04-10',
        modality: 'mobility',
        durationMinutes: 25,
        intensity: 'Low',
        rpe: 3,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: 'Hip & thoracic flow',
      },
    ];

    // Also pass a cricket_skill session to ensure Service B strictly excludes cricket skill sessions!
    const activitySessions: ActivitySession[] = [
      {
        ...baseMeta(),
        id: 'cricket-net-1',
        date: '2026-04-10',
        startTime: '16:00',
        durationMinutes: 90,
        activityType: 'batting',
        trainingDomain: 'CRICKET_SKILL',
        intensity: 'High',
        rpe: 9,
        notes: 'Should NEVER appear in Athletic Development metrics',
      },
    ];

    const report = computeAthleticDevelopmentAnalytics(
      {
        physicalTraining,
        activitySessions,
        sharedWellness: { sleepRecords: [], recoveryRecords: [], nutritionRecords: [] },
      },
      { referenceDate: '2026-04-10' }
    );

    // Gym & exercise progression
    assert.equal(report.gym.sessionCount, 2);
    assert.equal(report.gym.totalSetsCompleted, 31);
    assert.equal(report.gym.totalVolumeKg, 9000);
    assert.equal(report.gym.avgVolumePerSessionKg, 4500);
    assert.equal(report.gym.exerciseProgression.available, true);
    const squat = report.gym.exerciseProgression.exercises.find(e => e.exerciseName === 'Back Squat')!;
    assert.equal(squat.startWeightKg, 80);
    assert.equal(squat.latestWeightKg, 90);
    assert.equal(squat.weightDeltaKg, 10);
    assert.equal(squat.weightDeltaPct, 12.5);

    // Running distance, duration & pace
    assert.equal(report.running.sessionCount, 2);
    assert.equal(report.running.totalDurationMinutes, 70);
    assert.equal(report.running.distanceRecordedCount, 1);
    assert.equal(report.running.sessionsMissingDistance, 1);
    assert.equal(report.running.totalDistanceKm, 8);
    assert.equal(report.running.avgPaceMinPerKm, 5); // 40 min / 8 km = 5.00 min/km (unmeasured jog ignored)
    assert.equal(report.running.avgPaceFormatted, '5:00 /km');
    assert.equal(formatPaceMinPerKm(4.5), '4:30 /km');

    // Conditioning & Mobility
    assert.equal(report.conditioning.sessionCount, 1);
    assert.equal(report.conditioning.totalTrainingLoad, 405);
    assert.equal(report.conditioning.peakHeartRateBpmObserved, 186);
    assert.equal(report.mobility.sessionCount, 1);
    assert.equal(report.mobility.activeWeeksLast4Weeks, 1);

    // Physical totals strictly exclude the 90-min cricket batting net session
    assert.equal(report.loadAndDuration.totalSessions, 6);
    assert.equal(report.loadAndDuration.trainingDuration.totalMinutes, 265); // 60+65+40+30+45+25
    assert.equal(report.loadAndDuration.sessionRpe.ratedCount, 5);
    assert.equal(report.loadAndDuration.sessionRpe.unratedCount, 1);
    // Rated loads: 480 + 520 + 280 + 405 + 75 = 1760 (unrated run NOT defaulted to 5)
    assert.equal(report.loadAndDuration.trainingLoad.totalLoad, 1760);

    // Direct structured sourceMetadata extraction check
    const fromMeta = extractExerciseEntries({
      id: 'x1',
      date: '2026-04-10',
      notes: null,
      sourceMetadata: JSON.stringify({
        exercises: [{ name: 'Romanian Deadlift', sets: 3, reps: 10, weightKg: 70 }],
      }),
    });
    assert.equal(fromMeta.length, 1);
    assert.equal(fromMeta[0].volumeKg, 2100);
  });
});

describe('DB Integration, Classification Isolation & REST APIs', () => {
  it('queries DB-backed services strictly by athleteId & dataClass and rejects TEST/UNKNOWN data', async () => {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    sqlite.prepare(`INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name) VALUES (?, 'REAL', 'manual', 'active', ?, ?, ?)`).run('ath-real', NOW, NOW, 'Real Player');
    sqlite.prepare(`INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name) VALUES (?, 'TEST', 'manual', 'active', ?, ?, ?)`).run('ath-test', NOW, NOW, 'Test Player');

    sqlite.prepare(`INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result) VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('mr1', 'ath-real', NOW, NOW, '2026-04-09', 'Real Opp', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Ground', 'WON');
    sqlite.prepare(`INSERT INTO batting_performances (id, match_id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, runs, balls, fours, sixes, dismissal) VALUES (?, ?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?)`).run('br1', 'mr1', 'ath-real', NOW, NOW, '2026-04-09', 42, 30, 5, 1, 'Caught');
    sqlite.prepare(`INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result) VALUES (?, ?, 'TEST', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('mt1', 'ath-test', NOW, NOW, '2026-04-09', 'Test Opp', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Ground', 'WON');

    const cricketRes = await getCricketPerformanceAnalytics({
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-10',
      db,
    });
    assert.equal(cricketRes.report.cohorts.length, 1);
    assert.equal(cricketRes.report.selectedCohort?.batting.totalRuns, 42);

    const athleticRes = await getAthleticDevelopmentAnalytics({
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-10',
      db,
    });
    assert.equal(athleticRes.report.loadAndDuration.totalSessions, 0);

    const wellnessRes = await getSharedWellnessAnalytics({
      athleteId: 'ath-real',
      dataClass: 'REAL',
      referenceDate: '2026-04-10',
      db,
    });
    assert.equal(wellnessRes.report.sleep.recordCount, 0);

    await assert.rejects(
      () => getCricketPerformanceAnalytics({ athleteId: 'ath-test', dataClass: 'TEST', db }),
      /isolation violation/i
    );
  });

  it('validates REST API query guards on /api/analytics/cricket, /athletic, and /wellness', async () => {
    const auth = setupIsolatedTestAuthDb('domain-api');
    try {
      const blockedRes = await getCricketApi(
        new NextRequest('http://localhost:3000/api/analytics/cricket?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(blockedRes.status, 403);

      const badDateRes = await getWellnessApi(
        new NextRequest('http://localhost:3000/api/analytics/wellness?referenceDate=2026-02-31', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badDateRes.status, 400);

      const mixedModalityRes = await getAthleticApi(
        new NextRequest('http://localhost:3000/api/analytics/athletic?modality=batting', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(mixedModalityRes.status, 400);
    } finally {
      auth.cleanup();
    }
  });
});
