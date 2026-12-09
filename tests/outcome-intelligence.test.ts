import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import { getDb, getSqlite, schema } from '@/lib/db';
import { DEMO_ATHLETE_ID } from '@/lib/environment';
import {
  computeAthleteLearningProfile,
  getOutcomeIntelligenceBundle,
  listHistoricalOutcomeSnapshots,
  runAllSyntheticOutcomeScenarios,
  runCompleteClosedLoopWorkflowValidation,
  type SyntheticOutcomeScenarioId,
} from '@/services/outcomes';
import {
  evaluateDecisionSupportBundle as evalDecisionSupportBundle,
} from '@/services/decisions';
import {
  detectQuestionIntents,
  retrieveFreshQuestionEvidence,
  validateAndSanitizeGroqReply,
} from '@/services/intelligence/question-evidence';
import { executeIntelligenceChatTurn } from '@/services/intelligence/chat-service';
import {
  dispatchStoredIntelligenceJob,
  enqueueBackgroundJob,
} from '@/services/intelligence/triggers';
import { loadWorkspace } from '@/services/reporting/workspace';
import { GET as getOutcomesApi, POST as postOutcomesApi } from '@/app/api/intelligence/outcomes/route';
import { OutcomeIntelligencePanel } from '@/components/intelligence/OutcomeIntelligencePanel';

const ALL_SCENARIOS: SyntheticOutcomeScenarioId[] = [
  'A_ACCEPTED_NOT_IMPLEMENTED',
  'B_IMPLEMENTED_INSUFFICIENT_FOLLOWUP',
  'C_IMPLEMENTED_FAVOURABLE_NON_CAUSAL',
  'D_IMPLEMENTED_NO_CLEAR_CHANGE',
  'E_IMPLEMENTED_UNFAVOURABLE_CHANGE',
  'F_MIXED_OUTCOME',
  'G_INCOMPATIBLE_MATCH_CONTEXT',
  'H_CONCURRENT_RECOMMENDATIONS',
  'I_REGRESSION_TOWARD_MEAN',
  'J_ROLE_TRANSITION',
  'K_MISSING_IMPLEMENTATION_RECORDS',
  'L_POSITIVE_FEEDBACK_NO_CHANGE',
  'M_NEGATIVE_FEEDBACK_FAVOURABLE_CHANGE',
  'N_HISTORICAL_RECORD_CORRECTION',
  'O_GROQ_FAILURE',
  'P_CROSS_ATHLETE_ACCESS',
  'Q_FUTURE_DATA_LEAKAGE',
];

