import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { DEMO_ATHLETE_ID, REAL_ATHLETE_ID } from '@/lib/environment-constants';
import type { AnalyticsDb } from '@/services/analytics';
import {
  captureLongitudinalSnapshot,
  classifyLongitudinalTrend,
  computeBaselineEvolution,
  computeLongitudinalAthleteState,
  computeSeriesConsistency,
  getLongitudinalAthleteModel,
  listLongitudinalSnapshots,
  LONGITUDINAL_MODEL_VERSION,
  saveDevelopmentPhaseNote,
  scopeRecordsToEffectiveDate,
  type LongitudinalSourceInput,
} from '@/services/longitudinal';
import {
  enqueueBackgroundJob,
  executeIntelligenceChatTurn,
  processQueuedIntelligenceJobs,
  retrieveFreshQuestionEvidence,
  retryFailedIntelligenceJob,
  type IntelligenceContext,
} from '@/services/intelligence';
import { generateSyntheticMLScenario } from '@/services/ml';
import { loadWorkspace } from '@/services/reporting/workspace';
import { GET as longitudinalGet, POST as longitudinalPost } from '@/app/api/longitudinal/route';
import { AthleteDevelopmentPanel } from '@/components/longitudinal/AthleteDevelopmentPanel';
import { TimelineClient } from '@/components/timeline/TimelineClient';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

(globalThis as unknown as { React: typeof React }).React = React;

