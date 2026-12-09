import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { initializeDatabase } from '@/lib/db/init';
import { runWriteTransaction } from '@/lib/db';
import * as schema from '@/lib/db/schema';
import { ConflictAppError } from '@/lib/errors/categories';
import { auditDataQuality } from '@/lib/data-quality/service';
import {
  isPlausibleDateOfBirth,
  recommendationFeedbackSchema,
  validateGoalInput,
  validateMatchInput,
  validateNutritionInput,
  validateSleepInput,
  validateTrainingInput,
} from '@/lib/validation/schemas';
import {
  createMatchForScope,
  createNutritionRecordForScope,
  createRecoveryRecordForScope,
  createSleepRecordForScope,
  createTrainingSessionForScope,
  deleteMatchForScope,
  updateMatchForScope,
  updateNutritionRecordForScope,
  updateRecoveryRecordForScope,
  updateSleepRecordForScope,
  updateTrainingSessionForScope,
} from '@/services/data';
import { evaluateGoalProgress, verifyAndUpdateGoalStatus } from '@/services/goals/goal-monitor';
import { recalculateAffectedBaselines } from '@/services/analytics/personal-baseline-engine';
import { calculateAggregatedBatting, calculateBowlingMetrics } from '@/engines/cricket-metrics';
import {
  persistValidatedRecommendation,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence/recommendation-engine';
import { buildAthleteExportBundle } from '@/services/backup/export-service';
import {
  createVerifiedBackup,
  verifySqliteBackupFile,
} from '@/services/backup/backup-service';
import { acquireRestoreLock, releaseRestoreLock } from '@/services/backup/manifest';
import { applyBackupRetentionPolicy as runRetentionPolicy } from '@/services/backup/retention';
import type { BattingPerformance, BowlingPerformance } from '@/lib/db/schema';

const NOW_ISO = '2026-06-15T10:00:00.000Z';

function makeIsolatedDb() {
  const sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedAthlete(
  db: ReturnType<typeof drizzle<typeof schema>>,
  id: string,
  name: string,
  dataClass: 'REAL' | 'DEMO' | 'TEST' = 'REAL'
) {
  db.insert(schema.athletes)
    .values({
      id,
      name,
      playingRole: 'All-rounder',
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW_ISO,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    })
    .run();
}

describe('Prompt 24: Data Integrity, Validation, Concurrency & Analytics Consistency', () => {
  it('enforces domain validation, calendar boundaries, enum normalization, and plausible cross-field constraints', () => {
    // 1. DOB plausibility (non-future, age 5..120, plausible year >= 1900)
    assert.equal(isPlausibleDateOfBirth('2001-04-12'), true);
    assert.equal(isPlausibleDateOfBirth('2099-01-01'), false);
    assert.equal(isPlausibleDateOfBirth('1885-05-01'), false);
    assert.equal(isPlausibleDateOfBirth('2025-11-01'), false);

    // 2. Match enum normalization & customBallType clearing
    const normalized = validateMatchInput({
      date: '2026-06-01',
      ownTeamName: 'Elevn CC',
      opponent: 'Rivals XI',
      venue: 'Oval Ground',
      format: 't20',
      ballType: 'leather',
      customBallType: 'Should be cleared automatically',
      pitchType: 'turf',
      matchEnvironment: 'ground',
      result: 'won',
      batting: { runs: 25, balls: 15, fours: 3, sixes: 1, dismissal: 'Not Out' },
    });
    assert.equal(normalized.success, true);
    if (normalized.success) {
      assert.equal(normalized.data.format, 'T20');
      assert.equal(normalized.data.ballType, 'LEATHER');
      assert.equal(normalized.data.pitchType, 'TURF');
      assert.equal(normalized.data.matchEnvironment, 'GROUND');
      assert.equal(normalized.data.result, 'WON');
      assert.equal(normalized.data.customBallType, undefined);
    }

    // 3. Impossible cricket statistics rejected
    const zeroBallBowled = validateMatchInput({
      date: '2026-06-01',
      ownTeamName: 'Elevn CC',
      opponent: 'Rivals XI',
      format: 'T20',
      batting: { runs: 0, balls: 0, fours: 0, sixes: 0, dismissal: 'Bowled' },
    });
    assert.equal(zeroBallBowled.success, false);

    const badOvers = validateMatchInput({
      date: '2026-06-01',
      ownTeamName: 'Elevn CC',
      opponent: 'Rivals XI',
      format: 'T20',
      bowling: { overs: 2.7, runsConceded: 18, wickets: 1 },
    });
    assert.equal(badOvers.success, false);

    const impossibleFielding = validateMatchInput({
      date: '2026-06-01',
      ownTeamName: 'Elevn CC',
      opponent: 'Rivals XI',
      format: 'T20',
      fielding: { catches: 6, runOuts: 4, stumpings: 2, errors: 0 },
    });
    assert.equal(impossibleFielding.success, false);

    // Training overs validation
    const badTrainingOvers = validateTrainingInput({
      date: '2026-06-02',
      durationMinutes: 60,
      activityType: 'bowling',
      rpe: 6,
      oversBowled: 4.9,
    });
    assert.equal(badTrainingOvers.success, false);

    // 4. Sleep bedtime/wakeTime consistency check (> 3h mismatch fails)
    const mismatchedSleep = validateSleepInput({
      date: '2026-06-02',
      durationHours: 2.0,
      bedtime: '23:00',
      wakeTime: '07:00',
      quality: 4,
    });
    assert.equal(mismatchedSleep.success, false);

    // 5. Nutrition calorie vs macro plausibility check
    const badNutrition = validateNutritionInput({
      date: '2026-06-02',
      calories: 0,
      proteinG: 50,
      carbohydratesG: 40,
      fatG: 10,
    });
    assert.equal(badNutrition.success, false);

    const zeroNutritionAllowed = validateNutritionInput({
      date: '2026-06-02',
      calories: 0,
      proteinG: 0,
      carbohydratesG: 0,
      fatG: 0,
    });
    assert.equal(zeroNutritionAllowed.success, true);

    // 6. Goal bounds & unit whitelist
    const badUnitGoal = validateGoalInput({
      startDate: '2026-06-01',
      title: 'Invalid unit goal',
      category: 'batting',
      targetValue: 100,
      unit: 'smoots',
    });
    assert.equal(badUnitGoal.success, false);

    const validPaceGoal = validateGoalInput({
      startDate: '2026-06-01',
      title: 'Improve 5k pace',
      category: 'speed',
      targetMetric: 'running_pace_min_per_km',
      targetValue: 4.5,
      unit: 'min_per_km',
    });
    assert.equal(validPaceGoal.success, true);

    // 7. Recommendation feedback schema allows clearing note via empty string
    const clearFeedback = recommendationFeedbackSchema.safeParse({
      recommendationId: 'rec-1',
      status: 'accepted',
      userFeedbackNote: '',
      expectedUpdatedAt: NOW_ISO,
    });
    assert.equal(clearFeedback.success, true);
  });

  it('maintains transactional atomicity, nested transaction safety, FK rollback, and match cascade supersession', async () => {
    const { sqlite, db } = makeIsolatedDb();
    seedAthlete(db, 'ath-tx-1', 'Tx Athlete', 'REAL');
    const scope = { athleteId: 'ath-tx-1', dataClass: 'REAL' as const, sqlite, db };

    // Nested runWriteTransaction + FK failure rolls back entire parent+child work
    assert.throws(() => {
      runWriteTransaction(sqlite, () => {
        db.insert(schema.matches)
          .values({
            id: 'm-rollback',
            athleteId: 'ath-tx-1',
            date: '2026-06-10',
            ownTeamName: 'Elevn CC',
            opponent: 'Rollback XI',
            format: 'T20',
            source: 'manual',
            dataClass: 'REAL',
            recordStatus: 'active',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          })
          .run();

        runWriteTransaction(sqlite, () => {
          // Non-existent match_id FK violation forces rollback of m-rollback
          db.insert(schema.battingPerformances)
            .values({
              id: 'bat-orphan-fail',
              matchId: 'missing-parent-match',
              athleteId: 'ath-tx-1',
              runs: 10,
              balls: 5,
              source: 'manual',
              dataClass: 'REAL',
              recordStatus: 'active',
              recordedAt: NOW_ISO,
              updatedAt: NOW_ISO,
            })
            .run();
        });
      });
    });

    const rolledBackMatch = db
      .select()
      .from(schema.matches)
      .where(eq(schema.matches.id, 'm-rollback'))
      .get();
    assert.equal(rolledBackMatch, undefined);

    // Create match cleanly
    const created = await createMatchForScope(
      {
        date: '2026-06-11',
        ownTeamName: 'Elevn CC',
        opponent: 'InPlace Titans',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Central Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        notes: 'Original match notes preserved on partial update',
        batting: { runs: 42, balls: 30, fours: 5, sixes: 1, dismissal: 'Caught' },
        bowling: { overs: 3.3, runsConceded: 21, wickets: 2, maidens: 0, wides: 1, noBalls: 0 },
        fielding: { catches: 1, runOuts: 0, stumpings: 0, errors: 0 },
      },
      scope
    );
    assert.equal(created.success, true);
    if (!created.success) return;

    const initialBatId = created.data.batting?.id;
    const initialBowlId = created.data.bowling?.id;
    const initialFieldId = created.data.fielding?.id;
    const initialUpdatedAt = created.data.match.updatedAt;
    assert.ok(initialBatId && initialBowlId && initialFieldId && initialUpdatedAt);

    // Partial update preserves child IDs and notes cleanly
    const updated = await updateMatchForScope(
      created.data.match.id,
      {
        date: '2026-06-11',
        ownTeamName: 'Elevn CC',
        opponent: 'InPlace Titans',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Central Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        expectedUpdatedAt: initialUpdatedAt,
        batting: { runs: 58, balls: 35, fours: 7, sixes: 2, dismissal: 'Caught' },
      },
      scope
    );
    assert.equal(updated.success, true);
    if (updated.success) {
      assert.equal(updated.data.match.notes, 'Original match notes preserved on partial update');
      assert.equal(updated.data.batting?.id, initialBatId);
      assert.equal(updated.data.bowling?.id, initialBowlId);
      assert.equal(updated.data.fielding?.id, initialFieldId);
      assert.equal(updated.data.batting?.runs, 58);
    }

    // Stale expectedUpdatedAt rejected cleanly with CONFLICT (409) without mutating match
    const staleUpdate = await updateMatchForScope(
      created.data.match.id,
      {
        date: '2026-06-11',
        ownTeamName: 'Elevn CC',
        opponent: 'Stale Overwrite Attempt',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Central Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        expectedUpdatedAt: initialUpdatedAt,
      },
      scope
    );
    assert.equal(staleUpdate.success, false);
    if (!staleUpdate.success) {
      assert.equal(staleUpdate.category, 'CONFLICT');
    }

    // Seed linked insight, recommendation & pending intelligence job -> deleteMatch supersedes them atomically
    db.insert(schema.insights)
      .values({
        id: 'ins-match-1',
        athleteId: 'ath-tx-1',
        date: '2026-06-11',
        category: 'batting',
        title: 'Match insight',
        explanation: 'Explanation',
        confidence: 'moderate',
        evidence: '[]',
        matchId: created.data.match.id,
        dataClass: 'REAL',
        source: 'system',
        recordStatus: 'active',
        recordedAt: NOW_ISO,
        updatedAt: NOW_ISO,
      })
      .run();

    db.insert(schema.recommendations)
      .values({
        id: 'rec-match-1',
        athleteId: 'ath-tx-1',
        date: '2026-06-11',
        category: 'batting',
        headline: 'Match rec',
        summary: 'Summary',
        actionText: 'Do drill',
        confidence: 'moderate',
        matchId: created.data.match.id,
        dataClass: 'REAL',
        source: 'system',
        recordStatus: 'active',
        recordedAt: NOW_ISO,
        updatedAt: NOW_ISO,
      })
      .run();

    db.insert(schema.intelligenceJobs)
      .values({
        id: 'job-match-1',
        athleteId: 'ath-tx-1',
        dataClass: 'REAL',
        triggerType: 'EVENT',
        eventName: 'match.updated',
        targetDomain: 'match',
        targetEntityId: created.data.match.id,
        periodKey: '2026-06-11',
        dedupeKey: `EVENT|${created.data.match.id}|1`,
        status: 'pending',
        scheduledFor: NOW_ISO,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      })
      .run();

    const deleted = await deleteMatchForScope(created.data.match.id, scope);
    assert.equal(deleted.success, true);

    const insAfter = db.select().from(schema.insights).where(eq(schema.insights.id, 'ins-match-1')).get();
    const recAfter = db
      .select()
      .from(schema.recommendations)
      .where(eq(schema.recommendations.id, 'rec-match-1'))
      .get();
    const jobAfter = db
      .select()
      .from(schema.intelligenceJobs)
      .where(eq(schema.intelligenceJobs.id, 'job-match-1'))
      .get();
    assert.equal(insAfter?.recordStatus, 'superseded');
    assert.equal(recAfter?.recordStatus, 'superseded');
    assert.equal(jobAfter?.status, 'skipped');
  });

  it('enforces optimistic concurrency locks and partial-field preservation across training, wellness, goals, and recommendations', async () => {
    const { sqlite, db } = makeIsolatedDb();
    seedAthlete(db, 'ath-lock-1', 'Lock Athlete', 'REAL');
    const scope = { athleteId: 'ath-lock-1', dataClass: 'REAL' as const, sqlite, db };

    // Training optimistic lock + preservation
    const trRes = await createTrainingSessionForScope(
      { date: '2026-06-05', durationMinutes: 60, activityType: 'batting', intensity: 'Moderate', rpe: 7, notes: 'Net session' },
      scope
    );
    assert.equal(trRes.success, true);
    if (trRes.success) {
      const trUpd = await updateTrainingSessionForScope(
        trRes.data.id,
        {
          date: '2026-06-05',
          durationMinutes: 75,
          activityType: 'batting',
          rpe: 7,
          expectedUpdatedAt: trRes.data.updatedAt ?? undefined,
        },
        scope
      );
      assert.equal(trUpd.success, true);
      if (trUpd.success) {
        assert.equal(trUpd.data.notes, 'Net session');
      }
      const trConflict = await updateTrainingSessionForScope(
        trRes.data.id,
        {
          date: '2026-06-05',
          durationMinutes: 80,
          activityType: 'batting',
          rpe: 7,
          expectedUpdatedAt: '2000-01-01T00:00:00.000Z',
        },
        scope
      );
      assert.equal(trConflict.success, false);
      if (!trConflict.success) assert.equal(trConflict.category, 'CONFLICT');
    }

    // Sleep, Recovery, Nutrition stale optimistic locks
    const slp = await createSleepRecordForScope(
      { date: '2026-06-05', durationHours: 8, quality: 4, bedtime: '23:00', wakeTime: '07:00', notes: 'Restful' },
      scope
    );
    assert.equal(slp.success, true);
    if (slp.success) {
      const slpConflict = await updateSleepRecordForScope(
        slp.data.id,
        { date: '2026-06-05', durationHours: 7, expectedUpdatedAt: '1999-01-01T00:00:00.000Z' },
        scope
      );
      assert.equal(slpConflict.success, false);
      if (!slpConflict.success) assert.equal(slpConflict.category, 'CONFLICT');
    }

    const recov = await createRecoveryRecordForScope(
      { date: '2026-06-05', energy: 8, fatigue: 3, soreness: 3, stress: 2 },
      scope
    );
    assert.equal(recov.success, true);
    if (recov.success) {
      const recConflict = await updateRecoveryRecordForScope(
        recov.data.id,
        {
          date: '2026-06-05',
          energy: 5,
          fatigue: 3,
          soreness: 3,
          stress: 2,
          expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
        },
        scope
      );
      assert.equal(recConflict.success, false);
      if (!recConflict.success) assert.equal(recConflict.category, 'CONFLICT');
    }

    const nut = await createNutritionRecordForScope(
      { date: '2026-06-05', calories: 2200, proteinG: 130, carbohydratesG: 260, fatG: 70 },
      scope
    );
    assert.equal(nut.success, true);
    if (nut.success) {
      const nutConflict = await updateNutritionRecordForScope(
        nut.data.id,
        { date: '2026-06-05', calories: 2100, expectedUpdatedAt: '1999-01-01T00:00:00.000Z' },
        scope
      );
      assert.equal(nutConflict.success, false);
      if (!nutConflict.success) assert.equal(nutConflict.category, 'CONFLICT');
    }

    // Goal optimistic lock + achievedAt cleanup upon reactivation
    db.insert(schema.athleteGoals)
      .values({
        id: 'goal-lock-1',
        athleteId: 'ath-lock-1',
        dataClass: 'REAL',
        date: '2026-06-01',
        startDate: '2026-06-01',
        title: 'Reach 130 SR',
        domain: 'batting',
        category: 'batting',
        targetMetric: 'batting_strike_rate',
        unit: 'strike_rate',
        targetValue: 130,
        goalStatus: 'achieved',
        progressStatus: 'achieved',
        achievedAt: NOW_ISO,
        achievedEvidenceJson: JSON.stringify({ sr: 135 }),
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW_ISO,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      })
      .run();

    assert.throws(
      () =>
        verifyAndUpdateGoalStatus({
          goalId: 'goal-lock-1',
          athleteId: 'ath-lock-1',
          dataClass: 'REAL',
          goalStatus: 'active',
          expectedUpdatedAt: '1999-01-01T00:00:00.000Z',
          sqlite,
          db,
        }),
      (err: unknown) => err instanceof ConflictAppError && err.httpStatus === 409
    );

    const reactivated = verifyAndUpdateGoalStatus({
      goalId: 'goal-lock-1',
      athleteId: 'ath-lock-1',
      dataClass: 'REAL',
      goalStatus: 'active',
      expectedUpdatedAt: NOW_ISO,
      sqlite,
      db,
    });
    assert.equal(reactivated.goalStatus, 'active');
    const goalAfter = db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, 'goal-lock-1')).get();
    assert.equal(goalAfter?.achievedAt, null);
    assert.equal(goalAfter?.achievedEvidenceJson, null);

    // Recommendation optimistic lock, note clearing, and dismissed status preservation
    const persisted = persistValidatedRecommendation(
      {
        recommendationType: 'daily',
        category: 'recovery',
        topicKey: 'sleep-focus',
        title: 'Maintain 8h sleep consistency',
        observation: 'Recent sleep averages remained steady across logged nights.',
        reasoning: 'Consistent restorative sleep coincides with balanced next-day readiness.',
        supportingEvidence: ['Sleep 8h recorded across recent sessions.'],
        confidence: 'moderate',
        confidenceScore: 70,
        suggestedAction: 'Keep sleep window consistent this week.',
        monitoringMetric: 'sleep_duration_hours',
        goalId: null,
        dedupeKey: 'REC|daily|ath-lock-1|REAL|sleep-focus|2026-06-15',
      },
      { athleteId: 'ath-lock-1', dataClass: 'REAL', date: '2026-06-15', sqlite, db }
    );
    assert.equal(persisted.generated, true);
    assert.ok(persisted.recommendation?.id);
    const recId = persisted.recommendation!.id;
    const recV1 = persisted.recommendation!.updatedAt ?? undefined;

    const accepted = updateRecommendationStatusAndFeedback({
      recommendationId: recId,
      athleteId: 'ath-lock-1',
      dataClass: 'REAL',
      status: 'accepted',
      userFeedbackNote: 'Initial note',
      expectedUpdatedAt: recV1,
      sqlite,
      db,
    });
    assert.equal(accepted.userFeedbackNote, 'Initial note');

    // Stale conflict rejected
    assert.throws(
      () =>
        updateRecommendationStatusAndFeedback({
          recommendationId: recId,
          athleteId: 'ath-lock-1',
          dataClass: 'REAL',
          status: 'dismissed',
          expectedUpdatedAt: recV1,
          sqlite,
          db,
        }),
      (err: unknown) => err instanceof ConflictAppError && err.httpStatus === 409
    );

    // Empty string clears note cleanly; dismissing prevents overwrite by exact dedupe
    const dismissed = updateRecommendationStatusAndFeedback({
      recommendationId: recId,
      athleteId: 'ath-lock-1',
      dataClass: 'REAL',
      status: 'dismissed',
      userFeedbackNote: '',
      expectedUpdatedAt: accepted.updatedAt ?? undefined,
      sqlite,
      db,
    });
    assert.equal(dismissed.userFeedbackNote, null);

    persistValidatedRecommendation(
      {
        recommendationType: 'daily',
        category: 'recovery',
        topicKey: 'sleep-focus',
        title: 'Should not overwrite dismissed rec',
        observation: 'Observation text.',
        reasoning: 'Reasoning text.',
        supportingEvidence: ['Evidence line.'],
        confidence: 'moderate',
        confidenceScore: 70,
        suggestedAction: 'Action.',
        monitoringMetric: 'sleep_duration_hours',
        goalId: null,
        dedupeKey: 'REC|daily|ath-lock-1|REAL|sleep-focus|2026-06-15',
      },
      { athleteId: 'ath-lock-1', dataClass: 'REAL', date: '2026-06-15', sqlite, db }
    );
    const rowInDb = db.select().from(schema.recommendations).where(eq(schema.recommendations.id, recId)).get();
    assert.equal(rowInDb?.feedbackStatus, 'dismissed');
  });

  it('calculates base-6 bowling economy, null batting average without dismissals, filters 0-wicket spells on bowling SR goals, and writes accurate running baseline units', async () => {
    const { sqlite, db } = makeIsolatedDb();
    seedAthlete(db, 'ath-calc-1', 'Calc Athlete', 'REAL');

    // Base-6 bowling math check: 3.3 overs = 21 balls = 3.5 overs => 21 / 3.5 = 6.00 (NOT 21 / 3.3 = 6.36)
    const sampleBowl: BowlingPerformance = {
      id: 'bw-1',
      matchId: 'm-1',
      athleteId: 'ath-calc-1',
      date: '2026-06-15',
      overs: 3.3,
      runsConceded: 21,
      wickets: 2,
      maidens: 0,
      wides: 0,
      noBalls: 0,
      source: 'manual',
      dataClass: 'REAL',
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: NOW_ISO,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    };
    const bwMetrics = calculateBowlingMetrics(sampleBowl);
    assert.equal(bwMetrics.economy, 6);
    assert.equal(bwMetrics.bowlingSR, 10.5);

    // Zero-dismissal batting average stays null
    const notOutBats: BattingPerformance[] = [1, 2].map((idx) => ({
      id: `bat-no-${idx}`,
      matchId: `m-no-${idx}`,
      athleteId: 'ath-calc-1',
      date: '2026-06-15',
      runs: 50,
      balls: 40,
      fours: 4,
      sixes: 1,
      battingPosition: 3,
      dismissal: 'Not Out',
      source: 'manual',
      dataClass: 'REAL',
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: NOW_ISO,
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    }));
    const aggBat = calculateAggregatedBatting(notOutBats);
    assert.equal(aggBat.battingAverage, null);

    // Goal evaluator: batting_average stays null with 0 dismissals & bowling_strike_rate filters 0-wicket spells
    db.insert(schema.matches)
      .values([
        {
          id: 'm-g-1',
          athleteId: 'ath-calc-1',
          date: '2026-06-05',
          ownTeamName: 'A',
          opponent: 'B',
          format: 'T20',
          source: 'manual',
          dataClass: 'REAL',
          recordStatus: 'active',
          recordedAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
        {
          id: 'm-g-2',
          athleteId: 'ath-calc-1',
          date: '2026-06-06',
          ownTeamName: 'A',
          opponent: 'C',
          format: 'T20',
          source: 'manual',
          dataClass: 'REAL',
          recordStatus: 'active',
          recordedAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
      ])
      .run();

    db.insert(schema.battingPerformances)
      .values({
        id: 'bat-g-1',
        matchId: 'm-g-1',
        athleteId: 'ath-calc-1',
        runs: 65,
        balls: 45,
        dismissal: 'Not Out',
        source: 'manual',
        dataClass: 'REAL',
        recordStatus: 'active',
        recordedAt: NOW_ISO,
        updatedAt: NOW_ISO,
      })
      .run();

    db.insert(schema.bowlingPerformances)
      .values([
        {
          id: 'bowl-g-1',
          matchId: 'm-g-1',
          athleteId: 'ath-calc-1',
          overs: 4.0,
          runsConceded: 24,
          wickets: 2, // SR = 24 / 2 = 12.0 balls per wicket
          source: 'manual',
          dataClass: 'REAL',
          recordStatus: 'active',
          recordedAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
        {
          id: 'bowl-g-2',
          matchId: 'm-g-2',
          athleteId: 'ath-calc-1',
          overs: 4.0,
          runsConceded: 32,
          wickets: 0, // Must NOT substitute econ (8.0) into bowling_strike_rate series
          source: 'manual',
          dataClass: 'REAL',
          recordStatus: 'active',
          recordedAt: NOW_ISO,
          updatedAt: NOW_ISO,
        },
      ])
      .run();

    const avgGoal = evaluateGoalProgress(
      {
        id: 'g-avg',
        athleteId: 'ath-calc-1',
        dataClass: 'REAL',
        date: '2026-06-01',
        startDate: '2026-06-01',
        title: 'Avg goal',
        description: null,
        domain: 'batting',
        category: 'batting',
        targetMetric: 'batting_average',
        unit: 'runs_per_dismissal',
        baselineValue: null,
        targetValue: 40,
        currentValue: null,
        targetDate: null,
        goalStatus: 'active',
        progressStatus: 'not_started',
        relevantMetricsJson: '[]',
        ballType: null,
        pitchType: null,
        matchEnvironment: null,
        format: null,
        targetOvers: null,
        achievedAt: null,
        achievedEvidenceJson: null,
        source: 'manual',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: NOW_ISO,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
      { sqlite, db, referenceDate: '2026-06-15' }
    );
    assert.equal(avgGoal.currentValue, null);

    const srGoal = evaluateGoalProgress(
      {
        id: 'g-bowl-sr',
        athleteId: 'ath-calc-1',
        dataClass: 'REAL',
        date: '2026-06-01',
        startDate: '2026-06-01',
        title: 'Bowling SR goal',
        description: null,
        domain: 'bowling',
        category: 'bowling',
        targetMetric: 'bowling_strike_rate',
        unit: 'balls_per_wicket',
        baselineValue: 18,
        targetValue: 14,
        currentValue: null,
        targetDate: null,
        goalStatus: 'active',
        progressStatus: 'not_started',
        relevantMetricsJson: '[]',
        ballType: null,
        pitchType: null,
        matchEnvironment: null,
        format: null,
        targetOvers: null,
        achievedAt: null,
        achievedEvidenceJson: null,
        source: 'manual',
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: NOW_ISO,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
      },
      { sqlite, db, referenceDate: '2026-06-15' }
    );
    assert.equal(srGoal.progressOverTime.length, 1);
    assert.equal(srGoal.progressOverTime[0].value, 12);
    // Cumulative cricket bowling strike rate = totalBalls (48) / totalWkts (2) = 24.0
    assert.equal(srGoal.currentValue, 24);

    // Running baseline units saved cleanly as km & min_per_km inside atomic tx
    for (const day of ['2026-06-08', '2026-06-10', '2026-06-12']) {
      await createTrainingSessionForScope(
        {
          date: day,
          durationMinutes: 30,
          activityType: 'running',
          intensity: 'High',
          rpe: 7,
          distanceMeters: 5000,
        },
        { athleteId: 'ath-calc-1', dataClass: 'REAL', sqlite, db }
      );
    }

    const baselineRes = await recalculateAffectedBaselines({
      athleteId: 'ath-calc-1',
      dataClass: 'REAL',
      domains: ['athletic'],
      referenceDate: '2026-06-15',
      db,
      sqlite,
    });
    assert.ok(baselineRes.rowsPersisted > 0);
    const savedRunDist = db
      .select()
      .from(schema.baselines)
      .where(eq(schema.baselines.metric, 'athletic:running_distance_km'))
      .get();
    assert.ok(savedRunDist);
    assert.equal(JSON.parse(savedRunDist!.measurementUnits || '{}').stat, 'km');
  });

  it('prevents cross-tenant data leakage in auditDataQuality/export and verifies backup foreign_key_check, atomic locks, and last-valid retention protection', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'p24-integrity-'));
    try {
      const { sqlite, db } = makeIsolatedDb();
      seedAthlete(db, 'ath-a', 'Athlete A', 'REAL');
      seedAthlete(db, 'ath-b', 'Athlete B', 'REAL');

      // Seed active match for A, active match for B, and deleted match for A
      db.insert(schema.matches)
        .values([
          {
            id: 'm-a-1',
            athleteId: 'ath-a',
            date: '2026-06-10',
            ownTeamName: 'Team A',
            opponent: 'Opp 1',
            format: 'T20',
            source: 'manual',
            dataClass: 'REAL',
            recordStatus: 'active',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
          {
            id: 'm-a-del',
            athleteId: 'ath-a',
            date: '2026-06-09',
            ownTeamName: 'Team A',
            opponent: 'Opp Del',
            format: 'T20',
            source: 'manual',
            dataClass: 'REAL',
            recordStatus: 'deleted',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
          {
            id: 'm-b-1',
            athleteId: 'ath-b',
            date: '2026-06-10',
            ownTeamName: 'Team B',
            opponent: 'Opp 2',
            format: 'T20',
            source: 'manual',
            dataClass: 'REAL',
            recordStatus: 'active',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
        ])
        .run();

      const reportA = auditDataQuality(sqlite, 'ath-a', 'REAL');
      // Only Athlete A's 1 active match counted — zero leakage from Athlete B or soft-deleted row
      assert.equal(reportA.classificationBreakdown.REAL, 1);

      // Export excludes deleted & superseded insights
      db.insert(schema.insights)
        .values([
          {
            id: 'ins-exp-act',
            athleteId: 'ath-a',
            date: '2026-06-10',
            category: 'batting',
            title: 'Active insight',
            explanation: 'Shown',
            confidence: 'moderate',
            evidence: '[]',
            dataClass: 'REAL',
            source: 'system',
            recordStatus: 'active',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
          {
            id: 'ins-exp-sup',
            athleteId: 'ath-a',
            date: '2026-06-10',
            category: 'batting',
            title: 'Superseded insight',
            explanation: 'Hidden',
            confidence: 'moderate',
            evidence: '[]',
            dataClass: 'REAL',
            source: 'system',
            recordStatus: 'superseded',
            recordedAt: NOW_ISO,
            updatedAt: NOW_ISO,
          },
        ])
        .run();

      const bundleA = buildAthleteExportBundle({ athleteId: 'ath-a', dataClass: 'REAL', db, sqlite });
      assert.equal(bundleA.matches.length, 1);
      assert.equal(bundleA.intelligence.insights.length, 1);
      assert.equal(bundleA.intelligence.insights[0].id, 'ins-exp-act');

      // Backup foreign_key_check enforcement: create valid file DB, then inject an orphan with PRAGMA foreign_keys = OFF
      const badFkDbPath = path.join(tmpDir, 'bad-fk-backup.db');
      const fkSqlite = new Database(badFkDbPath);
      initializeDatabase(fkSqlite);
      fkSqlite.pragma('foreign_keys = OFF');
      fkSqlite
        .prepare(
          `INSERT INTO batting_performances (id, match_id, athlete_id, runs, balls, source, data_class, record_status, recorded_at, updated_at)
           VALUES ('orphan-bat', 'no-such-match', 'no-such-athlete', 12, 10, 'manual', 'REAL', 'active', ?, ?)`
        )
        .run(NOW_ISO, NOW_ISO);
      fkSqlite.close();

      const verifyBadFk = verifySqliteBackupFile(badFkDbPath);
      assert.equal(verifyBadFk.ok, false);
      assert.equal(verifyBadFk.integrityCheckResult, 'foreign_key_violation');

      // Atomic restore lock prevents double acquire & cleans dead PID lock cleanly
      const lockDir = path.join(tmpDir, 'lock-dir');
      acquireRestoreLock(lockDir, 'bk-1');
      assert.throws(() => acquireRestoreLock(lockDir, 'bk-2'));
      releaseRestoreLock(lockDir);

      // Write stale lock owned by dead PID 99999999 -> automatically reclaimed
      fs.writeFileSync(
        path.join(lockDir, '.restore-lock.json'),
        JSON.stringify({ backupId: 'old', pid: 99999999, startedAt: '2020-01-01T00:00:00.000Z' }),
        'utf8'
      );
      acquireRestoreLock(lockDir, 'bk-3');
      releaseRestoreLock(lockDir);

      // Verified backup + retention protects last remaining verified backup
      const validDbPath = path.join(tmpDir, 'live.db');
      const bkOutDir = path.join(tmpDir, 'backups');
      const liveSql = new Database(validDbPath);
      liveSql.pragma('journal_mode = WAL');
      liveSql.pragma('foreign_keys = ON');
      initializeDatabase(liveSql);
      liveSql.close();

      const bkRes = await createVerifiedBackup({ dbPath: validDbPath, backupDir: bkOutDir, category: 'daily' });
      assert.equal(bkRes.ok, true);
      const retentionRes = runRetentionPolicy({
        backupDir: bkOutDir,
        policy: { dailyDays: 0, weeklyWeeks: 0, monthlyMonths: 0 },
        now: new Date('2099-01-01T00:00:00.000Z'),
      });
      assert.equal(retentionRes.keptCount, 1);
      assert.equal(retentionRes.deletedCount, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
