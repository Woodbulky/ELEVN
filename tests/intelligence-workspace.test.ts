import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  executeIntelligenceChatTurn,
  generateDailyRecommendation,
  generateImmediateRecommendation,
  listConversationSessions,
  listStructuredInsights,
  loadConversationMessages,
  retrieveFreshQuestionEvidence,
  type IntelligenceContext,
} from '@/services/intelligence';
import type { TrainingDomain } from '@/types';

const NOW = '2026-05-15T10:00:00.000Z';

function createTestDb() {
  const sqlite = new Database(':memory:');
  initializeDatabase(sqlite);
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

function seedWorkspaceHistory(
  db: ReturnType<typeof drizzle<typeof schema>>,
  athleteId = 'ath-ws-1',
  dataClass: 'REAL' | 'DEMO' = 'REAL'
) {
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: 'Workspace Athlete',
      playingRole: 'All-rounder',
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  db.insert(schema.athleteGoals)
    .values({
      id: `${athleteId}-goal-1`,
      athleteId,
      dataClass,
      date: '2026-05-01',
      title: 'Maintain Leather T20 Economy <= 6.8',
      domain: 'bowling',
      targetMetric: 'bowling_economy',
      targetValue: 6.8,
      goalStatus: 'active',
      source: 'manual',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();

  const dates = ['2026-05-02', '2026-05-04', '2026-05-07', '2026-05-10', '2026-05-12', '2026-05-14'];
  const batRuns = [62, 54, 48, 22, 16, 58];
  const batBalls = [36, 34, 32, 24, 21, 35];
  const bowlRuns = [24, 28, 30, 38, 41, 22];
  const wkts = [2, 1, 2, 0, 1, 3];
  const sleeps = [8.1, 7.9, 7.8, 5.8, 5.6, 8.0];
  const energies = [8, 8, 7, 3, 2, 8];

  dates.forEach((date, i) => {
    const matchId = `m-${athleteId}-${i + 1}`;
    db.insert(schema.matches)
      .values({
        id: matchId,
        athleteId,
        dataClass,
        date,
        opponent: `Rivals ${i + 1}`,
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
        runs: batRuns[i],
        balls: batBalls[i],
        fours: 5,
        sixes: i < 3 || i === 5 ? 2 : 0,
        dismissal: i === 5 ? 'Not Out' : 'Caught',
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
        runsConceded: bowlRuns[i],
        wickets: wkts[i],
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    db.insert(schema.sleepRecords)
      .values({
        id: `slp-${athleteId}-${i}`,
        athleteId,
        dataClass,
        date,
        durationHours: sleeps[i],
        quality: sleeps[i] > 7 ? 4 : 2,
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
        id: `recov-${athleteId}-${i}`,
        athleteId,
        dataClass,
        date,
        energy: energies[i],
        fatigue: 10 - energies[i],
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

  const trainRows: Array<{
    id: string;
    date: string;
    type: string;
    domain: TrainingDomain;
    modality: string;
    dur: number;
    rpe: number;
    kg: number | null;
    distMeters: number | null;
  }> = [
    { id: 't1', date: '2026-05-03', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 60, rpe: 7, kg: 3400, distMeters: null },
    { id: 't2', date: '2026-05-06', type: 'running', domain: 'PHYSICAL', modality: 'running', dur: 36, rpe: 6, kg: null, distMeters: 6000 },
    { id: 't3', date: '2026-05-11', type: 'gym', domain: 'PHYSICAL', modality: 'gym', dur: 70, rpe: 8, kg: 4100, distMeters: null },
    { id: 't4', date: '2026-05-13', type: 'running', domain: 'PHYSICAL', modality: 'running', dur: 40, rpe: 7, kg: null, distMeters: 7200 },
  ];

  for (const t of trainRows) {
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
        id: `pt-${sessId}`,
        sessionId: sessId,
        athleteId,
        dataClass,
        date: t.date,
        modality: t.modality,
        durationMinutes: t.dur,
        rpe: t.rpe,
        totalVolumeKg: t.kg,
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

  db.insert(schema.insights)
    .values({
      id: `${athleteId}-ins-1`,
      athleteId,
      dataClass,
      matchId: `m-${athleteId}-6`,
      date: '2026-05-14',
      category: 'bowling',
      title: 'T20 Economy Improved Alongside 8h Sleep Window',
      explanation: '3/22 (5.50 Econ) vs 28d Leather Ground T20 baseline 7.65.',
      confidence: 'moderate',
      evidence: JSON.stringify({ context: 'Leather Ground T20', sampleCount: 6 }),
      source: 'system',
      recordStatus: 'active',
      recordedAt: NOW,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run();
}

function makeStubContext(athleteLabel = 'Workspace Athlete', dataClass: 'REAL' | 'DEMO' = 'REAL'): IntelligenceContext {
  return {
    environment: { mode: dataClass === 'DEMO' ? 'demo' : 'real', dataClass },
    athlete: {
      name: athleteLabel,
      role: 'All-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm medium',
      level: 'Club',
    },
    currentState: {
      battingSR: 142.3,
      battingBaseline: 130.0,
      battingDeviation: 9.5,
      bowlingEcon: 7.6,
      bowlingBaseline: 7.9,
      bowlingDeviation: -3.8,
      load7d: 1400,
      load28d: 3200,
      acwr: 1.15,
      acwrClass: 'Optimal',
      loadTrend: 'stable',
      latestSleep: 8.0,
      sleepBaseline: 7.2,
      sleepDeviation: 11.1,
      latestRecoveryScore: 80,
      recoveryBaseline: 72,
      matchCount: 6,
      sessionCount: 4,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

describe('ELEVN Interactive Intelligence Workspace Backend', () => {
  it('retrieves fresh database evidence cleanly for all 7 athlete intelligence questions and updates after new records', async () => {
    const { sqlite, db } = createTestDb();
    seedWorkspaceHistory(db, 'ath-ws-1', 'REAL');

    await generateImmediateRecommendation({
      athleteId: 'ath-ws-1',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-ws-1-6',
      date: '2026-05-14',
      sqlite,
      db,
    });
    await generateDailyRecommendation({
      athleteId: 'ath-ws-1',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });

    const examplePrompts: Array<{ q: string; expectedIntent: string }> = [
      { q: 'Why did my performance change?', expectedIntent: 'performance_change' },
      { q: 'What was different before my best matches?', expectedIntent: 'best_matches' },
      { q: 'Compare my recent bowling performances.', expectedIntent: 'bowling_comparison' },
      { q: 'How is my athletic development progressing?', expectedIntent: 'athletic_development' },
      { q: 'What relationships exist between my workload and performance?', expectedIntent: 'workload_relationships' },
      { q: 'What should I prioritize this week?', expectedIntent: 'weekly_priorities' },
      { q: 'Show me the historical evidence.', expectedIntent: 'historical_evidence' },
    ];

    for (const item of examplePrompts) {
      const bundle = await retrieveFreshQuestionEvidence({
        question: item.q,
        athleteId: 'ath-ws-1',
        dataClass: 'REAL',
        referenceDate: '2026-05-15',
        sqlite,
        db,
      });

      assert.ok(
        bundle.detectedIntents.includes(item.expectedIntent as (typeof bundle.detectedIntents)[number]),
        `Expected intent '${item.expectedIntent}' for question "${item.q}", got ${bundle.detectedIntents.join(', ')}`
      );
      assert.ok(bundle.keyMetrics.length > 0);
      assert.ok(bundle.deterministicFallbackAnswer.length > 40);
      assert.ok(bundle.limitations.length >= 2);
      assert.doesNotMatch(bundle.deterministicFallbackAnswer, /\bcaused\b|\bproves causality\b/i);
    }

    // Mutate DB cleanly with a new match and verify next question retrieves the fresh match immediately
    db.insert(schema.matches)
      .values({
        id: 'm-ath-ws-1-fresh',
        athleteId: 'ath-ws-1',
        dataClass: 'REAL',
        date: '2026-05-15',
        opponent: 'Fresh Challengers XI',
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

    db.insert(schema.bowlingPerformances)
      .values({
        id: 'bowl-ath-ws-fresh',
        matchId: 'm-ath-ws-1-fresh',
        athleteId: 'ath-ws-1',
        dataClass: 'REAL',
        date: '2026-05-15',
        overs: 4.0,
        runsConceded: 16,
        wickets: 4,
        source: 'manual',
        recordStatus: 'active',
        measurementUnits: '{}',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const freshBowling = await retrieveFreshQuestionEvidence({
      question: 'Compare my recent bowling performances.',
      athleteId: 'ath-ws-1',
      dataClass: 'REAL',
      referenceDate: '2026-05-15',
      sqlite,
      db,
    });
    assert.ok(
      freshBowling.comparisons.some(c => c.label.includes('Fresh Challengers XI') && c.metrics.includes('4/16')),
      'Expected newly inserted bowling spell to appear in fresh question evidence'
    );
  });

  it('retains analytical answers & evidence on Groq failure, tracks opened recommendation focus, and saves multi-turn conversation history', async () => {
    const { sqlite, db } = createTestDb();
    seedWorkspaceHistory(db, 'ath-ws-2', 'REAL');

    const imm = await generateImmediateRecommendation({
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      target: 'match',
      entityId: 'm-ath-ws-2-6',
      date: '2026-05-14',
      sqlite,
      db,
    });
    assert.ok(imm.recommendationId);

    // Turn 1 with Groq failure simulated + focused recommendation opened
    const turn1 = await executeIntelligenceChatTurn({
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'Explain why confidence and metrics look like this.' }],
      contextData: makeStubContext('ath-ws-2', 'REAL'),
      focusRecommendationId: imm.recommendationId,
      simulateGroqFailure: true,
      sqlite,
      db,
    });

    assert.equal(turn1.fallbackUsed, true);
    assert.ok(turn1.groqErrorNote);
    assert.ok(turn1.sessionId);
    assert.ok(turn1.evidenceBundle.focusedItem);
    assert.equal(turn1.evidenceBundle.focusedItem!.type, 'recommendation');
    assert.ok(turn1.reply.includes('Validated Metrics'));

    // Follow-up Turn 2 maintaining same conversation sessionId
    const turn2 = await executeIntelligenceChatTurn({
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      sessionId: turn1.sessionId,
      messages: [
        { role: 'user', content: 'Explain why confidence and metrics look like this.' },
        { role: 'assistant', content: turn1.reply },
        { role: 'user', content: 'What relationships exist between my workload and performance?' },
      ],
      contextData: makeStubContext('ath-ws-2', 'REAL'),
      simulateGroqFailure: true,
      sqlite,
      db,
    });

    assert.equal(turn2.sessionId, turn1.sessionId);
    assert.ok(turn2.evidenceBundle.detectedIntents.includes('workload_relationships'));

    // Verify full persisted conversation history + per-message evidence bundles restore cleanly
    const sessions = listConversationSessions({
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].messageCount, 4);

    const restoredMsgs = loadConversationMessages({
      sessionId: turn1.sessionId!,
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(restoredMsgs.length, 4);
    assert.equal(restoredMsgs[0].recommendationId, imm.recommendationId);
    assert.ok(restoredMsgs[1].evidenceBundle);
    assert.ok(restoredMsgs[3].evidenceBundle!.detectedIntents.includes('workload_relationships'));

    const insightsList = listStructuredInsights({
      athleteId: 'ath-ws-2',
      dataClass: 'REAL',
      sqlite,
      db,
    });
    assert.equal(insightsList.length, 1);
  });

  it('strictly blocks TEST and UNKNOWN datasets across insights, evidence retrieval, and conversation history', async () => {
    const { sqlite, db } = createTestDb();

    assert.throws(
      () => listStructuredInsights({ athleteId: 'x', dataClass: 'TEST', sqlite, db }),
      /Analytics isolation violation/
    );
    assert.throws(
      () => listConversationSessions({ athleteId: 'x', dataClass: 'UNKNOWN', sqlite, db }),
      /Analytics isolation violation/
    );
    await assert.rejects(
      () =>
        retrieveFreshQuestionEvidence({
          question: 'Show historical evidence',
          athleteId: 'x',
          dataClass: 'TEST',
          sqlite,
          db,
        }),
      /Analytics isolation violation/
    );
  });
});