function buildEmptySource(overrides?: Partial<LongitudinalSourceInput>): LongitudinalSourceInput {
  return {
    athleteId: 'ath-long-test',
    dataClass: 'REAL',
    effectiveAt: '2026-06-30',
    athlete: {
      id: 'ath-long-test',
      userId: 'user-1',
      name: 'Arjun Test',
      dateOfBirth: null,
      country: null,
      city: null,
      primarySport: 'Cricket',
      playingRole: 'Batting all-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm medium',
      preferredBattingPosition: 'Top order (1-3)',
      primaryFormatsJson: '["T20","ODI"]',
      heightCm: 178,
      weightKg: 72,
      experienceLevel: 'Club',
      teamOrAcademy: 'Test XI',
      yearsExperience: 4,
      trainingEnvironment: 'Turf',
      developmentPrioritiesJson: '["Batting development","Running speed"]',
      primaryGoalTitle: null,
      primaryGoalTargetDate: null,
      primaryGoalSummary: null,
      cricketSessionsPerWeek: 4,
      physicalSessionsPerWeek: 3,
      avgSleepHours: 7.5,
      preferredTrainingDaysJson: '[]',
      trainingAvailability: null,
      trainingLimitationNote: null,
      onboardingStatus: 'completed',
      onboardingStep: 5,
      onboardingCompletedAt: '2026-01-01T00:00:00.000Z',
      guidanceDismissed: 0,
      source: 'manual',
      dataClass: 'REAL',
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: '2026-01-01T00:00:00.000Z',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    matches: [],
    battingPerformances: [],
    bowlingPerformances: [],
    fieldingPerformances: [],
    activitySessions: [],
    cricketSkillTraining: [],
    physicalTraining: [],
    sleepRecords: [],
    recoveryRecords: [],
    nutritionRecords: [],
    goals: [],
    goalEvaluations: [],
    insights: [],
    recommendations: [],
    ...overrides,
  };
}

function makeMatch(id: string, date: string, overrides?: Partial<schema.Match>): schema.Match {
  return {
    id,
    athleteId: 'ath-long-test',
    date,
    startTime: null,
    opponent: `Opponent ${id}`,
    format: 'T20',
    venue: 'Main Ground',
    matchType: 'League',
    result: 'WON',
    notes: null,
    energyRating: 7,
    fatigueRating: 4,
    confidenceRating: 7,
    matchIntensity: 8,
    ownTeamName: 'Test XI',
    ballType: 'LEATHER',
    customBallType: null,
    pitchType: 'TURF',
    matchOvers: 20,
    matchEnvironment: 'GROUND',
    source: 'manual',
    dataClass: 'REAL',
    measurementUnits: '{}',
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: `${date}T12:00:00.000Z`,
    createdAt: `${date}T12:00:00.000Z`,
    updatedAt: `${date}T12:00:00.000Z`,
    ...overrides,
  };
}

function makeBat(id: string, matchId: string, date: string, runs: number, balls: number, overrides?: Partial<schema.BattingPerformance>): schema.BattingPerformance {
  return {
    id,
    matchId,
    athleteId: 'ath-long-test',
    date,
    runs,
    balls,
    fours: Math.floor(runs / 8),
    sixes: Math.floor(runs / 25),
    battingPosition: 3,
    dismissal: 'Caught',
    source: 'manual',
    dataClass: 'REAL',
    measurementUnits: '{}',
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: `${date}T14:00:00.000Z`,
    createdAt: `${date}T14:00:00.000Z`,
    updatedAt: `${date}T14:00:00.000Z`,
    ...overrides,
  };
}

function makeBowl(id: string, matchId: string, date: string, overs: number, runsConceded: number, wickets: number, overrides?: Partial<schema.BowlingPerformance>): schema.BowlingPerformance {
  return {
    id,
    matchId,
    athleteId: 'ath-long-test',
    date,
    overs,
    runsConceded,
    wickets,
    maidens: 0,
    wides: 1,
    noBalls: 0,
    source: 'manual',
    dataClass: 'REAL',
    measurementUnits: '{}',
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: `${date}T15:00:00.000Z`,
    createdAt: `${date}T15:00:00.000Z`,
    updatedAt: `${date}T15:00:00.000Z`,
    ...overrides,
  };
}

function makeSession(
  id: string,
  date: string,
  domain: 'CRICKET_SKILL' | 'PHYSICAL' | 'RECOVERY',
  activityType: string,
  durationMinutes: number,
  rpe: number | null
): schema.ActivitySession {
  return {
    id,
    athleteId: 'ath-long-test',
    date,
    startTime: null,
    durationMinutes,
    activityType,
    trainingDomain: domain,
    intensity: 'moderate',
    rpe,
    notes: null,
    source: 'manual',
    dataClass: 'REAL',
    measurementUnits: '{}',
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: `${date}T10:00:00.000Z`,
    createdAt: `${date}T10:00:00.000Z`,
    updatedAt: `${date}T10:00:00.000Z`,
  };
}

describe('Prompt 42 — Longitudinal Athlete Modelling & Development Intelligence', () => {
  it('enforces ownership, dataClass isolation (blocking TEST), active status, and zero future leakage', () => {
    assert.throws(() =>
      scopeRecordsToEffectiveDate(
        buildEmptySource({ dataClass: 'TEST' as unknown as 'REAL' })
      )
    );

    const earlyMatch = makeMatch('m-early-1', '2026-02-10');
    const secondEarlyMatch = makeMatch('m-early-2', '2026-03-15');
    const futureMatch = makeMatch('m-future', '2026-06-20'); // After effectiveAt = 2026-04-01
    const otherAthleteMatch = makeMatch('m-other', '2026-02-12', { athleteId: 'someone-else' });
    const archivedMatch = makeMatch('m-arch', '2026-02-15', { recordStatus: 'archived' });
    const demoMatch = makeMatch('m-demo', '2026-02-18', { dataClass: 'DEMO' });

    const stateAtApr1 = computeLongitudinalAthleteState(
      buildEmptySource({
        effectiveAt: '2026-04-01',
        matches: [earlyMatch, secondEarlyMatch, futureMatch, otherAthleteMatch, archivedMatch, demoMatch],
        battingPerformances: [
          makeBat('b-1', 'm-early-1', '2026-02-10', 30, 25),
          makeBat('b-2', 'm-early-2', '2026-03-15', 42, 30),
          makeBat('b-fut', 'm-future', '2026-06-20', 180, 75),
          makeBat('b-other', 'm-other', '2026-02-12', 110, 50, { athleteId: 'someone-else' }),
          makeBat('b-arch', 'm-arch', '2026-02-15', 140, 60, { recordStatus: 'archived' }),
          makeBat('b-demo', 'm-demo', '2026-02-18', 150, 60, { dataClass: 'DEMO' }),
        ],
        sleepRecords: [
          {
            id: 'sl-1',
            athleteId: 'ath-long-test',
            date: '2026-03-31',
            bedtime: '22:30',
            wakeTime: '06:30',
            durationHours: 8.0,
            quality: 4,
            source: 'manual',
            dataClass: 'REAL',
            measurementUnits: '{}',
            recordStatus: 'active',
            externalId: null,
            sourceSyncedAt: null,
            sourceMetadata: null,
            recordedAt: '2026-03-31T08:00:00.000Z',
            createdAt: '2026-03-31T08:00:00.000Z',
            updatedAt: '2026-03-31T08:00:00.000Z',
          } as schema.SleepRecord,
          {
            id: 'sl-fut',
            athleteId: 'ath-long-test',
            date: '2026-05-01',
            bedtime: '02:00',
            wakeTime: '05:00',
            durationHours: 3.0,
            quality: 1,
            source: 'manual',
            dataClass: 'REAL',
            measurementUnits: '{}',
            recordStatus: 'active',
            externalId: null,
            sourceSyncedAt: null,
            sourceMetadata: null,
            recordedAt: '2026-05-01T08:00:00.000Z',
            createdAt: '2026-05-01T08:00:00.000Z',
            updatedAt: '2026-05-01T08:00:00.000Z',
          } as schema.SleepRecord,
        ],
      })
    );

    assert.equal(stateAtApr1.modelVersion, LONGITUDINAL_MODEL_VERSION);
    assert.equal(stateAtApr1.timescales.all.contributingMatches, 2);
    assert.equal(stateAtApr1.timescales.all.summaryMetrics.battingRuns, 72); // 30 + 42 only
    assert.equal(stateAtApr1.timescales.all.contributingSleepLogs, 1);
    assert.equal(stateAtApr1.timescales.all.summaryMetrics.meanSleepHours, 8.0);
    // Zero synthetic combined athlete rating exists on the longitudinal state
    assert.equal((stateAtApr1 as unknown as Record<string, unknown>).overallAthleteScore, undefined);
    // Highest PB respects cutoff: 42 off 30b, NOT future 180 or DEMO 150
    const highScorePb = stateAtApr1.personalBests.find((p) => p.metric === 'highest_batting_score');
    assert.equal(highScorePb?.value, 42);
  });

  it('distinguishes empty/sparse athletes from trend-eligible athletes and validates multi-timescale bounds', () => {
    const emptyState = computeLongitudinalAthleteState(buildEmptySource({ effectiveAt: '2026-06-30' }));
    assert.equal(emptyState.coverageMatrix.find((c) => c.dimension === 'batting')?.capabilityLevel, 'no_data');
    assert.equal(emptyState.timescales['90d'].calendarDays, 90);
    assert.equal(emptyState.timescales['90d'].startDate, '2026-04-02');
    assert.equal(emptyState.timescales['90d'].endDate, '2026-06-30');
    assert.equal(emptyState.timescales['7d'].calendarDays, 7);
    assert.equal(emptyState.timescales['7d'].contributingMatches, 0);
    assert.equal(emptyState.personalBests.length, 0);
    assert.ok(emptyState.limitations.length > 0);

    const twoMatches = computeLongitudinalAthleteState(
      buildEmptySource({
        effectiveAt: '2026-06-30',
        matches: [makeMatch('m1', '2026-05-01'), makeMatch('m2', '2026-06-28')],
        battingPerformances: [
          makeBat('b1', 'm1', '2026-05-01', 15, 20),
          makeBat('b2', 'm2', '2026-06-28', 60, 40),
        ],
      })
    );
    assert.equal(twoMatches.coverageMatrix.find((c) => c.dimension === 'batting')?.capabilityLevel, 'limited_observations');
    // Must not claim an established trend from only 2 observations
    const runsMetric = twoMatches.cricketMetrics.find((m) => m.metricId.includes('runs_per_innings'));
    assert.equal(runsMetric?.trend, 'insufficient_evidence');
  });

  it('computes independent consistency (SD/MAD/IQR), guarded CV, polarity-aware trends, and baseline evolution', () => {
    // Hand check: [10, 12, 14, 16, 18, 20] -> mean=15, median=15, abs deviations from 15: [5,3,1,1,3,5] -> MAD=3, IQR=Q3(18)-Q1(12)=6
    const cons = computeSeriesConsistency([
      { date: '2026-01-01', value: 10 },
      { date: '2026-01-08', value: 12 },
      { date: '2026-01-15', value: 14 },
      { date: '2026-01-22', value: 16 },
      { date: '2026-01-29', value: 18 },
      { date: '2026-02-05', value: 20 },
    ]);
    assert.equal(cons.mean, 15);
    assert.equal(cons.median, 15);
    assert.equal(cons.mad, 3);
    assert.ok(cons.iqr !== null && cons.iqr >= 4 && cons.iqr <= 6);

    // Near-zero mean must suppress CV to avoid division blowup
    const zeroCons = computeSeriesConsistency([
      { date: '2026-01-01', value: 0 },
      { date: '2026-01-02', value: 0 },
      { date: '2026-01-03', value: 0.05 },
      { date: '2026-01-04', value: -0.04 },
    ]);
    assert.equal(zeroCons.cvPct, null);

    // Polarity-aware trends:
    // Bowling economy RISING (4.2 -> 8.1) is DECLINING performance!
    const risingEcon = classifyLongitudinalTrend(
      [
        { date: '2026-01-01', value: 4.2 },
        { date: '2026-01-15', value: 4.6 },
        { date: '2026-02-01', value: 5.1 },
        { date: '2026-02-15', value: 6.4 },
        { date: '2026-03-01', value: 7.5 },
        { date: '2026-03-15', value: 8.1 },
      ],
      { higherIsBetter: false, unit: 'runs/over' }
    );
    assert.equal(risingEcon.trend, 'declining');

    // Sprint time FALLING (12.8 -> 11.4s) is IMPROVING performance!
    const fasterSprints = classifyLongitudinalTrend(
      [
        { date: '2026-01-01', value: 12.8 },
        { date: '2026-01-15', value: 12.5 },
        { date: '2026-02-01', value: 12.1 },
        { date: '2026-02-15', value: 11.9 },
        { date: '2026-03-01', value: 11.6 },
        { date: '2026-03-15', value: 11.4 },
      ],
      { higherIsBetter: false, unit: 's' }
    );
    assert.equal(fasterSprints.trend, 'improving');

    // Neutral volume increase is NOT classified as improving/declining ability
    const volumeTrend = classifyLongitudinalTrend(
      [
        { date: '2026-01-01', value: 300 },
        { date: '2026-01-15', value: 380 },
        { date: '2026-02-01', value: 460 },
        { date: '2026-02-15', value: 540 },
        { date: '2026-03-01', value: 620 },
        { date: '2026-03-15', value: 700 },
      ],
      { higherIsBetter: null, unit: 'min' }
    );
    assert.equal(volumeTrend.trend, 'relatively_stable');

    // Baseline Evolution across chronological epochs (2026-01..02 avg 20 vs 2026-04..05 avg 48)
    const evoDates = ['2026-01-05', '2026-01-19', '2026-02-02', '2026-02-16', '2026-04-05', '2026-04-19', '2026-05-03', '2026-05-17'];
    const evoVals = [18, 22, 20, 20, 44, 48, 50, 50];
    const evoScoped = scopeRecordsToEffectiveDate(
      buildEmptySource({
        effectiveAt: '2026-05-30',
        matches: evoDates.map((d, idx) => makeMatch(`m-evo-${idx}`, d)),
        battingPerformances: evoDates.map((d, idx) => makeBat(`b-evo-${idx}`, `m-evo-${idx}`, d, evoVals[idx], 30)),
      })
    );
    const evoList = computeBaselineEvolution(evoScoped);
    const runsEvo = evoList.find((e) => e.metricId === 'cricket:batting_runs');
    assert.ok(runsEvo !== undefined);
    assert.equal(runsEvo!.earliestValue, 20);
    assert.equal(runsEvo!.latestValue, 48);
    assert.equal(runsEvo!.meaningfulShift, true);
    assert.equal(runsEvo!.absoluteChange, 28);
  });

  it('enforces contextual eligibility for PBs and separates incompatible match/bowling contexts during role transitions', () => {
    const matches: schema.Match[] = [];
    const bats: schema.BattingPerformance[] = [];
    const bowls: schema.BowlingPerformance[] = [];

    // Early 5 Leather Ground T20 matches: mostly bowling spells
    for (let i = 0; i < 5; i++) {
      const mId = `m-early-${i}`;
      const d = `2026-01-${String(5 + i * 5).padStart(2, '0')}`;
      matches.push(makeMatch(mId, d, { format: 'T20', ballType: 'LEATHER', matchEnvironment: 'GROUND', pitchType: 'TURF' }));
      // First match: 2-ball cameo 6 runs (SR=300!) and 0.2 overs bowling 0/0 (econ=0.0!) -> BOTH MUST NOT win rate PBs!
      bats.push(makeBat(`bat-${mId}`, mId, d, i === 0 ? 6 : 18 + i * 2, i === 0 ? 2 : 16));
      bowls.push(makeBowl(`bwl-${mId}`, mId, d, i === 0 ? 0.2 : 4.0, i === 0 ? 0 : 18, 2));
    }

    // Recent 5 Tennis Box matches: heavier batting scores + short runs
    for (let i = 0; i < 5; i++) {
      const mId = `m-rec-${i}`;
      const d = `2026-05-${String(5 + i * 5).padStart(2, '0')}`;
      matches.push(makeMatch(mId, d, { format: 'T20', ballType: 'TENNIS', matchEnvironment: 'BOX_TURF', pitchType: 'ASTROTURF' }));
      bats.push(makeBat(`bat-${mId}`, mId, d, 38 + i * 4, 20)); // SR = 190..270 with >= 15 balls
    }

    const physical: schema.PhysicalTraining[] = [
      // Short 100m sprint MUST NOT enter >= 500m fastest running pace PB
      {
        id: 'phys-sprint-100',
        sessionId: 'sess-sprint',
        athleteId: 'ath-long-test',
        goalId: null,
        date: '2026-05-10',
        modality: 'running',
        durationMinutes: 1,
        intensity: 'high',
        rpe: 9,
        distanceMeters: 100,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: null,
        source: 'manual',
        dataClass: 'REAL',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: '2026-05-10T10:00:00.000Z',
        createdAt: '2026-05-10T10:00:00.000Z',
        updatedAt: '2026-05-10T10:00:00.000Z',
      },
      {
        id: 'phys-run-5k',
        sessionId: 'sess-5k',
        athleteId: 'ath-long-test',
        goalId: null,
        date: '2026-05-12',
        modality: 'running',
        durationMinutes: 25,
        intensity: 'moderate',
        rpe: 7,
        distanceMeters: 5000,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: null,
        source: 'manual',
        dataClass: 'REAL',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: '2026-05-12T10:00:00.000Z',
        createdAt: '2026-05-12T10:00:00.000Z',
        updatedAt: '2026-05-12T10:00:00.000Z',
      },
    ];

    const state = computeLongitudinalAthleteState(
      buildEmptySource({
        effectiveAt: '2026-05-30',
        matches,
        battingPerformances: bats,
        bowlingPerformances: bowls,
        physicalTraining: physical,
        activitySessions: [
          makeSession('sess-sprint', '2026-05-10', 'PHYSICAL', 'running', 1, 9),
          makeSession('sess-5k', '2026-05-12', 'PHYSICAL', 'running', 25, 7),
        ],
      })
    );

    // Declared profile role must NEVER be silently overwritten
    assert.equal(state.roleEvolution.declared.playingRole, 'Batting all-rounder');
    // Incompatible contexts separated with explicit warning
    assert.ok(state.roleEvolution.incompatibleContextWarnings.length >= 1);
    assert.ok(state.identity.activeContextsCount >= 2);
    // Personal Bests honor strict eligibility bounds
    const srPb = state.personalBests.find((p) => p.metric === 'highest_batting_strike_rate');
    assert.ok(srPb && srPb.value < 300, '2-ball 300 SR cameo must be excluded');
    const econPb = state.personalBests.find((p) => p.metric === 'lowest_bowling_economy');
    assert.equal(econPb?.value, 4.5); // 18 runs / 4.0 overs = 4.50, ignoring 0.2-over 0.0 spell
    const pacePb = state.personalBests.find((p) => p.metric === 'fastest_running_pace');
    assert.equal(pacePb?.value, 5); // 25 min / 5.0 km = 5.0 min/km, ignoring 100m sprint
  });

  it('detects goal-training under-allocation and preserves missing nutrition days without zero-filling', () => {
    const goal: schema.AthleteGoal = {
      id: 'goal-bat-1',
      athleteId: 'ath-long-test',
      date: '2026-04-01',
      startDate: '2026-04-01',
      title: 'Improve Batting Strike Rate',
      description: 'Score faster in powerplay overs',
      domain: 'batting',
      category: 'batting',
      targetMetric: 'batting_strike_rate',
      unit: 'SR',
      baselineValue: 110,
      targetValue: 135,
      currentValue: 108,
      targetDate: '2026-07-01',
      goalStatus: 'active',
      progressStatus: 'needs_attention',
      priority: 'high',
      improvementDirection: 'higher_is_better',
      isNumeric: true,
      dateRangeStart: null,
      dateRangeEnd: null,
      dataSourceLabel: 'Batting Logs',
      notes: null,
      lastProgressAt: '2026-05-15',
      relevantMetricsJson: '["batting_strike_rate"]',
      achievedAt: null,
      achievedEvidenceJson: null,
      ballType: 'LEATHER',
      pitchType: 'TURF',
      matchEnvironment: 'GROUND',
      format: 'T20',
      targetOvers: null,
      source: 'manual',
      dataClass: 'REAL',
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: '2026-04-01T10:00:00.000Z',
      createdAt: '2026-04-01T10:00:00.000Z',
      updatedAt: '2026-05-15T10:00:00.000Z',
    };

    const sessions = [
      makeSession('s-gym-1', '2026-04-10', 'PHYSICAL', 'gym', 60, 7),
      makeSession('s-gym-2', '2026-04-17', 'PHYSICAL', 'gym', 60, 8),
      makeSession('s-gym-3', '2026-05-01', 'PHYSICAL', 'gym', 60, null), // unrated!
    ];

    const nutRows: schema.NutritionRecord[] = [
      {
        id: 'nut-1',
        athleteId: 'ath-long-test',
        date: '2026-05-10',
        mealType: 'daily_summary',
        calories: 2400,
        proteinG: 130,
        carbohydratesG: 280,
        fatG: 70,
        fiberG: null,
        waterMl: 3000,
        notes: null,
        source: 'manual',
        dataClass: 'REAL',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: '2026-05-10T20:00:00.000Z',
        createdAt: '2026-05-10T20:00:00.000Z',
        updatedAt: '2026-05-10T20:00:00.000Z',
      },
    ];

    const state = computeLongitudinalAthleteState(
      buildEmptySource({
        effectiveAt: '2026-05-20',
        activitySessions: sessions,
        nutritionRecords: nutRows,
        goals: [goal],
        goalEvaluations: [
          {
            id: goal.id,
            athleteId: goal.athleteId,
            title: goal.title,
            description: goal.description,
            domain: goal.domain,
            category: 'batting',
            categoryLabel: 'Batting',
            categoryGroup: 'cricket',
            measurableBasis: 'Match strike rate',
            targetMetric: 'batting_strike_rate',
            unit: 'SR',
            baselineValue: 110,
            currentValue: 108,
            targetValue: 135,
            startDate: '2026-04-01',
            targetDate: '2026-07-01',
            dateRangeStart: null,
            dateRangeEnd: null,
            goalStatus: 'active',
            progressStatus: 'needs_attention',
            progressStatusLabel: 'At Risk',
            priority: 'high',
            improvementDirection: 'higher_is_better',
            isNumeric: true,
            progressPercent: 0,
            dataSourceLabel: 'Batting Logs',
            relevantMetrics: ['batting_strike_rate'],
            notes: null,
            verifiedSampleCount: 1,
            confidenceLevel: 'low',
            progressHistory: [],
            progressOverTime: [],
            trainingCompleted: {
              sessionsCount: 0,
              totalMinutes: 0,
              totalLoad: null,
              activityTypes: [],
              recentSessions: [],
            },
            performanceChanges: {
              deltaFromBaseline: -2,
              deltaFromTarget: -27,
              percentChangeFromBaseline: -1.8,
              directionLabel: 'declining',
            },
            consistency: {
              weeksElapsed: 6,
              activeWeeksCount: 0,
              weeklyConsistencyPct: 0,
              targetAdherenceHits: 0,
              targetAdherenceTotal: 1,
            },
            relevantEvidence: {
              linkedInsightsCount: 0,
              linkedRecommendationsCount: 0,
              highlights: [],
              limitations: [],
            },
            achievementCheck: {
              eligible: false,
              reason: 'Target not met',
              verifiedAtValue: 108,
              verifiedSampleCount: 1,
            },
            relatedMatches: {
              totalCount: 0,
              explicitlyLinkedCount: 0,
              recentMatches: [],
            },
            suggestedAdjustment: 'Log batting sessions and T20 matches.',
          } as unknown as import('@/services/goals/goal-monitor').GoalEvaluationDTO,
        ],
      })
    );

    // Goal alignment identifies under-allocation & requires athlete confirmation (never modifies goal)
    assert.equal(state.goalsSummary.alignment.length, 1);
    assert.equal(state.goalsSummary.alignment[0].alignmentStatus, 'under_allocated');
    assert.equal(state.goalsSummary.alignment[0].requiresAthleteConfirmation, true);
    assert.ok(state.developmentOpportunities.some((o) => o.relatedGoalId === 'goal-bat-1'));
    // 30-day training profile counts only 2026-05-01 (60 min, unrated), while 90d timescale includes all 180 min
    assert.equal(state.skillAndTrainingProfile.totalDurationMinutes, 60);
    assert.equal(state.skillAndTrainingProfile.unratedSessionsCount, 1);
    assert.equal(state.timescales['90d'].summaryMetrics.trainingDurationMinutes, 180);
    // 1 logged nutrition day out of 30d window -> 3.3% completeness, mean protein uses recorded 130g (NOT zero-filled)
    assert.equal(state.recoveryAndNutritionProfile.nutrition.loggedDays, 1);
    assert.equal(state.recoveryAndNutritionProfile.nutrition.meanProteinG, 130);
    assert.ok(state.recoveryAndNutritionProfile.nutrition.loggingCompletenessPct < 5);
  });

  it('supports as-known snapshots vs retrospective reconstruction after record edits, phase notes, and longitudinal_refresh queue jobs', async () => {
    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema }) as unknown as AnalyticsDb;

    db.insert(schema.athletes)
      .values({
        id: 'ath-snap',
        name: 'Snapshot Athlete',
        playingRole: 'Batter',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      })
      .run();

    const scen = generateSyntheticMLScenario('improving_trend', { seed: 42, count: 10 });
    for (const m of scen.matches) {
      db.insert(schema.matches).values({ ...m, athleteId: 'ath-snap', dataClass: 'REAL' }).run();
    }
    for (const b of scen.battingPerformances) {
      db.insert(schema.battingPerformances).values({ ...b, athleteId: 'ath-snap', dataClass: 'REAL' }).run();
    }
    for (const s of scen.activitySessions) {
      db.insert(schema.activitySessions).values({ ...s, athleteId: 'ath-snap', dataClass: 'REAL' }).run();
    }

    const latestMatchDate = scen.matches[scen.matches.length - 1].date;
    const cap = captureLongitudinalSnapshot({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      reason: 'milestone_check',
      db,
      sqlite,
    });
    assert.equal(cap.deduped, false);

    // Watermark deduplication returns existing snapshot when underlying data did not change
    const capDup = captureLongitudinalSnapshot({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      db,
      sqlite,
    });
    assert.equal(capDup.deduped, true);

    const originalBat = scen.battingPerformances[0];
    const asKnownBefore = getLongitudinalAthleteModel({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      mode: 'as_known_snapshot',
      db,
      sqlite,
    });

    // Mutate historical batting record
    sqlite.prepare('UPDATE batting_performances SET runs = 199 WHERE id = ?').run(originalBat.id);

    const asKnownPreserved = getLongitudinalAthleteModel({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      mode: 'as_known_snapshot',
      db,
      sqlite,
    });
    const retrospectiveUpdated = getLongitudinalAthleteModel({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      mode: 'retrospective',
      db,
      sqlite,
    });

    assert.equal(asKnownPreserved.reconstructionMode, 'as_known_snapshot');
    assert.equal(retrospectiveUpdated.reconstructionMode, 'retrospective');
    assert.equal(asKnownPreserved.timescales.all.summaryMetrics.battingRuns, asKnownBefore.timescales.all.summaryMetrics.battingRuns);
    assert.notEqual(retrospectiveUpdated.timescales.all.summaryMetrics.battingRuns, asKnownPreserved.timescales.all.summaryMetrics.battingRuns);

    // Save optional phase context note without overwriting historical raw records
    const firstPhaseId = retrospectiveUpdated.developmentPhases[0]?.id;
    assert.ok(firstPhaseId);
    saveDevelopmentPhaseNote({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      phaseId: firstPhaseId!,
      note: 'Tournament preparation block.',
      db,
      sqlite,
    });
    const withNote = getLongitudinalAthleteModel({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      effectiveAt: latestMatchDate,
      db,
      sqlite,
    });
    assert.equal(
      withNote.developmentPhases.find((p) => p.id === firstPhaseId)?.athleteContextNote,
      'Tournament preparation block.'
    );
    assert.ok(listLongitudinalSnapshots({ athleteId: 'ath-snap', dataClass: 'REAL', db }).length >= 1);

    // Background longitudinal_refresh queue job + failure/retry + Groq grounding guard
    const q1 = enqueueBackgroundJob({ jobKind: 'longitudinal_refresh', athleteId: 'ath-snap', dataClass: 'REAL', db, sqlite });
    const q2 = enqueueBackgroundJob({ jobKind: 'longitudinal_refresh', athleteId: 'ath-snap', dataClass: 'REAL', db, sqlite });
    assert.equal(q2.deduplicated, true);
    assert.equal(q2.jobId, q1.jobId);

    const failedRun = await processQueuedIntelligenceJobs({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      simulateFailure: true,
      db,
      sqlite,
    });
    assert.equal(failedRun.processed[0].lifecycleStatus, 'RETRYING');

    const retried = await retryFailedIntelligenceJob(q1.jobId, { force: true, db, sqlite });
    assert.equal(retried.status, 'completed');

    // Fresh question evidence & Groq safeguard on longitudinal prompt
    const evidence = await retrieveFreshQuestionEvidence({
      question: 'How have I developed over the last 3 months and what are my strengths?',
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      referenceDate: latestMatchDate,
      sqlite,
      db,
    });
    assert.ok(evidence.detectedIntents.includes('longitudinal_development'));
    assert.ok(evidence.longitudinalSummary?.declaredRole === 'Batter');
    assert.ok(evidence.deterministicFallbackAnswer.includes('Longitudinal Development & Trajectory'));

    let capturedPrompt = '';
    const ctxData: IntelligenceContext = {
      environment: { mode: 'real', dataClass: 'REAL' },
      athlete: { name: 'Snapshot Athlete', role: 'Batter', battingStyle: null, bowlingStyle: null, level: 'Club' },
      currentState: {
        battingSR: 130,
        battingBaseline: 120,
        battingDeviation: 10,
        bowlingEcon: null,
        bowlingBaseline: null,
        bowlingDeviation: null,
        load7d: 100,
        load28d: 300,
        acwr: 1.0,
        acwrClass: 'Moderate',
        loadTrend: 'stable',
        latestSleep: 7.5,
        sleepBaseline: 7.5,
        sleepDeviation: 0,
        latestRecoveryScore: null,
        recoveryBaseline: null,
        matchCount: 10,
        sessionCount: 10,
      },
      recentMatches: [],
      recentInsights: [],
      contextGroups: [],
    };
    const groqTurn = await executeIntelligenceChatTurn({
      athleteId: 'ath-snap',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'What are my strengths and career trajectory?' }],
      contextData: ctxData,
      persistAthleteExists: true,
      sqlite,
      db,
      groqClientOverride: {
        chat: {
          completions: {
            create: async (args) => {
              capturedPrompt = args.messages[0]?.content ?? '';
              return {
                choices: [
                  {
                    message: {
                      content: 'Your batting rating is 88/100 overall with a 75% selection probability next season.',
                    },
                  },
                ],
              };
            },
          },
        },
      },
    });
    assert.ok(capturedPrompt.includes('longitudinal'));
    assert.equal(groqTurn.hallucinationGuarded, true);
    assert.equal(groqTurn.fallbackUsed, true);
    sqlite.close();
  });

  it('serves authenticated /api/longitudinal, integrates reporting section J, and renders SSR panel & timeline filters cleanly', async () => {
    // 1. Unauthenticated API checks -> 401
    const unauthGet = await longitudinalGet(new NextRequest('http://127.0.0.1:3000/api/longitudinal'));
    assert.equal(unauthGet.status, 401);
    const unauthPost = await longitudinalPost(
      new NextRequest('http://127.0.0.1:3000/api/longitudinal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'snapshot' }),
      })
    );
    assert.equal(unauthPost.status, 401);

    // 2. Authenticated API, reporting Section J, and SSR panel
    const ctx = setupIsolatedTestAuthDb('elevn-long-api');
    try {
      const testForbidden = await longitudinalGet(
        new NextRequest('http://127.0.0.1:3000/api/longitudinal?dataClass=TEST', {
          headers: {
            cookie: ctx.cookieHeader,
          },
        })
      );
      assert.equal(testForbidden.status, 403);

      const getRes = await longitudinalGet(
        new NextRequest('http://127.0.0.1:3000/api/longitudinal?timescale=90d', {
          headers: { cookie: ctx.cookieHeader },
        })
      );
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as { success: boolean; state: ReturnType<typeof getLongitudinalAthleteModel> };
      assert.equal(getJson.success, true);
      assert.equal(getJson.state.athleteId, REAL_ATHLETE_ID);
      assert.equal(getJson.state.dataClass, 'REAL');

      const postSnap = await longitudinalPost(
        new NextRequest('http://127.0.0.1:3000/api/longitudinal', {
          method: 'POST',
          headers: {
            cookie: ctx.cookieHeader,
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ action: 'snapshot', force: true }),
        })
      );
      assert.equal(postSnap.status, 200);

      const badDatePost = await longitudinalPost(
        new NextRequest('http://127.0.0.1:3000/api/longitudinal', {
          method: 'POST',
          headers: {
            cookie: ctx.cookieHeader,
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ action: 'snapshot', effectiveAt: 'not-a-date' }),
        })
      );
      assert.equal(badDatePost.status, 400);

      // Verify Reporting Section J ('longitudinal') inside loadWorkspace
      const reportWs = await loadWorkspace(
        { view: 'reports', range: '90' },
        { athleteId: DEMO_ATHLETE_ID, dataClass: 'DEMO', mode: 'demo' }
      );
      assert.ok(!('error' in reportWs));
      if (!('error' in reportWs)) {
        const longSection = reportWs.sections.find((s) => s.key === 'longitudinal');
        assert.ok(longSection !== undefined);
        assert.equal(longSection?.reportSectionCode, 'J');
      }

      // Verify AthleteDevelopmentPanel & TimelineClient SSR markup
      const panelHtml = renderToStaticMarkup(
        React.createElement(AthleteDevelopmentPanel, {
          initialState: getJson.state,
          initialSnapshots: [],
        })
      );
      assert.ok(panelHtml.includes('Athlete Development &amp; Trajectory Intelligence'));
      assert.ok(panelHtml.includes('Capture Snapshot'));
      assert.ok(!panelHtml.includes('overallAthleteScore'));

      const timelineHtml = renderToStaticMarkup(
        React.createElement(TimelineClient, {
          initialType: 'all',
          items: [
            {
              key: 'tl-1',
              date: '2026-06-01',
              time: null,
              type: 'goals',
              categoryLabel: 'Goal Milestone',
              title: 'Goal Achieved · Strike Rate Target',
              summary: 'Confirmed achieved.',
              primaryStat: 'Athlete Confirmed',
              entryClassName: 'timeline-entry-intelligence',
            },
            {
              key: 'tl-2',
              date: '2026-06-02',
              time: null,
              type: 'intelligence',
              categoryLabel: 'Intelligence Observation',
              title: 'Baseline Lift Observed',
              summary: 'Matched-context epoch increase.',
              primaryStat: 'System Calculated',
              entryClassName: 'timeline-entry-intelligence',
            },
            {
              key: 'tl-3',
              date: '2026-06-03',
              time: null,
              type: 'physical_development',
              categoryLabel: 'Physical Development',
              title: 'Personal Best · Fastest Running Pace',
              summary: '5.0 min/km over 5.0 km.',
              primaryStat: 'System Calculated',
              entryClassName: 'timeline-entry-training',
            },
          ],
        })
      );
      assert.ok(timelineHtml.includes('Goals'));
      assert.ok(timelineHtml.includes('Intelligence'));
      assert.ok(timelineHtml.includes('Physical Dev'));
      assert.ok(timelineHtml.includes('Athlete Confirmed'));
    } finally {
      ctx.cleanup();
    }
  });
});
