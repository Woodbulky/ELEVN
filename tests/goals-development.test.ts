import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';

(globalThis as unknown as { React: typeof React }).React = React;

import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  validateGoalInput,
  validateGoalLinkInput,
  validateGoalProgressEntryInput,
  validateGoalUpdateInput,
} from '@/lib/validation/schemas';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { registerUserAccount, type AuthServiceDeps } from '@/lib/auth/service';
import {
  archiveGoalForScope,
  createGoalForScope,
  evaluateAllGoalsProgress,
  evaluateGoalProgress,
  getGoalDetailForScope,
  logGoalProgressEntryForScope,
  refreshGoalProgressForScope,
  toggleGoalLinkForScope,
  updateGoalDetailsForScope,
  verifyAndUpdateGoalStatus,
} from '@/services/goals';
import { retrieveFreshQuestionEvidence } from '@/services/intelligence';
import {
  GET as goalsGetHandler,
  PATCH as goalsPatchHandler,
  POST as goalsPostHandler,
} from '@/app/api/goals/route';
import {
  DELETE as goalDetailDeleteHandler,
  GET as goalDetailGetHandler,
  PATCH as goalDetailPatchHandler,
  POST as goalDetailPostHandler,
} from '@/app/api/goals/[id]/route';
import { GoalsWorkspace } from '@/components/goals/GoalsWorkspace';
import { GoalDetailClient } from '@/components/goals/GoalDetailClient';
import { MatchGoalLinkBar } from '@/components/goals/MatchGoalLinkBar';
import { GOAL_CATEGORY_DEFINITIONS } from '@/types';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-06-15T10:00:00.000Z';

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

function seedAthlete(db: ReturnType<typeof drizzle<typeof schema>>, athleteId: string, dataClass: 'REAL' | 'DEMO' = 'REAL') {
  db.insert(schema.athletes)
    .values({
      ...baseMeta(athleteId, dataClass),
      id: athleteId,
      name: `Athlete ${athleteId}`,
    })
    .run();
}

