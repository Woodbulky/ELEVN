import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  enforceRecommendationNonCausation,
  generateDailyRecommendation,
  generateImmediateRecommendation,
  generateWeeklyRecommendation,
  listStructuredRecommendations,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence';
import {
  GET as getRecApi,
  PATCH as patchRecApi,
  POST as postRecApi,
} from '@/app/api/intelligence/recommendations/route';
import type { DataClass, TrainingDomain } from '@/types';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

const NOW = '2026-05-15T10:00:00.000Z';

function createTestDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedAthleteWithGoals(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId: string,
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

  db.insert(schema.athleteGoals)
    .values({
      id: `${athleteId}-goal-bat`,
      athleteId,
      dataClass,
      date: '2026-05-01',
      title: 'Sustain T20 Leather Batting Strike Rate >= 135',
      domain: 'batting',
      targetMetric: 'batting_strike_rate',
      baselineValue: 122,
      targetValue: 135,
      goalStatus: 'active',
      ballType: 'LEATHER',
      format: 'T20',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.athleteGoals)
    .values({
      id: `${athleteId}-goal-sleep`,
      athleteId,
      dataClass,
      date: '2026-05-01',
      title: 'Average 7.5+ Hours Nightly Sleep',
      domain: 'sleep',
      targetMetric: 'sleep_duration_hours',
      baselineValue: 6.8,
      targetValue: 7.5,
      goalStatus: 'active',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.athleteGoals)
    .values({
      id: `${athleteId}-goal-phys`,
      athleteId,
      dataClass,
      date: '2026-05-01',
      title: 'Maintain Physical Conditioning Load Stability',
      domain: 'physical',
      targetMetric: 'physical_daily_load',
      baselineValue: 400,
      targetValue: 450,
      goalStatus: 'active',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

function seedSufficientHistory(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO' = 'REAL'
) {
  seedAthleteWithGoals(db, athleteId, dataClass);

  const matchDates = [
    '2026-05-02',
    '2026-05-04',
    '2026-05-06',
    '2026-05-09',
    '2026-05-11',
    '2026-05-14',
  ];
  const runs = [38, 42, 40, 44, 41, 18]; // final match drops sharply so unfavorable deviation fires clearly
  const balls = [28, 30, 29, 31, 30, 26];

  matchDates.forEach((date, i) => {
    const matchId = `m-${athleteId}-${i + 1}`;
    db.insert(schema.matches)
      .values({
        id: matchId,
        athleteId,
        dataClass,
        date,
        opponent: `Club ${i + 1}`,
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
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
        fours: 3,
        sixes: i < 5 ? 2 : 0,
        dismissal: 'Caught',
        battingPosition: 3,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  });

  const trainingRows: Array<{
    id: string;
    date: string;
    type: string;
    domain: TrainingDomain;
    modality: string;
    dur: number;
    rpe: number;
    volumeKg: number | null;
  }> = [
    { id: 't-1', date: '2026-05-03', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 60, rpe: 7, volumeKg: 3400 },
    { id: 't-2', date: '2026-05-06', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 60, rpe: 7, volumeKg: 3500 },
    { id: 't-3', date: '2026-05-09', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 60, rpe: 7, volumeKg: 3600 },
    { id: 't-4', date: '2026-05-12', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 65, rpe: 7, volumeKg: 3700 },
    { id: 't-5', date: '2026-05-15', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 95, rpe: 9, volumeKg: 4900 },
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
        intensity: 'High',
        rpe: t.rpe,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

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
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  }

  const sleepVals = [7.6, 7.5, 7.7, 7.4, 7.6, 5.4];
  const wellnessDates = ['2026-05-04', '2026-05-06', '2026-05-09', '2026-05-11', '2026-05-14', '2026-05-15'];
  wellnessDates.forEach((date, i) => {
    db.insert(schema.sleepRecords)
      .values({
        id: `${athleteId}-slp-${i}`,
        athleteId,
        dataClass,
        date,
        durationHours: sleepVals[i],
        quality: i === 5 ? 2 : 4,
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
        energy: i === 5 ? 2 : 7,
        fatigue: i === 5 ? 8 : 3,
        soreness: 3,
        stress: 3,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();
  });
}

describe('ELEVN Recommendation Engine', () => {
  it('generates immediate, daily, and weekly recommendations with all 10 required fields and aligned athlete goals', async () => {
    const { sqlite, db } = createTestDb();
    seedSufficientHistory(db, 'ath-rec-full', 'REAL');

    // 1. Immediate (Match)
    const immMatch = await generateImmediateRecommendation({
      athleteId: 'ath-rec-full',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-rec-full-6',
      date: '2026-05-14',
      sqlite,
      db,
    });
    assert.equal(immMatch.generated, true);
    assert.ok(immMatch.recommendation);
    const rImm = immMatch.recommendation!;
    assert.equal(rImm.recommendationType, 'immediate');
    assert.ok(rImm.title.length > 0);
    assert.ok(rImm.observation.length > 0);
    assert.ok(rImm.reasoning.length > 0);
    assert.ok(rImm.supportingEvidence.length >= 2);
    assert.ok(['high', 'moderate', 'low'].includes(rImm.confidence));
    assert.ok(rImm.suggestedAction.length > 0);
    assert.ok(rImm.monitoringMetric);
    assert.ok(rImm.relevantGoal);
    assert.equal(rImm.relevantGoal!.id, 'ath-rec-full-goal-bat');
    assert.equal(rImm.creationDate, '2026-05-14');
    assert.equal(rImm.status, 'new');

    // 2. Immediate (Training)
    const immTrain = await generateImmediateRecommendation({
      athleteId: 'ath-rec-full',
      dataClass: 'REAL',
      target: 'training',
      entityId: 'ath-rec-full-t-5',
      date: '2026-05-15',
      activityHint: 'gym',
      sqlite,
      db,
    });
    assert.equal(immTrain.generated, true);
    assert.equal(immTrain.recommendation!.recommendationType, 'immediate');
    assert.ok(immTrain.recommendation!.monitoringMetric);

    // 3. Daily
    const daily = await generateDailyRecommendation({
      athleteId: 'ath-rec-full',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });
    assert.equal(daily.generated, true);
    assert.equal(daily.recommendation!.recommendationType, 'daily');
    assert.ok(daily.recommendation!.relevantGoal);

    // 4. Weekly
    const weekly = await generateWeeklyRecommendation({
      athleteId: 'ath-rec-full',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      weekKey: '2026-W20',
      sqlite,
      db,
    });
    assert.equal(weekly.generated, true);
    assert.equal(weekly.recommendation!.recommendationType, 'weekly');
    assert.ok(weekly.recommendation!.supportingEvidence.length >= 3);
  });

  it('suppresses recommendation generation completely when supporting evidence is insufficient', async () => {
    const { sqlite, db } = createTestDb();
    seedAthleteWithGoals(db, 'ath-sparse', 'REAL');

    // Single isolated match + single isolated sleep log (< 2 historical baseline points)
    db.insert(schema.matches)
      .values({
        id: 'm-sparse-1',
        athleteId: 'ath-sparse',
        dataClass: 'REAL',
        date: '2026-05-14',
        opponent: 'Solo XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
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
        id: 'bat-sparse-1',
        matchId: 'm-sparse-1',
        athleteId: 'ath-sparse',
        dataClass: 'REAL',
        date: '2026-05-14',
        runs: 22,
        balls: 18,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const immRes = await generateImmediateRecommendation({
      athleteId: 'ath-sparse',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-sparse-1',
      date: '2026-05-14',
      sqlite,
      db,
    });
    assert.equal(immRes.generated, false);
    assert.equal(immRes.suppressedReason, 'insufficient_evidence');
    assert.equal(immRes.recommendation, null);

    const dailyRes = await generateDailyRecommendation({
      athleteId: 'ath-sparse',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });
    assert.equal(dailyRes.generated, false);
    assert.equal(dailyRes.suppressedReason, 'insufficient_evidence');

    const weeklyRes = await generateWeeklyRecommendation({
      athleteId: 'ath-sparse',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });
    assert.equal(weeklyRes.generated, false);
    assert.equal(weeklyRes.suppressedReason, 'insufficient_evidence');

    const rowCount = (
      sqlite
        .prepare(`SELECT COUNT(*) AS cnt FROM recommendations WHERE athlete_id = 'ath-sparse'`)
        .get() as { cnt: number }
    ).cnt;
    assert.equal(rowCount, 0);
  });

  it('supports all 5 recommendation statuses, respects prior dismissal cooldown, avoids duplicates, and enforces non-causation', async () => {
    const { sqlite, db } = createTestDb();
    seedSufficientHistory(db, 'ath-flow', 'REAL');

    // Generate immediate recommendation -> starts in 'new'
    const first = await generateImmediateRecommendation({
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-flow-6',
      date: '2026-05-14',
      sqlite,
      db,
    });
    assert.equal(first.generated, true);
    const recId = first.recommendationId!;

    // Duplicate re-run for same match updates cleanly without creating a second recommendation
    const dupRun = await generateImmediateRecommendation({
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-flow-6',
      date: '2026-05-14',
      sqlite,
      db,
    });
    assert.equal(dupRun.recommendationId, recId);

    // Transition: new -> accepted -> in_progress -> completed
    const accepted = updateRecommendationStatusAndFeedback({
      recommendationId: recId,
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      status: 'accepted',
      userFeedbackNote: 'Will adjust pre-match workload before Sunday',
      sqlite,
      db,
    });
    assert.equal(accepted.status, 'accepted');
    assert.equal(accepted.userFeedbackNote, 'Will adjust pre-match workload before Sunday');

    const inProg = updateRecommendationStatusAndFeedback({
      recommendationId: recId,
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      status: 'in_progress',
      sqlite,
      db,
    });
    assert.equal(inProg.status, 'in_progress');

    // Add post-recommendation match improvement (2026-05-18) to verify non-causal follow-up tracking
    db.insert(schema.matches)
      .values({
        id: 'm-ath-flow-post',
        athleteId: 'ath-flow',
        dataClass: 'REAL',
        date: '2026-05-18',
        opponent: 'Post XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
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
        id: 'bat-post-1',
        matchId: 'm-ath-flow-post',
        athleteId: 'ath-flow',
        dataClass: 'REAL',
        date: '2026-05-18',
        runs: 60,
        balls: 35,
        dismissal: 'Not Out',
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const completed = updateRecommendationStatusAndFeedback({
      recommendationId: recId,
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      status: 'completed',
      userFeedbackNote: 'Completed tap-down block',
      sqlite,
      db,
    });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.statusHistory.length, 4); // new, accepted, in_progress, completed
    assert.ok(completed.outcomeNote);
    assert.match(completed.outcomeNote!, /without.*causal proof|Observational tracking only/i);

    // Non-causation sanitizer catches causal claims
    const sanitized = enforceRecommendationNonCausation(
      'Completing this recommendation improved my strike rate.'
    );
    assert.doesNotMatch(sanitized, /\bcompleting this recommendation improved\b/i);

    // Continuity: new post-match recommendation incorporates prior completed recommendation & feedback note
    const nextRec = await generateImmediateRecommendation({
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-flow-post',
      date: '2026-05-18',
      sqlite,
      db,
    });
    assert.equal(nextRec.generated, true);
    assert.ok(
      nextRec.feedbackContextApplied.some(msg => msg.includes('completed')),
      'Expected prior completed recommendation context to be applied'
    );
    assert.match(nextRec.recommendation!.reasoning, /without causal proof/i);

    // Dismissing blocks immediate re-suggestion on same topic during cooldown
    const dismissed = updateRecommendationStatusAndFeedback({
      recommendationId: nextRec.recommendationId!,
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      status: 'dismissed',
      userFeedbackNote: 'Schedule already fixed this week',
      sqlite,
      db,
    });
    assert.equal(dismissed.status, 'dismissed');

    db.insert(schema.matches)
      .values({
        id: 'm-ath-flow-post2',
        athleteId: 'ath-flow',
        dataClass: 'REAL',
        date: '2026-05-19',
        opponent: 'Next XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        ballType: 'LEATHER',
        pitchType: 'TURF',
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
        id: 'bat-post-2',
        matchId: 'm-ath-flow-post2',
        athleteId: 'ath-flow',
        dataClass: 'REAL',
        date: '2026-05-19',
        runs: 48,
        balls: 31,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const blockedByDismissal = await generateImmediateRecommendation({
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-flow-post2',
      date: '2026-05-19',
      sqlite,
      db,
    });
    assert.equal(blockedByDismissal.generated, false);
    assert.equal(blockedByDismissal.suppressedReason, 'dismissed_cooldown');

    // Listing respects filters cleanly
    const completedOnly = listStructuredRecommendations({
      athleteId: 'ath-flow',
      dataClass: 'REAL',
      status: 'completed',
      sqlite,
      db,
    });
    assert.equal(completedOnly.length, 1);
    assert.equal(completedOnly[0].id, recId);
  });

  it('enforces REAL/DEMO isolation and input validation on /api/intelligence/recommendations', async () => {
    const auth = setupIsolatedTestAuthDb('rec-api');
    try {
      const getBad = await getRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations?dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getBad.status, 403);

      const getInvalidStatus = await getRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations?env=demo&status=invalid', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getInvalidStatus.status, 400);

      const postBadClass = await postRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ type: 'daily', dataClass: 'UNKNOWN' }),
        })
      );
      assert.equal(postBadClass.status, 403);

      const patchBadStatus = await patchRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ recommendationId: 'abc', status: 'bogus', env: 'demo' }),
        })
      );
      assert.equal(patchBadStatus.status, 400);
    } finally {
      auth.cleanup();
    }
  });
});
