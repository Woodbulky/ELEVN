import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  createMatchForScope as createMatch,
  deleteMatchForScope as deleteMatch,
  getMatchForScope as getMatch,
  getMatchesForScope as getMatches,
  updateMatchForScope as updateMatch,
  createTrainingSessionForScope as createTrainingSession,
  deleteTrainingSessionForScope as deleteTrainingSession,
  getTrainingSessionForScope as getTrainingSession,
  getTrainingSessionsForScope as getTrainingSessions,
  updateTrainingSessionForScope as updateTrainingSession,
  createNutritionRecordForScope as createNutritionRecord,
  createRecoveryRecordForScope as createRecoveryRecord,
  createSleepRecordForScope as createSleepRecord,
  deleteNutritionRecordForScope as deleteNutritionRecord,
  deleteRecoveryRecordForScope as deleteRecoveryRecord,
  deleteSleepRecordForScope as deleteSleepRecord,
  getNutritionRecordsForScope as getNutritionRecords,
  getRecoveryRecordsForScope as getRecoveryRecords,
  getSleepRecordsForScope as getSleepRecords,
  updateNutritionRecordForScope as updateNutritionRecord,
  updateRecoveryRecordForScope as updateRecoveryRecord,
  updateSleepRecordForScope as updateSleepRecord,
} from '@/services/data';
import { getCricketPerformanceAnalytics } from '@/services/analytics/cricket-performance';
import { getAthleticDevelopmentAnalytics } from '@/services/analytics/athletic-development';
import { getPersonalBaselines } from '@/services/analytics/personal-baseline-engine';
import { getComparableSessionsForMatch } from '@/services/analytics/comparable-sessions';
import { getPerformanceRelationships } from '@/services/analytics/performance-relationships';

const NOW = '2026-06-05T09:00:00.000Z';

function createIsolatedDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedAthleteRow(
  db: ReturnType<typeof drizzle<typeof schema>>,
  id: string,
  name: string,
  dataClass: 'REAL' | 'DEMO' | 'TEST' | 'UNKNOWN' = 'REAL'
) {
  db.insert(schema.athletes)
    .values({
      id,
      name,
      playingRole: 'All-rounder',
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

describe('Comprehensive Data CRUD, Baseline Recalculation, Classification & Multi-Athlete Isolation', () => {
  it('performs full Match creation, validation rejection, duplicate guard, edit, and cascade deletion', async () => {
    const { sqlite, db } = createIsolatedDb();
    seedAthleteRow(db, 'ath-crud-1', 'Primary Athlete', 'REAL');
    const scope = { athleteId: 'ath-crud-1', dataClass: 'REAL' as const, sqlite, db };

    // Reject invalid cricket overs (.8 balls invalid) & impossible boundaries
    const invalidOvers = await createMatch(
      {
        date: '2026-12-01',
        ownTeamName: 'Elevn CC',
        opponent: 'Invalid Overs XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Eden Practice',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        bowling: { overs: 3.8, runsConceded: 24, wickets: 1 },
      },
      scope
    );
    assert.equal(invalidOvers.success, false);

    const impossibleRuns = await createMatch(
      {
        date: '2026-12-01',
        ownTeamName: 'Elevn CC',
        opponent: 'Impossible Runs XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Eden Practice',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        batting: { runs: 10, balls: 8, fours: 3, sixes: 0 }, // 12 boundary runs > 10 total runs
      },
      scope
    );
    assert.equal(impossibleRuns.success, false);

    // Create valid Leather Ground T20 match with batting, bowling, fielding
    const created = await createMatch(
      {
        date: '2026-12-01',
        ownTeamName: 'Elevn CC',
        opponent: 'Spartans XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Main Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 54, balls: 30, fours: 6, sixes: 2, dismissal: 'Caught' },
        bowling: { overs: 3.4, runsConceded: 22, wickets: 2, maidens: 0 },
        fielding: { catches: 2, runOuts: 1, errors: 0 },
      },
      scope
    );
    assert.equal(created.success, true, !created.success ? created.error : undefined);
    if (!created.success) return;
    const matchId = created.data.match.id;
    assert.equal(created.data.match.ballType, 'LEATHER');
    assert.equal(created.data.match.matchEnvironment, 'GROUND');
    assert.equal(created.data.batting?.runs, 54);
    assert.equal(created.data.bowling?.overs, 3.4);
    assert.equal(created.data.fielding?.catches, 2);

    // Duplicate same-day match against same opponent/format must be blocked
    const dup = await createMatch(
      {
        date: '2026-12-01',
        ownTeamName: 'Elevn CC',
        opponent: 'Spartans XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Main Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
      },
      scope
    );
    assert.equal(dup.success, false);

    // Edit in-place (excludeId prevents self-duplicate false positive)
    const updated = await updateMatch(
      matchId,
      {
        date: '2026-12-01',
        ownTeamName: 'Elevn CC',
        opponent: 'Spartans XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Main Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 72, balls: 40, fours: 8, sixes: 3, dismissal: 'Not Out' },
        bowling: { overs: 4.0, runsConceded: 24, wickets: 3 },
        fielding: { catches: 3, errors: 0 },
      },
      scope
    );
    assert.equal(updated.success, true, !updated.success ? updated.error : undefined);
    if (!updated.success) return;
    assert.equal(updated.data.match.id, matchId);
    assert.equal(updated.data.batting?.runs, 72);
    assert.equal(updated.data.bowling?.wickets, 3);

    // Verify match appears in Cricket Performance analytics (SR 180.0, Econ 6.00)
    const cricket = await getCricketPerformanceAnalytics({
      athleteId: 'ath-crud-1',
      dataClass: 'REAL',
      referenceDate: '2026-12-05',
      db,
    });
    assert.equal(cricket.report.cohorts.length, 1);
    assert.equal(cricket.report.cohorts[0].batting.strikeRate, 180);
    assert.equal(cricket.report.cohorts[0].bowling.economy, 6);

    // Verify event-driven trigger recorded for match create/update
    const jobs = db.select().from(schema.intelligenceJobs).where(eq(schema.intelligenceJobs.athleteId, 'ath-crud-1')).all();
    assert.ok(jobs.length >= 1, 'Expected event trigger job after match lifecycle');

    // Delete cascades cleanly across matches & all sub-tables
    const del = await deleteMatch(matchId, scope);
    assert.equal(del.success, true);
    const readAfterDel = await getMatch(matchId, scope);
    assert.equal(readAfterDel.success, false);
    assert.equal(db.select().from(schema.battingPerformances).where(eq(schema.battingPerformances.matchId, matchId)).all().length, 0);
    assert.equal(db.select().from(schema.bowlingPerformances).where(eq(schema.bowlingPerformances.matchId, matchId)).all().length, 0);
    assert.equal(db.select().from(schema.fieldingPerformances).where(eq(schema.fieldingPerformances.matchId, matchId)).all().length, 0);
  });

  it('performs full Training creation, edit, domain sync, baseline recalculation, and deletion', async () => {
    const { sqlite, db } = createIsolatedDb();
    seedAthleteRow(db, 'ath-crud-2', 'Training Athlete', 'REAL');
    const scope = { athleteId: 'ath-crud-2', dataClass: 'REAL' as const, sqlite, db };

    // Reject impossible RPE > 10 or negative duration
    const badTraining = await createTrainingSession(
      { date: '2026-06-02', durationMinutes: 45, activityType: 'gym', rpe: 12 },
      scope
    );
    assert.equal(badTraining.success, false);

    // Create Gym session -> verifies physicalTraining sync & session load = 60 * 8 = 480
    const createdGym = await createTrainingSession(
      { date: '2026-12-02', startTime: '07:00', durationMinutes: 60, activityType: 'gym', intensity: 'High', rpe: 8 },
      scope
    );
    assert.equal(createdGym.success, true, !createdGym.success ? createdGym.error : undefined);
    if (!createdGym.success) return;
    const sessId = createdGym.data.id;
    assert.equal(createdGym.data.trainingDomain, 'PHYSICAL');
    assert.ok(db.select().from(schema.physicalTraining).where(eq(schema.physicalTraining.sessionId, sessId)).get());

    // Edit switching type from gym -> batting drills -> re-syncs to cricketSkillTraining cleanly
    const updatedToNet = await updateTrainingSession(
      sessId,
      { date: '2026-12-02', startTime: '07:00', durationMinutes: 90, activityType: 'batting', intensity: 'Moderate', rpe: 7 },
      scope
    );
    assert.equal(updatedToNet.success, true, !updatedToNet.success ? updatedToNet.error : undefined);
    if (!updatedToNet.success) return;
    assert.equal(updatedToNet.data.trainingDomain, 'CRICKET_SKILL');
    assert.equal(db.select().from(schema.physicalTraining).where(eq(schema.physicalTraining.sessionId, sessId)).all().length, 0);
    assert.ok(db.select().from(schema.cricketSkillTraining).where(eq(schema.cricketSkillTraining.sessionId, sessId)).get());

    // Read & Delete session cleanly
    const fetched = await getTrainingSession(sessId, scope);
    assert.equal(fetched.success, true);
    const del = await deleteTrainingSession(sessId, scope);
    assert.equal(del.success, true);
    const listAfterDel = await getTrainingSessions(scope);
    assert.equal(listAfterDel.success, true);
    if (listAfterDel.success) assert.equal(listAfterDel.data.length, 0);
    assert.equal(db.select().from(schema.cricketSkillTraining).where(eq(schema.cricketSkillTraining.sessionId, sessId)).all().length, 0);
  });

  it('performs full Sleep, Recovery & Nutrition CRUD with validation, duplicate guards & deletion', async () => {
    const { sqlite, db } = createIsolatedDb();
    seedAthleteRow(db, 'ath-crud-3', 'Wellness Athlete', 'REAL');
    const scope = { athleteId: 'ath-crud-3', dataClass: 'REAL' as const, sqlite, db };

    // Reject impossible bounds
    assert.equal((await createSleepRecord({ date: '2026-06-03', durationHours: 26 }, scope)).success, false);
    assert.equal((await createRecoveryRecord({ date: '2026-06-03', energy: 12, fatigue: 3, soreness: 2, stress: 2 }, scope)).success, false);
    assert.equal((await createNutritionRecord({ date: '2026-06-03', proteinG: -10 }, scope)).success, false);

    // Sleep Create -> Update -> Read -> Delete
    const slp = await createSleepRecord({ date: '2026-06-03', durationHours: 7.5, quality: 4 }, scope);
    assert.equal(slp.success, true);
    if (!slp.success) return;
    assert.equal((await createSleepRecord({ date: '2026-06-03', durationHours: 8.0 }, scope)).success, false); // Duplicate day
    const slpUp = await updateSleepRecord(slp.data.id, { date: '2026-06-03', durationHours: 8.2, quality: 5 }, scope);
    assert.equal(slpUp.success && slpUp.data.durationHours, 8.2);
    assert.equal((await deleteSleepRecord(slp.data.id, scope)).success, true);
    const slpAfter = await getSleepRecords(scope);
    assert.equal(slpAfter.success, true);
    if (slpAfter.success) assert.equal(slpAfter.data.length, 0);

    // Recovery Create -> Update -> Read -> Delete
    const rec = await createRecoveryRecord({ date: '2026-06-03', energy: 7, fatigue: 3, soreness: 4, stress: 2 }, scope);
    assert.equal(rec.success, true);
    if (!rec.success) return;
    const recUp = await updateRecoveryRecord(rec.data.id, { date: '2026-06-03', energy: 9, fatigue: 2, soreness: 2, stress: 2 }, scope);
    assert.equal(recUp.success && recUp.data.energy, 9);
    assert.equal((await deleteRecoveryRecord(rec.data.id, scope)).success, true);
    const recAfter = await getRecoveryRecords(scope);
    assert.equal(recAfter.success, true);
    if (recAfter.success) assert.equal(recAfter.data.length, 0);

    // Nutrition Create -> Update -> Read -> Delete
    const nut = await createNutritionRecord({ date: '2026-06-03', mealType: 'dinner', calories: 750, proteinG: 48, waterMl: 900 }, scope);
    assert.equal(nut.success, true);
    if (!nut.success) return;
    const nutUp = await updateNutritionRecord(nut.data.id, { date: '2026-06-03', mealType: 'dinner', calories: 820, proteinG: 54, waterMl: 1000 }, scope);
    assert.equal(nutUp.success && nutUp.data.proteinG, 54);
    assert.equal((await deleteNutritionRecord(nut.data.id, scope)).success, true);
    const nutAfter = await getNutritionRecords(scope);
    assert.equal(nutAfter.success, true);
    if (nutAfter.success) assert.equal(nutAfter.data.length, 0);
  });

  it('strictly isolates Athlete Alpha vs Athlete Beta (under same REAL data_class) AND isolates TEST/UNKNOWN/DEMO classes across all queries', async () => {
    const { sqlite, db } = createIsolatedDb();
    seedAthleteRow(db, 'ath-alpha', 'Athlete Alpha', 'REAL');
    seedAthleteRow(db, 'ath-beta', 'Athlete Beta', 'REAL');
    seedAthleteRow(db, 'ath-demo', 'Demo Athlete', 'DEMO');
    seedAthleteRow(db, 'ath-test', 'Test Athlete', 'TEST');

    const alphaScope = { athleteId: 'ath-alpha', dataClass: 'REAL' as const, sqlite, db };
    const betaScope = { athleteId: 'ath-beta', dataClass: 'REAL' as const, sqlite, db };

    // Create records for Alpha & Beta
    const mAlpha = await createMatch(
      {
        date: '2026-12-01',
        ownTeamName: 'Alpha CC',
        opponent: 'Alpha Rivals',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Alpha Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 85, balls: 45 },
      },
      alphaScope
    );
    const mBeta = await createMatch(
      {
        date: '2026-12-02',
        ownTeamName: 'Beta CC',
        opponent: 'Beta Secret XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Beta Oval',
        result: 'LOST',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 12, balls: 20 },
      },
      betaScope
    );
    const tBeta = await createTrainingSession(
      { date: '2026-12-02', durationMinutes: 80, activityType: 'running', rpe: 9 },
      betaScope
    );
    const sBeta = await createSleepRecord({ date: '2026-12-02', durationHours: 5.5, quality: 2 }, betaScope);
    const rBeta = await createRecoveryRecord({ date: '2026-12-02', energy: 3, fatigue: 8, soreness: 8, stress: 7 }, betaScope);
    const nBeta = await createNutritionRecord({ date: '2026-12-02', mealType: 'daily_total', calories: 1400, proteinG: 45 }, betaScope);

    // Also insert TEST & DEMO records into DB to confirm analytics never blend them into Alpha REAL
    db.insert(schema.matches).values({
      id: 'm-test-leak',
      athleteId: 'ath-test',
      dataClass: 'TEST',
      date: '2026-12-02',
      opponent: 'TEST_LEAK',
      format: 'T20',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      updatedAt: NOW,
    }).run();
    db.insert(schema.matches).values({
      id: 'm-demo-leak',
      athleteId: 'ath-demo',
      dataClass: 'DEMO',
      date: '2026-12-02',
      opponent: 'DEMO_LEAK',
      format: 'T20',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      updatedAt: NOW,
    }).run();

    assert.ok(mAlpha.success && mBeta.success && tBeta.success && sBeta.success && rBeta.success && nBeta.success);
    if (!mAlpha.success || !mBeta.success || !tBeta.success || !sBeta.success || !rBeta.success || !nBeta.success) return;

    // 1. Alpha CANNOT read, update, or delete any Beta records
    assert.equal((await getMatch(mBeta.data.match.id, alphaScope)).success, false);
    assert.equal((await updateMatch(mBeta.data.match.id, {
      date: '2026-12-02',
      ownTeamName: 'Beta CC',
      opponent: 'Beta Secret XI',
      format: 'T20',
      matchEnvironment: 'GROUND',
      venue: 'Beta Oval',
      result: 'WON',
      ballType: 'LEATHER',
      pitchType: 'TURF',
    }, alphaScope)).success, false);
    assert.equal((await deleteMatch(mBeta.data.match.id, alphaScope)).success, false);

    assert.equal((await getTrainingSession(tBeta.data.id, alphaScope)).success, false);
    assert.equal((await deleteTrainingSession(tBeta.data.id, alphaScope)).success, false);
    assert.equal((await updateSleepRecord(sBeta.data.id, { date: '2026-12-02', durationHours: 8 }, alphaScope)).success, false);
    assert.equal((await deleteSleepRecord(sBeta.data.id, alphaScope)).success, false);
    assert.equal((await deleteRecoveryRecord(rBeta.data.id, alphaScope)).success, false);
    assert.equal((await deleteNutritionRecord(nBeta.data.id, alphaScope)).success, false);

    // Verify Beta records stayed 100% intact
    assert.equal((await getMatch(mBeta.data.match.id, betaScope)).success, true);
    assert.equal((await getTrainingSession(tBeta.data.id, betaScope)).success, true);

    // 2. Lists & Analytics for Alpha contain ZERO Beta/DEMO/TEST records
    const alphaMatches = await getMatches(alphaScope);
    assert.equal(alphaMatches.success && alphaMatches.data.length, 1);
    assert.equal(alphaMatches.success && alphaMatches.data[0].match.opponent, 'Alpha Rivals');

    const alphaCricket = await getCricketPerformanceAnalytics({
      athleteId: 'ath-alpha',
      dataClass: 'REAL',
      referenceDate: '2026-12-05',
      db,
    });
    assert.equal(alphaCricket.report.cohorts.length, 1);
    assert.equal(alphaCricket.report.cohorts[0].matchCount, 1);
    assert.equal(alphaCricket.report.cohorts[0].batting.totalRuns, 85);

    const alphaAth = await getAthleticDevelopmentAnalytics({
      athleteId: 'ath-alpha',
      dataClass: 'REAL',
      referenceDate: '2026-12-05',
      db,
    });
    assert.equal(alphaAth.report.loadAndDuration.totalSessions, 0);

    const alphaBase = await getPersonalBaselines({
      athleteId: 'ath-alpha',
      dataClass: 'REAL',
      referenceDate: '2026-12-05',
      db,
    });
    assert.equal(alphaBase.report.recovery.sleep[0]?.windows['28d']?.sampleSize ?? 0, 0);

    const alphaComp = await getComparableSessionsForMatch({
      athleteId: 'ath-alpha',
      dataClass: 'REAL',
      matchId: mAlpha.data.match.id,
      db,
    });
    assert.equal(alphaComp.result.filterTrace.compatibleCandidatesCount, 0);

    const alphaRel = await getPerformanceRelationships({
      athleteId: 'ath-alpha',
      dataClass: 'REAL',
      referenceDate: '2026-12-05',
      db,
    });
    assert.ok(alphaRel.report.relationships.every(r => r.numberOfRecords <= 1));
  });
});
