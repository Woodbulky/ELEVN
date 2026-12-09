import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  computePearsonCorrelationDetailed,
  computeSimpleLinearRegression,
  computeSpearmanCorrelationDetailed,
  rankWithTies,
  twoTailedPValueFromR,
} from '@/services/analytics/statistical-relations';
import {
  findComparableMatches,
  findComparableTrainingSessions,
  getComparableSessionsForMatch,
} from '@/services/analytics/comparable-sessions';
import {
  computePerformanceRelationships,
  getPerformanceRelationships,
} from '@/services/analytics/performance-relationships';
import { GET as getRelationshipsApi } from '@/app/api/analytics/relationships/route';
import { GET as getComparableApi } from '@/app/api/analytics/comparable-sessions/route';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';

const NOW = '2026-05-01T10:00:00.000Z';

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

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().split('T')[0];
}

describe('Statistical Relations (Pearson, Spearman, Linear Regression, Ties & Guards)', () => {
  it('computes exact Pearson, Spearman, p-value, and OLS linear regression on known linear truth', () => {
    const x = [2, 4, 6, 8, 10, 12];
    const y = x.map(v => 2 * v + 10); // Exact y = 2x + 10

    const pearson = computePearsonCorrelationDetailed(x, y)!;
    assert.equal(pearson.r, 1);
    assert.equal(pearson.pValue, 0);
    assert.equal(pearson.strength, 'very_strong');
    assert.equal(pearson.direction, 'positive');

    const spearman = computeSpearmanCorrelationDetailed(x, y)!;
    assert.equal(spearman.r, 1);

    const reg = computeSimpleLinearRegression(x, y)!;
    assert.equal(reg.slope, 2);
    assert.equal(reg.intercept, 10);
    assert.equal(reg.rSquared, 1);
    assert.equal(reg.residualStdError, 0);
    assert.equal(reg.predictedAtMinX, 14);
    assert.equal(reg.predictedAtMaxX, 34);

    // Exact inverse relationship y = 50 - 3x
    const yNeg = x.map(v => 50 - 3 * v);
    const pNeg = computePearsonCorrelationDetailed(x, yNeg)!;
    assert.equal(pNeg.r, -1);
    assert.equal(pNeg.direction, 'negative');
    const regNeg = computeSimpleLinearRegression(x, yNeg)!;
    assert.equal(regNeg.slope, -3);
    assert.equal(regNeg.intercept, 50);
  });

  it('handles monotonic non-linear data and tied ranks accurately in Spearman', () => {
    const x = [1, 2, 3, 4, 5, 6, 7, 8];
    const yExp = x.map(v => v ** 3); // Strictly monotonic non-linear
    const pearson = computePearsonCorrelationDetailed(x, yExp)!;
    const spearman = computeSpearmanCorrelationDetailed(x, yExp)!;
    assert.equal(spearman.r, 1);
    assert.ok(pearson.r < 1 && pearson.r > 0.9);

    // Ties test
    assert.deepEqual(rankWithTies([10, 20, 20, 40, 50]), [1, 2.5, 2.5, 4, 5]);
    const tiedSp = computeSpearmanCorrelationDetailed([10, 20, 20, 40, 50], [5, 12, 12, 25, 30])!;
    assert.equal(tiedSp.r, 1);

    // Zero variance safely yields null (never NaN)
    assert.equal(computePearsonCorrelationDetailed([5, 5, 5, 5, 5], [1, 2, 3, 4, 5]), null);
    assert.equal(computeSimpleLinearRegression([5, 5, 5, 5, 5], [1, 2, 3, 4, 5]), null);

    // Adequate vs inadequate p-value check
    assert.equal(twoTailedPValueFromR(0.5, 2), null);
    assert.ok((twoTailedPValueFromR(0.9, 10) ?? 1) < 0.001);
  });
});