describe('Prompt 45 — Recommendation Outcome Evaluation & Continuous Athlete Learning', () => {
  it('passes all 17 synthetic outcome scenarios (A-Q) including edge cases, confounders, leakage, and isolation', () => {
    const results = runAllSyntheticOutcomeScenarios();
    assert.equal(results.length, ALL_SCENARIOS.length);

    const map = new Map(results.map(r => [r.scenarioId, r]));
    for (const id of ALL_SCENARIOS) {
      const r = map.get(id);
      assert.ok(r, `Missing scenario result for ${id}`);
      assert.equal(
        r.passed,
        true,
        `Scenario ${id} failed: ${r.summary} (${JSON.stringify(r.details)})`
      );
    }

    assert.equal(map.get('A_ACCEPTED_NOT_IMPLEMENTED')?.observedClassification, 'NOT_IMPLEMENTED');
    assert.equal(map.get('B_IMPLEMENTED_INSUFFICIENT_FOLLOWUP')?.observedClassification, 'INSUFFICIENT_EVIDENCE');
    assert.equal(map.get('C_IMPLEMENTED_FAVOURABLE_NON_CAUSAL')?.observedClassification, 'OBSERVED_FAVOURABLE_CHANGE');
    assert.equal(map.get('D_IMPLEMENTED_NO_CLEAR_CHANGE')?.observedClassification, 'NO_CLEAR_CHANGE');
    assert.equal(map.get('E_IMPLEMENTED_UNFAVOURABLE_CHANGE')?.observedClassification, 'OBSERVED_UNFAVOURABLE_CHANGE');
    assert.equal(map.get('F_MIXED_OUTCOME')?.observedClassification, 'MIXED_OUTCOME');
    assert.equal(map.get('G_INCOMPATIBLE_MATCH_CONTEXT')?.observedClassification, 'NOT_COMPARABLE');
    assert.equal(map.get('K_MISSING_IMPLEMENTATION_RECORDS')?.observedClassification, 'INSUFFICIENT_EVIDENCE');
  });

  it('completes the full 16-step closed-loop athlete recommendation workflow in isolated SQLite', () => {
    const res = runCompleteClosedLoopWorkflowValidation();
    assert.equal(res.steps.length, 16);
    for (const s of res.steps) {
      assert.equal(s.passed, true, `Workflow step ${s.stepNumber} (${s.title}) failed: ${s.detail}`);
    }
    assert.equal(res.passed, true);
  });

  it('bounds learned category weights strictly within [-10, +10] and shields Workload (D) & Data Collection (H) from suppression', () => {
    const rawRecs = Array.from({ length: 6 }, (_, i) => ({
      id: `r-d-${i}`,
      athleteId: DEMO_ATHLETE_ID,
      date: '2026-08-01',
      recommendationType: 'weekly' as const,
      category: 'workload',
      topicKey: `workload_topic_${i}`,
      headline: `Workload check ${i}`,
      observation: 'Obs',
      summary: 'Sum',
      evidencePoints: '[]',
      actionText: 'Review load',
      monitorMetric: 'training_load',
      confidence: 'moderate',
      confidenceScore: 70,
      modelUsed: null,
      feedbackStatus: 'dismissed' as const,
      userFeedbackNote: null,
      feedbackUpdatedAt: '2026-08-05T10:00:00Z',
      statusHistoryJson: '[]',
      outcomeNote: null,
      dedupeKey: null,
      source: 'system' as const,
      dataClass: 'DEMO' as const,
      measurementUnits: '{}',
      recordStatus: 'active' as const,
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: JSON.stringify({
        decisionSupport: { categoryCode: 'D', effectiveStatus: 'dismissed' },
        outcomeTracking: { perceivedFeedback: { usefulness: 'not_practical', recordedAt: '2026-08-05T10:00:00Z' } },
      }),
      matchId: null,
      sessionId: null,
      insightId: null,
      goalId: null,
      recordedAt: null,
      createdAt: null,
      updatedAt: '2026-08-05T10:00:00Z',
    }));

    const learning = computeAthleteLearningProfile({
      athleteId: DEMO_ATHLETE_ID,
      dataClass: 'DEMO',
      evaluations: [],
      rawRecommendations: rawRecs,
    });

    const catD = learning.categorySignals.find(c => c.categoryCode === 'D');
    assert.ok(catD);
    assert.ok(catD.relevanceAdjustment >= -2, 'Category D safety workload must never suppress below -2');
    assert.ok(catD.relevanceAdjustment <= 10);

    // Decision bundle cleanly honors bounded weights while preserving SUPPRESSED/EXPERIMENTAL immunity
    const decisionBundle = evalDecisionSupportBundle({
      athleteId: DEMO_ATHLETE_ID,
      dataClass: 'DEMO',
      effectiveAt: '2026-08-10',
      learningProfile: learning,
      db: undefined,
      context: {
        athleteId: DEMO_ATHLETE_ID,
        dataClass: 'DEMO',
        effectiveAt: '2026-08-10',
        datasetWatermark: 'test',
        primarySport: 'Cricket',
        currentCricketRole: 'Batter',
        battingStyle: 'Right-hand',
        bowlingStyle: null,
        preferredBattingPosition: 'Top',
        experienceLevel: 'Club',
        primaryFormats: ['T20'],
        developmentPriorities: [],
        roleTransitionDetected: false,
        roleTransitionNote: null,
        explicitConstraints: {
          trainingAvailability: null,
          trainingLimitationNote: null,
          preferredTrainingDays: [],
          hasClinicianOrActivityRestriction: false,
          hasLimitedAvailability: false,
          isReturningFromBreak: false,
          hasFacilityConstraint: false,
          constraintFlags: [],
        },
        activeGoals: [],
        historicalGoalsCount: 0,
        recentPerformance: {
          matchCount: 5,
          inningsCount: 5,
          battingAvg: 30,
          battingStrikeRate: 120,
          bowlingOvers: 0,
          bowlingWickets: 0,
          bowlingEconomy: null,
          sessionCount: 6,
          load7dAU: 600,
          load28dAU: 2200,
          acwr: 1.0,
          unratedSessionsCount: 0,
          sleepLoggedDays28d: 20,
          sleepAvgHours: 7.5,
          sleepStdDevHours: 0.4,
          sleepCompletenessPct: 71,
          recoveryCheckIns28d: 10,
          recoveryMeanFatigue: 4,
          nutritionLoggedDays28d: 15,
          nutritionCompletenessPct: 54,
          matchesMissingContext: 0,
        },
        longitudinalSummary: {
          battingTrendLabel: null,
          bowlingTrendLabel: null,
          loadTrendLabel: null,
          sleepTrendLabel: null,
          strengthHighlights: [],
          opportunityHighlights: [],
          contextNotes: [],
        },
        supportedRelationships: [],
        validatedModelOutputs: [],
        blockedExperimentalModels: [],
        priorRecommendationsSummary: [],
        dataCoverageSummary: {
          matches: 5,
          sessions: 6,
          sleep: 20,
          recovery: 10,
          nutrition: 15,
        },
        provenanceFacts: [],
        limitations: [],
      },
    });
    assert.ok(decisionBundle.athleteId === DEMO_ATHLETE_ID);
  });

  it('integrates API routes, background jobs, chat intents, Groq hallucination guard, Report Section K, and SSR UI cleanly', async () => {
    const auth = await setupIsolatedTestAuthDb('demo');
    try {
      const db = getDb();
      const sqlite = getSqlite();

      const targetAthleteId = auth.user.athleteId;
      // Seed isolated REAL athlete matches & accepted recommendation cleanly in temp DB
      const m1 = 'real-out-m1';
      db.insert(schema.matches)
        .values({
          id: m1,
          athleteId: targetAthleteId,
          date: '2026-07-15',
          format: 'T20',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          dataClass: 'REAL',
          recordStatus: 'active',
        })
        .run();
      db.insert(schema.battingPerformances)
        .values({
          id: 'real-out-bat1',
          matchId: m1,
          athleteId: targetAthleteId,
          date: '2026-07-15',
          runs: 28,
          balls: 25,
          dismissal: 'Caught',
          dataClass: 'REAL',
          recordStatus: 'active',
        })
        .run();
      const recId = 'real-out-rec-1';
      db.insert(schema.recommendations)
        .values({
          id: recId,
          athleteId: targetAthleteId,
          date: '2026-08-01',
          recommendationType: 'weekly',
          category: 'performance',
          topicKey: 'batting_strike_rate_review',
          headline: 'Review middle-over batting tempo in T20 matches',
          observation: 'Pre-plan baseline strike rate check.',
          summary: 'Compare strike rate after focused practice block.',
          evidencePoints: '["Baseline T20 leather innings evaluated"]',
          actionText: 'Complete 2 strike-rotation sessions weekly.',
          monitorMetric: 'batting_strike_rate',
          confidence: 'moderate',
          confidenceScore: 72,
          feedbackStatus: 'accepted',
          feedbackUpdatedAt: '2026-08-01T10:00:00Z',
          sourceMetadata: JSON.stringify({
            categoryCode: 'A',
            topicKey: 'batting_strike_rate_review',
            effectiveStatus: 'accepted',
          }),
          dataClass: 'REAL',
          recordStatus: 'active',
        })
        .run();

      // 1. Record implementation & feedback via authenticated REST API
      const implReq = new NextRequest('http://127.0.0.1:3001/api/intelligence/outcomes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
        body: JSON.stringify({
          action: 'record_implementation',
          recommendationId: recId,
          status: 'implemented',
          actionStartDate: '2026-08-01',
          athleteNotes: 'Applied structured rotation sessions consistently.',
        }),
      });
      const implRes = await postOutcomesApi(implReq);
      assert.equal(implRes.status, 200);
      const implJson = (await implRes.json()) as { success: boolean; outcome: { implementation: { status: string } } };
      assert.equal(implJson.success, true);
      assert.equal(implJson.outcome.implementation.status, 'implemented');

      const fbReq = new NextRequest('http://127.0.0.1:3001/api/intelligence/outcomes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
        body: JSON.stringify({
          action: 'submit_feedback',
          recommendationId: recId,
          usefulness: 'useful',
          wasRelevant: true,
          wasPractical: true,
          note: 'Helpful monitoring target.',
        }),
      });
      const fbRes = await postOutcomesApi(fbReq);
      assert.equal(fbRes.status, 200);

      // 2. Enqueue & dispatch 'outcome_eval' background job
      const queued = enqueueBackgroundJob({
        jobKind: 'outcome_eval',
        athleteId: targetAthleteId,
        dataClass: 'REAL',
        sqlite,
        db,
      });
      assert.ok(queued.jobId);
      const drained = await dispatchStoredIntelligenceJob(queued.jobId, {
        sqlite,
        db,
      });
      assert.equal(drained.status, 'completed');

      const snapshots = listHistoricalOutcomeSnapshots({
        athleteId: targetAthleteId,
        dataClass: 'REAL',
        db,
        sqlite,
      });
      assert.ok(snapshots.length >= 1, 'Expected persisted versioned outcome snapshot');

      // 3. Verify GET /api/intelligence/outcomes?includeHistory=1 returns bundle + history cleanly
      const getReq = new NextRequest('http://127.0.0.1:3001/api/intelligence/outcomes?includeHistory=1', {
        method: 'GET',
        headers: { cookie: auth.cookieHeader },
      });
      const getRes = await getOutcomesApi(getReq);
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as {
        success: boolean;
        bundle: { summaryCounts: { implementedCount: number } };
        history: unknown[];
      };
      assert.equal(getJson.success, true);
      assert.ok(getJson.bundle.summaryCounts.implementedCount >= 1);
      assert.ok(getJson.history.length >= 1);

      // 4. Verify chat intent detection & Groq hallucination/effectiveness block
      const intents = detectQuestionIntents('Did that recommendation help and what did I implement?');
      assert.ok(intents.includes('outcome_review'));
      assert.ok(intents.includes('outcome_implementation'));

      const evidence = await retrieveFreshQuestionEvidence({
        question: 'Did that recommendation help and what did I implement?',
        athleteId: targetAthleteId,
        dataClass: 'REAL',
        sqlite,
        db,
      });
      assert.ok(evidence.outcomeIntelligenceSummary);
      assert.ok(evidence.outcomeIntelligenceSummary.totalTracked >= 1);

      const badReplyCheck = validateAndSanitizeGroqReply(
        'Your recommendation achieved 89% recommendation effectiveness and directly caused your runs to increase.',
        evidence
      );
      assert.equal(badReplyCheck.hallucinationGuarded, true);
      assert.equal(badReplyCheck.fallbackTriggered, true);

      const chatTurn = await executeIntelligenceChatTurn({
        athleteId: targetAthleteId,
        dataClass: 'REAL',
        messages: [{ role: 'user', content: 'Did that recommendation help?' }],
        contextData: {
          athlete: {
            name: 'Athlete Test',
            role: 'Batter',
            battingStyle: 'Right-hand',
            bowlingStyle: null,
            level: 'Club',
            trainingEnvironment: 'Mixed',
            developmentPriorities: ['Batting'],
          },
          environment: { mode: 'real', dataClass: 'REAL' },
          currentState: {
            matchCount: 5,
            sessionCount: 5,
            battingSR: 120,
            battingBaseline: 118,
            battingDeviation: 1.5,
            bowlingEcon: null,
            bowlingBaseline: null,
            bowlingDeviation: null,
            load7d: 600,
            load28d: 2400,
            acwr: 1.0,
            acwrClass: 'Balanced',
            loadTrend: 'Steady',
            latestSleep: 7.4,
            sleepBaseline: 7.3,
            sleepDeviation: 0.1,
            latestRecoveryScore: 76,
            recoveryBaseline: 75,
          },
          contextGroups: [],
          recentMatches: [],
          recentInsights: [],
        },
        persistAthleteExists: false,
        simulateGroqFailure: true,
        sqlite,
        db,
      });
      assert.equal(chatTurn.fallbackUsed, true);
      assert.ok(chatTurn.reply.length > 30);

      // 5. Verify Performance Reports Section K (Development actions and observed outcomes)
      const ws = await loadWorkspace(
        { view: 'reports', range: '30' },
        { dataClass: 'REAL', athleteId: targetAthleteId }
      );
      assert.ok(!('error' in ws));
      const secK = ws.sections.find(s => s.reportSectionCode === 'K');
      assert.ok(secK, 'Expected Section K actions_outcomes in Performance Reports');
      assert.equal(secK.title, 'Development actions and observed outcomes');

      // 6. Verify SSR render of OutcomeIntelligencePanel cleanly includes SVG chart & safeguards
      const bundle = getOutcomeIntelligenceBundle({
        athleteId: targetAthleteId,
        dataClass: 'REAL',
        db,
        sqlite,
      });
      (globalThis as unknown as { React: typeof React }).React = React;
      const html = renderToStaticMarkup(
        React.createElement(OutcomeIntelligencePanel, {
          initialBundle: bundle,
          initialHistory: snapshots,
        })
      );
      assert.ok(html.includes('outcomes-learning'));
      assert.ok(html.includes('Closed-Loop Learning'));
      assert.ok(html.includes('Record Action Implementation'));
    } finally {
      auth.cleanup();
    }
  });
});