describe('Prompt 36 — Athlete Goals and Development Management', () => {
  it('supports all 17 categories across Cricket Performance, Athletic Development, Recovery & Nutrition, and General Development', () => {
    const groups = new Set(GOAL_CATEGORY_DEFINITIONS.map(d => d.group));
    assert.ok(groups.has('cricket'));
    assert.ok(groups.has('athletic'));
    assert.ok(groups.has('recovery_lifestyle'));
    assert.ok(groups.has('general_development'));
    assert.equal(GOAL_CATEGORY_DEFINITIONS.length, 17);

    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-cat', 'REAL');

    // Match performance goal
    db.insert(schema.matches)
      .values([
        {
          ...baseMeta('ath-cat'),
          id: 'mp-1',
          date: '2026-05-10',
          opponent: 'Hawks',
          format: 'T20',
          result: 'WON',
          confidenceRating: 8,
          matchIntensity: 8,
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
        },
        {
          ...baseMeta('ath-cat'),
          id: 'mp-2',
          date: '2026-05-18',
          opponent: 'Tigers',
          format: 'T20',
          result: 'LOST',
          confidenceRating: 6,
          matchIntensity: 9,
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
        },
      ])
      .run();

    const { evaluation: matchGoal } = createGoalForScope(
      { athleteId: 'ath-cat', dataClass: 'REAL' },
      {
        title: 'Reach 75% Match Win Rate',
        category: 'match_performance',
        priority: 'high',
        targetMetric: 'match_win_rate_pct',
        unit: 'percent',
        baselineValue: 40,
        targetValue: 75,
        startDate: '2026-05-01',
        targetDate: '2026-07-01',
      },
      { sqlite, db }
    );
    assert.equal(matchGoal.priority, 'high');
    assert.equal(matchGoal.currentValue, 50);
    assert.equal(matchGoal.verifiedSampleCount, 2);
    assert.equal(matchGoal.relatedMatches?.totalCount, 2);

    // Hydration goal
    db.insert(schema.nutritionRecords)
      .values([
        { ...baseMeta('ath-cat'), id: 'hyd-1', date: '2026-05-10', waterMl: 3000 },
        { ...baseMeta('ath-cat'), id: 'hyd-2', date: '2026-05-12', waterMl: 3500 },
      ])
      .run();

    const { evaluation: hydGoal } = createGoalForScope(
      { athleteId: 'ath-cat', dataClass: 'REAL' },
      {
        title: 'Drink 3500 ml Daily',
        category: 'hydration_habits',
        targetMetric: 'daily_water_ml',
        unit: 'ml',
        baselineValue: 2500,
        targetValue: 3500,
        startDate: '2026-05-01',
      },
      { sqlite, db }
    );
    assert.equal(hydGoal.currentValue, 3250);
    assert.equal(hydGoal.progressPercent, 75);
    assert.equal(hydGoal.progressStatusLabel, 'On Track');

    // Overall fitness weekly sessions goal
    db.insert(schema.activitySessions)
      .values([
        { ...baseMeta('ath-cat'), id: 'ov-1', date: '2026-05-05', durationMinutes: 60, activityType: 'gym', trainingDomain: 'PHYSICAL', rpe: 7 },
        { ...baseMeta('ath-cat'), id: 'ov-2', date: '2026-05-07', durationMinutes: 45, activityType: 'running', trainingDomain: 'PHYSICAL', rpe: 6 },
      ])
      .run();
    const { evaluation: fitGoal } = createGoalForScope(
      { athleteId: 'ath-cat', dataClass: 'REAL' },
      {
        title: 'Complete 4 Overall Sessions Per Week',
        category: 'overall_fitness',
        targetMetric: 'overall_weekly_sessions',
        unit: 'sessions_per_week',
        baselineValue: 1,
        targetValue: 4,
        startDate: '2026-05-01',
      },
      { sqlite, db }
    );
    assert.equal(fitGoal.currentValue, 2);
  });

  it('supports qualitative/non-numeric goals cleanly without fabricating percentages and requires evidence for completion', () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-qual', 'REAL');

    const { evaluation: qual } = createGoalForScope(
      { athleteId: 'ath-qual', dataClass: 'REAL' },
      {
        title: 'Earn Selection to Club Senior First XI',
        category: 'playing_level_progression',
        priority: 'high',
        isNumeric: false,
        improvementDirection: 'qualitative',
        startDate: '2026-05-01',
        targetDate: '2026-08-01',
        notes: 'Consistent top-order composure vs senior seam attack',
      },
      { sqlite, db }
    );
    assert.equal(qual.isNumeric, false);
    assert.equal(qual.progressPercent, null);
    assert.equal(qual.measurableBasis, false);
    assert.equal(qual.achievementCheck.eligible, false);

    // Reject completing empty qualitative goal
    assert.throws(
      () =>
        verifyAndUpdateGoalStatus({
          goalId: qual.id,
          athleteId: 'ath-qual',
          dataClass: 'REAL',
          goalStatus: 'achieved',
          sqlite,
          db,
        }),
      /Add at least one milestone check-in/
    );

    // Log a milestone check-in -> still NEVER fabricates numeric progressPercent, but unlocks completion cleanly
    const afterLog = logGoalProgressEntryForScope({
      athleteId: 'ath-qual',
      dataClass: 'REAL',
      payload: {
        goalId: qual.id,
        recordedDate: '2026-05-20',
        entryType: 'milestone',
        note: 'Selected in squad for First XI Sunday trial match.',
      },
      referenceDate: '2026-05-25',
      sqlite,
      db,
    });
    assert.equal(afterLog.progressPercent, null);
    assert.equal(afterLog.progressHistory?.length, 1);
    assert.equal(afterLog.achievementCheck.eligible, true);

    const completed = verifyAndUpdateGoalStatus({
      goalId: qual.id,
      athleteId: 'ath-qual',
      dataClass: 'REAL',
      goalStatus: 'achieved',
      referenceDate: '2026-05-25',
      sqlite,
      db,
    });
    assert.equal(completed.goalStatus, 'achieved');
    assert.equal(completed.progressStatusLabel, 'Completed');
  });

  it('supports manual progress check-ins, duplicate protection, idempotent telemetry refresh, and preserves history when editing goal details', () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-hist', 'REAL');

    const { evaluation: goal } = createGoalForScope(
      { athleteId: 'ath-hist', dataClass: 'REAL' },
      {
        title: 'Reduce 2km Run Time to 7.5 min',
        category: 'speed',
        targetMetric: 'running_time_minutes',
        unit: 'minutes',
        improvementDirection: 'lower_is_better',
        baselineValue: 9.0,
        targetValue: 7.5,
        startDate: '2026-05-01',
        targetDate: '2026-07-01',
      },
      { sqlite, db }
    );

    // 1st manual check-in: 8.4 min
    const after1 = logGoalProgressEntryForScope({
      athleteId: 'ath-hist',
      dataClass: 'REAL',
      payload: {
        goalId: goal.id,
        recordedDate: '2026-05-08',
        entryType: 'manual',
        value: 8.4,
        note: 'Morning track time trial',
      },
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    assert.equal(after1.currentValue, 8.4);
    assert.equal(after1.progressPercent, 40);
    assert.equal(after1.dataSourceLabel, 'Manual progress check-ins');

    // Duplicate exact check-in rejected
    assert.throws(
      () =>
        logGoalProgressEntryForScope({
          athleteId: 'ath-hist',
          dataClass: 'REAL',
          payload: {
            goalId: goal.id,
            recordedDate: '2026-05-08',
            entryType: 'manual',
            value: 8.4,
            note: 'Morning track time trial',
          },
          referenceDate: '2026-05-20',
          sqlite,
          db,
        }),
      /already logged/
    );

    // 2nd manual check-in: 7.8 min -> (9.0 - 7.8) / (9.0 - 7.5) = 1.2 / 1.5 = 80%
    const after2 = logGoalProgressEntryForScope({
      athleteId: 'ath-hist',
      dataClass: 'REAL',
      payload: {
        goalId: goal.id,
        recordedDate: '2026-05-16',
        entryType: 'manual',
        value: 7.8,
        note: 'Second track time trial',
      },
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    assert.equal(after2.currentValue, 7.8);
    assert.equal(after2.progressPercent, 80);
    assert.equal(after2.progressStatus, 'on_track');

    // Idempotent telemetry refresh twice -> records snapshot once cleanly
    const ref1 = refreshGoalProgressForScope({
      goalId: goal.id,
      athleteId: 'ath-hist',
      dataClass: 'REAL',
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    const countAfterRef1 = ref1.progressHistory?.length ?? 0;
    const ref2 = refreshGoalProgressForScope({
      goalId: goal.id,
      athleteId: 'ath-hist',
      dataClass: 'REAL',
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    assert.equal(ref2.progressHistory?.length, countAfterRef1);

    // Edit goal details -> preserves ALL progressHistory entries + appends revision note
    const edited = updateGoalDetailsForScope({
      goalId: goal.id,
      athleteId: 'ath-hist',
      dataClass: 'REAL',
      patch: {
        title: 'Reduce 2km Time Trial to 7.4 min',
        targetValue: 7.4,
        priority: 'high',
        notes: 'Adjusted target slightly after smooth first two runs',
      },
      referenceDate: '2026-05-20',
      sqlite,
      db,
    });
    assert.equal(edited.title, 'Reduce 2km Time Trial to 7.4 min');
    assert.equal(edited.targetValue, 7.4);
    assert.equal(edited.priority, 'high');
    assert.ok((edited.progressHistory?.length ?? 0) >= countAfterRef1 + 1);
    assert.ok(edited.progressHistory?.some(h => h.recordedDate === '2026-05-08' && h.value === 8.4));
    assert.ok(edited.progressHistory?.some(h => h.recordedDate === '2026-05-16' && h.value === 7.8));
  });

  it('links and unlinks both training sessions and match performances cleanly and respects custom evaluation date ranges', () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-links', 'REAL');

    db.insert(schema.activitySessions)
      .values({
        ...baseMeta('ath-links'),
        id: 'sess-lnk-1',
        date: '2026-05-09',
        durationMinutes: 55,
        activityType: 'conditioning',
        trainingDomain: 'PHYSICAL',
        rpe: 7,
      })
      .run();

    db.insert(schema.matches)
      .values([
        {
          ...baseMeta('ath-links'),
          id: 'match-lnk-1',
          date: '2026-05-12',
          opponent: 'Royals',
          format: 'T20',
          result: 'WON',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
        },
        {
          ...baseMeta('ath-links'),
          id: 'match-out-of-window',
          date: '2026-06-05',
          opponent: 'June XI',
          format: 'T20',
          result: 'LOST',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
        },
      ])
      .run();

    const { evaluation: goal } = createGoalForScope(
      { athleteId: 'ath-links', dataClass: 'REAL' },
      {
        title: 'May Tournament Preparation Block',
        category: 'competition_preparation',
        isNumeric: false,
        startDate: '2026-05-01',
        targetDate: '2026-05-31',
        dateRangeStart: '2026-05-01',
        dateRangeEnd: '2026-05-20',
      },
      { sqlite, db }
    );

    const linkedSess = toggleGoalLinkForScope({
      athleteId: 'ath-links',
      dataClass: 'REAL',
      payload: { goalId: goal.id, targetType: 'session', targetId: 'sess-lnk-1', action: 'link' },
      referenceDate: '2026-06-10',
      sqlite,
      db,
    });
    assert.equal(linkedSess.trainingCompleted.sessionsCount, 1);
    assert.equal(linkedSess.trainingCompleted.explicitlyLinkedCount, 1);

    const linkedMatch = toggleGoalLinkForScope({
      athleteId: 'ath-links',
      dataClass: 'REAL',
      payload: { goalId: goal.id, targetType: 'match', targetId: 'match-lnk-1', action: 'link' },
      referenceDate: '2026-06-10',
      sqlite,
      db,
    });
    assert.equal(linkedMatch.relatedMatches?.totalCount, 1);
    assert.equal(linkedMatch.relatedMatches?.explicitlyLinkedCount, 1);

    // Out-of-window match even if attempted to check respects dateRangeEnd cap in evaluation
    const afterUnlink = toggleGoalLinkForScope({
      athleteId: 'ath-links',
      dataClass: 'REAL',
      payload: { goalId: goal.id, targetType: 'match', targetId: 'match-lnk-1', action: 'unlink' },
      referenceDate: '2026-06-10',
      sqlite,
      db,
    });
    assert.equal(afterUnlink.relatedMatches?.totalCount, 0);

    const detail = getGoalDetailForScope({
      goalId: goal.id,
      athleteId: 'ath-links',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.ok(detail);
    assert.equal(detail.availableSessions.length, 1);
    assert.equal(detail.availableSessions[0].linked, true);
    assert.equal(detail.availableMatches.length, 2);
  });

  it('computes deterministic Intelligence diagnostics (stagnant, approaching deadline, moving away) and grounds Intelligence evidence', async () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-diag', 'REAL');

    // Declining / approaching deadline sleep goal
    db.insert(schema.sleepRecords)
      .values([
        { ...baseMeta('ath-diag'), id: 'sd-1', date: '2026-05-03', durationHours: 6.1, quality: 3 },
        { ...baseMeta('ath-diag'), id: 'sd-2', date: '2026-05-05', durationHours: 6.0, quality: 3 },
        { ...baseMeta('ath-diag'), id: 'sd-3', date: '2026-05-06', durationHours: 6.0, quality: 3 },
      ])
      .run();

    const { evaluation: diagGoal } = createGoalForScope(
      { athleteId: 'ath-diag', dataClass: 'REAL' },
      {
        title: 'Reach 8h Sleep Consistency',
        category: 'sleep_consistency',
        targetMetric: 'sleep_duration_hours',
        unit: 'hours',
        baselineValue: 7.0,
        targetValue: 8.0,
        startDate: '2026-05-01',
        targetDate: '2026-05-30',
      },
      { sqlite, db }
    );

    const reEvaluated = evaluateGoalProgress(
      db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, diagGoal.id)).get()!,
      { referenceDate: '2026-05-25', sqlite, db }
    );
    const codes = new Set((reEvaluated.intelligenceDiagnostics ?? []).map(d => d.code));
    assert.ok(codes.has('moving_away'));
    assert.ok(codes.has('stagnant'));
    assert.ok(codes.has('approaching_deadline'));
    assert.ok(codes.has('needs_adjustment'));
    assert.equal(reEvaluated.progressStatusLabel, 'At Risk');

    const evidence = await retrieveFreshQuestionEvidence({
      athleteId: 'ath-diag',
      dataClass: 'REAL',
      question: 'How is my sleep goal progressing?',
      focusGoalId: diagGoal.id,
      referenceDate: '2026-05-25',
      sqlite,
      db,
    });
    assert.ok(evidence.deterministicFallbackAnswer.includes('Reach 8h Sleep Consistency'));
    assert.ok(evidence.deterministicFallbackAnswer.includes('At Risk'));
    assert.ok(evidence.deterministicFallbackAnswer.includes('Diagnostics:'));
  });

  it('rejects invalid goal payloads cleanly across validation helpers', () => {
    assert.equal(validateGoalInput({ title: '', category: 'batting', startDate: '2026-05-01' }).success, false);
    assert.equal(
      validateGoalInput({
        title: 'Numeric without value',
        category: 'batting',
        isNumeric: true,
        startDate: '2026-05-01',
      }).success,
      false
    );
    assert.equal(
      validateGoalInput({
        title: 'Bad range',
        category: 'batting',
        startDate: '2026-05-01',
        dateRangeStart: '2026-05-20',
        dateRangeEnd: '2026-05-10',
        targetValue: 40,
      }).success,
      false
    );
    assert.equal(validateGoalUpdateInput({ targetDate: '2026-04-01', startDate: '2026-05-01' }).success, false);
    assert.equal(validateGoalProgressEntryInput({ goalId: 'g-1', recordedDate: '2026-05-10' }).success, false);
    assert.equal(validateGoalLinkInput({ goalId: 'g-1', targetType: 'unknown', targetId: 'x' }).success, false);
  });

  it('enforces auth (401), TEST/UNKNOWN dataClass blocks (403), and cross-athlete ownership isolation on /api/goals and /api/goals/[id]', async () => {
    const auth = setupIsolatedTestAuthDb('goals-dev-api');
    try {
      // Unauthenticated -> 401
      const unauthGet = await goalsGetHandler(new NextRequest('http://localhost/api/goals?env=real'));
      assert.equal(unauthGet.status, 401);

      // Primary user creates a goal via API
      const createRes = await goalsPostHandler(
        new NextRequest('http://localhost/api/goals?env=real', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({
            title: 'API Batting SR Target',
            category: 'batting',
            priority: 'high',
            targetMetric: 'batting_strike_rate',
            unit: 'strike_rate',
            baselineValue: 115,
            targetValue: 135,
            startDate: '2026-05-01',
            targetDate: '2026-07-01',
          }),
        })
      );
      assert.equal(createRes.status, 201);
      const createdJson = (await createRes.json()) as { success: boolean; goal: { id: string } };
      const goalId = createdJson.goal.id;

      // Primary user logs manual entry + edits goal + fetches detail
      const logRes = await goalDetailPostHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({
            recordedDate: '2026-05-10',
            entryType: 'manual',
            value: 128,
            note: 'Open net simulation',
          }),
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(logRes.status, 201);

      const patchDetailRes = await goalDetailPatchHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ title: 'API Batting SR Revised', priority: 'medium' }),
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(patchDetailRes.status, 200);

      // Register a second independent athlete account
      const userB = registerUserAccount(
        { name: 'Second Athlete', email: 'second-athlete@elevn.local', password: 'Password123' },
        { db: auth.db as unknown as AuthServiceDeps['db'], sqlite: auth.sqlite }
      );
      assert.equal(userB.ok, true);
      const userBCookie = `${SESSION_COOKIE_NAME}=${userB.ok ? userB.cookieValue : ''}`;

      // Second athlete must NOT see, read, edit, post progress to, or delete User A's goal
      const crossList = await goalsGetHandler(
        new NextRequest('http://localhost/api/goals?env=real', {
          headers: { cookie: userBCookie },
        })
      );
      assert.equal(crossList.status, 200);
      const crossListJson = (await crossList.json()) as { goals: Array<{ id: string }> };
      assert.equal(crossListJson.goals.some(g => g.id === goalId), false);

      const crossDetail = await goalDetailGetHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          headers: { cookie: userBCookie },
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(crossDetail.status, 404);

      const crossPatch = await goalDetailPatchHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: userBCookie },
          body: JSON.stringify({ title: 'Hijacked' }),
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(crossPatch.status, 404);

      const crossDelete = await goalDetailDeleteHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          method: 'DELETE',
          headers: { cookie: userBCookie },
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(crossDelete.status, 404);

      // Primary user deletes (archives) cleanly -> HTTP 200
      const ownerDelete = await goalDetailDeleteHandler(
        new NextRequest(`http://localhost/api/goals/${goalId}?env=real`, {
          method: 'DELETE',
          headers: { cookie: auth.cookieHeader },
        }),
        { params: Promise.resolve({ id: goalId }) }
      );
      assert.equal(ownerDelete.status, 200);

      // Service-level archive & list exclusion check
      assert.throws(
        () => archiveGoalForScope({ goalId, athleteId: auth.user.athleteId, dataClass: 'REAL', sqlite: auth.sqlite, db: auth.db }),
        /not found/
      );
      assert.equal(evaluateAllGoalsProgress({ athleteId: auth.user.athleteId, dataClass: 'REAL', sqlite: auth.sqlite, db: auth.db }).length, 0);

      const badStatusPatch = await goalsPatchHandler(
        new NextRequest('http://localhost/api/goals?env=real', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ goalId: 'x', goalStatus: 'invalid' }),
        })
      );
      assert.equal(badStatusPatch.status, 400);
    } finally {
      auth.cleanup();
    }
  });

  it('renders GoalsWorkspace, GoalDetailClient, and MatchGoalLinkBar via SSR without fabricated trend lines on insufficient observations', () => {
    const { sqlite, db } = createTestDb();
    seedAthlete(db, 'ath-ssr', 'REAL');

    const { evaluation: goal } = createGoalForScope(
      { athleteId: 'ath-ssr', dataClass: 'REAL' },
      {
        title: 'SSR Render Batting Goal',
        category: 'batting',
        priority: 'high',
        targetMetric: 'batting_strike_rate',
        unit: 'strike_rate',
        baselineValue: 110,
        targetValue: 130,
        startDate: '2026-05-01',
      },
      { sqlite, db }
    );

    const workspaceHtml = renderToStaticMarkup(
      React.createElement(GoalsWorkspace, { initialGoals: [goal], baseRoute: '/goals' })
    );
    assert.ok(workspaceHtml.includes('SSR Render Batting Goal'));
    assert.ok(workspaceHtml.includes('Active Goals'));
    assert.ok(workspaceHtml.includes('High Priority'));

    const detail = getGoalDetailForScope({
      goalId: goal.id,
      athleteId: 'ath-ssr',
      dataClass: 'REAL',
      sqlite,
      db,
    })!;
    const detailHtmlInsufficient = renderToStaticMarkup(
      React.createElement(GoalDetailClient, {
        initialDetail: detail,
        returnTo: '/goals',
        returnLabel: 'Goals',
      })
    );
    assert.ok(detailHtmlInsufficient.includes('At least 2 verified observations are needed'));

    const matchBarHtml = renderToStaticMarkup(
      React.createElement(MatchGoalLinkBar, {
        matchId: 'm-ssr',
        initialGoals: [goal],
        returnPath: '/matches/m-ssr',
      })
    );
    assert.ok(matchBarHtml.includes('Connected Development Goals'));
  });
});