describe('Comparable Sessions Engine (Transparent Filtering First, Then Validated Scaled KNN)', () => {
  const mkMatch = (id: string, date: string, ballType: string, env: string, format: string, overs: number, intensity: number): Match => ({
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
    energyRating: null,
    fatigueRating: null,
    confidenceRating: null,
    matchIntensity: intensity,
    ownTeamName: 'ELEVN',
    ballType,
    customBallType: null,
    pitchType: 'TURF',
    matchOvers: overs,
    matchEnvironment: env,
  });

  it('filters incompatible cricket contexts first, validates Z-score scaling, and ranks closest standardized feature neighbor', () => {
    // 5 Leather T20 Ground matches + 2 incompatible Tennis Box/Turf matches
    const specs = [
      // Historical fatigued / poor-sleep matches: m-tired-1 and target m-target (both ~5.5h sleep, fatigue 8, energy 4, intensity 9)
      { id: 'm1', date: '2026-04-02', sleep: 8.5, energy: 9, fatigue: 2, soreness: 2, intensity: 6, runs: 62, balls: 40 },
      { id: 'm2', date: '2026-04-06', sleep: 5.6, energy: 4, fatigue: 8, soreness: 7, intensity: 9, runs: 14, balls: 18 },
      { id: 'm3', date: '2026-04-10', sleep: 8.0, energy: 8, fatigue: 3, soreness: 3, intensity: 7, runs: 54, balls: 38 },
      { id: 'm4', date: '2026-04-14', sleep: 7.4, energy: 7, fatigue: 4, soreness: null, intensity: 7, runs: 41, balls: 30 }, // missing soreness (must handle overlap cleanly)
      { id: 'm-target', date: '2026-04-20', sleep: 5.5, energy: 4, fatigue: 8, soreness: 7, intensity: 9, runs: 18, balls: 20 },
    ];

    const matches: Match[] = [
      ...specs.map(s => mkMatch(s.id, s.date, 'LEATHER', 'GROUND', 'T20', 20, s.intensity)),
      mkMatch('m-tennis-1', '2026-04-12', 'TENNIS', 'BOX_TURF', 'LIMITED_OVERS', 8, 9),
      mkMatch('m-tennis-2', '2026-04-15', 'TENNIS', 'BOX_TURF', 'LIMITED_OVERS', 8, 9),
    ];

    const battingPerformances: BattingPerformance[] = specs.map(s => ({
      ...baseMeta(),
      id: `b-${s.id}`,
      matchId: s.id,
      date: s.date,
      runs: s.runs,
      balls: s.balls,
      fours: 2,
      sixes: 0,
      battingPosition: 3,
      dismissal: 'Caught',
    }));

    const sleepRecords: SleepRecord[] = specs.map(s => ({
      ...baseMeta(),
      id: `sl-${s.id}`,
      date: s.date,
      durationHours: s.sleep,
      quality: 4,
      bedtime: null,
      wakeTime: null,
      deepSleepMinutes: null,
      remSleepMinutes: null,
      lightSleepMinutes: null,
      sleepEfficiencyPct: null,
      sleepScore: null,
      notes: null,
    }));

    const recoveryRecords: RecoveryRecord[] = specs.map(s => ({
      ...baseMeta(),
      id: `rc-${s.id}`,
      date: s.date,
      energy: s.energy,
      fatigue: s.fatigue,
      soreness: s.soreness,
      stress: 3,
      restingHrBpm: null,
      hrvMs: null,
      readinessScore: null,
      spo2Pct: null,
      notes: null,
    }));

    const res = findComparableMatches('m-target', {
      matches,
      battingPerformances,
      bowlingPerformances: [],
      fieldingPerformances: [],
      activitySessions: [],
      sleepRecords,
      recoveryRecords,
    });

    // Transparent filtering verified first
    assert.equal(res.filterTrace.totalPoolCount, 6);
    assert.equal(res.filterTrace.mixedContextsExcludedCount, 2); // Both Tennis Box/Turf matches excluded cleanly!
    assert.equal(res.filterTrace.compatibleCandidatesCount, 4);

    // Pre-KNN scaling validation passed on standardized features
    assert.equal(res.knnValidation.knnApplied, true);
    assert.ok(res.knnValidation.usableFeatureNames.includes('sleepHours'));
    assert.ok(res.knnValidation.usableFeatureNames.includes('fatigue'));

    // Nearest comparable neighbor must be m2 (matching sleep=5.6, fatigue=8, energy=4, intensity=9)
    assert.equal(res.comparableMatches[0].matchId, 'm2');
    assert.ok((res.comparableMatches[0].distance ?? 99) < (res.comparableMatches[1].distance ?? 99));
    // m4 was missing soreness yet still scored cleanly over shared features without zero-imputation!
    const m4Entry = res.comparableMatches.find(m => m.matchId === 'm4')!;
    assert.ok(m4Entry.missingFeaturesOnCandidate.includes('soreness'));
    assert.ok(m4Entry.distance !== null);
  });

  it('blocks KNN cleanly when features fail zero-variance or sample validation', () => {
    const matches: Match[] = [
      mkMatch('m1', '2026-04-01', 'LEATHER', 'GROUND', 'T20', 20, 7),
      mkMatch('m2', '2026-04-05', 'LEATHER', 'GROUND', 'T20', 20, 7),
      mkMatch('m3', '2026-04-09', 'LEATHER', 'GROUND', 'T20', 20, 7),
      mkMatch('mt', '2026-04-12', 'LEATHER', 'GROUND', 'T20', 20, 7),
    ];
    // Constant 7.0h sleep & constant intensity 7 -> zero variance!
    const sleepRecords: SleepRecord[] = matches.map(m => ({
      ...baseMeta(),
      id: `s-${m.id}`,
      date: m.date,
      durationHours: 7.0,
      quality: 4,
      bedtime: null,
      wakeTime: null,
      deepSleepMinutes: null,
      remSleepMinutes: null,
      lightSleepMinutes: null,
      sleepEfficiencyPct: null,
      sleepScore: null,
      notes: null,
    }));

    const res = findComparableMatches('mt', {
      matches,
      battingPerformances: [],
      bowlingPerformances: [],
      fieldingPerformances: [],
      activitySessions: [],
      sleepRecords,
      recoveryRecords: [],
    });

    assert.equal(res.knnValidation.knnApplied, false);
    assert.ok(res.knnValidation.knnBlockedReason !== null);
    // Still returns rule-filtered candidates transparently
    assert.equal(res.comparableMatches.length, 3);
    assert.equal(res.comparableMatches[0].distance, null);
  });

  it('retrieves comparable training sessions isolated by domain and activity type', () => {
    const sessions: ActivitySession[] = [
      { ...baseMeta(), id: 'g1', date: '2026-03-01', startTime: '08:00', durationMinutes: 60, activityType: 'gym', trainingDomain: 'PHYSICAL', intensity: 'High', rpe: 8, notes: null },
      { ...baseMeta(), id: 'g2', date: '2026-03-11', startTime: '08:00', durationMinutes: 90, activityType: 'gym', trainingDomain: 'PHYSICAL', intensity: 'Very High', rpe: 9, notes: null },
      { ...baseMeta(), id: 'g3', date: '2026-03-21', startTime: '08:00', durationMinutes: 45, activityType: 'gym', trainingDomain: 'PHYSICAL', intensity: 'Moderate', rpe: 6, notes: null },
      { ...baseMeta(), id: 'net1', date: '2026-03-25', startTime: '16:00', durationMinutes: 90, activityType: 'batting', trainingDomain: 'CRICKET_SKILL', intensity: 'High', rpe: 7, notes: null },
      { ...baseMeta(), id: 'gt', date: '2026-03-31', startTime: '08:00', durationMinutes: 62, activityType: 'gym', trainingDomain: 'PHYSICAL', intensity: 'High', rpe: 8, notes: null },
    ];
    const sleepRecords: SleepRecord[] = [
      { ...baseMeta(), id: 'sl-0', date: '2026-03-01', durationHours: 8.1, quality: 4, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 'sl-1', date: '2026-03-11', durationHours: 5.5, quality: 2, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 'sl-2', date: '2026-03-21', durationHours: 6.0, quality: 3, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
      { ...baseMeta(), id: 'sl-3', date: '2026-03-31', durationHours: 8.2, quality: 4, bedtime: null, wakeTime: null, deepSleepMinutes: null, remSleepMinutes: null, lightSleepMinutes: null, sleepEfficiencyPct: null, sleepScore: null, notes: null },
    ];

    const res = findComparableTrainingSessions('gt', {
      activitySessions: sessions,
      sleepRecords,
      recoveryRecords: [],
    });

    assert.equal(res.filterTrace.mixedContextsExcludedCount, 1); // batting net excluded
    assert.equal(res.knnValidation.knnApplied, true);
    assert.equal(res.comparableSessions[0].sessionId, 'g1'); // Matches duration (60 vs 62) and sleep (8.1 vs 8.2)
  });
});

describe('Performance Relationship Engine (Known Synthetic Relationships & Guardrails)', () => {
  it('uncovers planted sleep, prior-day load, 7d cricket load, physical load, and recovery-RPE relationships with full evidence and suppresses small contexts', () => {
    const baseDate = '2026-02-01';
    const matches: Match[] = [];
    const battingPerformances: BattingPerformance[] = [];
    const bowlingPerformances: BowlingPerformance[] = [];
    const sleepRecords: SleepRecord[] = [];
    const recoveryRecords: RecoveryRecord[] = [];
    const activitySessions: ActivitySession[] = [];
    const cricketSkillTraining: CricketSkillTraining[] = [];
    const physicalTraining: PhysicalTraining[] = [];

    // 8 compatible Leather Ground T20 matches spaced 8 days apart so each 7d rolling window stays isolated
    const sleepHrs = [5.0, 5.5, 6.0, 6.5, 7.0, 7.5, 8.0, 8.5];
    const prevDayPhysLoads = [720, 660, 540, 480, 360, 240, 180, 120]; // Higher prior load -> higher bowling economy!
    const cricketNetRpes = [4, 5, 6, 7, 7, 8, 9, 9];

    for (let i = 0; i < 8; i++) {
      const mDate = addDays(baseDate, i * 8 + 3); // Disjoint 7-day rolling windows (day 3, 11, 19, ...)
      const prevDate = addDays(mDate, -1); // Day before match
      const netDate = addDays(mDate, -2); // Two days before match (within 7d cricket window)
      const mId = `m-${i}`;

      matches.push({
        ...baseMeta(),
        id: mId,
        date: mDate,
        startTime: null,
        opponent: `Opp-${i}`,
        format: 'T20',
        venue: 'Oval',
        matchType: 'League',
        result: 'WON',
        notes: null,
        energyRating: null,
        fatigueRating: null,
        confidenceRating: null,
        matchIntensity: 7,
        ownTeamName: 'ELEVN',
        ballType: 'LEATHER',
        customBallType: null,
        pitchType: 'TURF',
        matchOvers: 20,
        matchEnvironment: 'GROUND',
      });

      // Planted Batting SR directly rising with sleepHrs (~ 70 + 12 * sleep)
      const balls = 25;
      const runs = Math.round(((70 + 12 * sleepHrs[i]) / 100) * balls);
      battingPerformances.push({
        ...baseMeta(),
        id: `bat-${i}`,
        matchId: mId,
        date: mDate,
        runs,
        balls,
        fours: Math.min(6, Math.floor(runs / 8)),
        sixes: 1,
        battingPosition: 3,
        dismissal: 'Caught',
      });

      // Planted Bowling Economy inversely rising with prevDayPhysLoad (~ 4.5 + load / 160)
      const runsConceded = Math.round(4 * (4.5 + prevDayPhysLoads[i] / 160));
      bowlingPerformances.push({
        ...baseMeta(),
        id: `bowl-${i}`,
        matchId: mId,
        date: mDate,
        overs: 4,
        runsConceded,
        wickets: 2,
        maidens: 0,
        wides: 0,
        noBalls: 0,
      });

      sleepRecords.push({
        ...baseMeta(),
        id: `sl-${mDate}`,
        date: mDate,
        durationHours: sleepHrs[i],
        quality: Math.min(5, Math.max(1, Math.round(sleepHrs[i] / 2))),
        bedtime: null,
        wakeTime: null,
        deepSleepMinutes: null,
        remSleepMinutes: null,
        lightSleepMinutes: null,
        sleepEfficiencyPct: null,
        sleepScore: null,
        notes: null,
      });

      // Physical session on prevDate (60 min * rpe = prevDayPhysLoads[i])
      const rpePrev = Math.round(prevDayPhysLoads[i] / 60);
      const physId = `phys-${i}`;
      physicalTraining.push({
        ...baseMeta(),
        id: physId,
        sessionId: physId,
        goalId: null,
        date: prevDate,
        modality: 'conditioning',
        durationMinutes: 60,
        intensity: 'Moderate',
        rpe: rpePrev,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: null,
      });
      activitySessions.push({
        ...baseMeta(),
        id: physId,
        date: prevDate,
        startTime: '08:00',
        durationMinutes: 60,
        activityType: 'conditioning',
        trainingDomain: 'PHYSICAL',
        intensity: 'Moderate',
        rpe: rpePrev,
        notes: null,
      });

      // Recovery on netDate: fatigue strongly correlates positively with cricketNetRpes[i] (r ~ 1.0)
      const morningFatigue = cricketNetRpes[i];
      recoveryRecords.push({
        ...baseMeta(),
        id: `rec-${netDate}`,
        date: netDate,
        energy: 11 - morningFatigue,
        fatigue: morningFatigue,
        soreness: morningFatigue,
        stress: 3,
        restingHrBpm: null,
        hrvMs: null,
        readinessScore: null,
        spo2Pct: null,
        notes: null,
      });
      // Next-day recovery on prevDate + 1 (= mDate) tracks prevDayPhysLoads[i]
      recoveryRecords.push({
        ...baseMeta(),
        id: `rec-${mDate}`,
        date: mDate,
        energy: 7,
        fatigue: Math.max(1, Math.min(10, Math.round(prevDayPhysLoads[i] / 90))),
        soreness: 4,
        stress: 3,
        restingHrBpm: null,
        hrvMs: null,
        readinessScore: null,
        spo2Pct: null,
        notes: null,
      });

      const netId = `net-${i}`;
      cricketSkillTraining.push({
        ...baseMeta(),
        id: netId,
        sessionId: netId,
        goalId: null,
        date: netDate,
        skillType: 'batting',
        drillFocus: 'Range hitting',
        durationMinutes: 60,
        rpe: cricketNetRpes[i],
        ballsFaced: 100,
        oversBowled: null,
        catchesTaken: null,
        qualityRating: 7,
        ballType: 'LEATHER',
        customBallType: null,
        pitchType: 'TURF',
        matchEnvironment: 'GROUND',
        format: 'T20',
        targetOvers: 20,
        notes: null,
      });
      activitySessions.push({
        ...baseMeta(),
        id: netId,
        date: netDate,
        startTime: '16:00',
        durationMinutes: 60,
        activityType: 'batting',
        trainingDomain: 'CRICKET_SKILL',
        intensity: 'High',
        rpe: cricketNetRpes[i],
        notes: null,
      });
    }

    // Add an unrated training session to verify unrated RPE exclusion without fabricating load
    activitySessions.push({
      ...baseMeta(),
      id: 'unrated-sess',
      date: addDays(baseDate, 72),
      startTime: '10:00',
      durationMinutes: 45,
      activityType: 'gym',
      trainingDomain: 'PHYSICAL',
      intensity: 'Moderate',
      rpe: null,
      notes: null,
    });

    // Add 3 incompatible Tennis Box/Turf matches (< minRequiredSampleSize=5) -> must report inadequateSample!
    for (let j = 0; j < 3; j++) {
      const mDate = addDays(baseDate, 2 + j * 4);
      const mId = `m-ten-${j}`;
      matches.push({
        ...baseMeta(),
        id: mId,
        date: mDate,
        startTime: null,
        opponent: `Box-${j}`,
        format: 'LIMITED_OVERS',
        venue: 'Turf',
        matchType: 'Friendly',
        result: 'WON',
        notes: null,
        energyRating: null,
        fatigueRating: null,
        confidenceRating: null,
        matchIntensity: 6,
        ownTeamName: 'Box XI',
        ballType: 'TENNIS',
        customBallType: null,
        pitchType: 'ASTROTURF',
        matchOvers: 6,
        matchEnvironment: 'BOX_TURF',
      });
      battingPerformances.push({
        ...baseMeta(),
        id: `bat-ten-${j}`,
        matchId: mId,
        date: mDate,
        runs: 30,
        balls: 15,
        fours: 3,
        sixes: 2,
        battingPosition: 1,
        dismissal: 'Not Out',
      });
    }

    const report = computePerformanceRelationships(
      {
        matches,
        battingPerformances,
        bowlingPerformances,
        activitySessions,
        cricketSkillTraining,
        physicalTraining,
        sleepRecords,
        recoveryRecords,
      },
      { referenceDate: '2026-05-01' }
    );

    // Separated contexts preserved
    assert.equal(report.cricketContextIsolation.mixedContextsPrevented, true);
    assert.equal(report.cricketContextIsolation.contextsEvaluated, 2);

    // 1. Sleep -> Batting SR (Leather T20)
    const sleepSr = report.relationships.find(
      r => r.id.startsWith('sleep_duration_vs_batting_sr@LEATHER')
    )!;
    assert.equal(sleepSr.adequateSample, true);
    assert.equal(sleepSr.numberOfRecords, 8);
    assert.ok((sleepSr.statistics?.pearson?.r ?? 0) > 0.95);
    assert.ok((sleepSr.statistics?.regression?.slope ?? 0) > 10);
    assert.ok((sleepSr.statistics?.pearson?.pValue ?? 1) < 0.01);
    assert.ok(sleepSr.conclusion.includes('Does not imply causation'));

    // 2. Previous Day Training Load -> Bowling Economy (lag = 1)
    const prevLoadEcon = report.relationships.find(
      r => r.id.startsWith('prev_day_training_load_vs_bowling_economy@LEATHER')
    )!;
    assert.equal(prevLoadEcon.adequateSample, true);
    assert.equal(prevLoadEcon.lagDays, 1);
    assert.ok((prevLoadEcon.statistics?.pearson?.r ?? 0) > 0.95);

    // 3. Accumulated 7d Cricket Load -> Batting SR
    const accCricket = report.relationships.find(
      r => r.id.startsWith('accumulated_cricket_load_vs_batting_sr@LEATHER')
    )!;
    assert.equal(accCricket.adequateSample, true);
    assert.ok((accCricket.statistics?.spearman?.r ?? 0) > 0.9);

    // 4. Physical Training Load -> Bowling Economy
    const physBowl = report.relationships.find(
      r => r.id.startsWith('physical_training_load_vs_bowling_economy@LEATHER')
    )!;
    assert.equal(physBowl.adequateSample, true);
    assert.ok((physBowl.statistics?.pearson?.r ?? 0) > 0.9);

    // 5. Morning Fatigue -> Training RPE (+ unrated excluded check)
    const fatRpe = report.relationships.find(r => r.id === 'recovery_fatigue_vs_training_rpe')!;
    assert.equal(fatRpe.adequateSample, true);
    assert.ok((fatRpe.statistics?.pearson?.r ?? 0) > 0.9);
    assert.equal(fatRpe.missingData.excludedUnratedLoadCount, 1);

    // 6. Lagged Physical Load -> Next-Day Fatigue
    const lagFat = report.relationships.find(r => r.id === 'lagged_physical_load_vs_next_day_fatigue')!;
    assert.equal(lagFat.adequateSample, true);
    assert.ok((lagFat.statistics?.pearson?.r ?? 0) > 0.9);

    // 7. Inadequate sample size suppression on the 3-match Tennis context
    const smallTennis = report.relationships.find(
      r => r.id.startsWith('sleep_duration_vs_batting_sr@TENNIS')
    )!;
    assert.equal(smallTennis.adequateSample, false);
    assert.equal(smallTennis.statistics, null);
    assert.ok(smallTennis.conclusion.includes('no statistical conclusion drawn'));
  });
});

describe('DB Integration & REST Endpoints (/api/analytics/relationships, /comparable-sessions)', () => {
  it('queries DB-backed services cleanly with TEST rejection and validates API query inputs', async () => {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    sqlite.prepare(`INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name) VALUES (?, 'REAL', 'manual', 'active', ?, ?, ?)`).run('ath-real', NOW, NOW, 'Player One');
    sqlite.prepare(`INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result) VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('m-one', 'ath-real', NOW, NOW, '2026-04-15', 'Rivals', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Arena', 'WON');

    const comp = await getComparableSessionsForMatch({
      athleteId: 'ath-real',
      dataClass: 'REAL',
      matchId: 'm-one',
      db,
    });
    assert.equal(comp.result.comparableMatches.length, 0);
    assert.equal(comp.result.knnValidation.knnApplied, false);

    const rel = await getPerformanceRelationships({
      athleteId: 'ath-real',
      dataClass: 'REAL',
      db,
    });
    assert.equal(rel.report.adequateRelationshipsCount, 0);

    // API query guards (authenticated session)
    const auth = setupIsolatedTestAuthDb('rel-api');
    try {
      const missingId = await getComparableApi(
        new NextRequest('http://localhost:3000/api/analytics/comparable-sessions', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(missingId.status, 400);

      const badK = await getComparableApi(
        new NextRequest('http://localhost:3000/api/analytics/comparable-sessions?matchId=m1&k=99', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badK.status, 400);

      const blockedTestRel = await getRelationshipsApi(
        new NextRequest('http://localhost:3000/api/analytics/relationships?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(blockedTestRel.status, 403);

      const badMinRel = await getRelationshipsApi(
        new NextRequest('http://localhost:3000/api/analytics/relationships?minSamples=1', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badMinRel.status, 400);
    } finally {
      auth.cleanup();
    }
  });
});
