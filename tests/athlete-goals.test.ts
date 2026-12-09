import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { validateGoalInput } from '@/lib/validation/schemas';
import {
  evaluateAllGoalsProgress,
  evaluateGoalProgress,
  getGoalCategoryDefinition,
  resolveBaselineBeforeStart,
  verifyAndUpdateGoalStatus,
} from '@/services/goals';
import {
  executeIntelligenceChatTurn,
  retrieveFreshQuestionEvidence,
  type IntelligenceContext,
} from '@/services/intelligence';
import {
  GET as goalsGetHandler,
  PATCH as goalsPatchHandler,
  POST as goalsPostHandler,
} from '@/app/api/goals/route';
import type { GoalCategory } from '@/types';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-06-01T10:00:00.000Z';

function createTestDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function baseMeta(athleteId: string, dataClass: 'REAL' | 'DEMO' | 'TEST' = 'REAL') {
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

function seedAthlete(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO' = 'REAL'
) {
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: 'Goal Tracking Athlete',
      playingRole: 'All-rounder',
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

function makeStubContext(athleteId = 'ath-full', dataClass: 'REAL' | 'DEMO' = 'REAL'): IntelligenceContext {
  void athleteId;
  return {
    environment: { mode: dataClass === 'DEMO' ? 'demo' : 'real', dataClass },
    athlete: {
      name: 'Goal Tracking Athlete',
      role: 'All-rounder',
      battingStyle: 'Right-hand bat',
      bowlingStyle: 'Right-arm medium',
      level: 'Club',
    },
    currentState: {
      battingSR: 138,
      battingBaseline: 125,
      battingDeviation: 10.4,
      bowlingEcon: 6.4,
      bowlingBaseline: 7.4,
      bowlingDeviation: -13.5,
      load7d: 1400,
      load28d: 3200,
      acwr: 1.12,
      acwrClass: 'Optimal',
      loadTrend: 'improving',
      latestSleep: 7.8,
      sleepBaseline: 7.2,
      sleepDeviation: 8.3,
      latestRecoveryScore: 78,
      recoveryBaseline: 72,
      matchCount: 5,
      sessionCount: 6,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

const CANONICAL_CATEGORIES: GoalCategory[] = [
  'batting',
  'bowling',
  'fielding',
  'strength',
  'speed',
  'endurance',
  'conditioning',
  'mobility',
  'sleep_consistency',
  'recovery_habits',
  'nutrition_targets',
];

describe('Athlete Development Goals & Progress Monitoring', () => {
  it('supports all 11 Cricket, Athletic Development, and Recovery/Lifestyle goal categories with strict validation', () => {
    for (const cat of CANONICAL_CATEGORIES) {
      const def = getGoalCategoryDefinition(cat);
      assert.equal(def.value, cat, `Missing category definition for ${cat}`);
      const res = validateGoalInput({
        title: `Target ${def.label}`,
        category: cat,
        description: `Structured progression in ${def.label}`,
        targetMetric: def.defaultMetric,
        targetValue: 80,
        baselineValue: 60,
        unit: def.defaultUnit,
        startDate: '2026-05-01',
        targetDate: '2026-06-15',
        relevantMetrics: def.defaultRelevantMetrics,
      });

      if (!res.success) assert.fail(`Validation failed for ${cat}: ${res.error}`);
      assert.equal(res.data.resolvedCategory, cat);
      assert.equal(res.data.resolvedStartDate, '2026-05-01');
      assert.equal(res.data.unit, def.defaultUnit);
      assert.deepEqual(res.data.relevantMetrics, def.defaultRelevantMetrics);
    }

    // Legacy domain/date compatibility remains intact
    const legacy = validateGoalInput({
      title: 'Sleep 8 hours nightly',
      domain: 'sleep',
      date: '2026-05-01',
      targetValue: 8,
    });
    assert.equal(legacy.success, true);
    assert.equal(legacy.data!.resolvedStartDate, '2026-05-01');
    assert.equal(legacy.data!.resolvedCategory, 'sleep');

    // Reject targetDate before startDate
    const badDates = validateGoalInput({
      title: 'Impossible timeline',
      category: 'strength',
      startDate: '2026-05-20',
      targetDate: '2026-05-01',
      targetValue: 5000,
    });
    assert.equal(badDates.success, false);
  });

  it('auto-resolves pre-start baseline cleanly when >=2 pre-start context-compatible observations exist and avoids fabrication when <2', () => {
    const { db } = createTestDb();
    seedAthlete(db, 'ath-base', 'REAL');

    // Only 1 pre-start LEATHER match + 1 incompatible TAPE match
    db.insert(schema.matches)
      .values([
        {
          ...baseMeta('ath-base'),
          id: 'm-pre-1',
          date: '2026-04-10',
          opponent: 'Pre XI A',
          format: 'T20',
          matchEnvironment: 'GROUND',
          ballType: 'LEATHER',
          pitchType: 'TURF',
          matchOvers: 20,
        },
        {
          ...baseMeta('ath-base'),
          id: 'm-pre-tape',
          date: '2026-04-15',
          opponent: 'Box Night XI',
          format: 'Box Cricket',
          matchEnvironment: 'BOX_TURF',
          ballType: 'TAPE',
          pitchType: 'ASTROTURF',
          matchOvers: 8,
        },
      ])
      .run();

    db.insert(schema.battingPerformances)
      .values([
        {
          ...baseMeta('ath-base'),
          id: 'bp-pre-1',
          matchId: 'm-pre-1',
          date: '2026-04-10',
          runs: 40,
          balls: 30,
          fours: 4,
          sixes: 1,
          dismissal: 'Caught',
        },
        {
          ...baseMeta('ath-base'),
          id: 'bp-pre-tape',
          matchId: 'm-pre-tape',
          date: '2026-04-15',
          runs: 70,
          balls: 20,
          fours: 6,
          sixes: 6,
          dismissal: 'Not Out',
        },
      ])
      .run();

    const leatherGoalStub = {
      id: 'g-stub-bat',
      athleteId: 'ath-base',
      dataClass: 'REAL' as const,
      date: '2026-05-01',
      startDate: '2026-05-01',
      title: 'T20 Leather Runs',
      description: null,
      domain: 'batting' as GoalCategory,
      category: 'batting' as GoalCategory,
      targetMetric: 'runs_per_innings',
      unit: 'runs',
      baselineValue: null,
      targetValue: 50,
      currentValue: null,
      targetDate: '2026-06-30',
      goalStatus: 'active' as const,
      progressStatus: 'not_started' as const,
      relevantMetricsJson: '["runs_per_innings"]',
      achievedAt: null,
      achievedEvidenceJson: null,
      ballType: 'LEATHER',
      pitchType: null,
      matchEnvironment: 'GROUND',
      format: 'T20',
      targetOvers: null,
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

    // Only 1 compatible LEATHER pre-start observation -> MUST return null rather than leaking TAPE 70 runs or fabricating baseline
    const singleBaseline = resolveBaselineBeforeStart({
      athleteId: 'ath-base',
      dataClass: 'REAL',
      category: 'batting',
      targetMetric: 'runs_per_innings',
      startDate: '2026-05-01',
      goalStub: leatherGoalStub,
      db,
    });
    assert.equal(singleBaseline, null);

    // Add 2nd compatible pre-start LEATHER match -> baseline auto-resolves cleanly to (40 + 20) / 2 = 30
    db.insert(schema.matches)
      .values({
        ...baseMeta('ath-base'),
        id: 'm-pre-2',
        date: '2026-04-22',
        opponent: 'Pre XI B',
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
      })
      .run();
    db.insert(schema.battingPerformances)
      .values({
        ...baseMeta('ath-base'),
        id: 'bp-pre-2',
        matchId: 'm-pre-2',
        date: '2026-04-22',
        runs: 20,
        balls: 20,
        fours: 2,
        sixes: 0,
        dismissal: 'Bowled',
      })
      .run();

    const validBaseline = resolveBaselineBeforeStart({
      athleteId: 'ath-base',
      dataClass: 'REAL',
      category: 'batting',
      targetMetric: 'runs_per_innings',
      startDate: '2026-05-01',
      goalStub: leatherGoalStub,
      db,
    });
    assert.equal(validBaseline, 30);
  });

  it('enforces NO arbitrary percentages when measurable basis is missing and rejects premature achievement before verified measurement meets target', () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-guard', 'REAL');

    // Goal A: Missing baseline & zero post-start data
    db.insert(schema.athleteGoals)
      .values({
        ...baseMeta('ath-guard'),
        id: 'goal-no-basis',
        date: '2026-05-01',
        startDate: '2026-05-01',
        title: 'Build Sleep Consistency >= 8h',
        domain: 'sleep_consistency',
        category: 'sleep_consistency',
        targetMetric: 'sleep_duration_hours',
        unit: 'hrs',
        baselineValue: null,
        targetValue: 8.0,
        targetDate: '2026-06-30',
        goalStatus: 'active',
        progressStatus: 'not_started',
        relevantMetricsJson: '["sleep_duration_hours"]',
      })
      .run();

    const evalNoBasis = evaluateGoalProgress(
      db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, 'goal-no-basis')).get()!,
      { referenceDate: '2026-05-20', sqlite, db }
    );
    assert.equal(evalNoBasis.progressPercent, null);
    assert.equal(evalNoBasis.measurableBasis, false);
    assert.equal(evalNoBasis.verifiedSampleCount, 0);
    assert.equal(evalNoBasis.achievementCheck.eligible, false);

    // Must throw when trying to mark achieved without verified measurements
    assert.throws(
      () =>
        verifyAndUpdateGoalStatus({
          goalId: 'goal-no-basis',
          athleteId: 'ath-guard',
          dataClass: 'REAL',
          goalStatus: 'achieved',
          referenceDate: '2026-05-20',
          sqlite,
          db,
        }),
      /Cannot declare goal achieved/
    );

    // Log 1 insufficient post-start sleep record (6.8h < 8.0h target)
    db.insert(schema.sleepRecords)
      .values({
        ...baseMeta('ath-guard'),
        id: 'slp-1',
        date: '2026-05-10',
        durationHours: 6.8,
        quality: 3,
      })
      .run();

    // Still missing baseline -> progressPercent must REMAIN null (no fabrication!)
    const evalOnePoint = evaluateAllGoalsProgress({
      athleteId: 'ath-guard',
      dataClass: 'REAL',
      referenceDate: '2026-05-20',
      sqlite,
      db,
    }).find(g => g.id === 'goal-no-basis')!;
    assert.equal(evalOnePoint.currentValue, 6.8);
    assert.equal(evalOnePoint.progressPercent, null);
    assert.equal(evalOnePoint.measurableBasis, false);

    // Target 8.0 not met at 6.8h -> must STILL reject 'achieved'
    assert.throws(
      () =>
        verifyAndUpdateGoalStatus({
          goalId: 'goal-no-basis',
          athleteId: 'ath-guard',
          dataClass: 'REAL',
          goalStatus: 'achieved',
          referenceDate: '2026-05-20',
          sqlite,
          db,
        }),
      /Target not yet achieved/
    );

    // Goal B: Lower-is-better bowling economy with explicit baseline 8.2 -> target 6.6
    db.insert(schema.athleteGoals)
      .values({
        ...baseMeta('ath-guard'),
        id: 'goal-bowl-econ',
        date: '2026-05-01',
        startDate: '2026-05-01',
        title: 'Lower T20 Leather Economy <= 6.6',
        domain: 'bowling',
        category: 'bowling',
        targetMetric: 'bowling_economy',
        unit: 'rpo',
        baselineValue: 8.2,
        targetValue: 6.6,
        targetDate: '2026-06-30',
        goalStatus: 'active',
        progressStatus: 'not_started',
        relevantMetricsJson: '["bowling_economy","wickets_per_match"]',
        ballType: 'LEATHER',
        format: 'T20',
        matchEnvironment: 'GROUND',
      })
      .run();

    db.insert(schema.matches)
      .values([
        {
          ...baseMeta('ath-guard'),
          id: 'm-g-1',
          date: '2026-05-05',
          opponent: 'Strikers',
          format: 'T20',
          matchEnvironment: 'GROUND',
          ballType: 'LEATHER',
          pitchType: 'TURF',
          matchOvers: 20,
        },
        {
          ...baseMeta('ath-guard'),
          id: 'm-g-2',
          date: '2026-05-15',
          opponent: 'Kings',
          format: 'T20',
          matchEnvironment: 'GROUND',
          ballType: 'LEATHER',
          pitchType: 'TURF',
          matchOvers: 20,
        },
      ])
      .run();

    // First spell: 4 overs, 30 runs (7.5 econ) -> halfway? (8.2 - 7.5)/(8.2 - 6.6) = 0.7/1.6 = 43.8%
    db.insert(schema.bowlingPerformances)
      .values({
        ...baseMeta('ath-guard'),
        id: 'bw-1',
        matchId: 'm-g-1',
        date: '2026-05-05',
        overs: 4.0,
        runsConceded: 30,
        wickets: 1,
      })
      .run();

    const bowlEvalMid = evaluateAllGoalsProgress({
      athleteId: 'ath-guard',
      dataClass: 'REAL',
      category: 'bowling',
      referenceDate: '2026-05-20',
      sqlite,
      db,
    })[0];
    assert.equal(bowlEvalMid.currentValue, 7.5);
    assert.equal(bowlEvalMid.measurableBasis, true);
    assert.equal(bowlEvalMid.progressPercent, 43.7);
    assert.equal(bowlEvalMid.achievementCheck.eligible, false);

    // Second spell: 4 overs, 20 runs -> cumulative 50 runs / 8 overs = 6.25 rpo (meets <= 6.6 target!)
    db.insert(schema.bowlingPerformances)
      .values({
        ...baseMeta('ath-guard'),
        id: 'bw-2',
        matchId: 'm-g-2',
        date: '2026-05-15',
        overs: 4.0,
        runsConceded: 20,
        wickets: 2,
      })
      .run();

    const bowlAchieved = verifyAndUpdateGoalStatus({
      goalId: 'goal-bowl-econ',
      athleteId: 'ath-guard',
      dataClass: 'REAL',
      goalStatus: 'achieved',
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    assert.equal(bowlAchieved.goalStatus, 'achieved');
    assert.equal(bowlAchieved.progressStatus, 'achieved');
    assert.equal(bowlAchieved.currentValue, 6.25);
    assert.equal(bowlAchieved.achievementCheck.eligible, true);
  });

  it('tracks training completed (explicit goal_id & domain-aligned), performance changes, consistency, and Intelligence chat discussions across domains', async () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-full', 'REAL');

    // Create 3 diverse goals: Strength, Nutrition Targets, Fielding
    db.insert(schema.athleteGoals)
      .values([
        {
          ...baseMeta('ath-full'),
          id: 'g-strength',
          date: '2026-05-01',
          startDate: '2026-05-01',
          title: 'Raise Gym Strength Volume to 5000 kg',
          domain: 'strength',
          category: 'strength',
          targetMetric: 'gym_volume_kg',
          unit: 'kg',
          baselineValue: 3000,
          targetValue: 5000,
          targetDate: '2026-06-30',
          goalStatus: 'active',
          progressStatus: 'not_started',
          relevantMetricsJson: '["gym_volume_kg","training_load"]',
        },
        {
          ...baseMeta('ath-full'),
          id: 'g-nutr',
          date: '2026-05-01',
          startDate: '2026-05-01',
          title: 'Daily Protein Target 140g',
          domain: 'nutrition_targets',
          category: 'nutrition_targets',
          targetMetric: 'daily_protein_g',
          unit: 'g',
          baselineValue: 100,
          targetValue: 140,
          targetDate: '2026-06-30',
          goalStatus: 'active',
          progressStatus: 'not_started',
          relevantMetricsJson: '["daily_protein_g","calories_kcal"]',
        },
        {
          ...baseMeta('ath-full'),
          id: 'g-fld',
          date: '2026-05-01',
          startDate: '2026-05-01',
          title: 'Average 2.0 Catches per Match',
          domain: 'fielding',
          category: 'fielding',
          targetMetric: 'catches_per_match',
          unit: 'catches',
          baselineValue: 1.0,
          targetValue: 2.0,
          targetDate: '2026-06-30',
          goalStatus: 'active',
          progressStatus: 'not_started',
          relevantMetricsJson: '["catches_per_match","error_free_match_rate"]',
          ballType: 'LEATHER',
        },
      ])
      .run();

    // Link explicit training sessions & aligned sessions across multiple weeks
    const gymSess = [
      { id: 'sess-g1', date: '2026-05-03', vol: 3600, rpe: 7, dur: 60, explicit: true },
      { id: 'sess-g2', date: '2026-05-12', vol: 4400, rpe: 8, dur: 70, explicit: true },
      { id: 'sess-g3', date: '2026-05-20', vol: 4600, rpe: 8, dur: 65, explicit: false },
    ];
    for (const s of gymSess) {
      db.insert(schema.activitySessions)
        .values({
          ...baseMeta('ath-full'),
          id: s.id,
          date: s.date,
          durationMinutes: s.dur,
          activityType: 'gym',
          trainingDomain: 'PHYSICAL',
          rpe: s.rpe,
        })
        .run();
      db.insert(schema.physicalTraining)
        .values({
          ...baseMeta('ath-full'),
          id: `pt-${s.id}`,
          sessionId: s.id,
          goalId: s.explicit ? 'g-strength' : null,
          date: s.date,
          modality: 'gym',
          durationMinutes: s.dur,
          rpe: s.rpe,
          totalVolumeKg: s.vol,
        })
        .run();
    }

    // Explicit cricket skill training linked to fielding goal
    db.insert(schema.activitySessions)
      .values({
        ...baseMeta('ath-full'),
        id: 'sess-fld1',
        date: '2026-05-08',
        durationMinutes: 45,
        activityType: 'fielding drills',
        trainingDomain: 'CRICKET_SKILL',
        rpe: 6,
      })
      .run();
    db.insert(schema.cricketSkillTraining)
      .values({
        ...baseMeta('ath-full'),
        id: 'cs-fld1',
        sessionId: 'sess-fld1',
        goalId: 'g-fld',
        date: '2026-05-08',
        skillType: 'fielding',
        drillFocus: 'Slip catching reflexes',
        durationMinutes: 45,
        rpe: 6,
        catchesTaken: 45,
      })
      .run();

    // Daily meals summing cleanly per day for Nutrition goal (Day 1: 60+60=120g, Day 2: 140g -> avg 130g)
    db.insert(schema.nutritionRecords)
      .values([
        { ...baseMeta('ath-full'), id: 'n1', date: '2026-05-04', mealType: 'lunch', proteinG: 60, calories: 800, waterMl: 1000 },
        { ...baseMeta('ath-full'), id: 'n2', date: '2026-05-04', mealType: 'dinner', proteinG: 60, calories: 850, waterMl: 1200 },
        { ...baseMeta('ath-full'), id: 'n3', date: '2026-05-14', mealType: 'daily_total', proteinG: 140, calories: 2300, waterMl: 2800 },
      ])
      .run();

    // Match + fielding catches (2 catches -> avg 2.0 catches/match)
    db.insert(schema.matches)
      .values({
        ...baseMeta('ath-full'),
        id: 'm-f1',
        date: '2026-05-16',
        opponent: 'Fielding Rivals',
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
      })
      .run();
    db.insert(schema.fieldingPerformances)
      .values({
        ...baseMeta('ath-full'),
        id: 'fp-1',
        matchId: 'm-f1',
        date: '2026-05-16',
        catches: 2,
        errors: 0,
      })
      .run();

    // Link recommendation to strength goal
    db.insert(schema.recommendations)
      .values({
        ...baseMeta('ath-full'),
        id: 'rec-str-1',
        date: '2026-05-15',
        recommendationType: 'weekly',
        category: 'physical',
        topicKey: 'gym_volume_progression',
        headline: 'Progressive overload squat volume',
        observation: 'Strength volume climbed across 2 gym sessions.',
        summary: 'Consistent intensity without fatigue spikes.',
        evidencePoints: '["3600 kg -> 4400 kg"]',
        confidence: 'moderate',
        confidenceScore: 72,
        actionText: 'Add 1 working set per compound lift this week.',
        monitorMetric: 'gym_volume_kg',
        goalId: 'g-strength',
        feedbackStatus: 'accepted',
      })
      .run();

    const evals = evaluateAllGoalsProgress({
      athleteId: 'ath-full',
      dataClass: 'REAL',
      referenceDate: '2026-05-22',
      sqlite,
      db,
    });

    const strEval = evals.find(g => g.id === 'g-strength')!;
    assert.equal(strEval.trainingCompleted.sessionsCount, 3);
    assert.equal(strEval.trainingCompleted.explicitlyLinkedCount, 2);
    assert.equal(strEval.trainingCompleted.totalMinutes, 195);
    assert.equal(strEval.currentValue, 4200); // (3600 + 4400 + 4600)/3
    assert.equal(strEval.performanceChanges.deltaFromBaseline, 1200);
    assert.equal(strEval.performanceChanges.directionLabel, 'improving');
    assert.equal(strEval.progressPercent, 60); // (4200-3000)/(5000-3000) = 60%
    assert.equal(strEval.progressOverTime.length, 3);
    assert.ok(strEval.consistency.weeklyConsistencyPct != null && strEval.consistency.weeklyConsistencyPct > 0);
    assert.equal(strEval.relevantEvidence.linkedRecommendationsCount, 1);

    const nutrEval = evals.find(g => g.id === 'g-nutr')!;
    assert.equal(nutrEval.currentValue, 130); // (120 + 140)/2 -> NOT 86.7 avg over 3 meal rows!
    assert.equal(nutrEval.progressPercent, 75); // (130-100)/(140-100) = 75%

    const fldEval = evals.find(g => g.id === 'g-fld')!;
    assert.equal(fldEval.currentValue, 2);
    assert.equal(fldEval.trainingCompleted.explicitlyLinkedCount, 1);

    // Test ELEVN Intelligence Workspace integration + conversation history goalId persistence + fallback
    const evidence = await retrieveFreshQuestionEvidence({
      question: 'How are my goals progressing and what adjustments should I make?',
      athleteId: 'ath-full',
      dataClass: 'REAL',
      focusGoalId: 'g-strength',
      referenceDate: '2026-05-22',
      sqlite,
      db,
    });
    assert.ok(evidence.detectedIntents.includes('goals_progress'));
    assert.ok(evidence.goalEvaluations.length >= 1);
    assert.equal(evidence.goalEvaluations[0].id, 'g-strength');

    const turn = await executeIntelligenceChatTurn({
      athleteId: 'ath-full',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Review my progress on my strength goal and suggest adjustments.' }],
      contextData: makeStubContext('ath-full', 'REAL'),
      focusGoalId: 'g-strength',
      simulateGroqFailure: true,
      sqlite,
      db,
    });
    assert.equal(turn.fallbackUsed, true);
    assert.ok(turn.sessionId);
    assert.ok(turn.reply.includes('Development Goals & Verified Progress'));
    assert.ok(turn.reply.includes('Raise Gym Strength Volume to 5000 kg'));
    assert.ok(turn.reply.includes('Suggested adjustment:'));

    const savedSess = db
      .select()
      .from(schema.conversationSessions)
      .where(eq(schema.conversationSessions.id, turn.sessionId!))
      .get();
    assert.equal(savedSess?.goalId, 'g-strength');
  });

  it('rejects TEST/UNKNOWN dataClass isolation violations in services and /api/goals handlers', async () => {
    const { db } = createTestDb();
    assert.throws(
      () =>
        evaluateAllGoalsProgress({
          athleteId: 'any',
          dataClass: 'TEST' as unknown as 'REAL',
          db,
        }),
      /Analytics isolation violation/
    );

    const auth = setupIsolatedTestAuthDb('goals-api');
    try {
      const getTest = await goalsGetHandler(
        new NextRequest('http://localhost/api/goals?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getTest.status, 403);

      const postTest = await goalsPostHandler(
        new NextRequest('http://localhost/api/goals', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ dataClass: 'TEST', title: 'X', category: 'batting' }),
        })
      );
      assert.equal(postTest.status, 403);

      const postInvalidDates = await goalsPostHandler(
        new NextRequest('http://localhost/api/goals?env=demo', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({
            title: 'Invalid dates',
            category: 'batting',
            startDate: '2026-06-20',
            targetDate: '2026-06-01',
            targetValue: 40,
          }),
        })
      );
      assert.equal(postInvalidDates.status, 400);

      const patchBadStatus = await goalsPatchHandler(
        new NextRequest('http://localhost/api/goals?env=demo', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ goalId: 'nonexistent', goalStatus: 'done' }),
        })
      );
      assert.equal(patchBadStatus.status, 400);
    } finally {
      auth.cleanup();
    }
  });
});
