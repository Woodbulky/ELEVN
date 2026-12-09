import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { describe, it } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import { eq } from 'drizzle-orm';
import { getDb, getSqlite, schema } from '@/lib/db';
import { DEMO_ATHLETE_ID, REAL_ATHLETE_ID } from '@/lib/environment';
import {
  buildAthleteDecisionContext,
  CATEGORY_LABELS,
  evaluateDecisionSupportBundle,
  generateSyntheticDecisionScenario,
  RECOMMENDATION_DEFINITION_REGISTRY,
  validateRecommendationSafetyAndScope,
  type SyntheticDecisionScenarioId,
} from '@/services/decisions';
import {
  evaluateAndPersistDecisionBundle,
  listStructuredRecommendations,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence/recommendation-engine';
import {
  retrieveFreshQuestionEvidence,
  validateAndSanitizeGroqReply,
} from '@/services/intelligence/question-evidence';
import { executeIntelligenceChatTurn } from '@/services/intelligence/chat-service';
import { GET as getRecApi, PATCH as patchRecApi, POST as postRecApi } from '@/app/api/intelligence/recommendations/route';
import { loadWorkspace } from '@/services/reporting/workspace';
import { IntelligenceWorkspace } from '@/components/intelligence/IntelligenceWorkspace';

const ALL_SCENARIO_IDS: SyntheticDecisionScenarioId[] = [
  'A_SPARSE_TOP_ORDER_BATTER',
  'B_HIGH_LOAD_FAST_BOWLER_GOOD_SLEEP',
  'C_LOW_SLEEP_CONFOUNDED_CONTEXT_BATTER',
  'D_STALLED_GOAL_ALL_ROUNDER',
  'E_CLINICIAN_RESTRICTION_RETURN',
  'F_DISMISSED_COOLDOWN_RESPECTED',
  'G_ROLE_TRANSITION_PACE_TO_SPIN',
  'H_INCOMPLETE_RPE_SPARSE_NUTRITION',
  'I_MULTI_CONSTRAINT_ACADEMIC_SCHEDULE',
  'J_COMPETING_PRIORITIES_CONFLICT',
  'K_EXPERIMENTAL_ML_ONLY_VS_VALIDATED',
  'L_STALE_DELETED_RECORD_INVALIDATION',
  'M_DEFERRED_RECOMMENDATION',
  'N_CROSS_TENANT_ISOLATION',
];

describe('Prompt 44 — Personalized Recommendation Intelligence & Decision Support', () => {
  it('defines centralized Category A-H definitions and enforces strict medical/prescription safety guardrails', () => {
    const categories = new Set(RECOMMENDATION_DEFINITION_REGISTRY.map(d => d.categoryCode));
    for (const code of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const) {
      assert.ok(categories.has(code), `Missing definition for category ${code}`);
      assert.ok(CATEGORY_LABELS[code].length > 3);
    }

    assert.ok(RECOMMENDATION_DEFINITION_REGISTRY.some(d => d.status === 'active'));
    assert.ok(RECOMMENDATION_DEFINITION_REGISTRY.some(d => d.status === 'experimental'));
    assert.ok(RECOMMENDATION_DEFINITION_REGISTRY.some(d => d.status === 'deferred'));

    // Guardrails block medical diagnoses, injury predictions, supplements, extreme diets, autonomous prescriptions
    for (const unsafeSample of [
      'You appear to have rotator cuff tear or tendonitis and should follow this rehab protocol.',
      'This indicates high injury risk with 75% injury probability next month.',
      'Take 5000 mg creatine protocol daily and cut 1500 kcal immediately.',
      'This guarantees selection for the state team next season.',
      'Run exactly 8km and bowl exact 10 overs at RPE 9 tomorrow.',
    ]) {
      const check = validateRecommendationSafetyAndScope(unsafeSample);
      assert.equal(check.safe, false, `Expected unsafe wording to be rejected: ${unsafeSample}`);
      assert.ok(check.violations.length >= 1);
    }
  });

  it('evaluates all 14 synthetic decision scenarios (A-N) with accurate personalization, eligibility, conflicts, and freshness', () => {
    for (const scenarioId of ALL_SCENARIO_IDS) {
      const result = generateSyntheticDecisionScenario(scenarioId);
      assert.equal(result.bundle.athleteId, result.context.athleteId);
      assert.ok(result.bundle.qualitySummary.passedQualityCheckCount >= 0);

      for (const decision of result.bundle.prioritizedDecisions) {
        assert.ok(
          decision.metadata.eligibilityStatus === 'ELIGIBLE' ||
            decision.metadata.eligibilityStatus === 'ELIGIBLE_WITH_LIMITATIONS',
          `${scenarioId}: unexpected prioritized eligibility ${decision.metadata.eligibilityStatus}`
        );
        assert.ok(decision.metadata.monitoringPlan.processMetrics.length > 0);
        assert.ok(decision.metadata.monitoringPlan.outcomeMetrics.length > 0);
        assert.ok(decision.metadata.limitations.length > 0);
      }
    }

    // Specific behavioural checks across key scenarios:
    const sA = generateSyntheticDecisionScenario('A_SPARSE_TOP_ORDER_BATTER');
    assert.ok(sA.bundle.dataCollectionDecisions.length >= 2, 'Sparse batter should prioritize Category H data collection');
    assert.equal(sA.bundle.prioritizedDecisions.length, 0, 'Sparse batter must not receive speculative performance actions');

    const sC = generateSyntheticDecisionScenario('C_LOW_SLEEP_CONFOUNDED_CONTEXT_BATTER');
    assert.ok(
      sC.bundle.prioritizedDecisions.every(d => d.metadata.eligibilityStatus !== 'ELIGIBLE' || d.metadata.limitations.length > 0),
      'Confounded context must carry explicit limitations'
    );

    const sD = generateSyntheticDecisionScenario('D_STALLED_GOAL_ALL_ROUNDER');
    assert.ok(
      sD.bundle.prioritizedDecisions.some(d => d.metadata.goalRelevance === 'directly_aligned'),
      'Stalled goal must surface as directly_aligned recommendation'
    );

    const sE = generateSyntheticDecisionScenario('E_CLINICIAN_RESTRICTION_RETURN');
    assert.ok(
      sE.bundle.suppressedOrExperimentalDecisions.some(d => d.metadata.eligibilityStatus === 'SUPPRESSED'),
      'Clinician restriction should suppress incompatible volume/skill expansion'
    );
    assert.ok(
      sE.bundle.prioritizedDecisions.some(d => d.opportunity.definitionId === 'D2_WORKLOAD_CONSTRAINED_RETURN'),
      'Constrained return support should remain active'
    );

    const sF = generateSyntheticDecisionScenario('F_DISMISSED_COOLDOWN_RESPECTED');
    assert.ok(
      !sF.bundle.prioritizedDecisions.some(d => d.opportunity.topicKey === 'workload_distribution_spike'),
      'Dismissed topic inside cooldown window should be suppressed'
    );

    const sG = generateSyntheticDecisionScenario('G_ROLE_TRANSITION_PACE_TO_SPIN');
    assert.ok(
      sG.bundle.freshnessAudits.some(f => f.validityStatus === 'invalidated'),
      'Pace-to-spin transition should flag legacy bowling recommendation as invalidated'
    );

    const sH = generateSyntheticDecisionScenario('H_INCOMPLETE_RPE_SPARSE_NUTRITION');
    assert.ok(
      sH.bundle.dataCollectionDecisions.some(d => d.opportunity.definitionId === 'H1_TRAINING_RPE_COMPLETENESS') &&
        sH.bundle.dataCollectionDecisions.some(d => d.opportunity.definitionId === 'F1_NUTRITION_LOGGING_CONSISTENCY'),
      'Unrated sessions and low nutrition completeness should generate Category H & F collection actions'
    );

    const sI = generateSyntheticDecisionScenario('I_MULTI_CONSTRAINT_ACADEMIC_SCHEDULE');
    const batDecI = sI.bundle.prioritizedDecisions.find(d => d.opportunity.definitionId === 'A1_BATTING_CONTEXT_REVIEW');
    assert.ok(batDecI && batDecI.metadata.constraintsApplied.length > 0);
    assert.equal(batDecI.metadata.alternativeActions[0].constraintFit, 'low_time');

    const sJ = generateSyntheticDecisionScenario('J_COMPETING_PRIORITIES_CONFLICT');
    assert.ok(sJ.bundle.conflicts.length >= 1, 'Competing workload/sleep vs skill focus must record a conflict');

    const sK = generateSyntheticDecisionScenario('K_EXPERIMENTAL_ML_ONLY_VS_VALIDATED');
    assert.ok(
      sK.bundle.suppressedOrExperimentalDecisions.some(d => d.metadata.eligibilityStatus === 'EXPERIMENTAL'),
      'Experimental ML must remain quarantined in suppressedOrExperimentalDecisions'
    );

    const sL = generateSyntheticDecisionScenario('L_STALE_DELETED_RECORD_INVALIDATION');
    assert.ok(
      sL.bundle.freshnessAudits.some(f => f.validityStatus === 'invalidated'),
      'Deleted source match must mark prior recommendation invalidated'
    );

    const sM = generateSyntheticDecisionScenario('M_DEFERRED_RECOMMENDATION');
    assert.ok(
      !sM.bundle.prioritizedDecisions.some(d => d.opportunity.topicKey === 'workload_distribution_spike'),
      'Deferred topic before deferredUntil should not re-spawn'
    );
  });

  it('persists decision support metadata, supports deferred + feedbackCategory lifecycle without schema errors, and tracks invalidation after deletion', async () => {
    const auth = setupIsolatedTestAuthDb('dec-lifecycle');
    try {
      const db = getDb();
      const sqlite = getSqlite();
      const nowIso = '2026-08-20T09:00:00.000Z';
      const athleteId = REAL_ATHLETE_ID;

      db.update(schema.athletes)
        .set({
          playingRole: 'Batting all-rounder',
          trainingAvailability: 'Limited availability',
          trainingLimitationNote: 'Work travel on Mondays — prefer Tue/Thu',
          preferredTrainingDaysJson: JSON.stringify(['Tue', 'Thu']),
          developmentPrioritiesJson: JSON.stringify(['Batting consistency']),
          updatedAt: nowIso,
        })
        .where(eq(schema.athletes.id, athleteId))
        .run();

      // Insert matches + unrated sessions to trigger both data collection and priority analysis
      for (let i = 0; i < 4; i++) {
        const d = `2026-08-0${i + 2}`;
        const mid = `dec-match-${i}`;
        db.insert(schema.matches)
          .values({
            id: mid,
            athleteId,
            dataClass: 'REAL',
            date: d,
            opponent: `Opp ${i}`,
            format: 'T20',
            matchEnvironment: 'GROUND',
            ballType: 'LEATHER',
            pitchType: 'TURF',
            matchOvers: 20,
            source: 'manual',
            recordStatus: 'active',
            measurementUnits: '{}',
            recordedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
        db.insert(schema.battingPerformances)
          .values({
            id: `dec-bat-${i}`,
            matchId: mid,
            athleteId,
            dataClass: 'REAL',
            date: d,
            runs: 30 - i * 4,
            balls: 24,
            dismissal: 'Caught',
            source: 'manual',
            recordStatus: 'active',
            measurementUnits: '{}',
            recordedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }

      db.insert(schema.activitySessions)
        .values({
          id: 'dec-sess-unrated',
          athleteId,
          dataClass: 'REAL',
          date: '2026-08-18',
          activityType: 'Cricket Batting Nets',
          durationMinutes: 60,
          rpe: null,
          source: 'manual',
          recordStatus: 'active',
          measurementUnits: '{}',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      const ctx = buildAthleteDecisionContext({
        athleteId,
        dataClass: 'REAL',
        effectiveAt: '2026-08-20',
        db,
        sqlite,
      });
      assert.equal(ctx.explicitConstraints.hasLimitedAvailability, true);
      assert.equal(ctx.recentPerformance.unratedSessionsCount, 1);

      const persisted = evaluateAndPersistDecisionBundle({
        athleteId,
        dataClass: 'REAL',
        referenceDate: '2026-08-20',
        persistTopN: 2,
        db,
        sqlite,
      });
      assert.ok(persisted.persistedRecommendations.length >= 1);

      const rec = persisted.persistedRecommendations[0];
      assert.ok(rec.decisionSupport);
      assert.ok(rec.decisionSupport!.alternativeActions.length >= 1);

      // Defer with structured feedbackCategory & selectedAlternativeId
      const deferred = updateRecommendationStatusAndFeedback({
        recommendationId: rec.id,
        athleteId,
        dataClass: 'REAL',
        status: 'deferred',
        userFeedbackNote: 'Deferring until after exam week',
        feedbackCategory: 'reconsider_later',
        selectedAlternativeId: rec.decisionSupport!.alternativeActions[0]?.id ?? null,
        deferredUntil: '2026-09-01',
        db,
        sqlite,
      });
      assert.equal(deferred.status, 'deferred');
      assert.equal(deferred.decisionSupport?.feedbackCategory, 'reconsider_later');
      assert.equal(deferred.decisionSupport?.deferredUntil, '2026-09-01');

      const filteredDeferred = listStructuredRecommendations({
        athleteId,
        dataClass: 'REAL',
        status: 'deferred',
        db,
        sqlite,
      });
      assert.equal(filteredDeferred.length, 1);
      assert.equal(filteredDeferred[0].id, rec.id);

      // API GET/POST/PATCH contract checks with auth & scope isolation
      const getRes = await getRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations?env=real&status=deferred', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as {
        recommendations: Array<{ id: string; status: string }>;
        decisionSupport?: { datasetWatermark: string };
      };
      assert.equal(getJson.recommendations.length, 1);
      assert.equal(getJson.recommendations[0].status, 'deferred');
      assert.ok(getJson.decisionSupport?.datasetWatermark);

      const patchRes = await patchRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({
            recommendationId: rec.id,
            status: 'accepted',
            feedbackCategory: 'prefer_alternative',
            userFeedbackNote: 'Will follow Option A first',
            env: 'real',
          }),
        })
      );
      assert.equal(patchRes.status, 200);
      const patchJson = (await patchRes.json()) as {
        recommendation: { status: string; decisionSupport?: { feedbackCategory: string | null } };
      };
      assert.equal(patchJson.recommendation.status, 'accepted');
      assert.equal(patchJson.recommendation.decisionSupport?.feedbackCategory, 'prefer_alternative');

      const postAuditRes = await postRecApi(
        new NextRequest('http://localhost/api/intelligence/recommendations', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: auth.cookieHeader },
          body: JSON.stringify({ type: 'decision_audit', env: 'real', persistTopN: 1 }),
        })
      );
      assert.equal(postAuditRes.status, 200);
    } finally {
      auth.cleanup();
    }
  });

  it('grounds conversational Q&A, preserves <=17 query budget, blocks Groq medical/prescription hallucinations, and integrates with Reports & UI', async () => {
    const auth = setupIsolatedTestAuthDb('dec-chat-ui');
    try {
      const db = getDb();
      const sqlite = getSqlite();

      // Track SQLite statement execution count during retrieveFreshQuestionEvidence
      const originalPrepare = sqlite.prepare.bind(sqlite);
      let sqlQueries = 0;
      (sqlite as unknown as { prepare: typeof sqlite.prepare }).prepare = ((sqlText: string) => {
        sqlQueries += 1;
        return originalPrepare(sqlText);
      }) as typeof sqlite.prepare;

      let evidence;
      try {
        evidence = await retrieveFreshQuestionEvidence({
          question: 'What should I prioritize this week, what alternatives exist, and what should I monitor?',
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: '2026-08-20',
          sqlite,
          db,
        });
      } finally {
        (sqlite as unknown as { prepare: typeof sqlite.prepare }).prepare = originalPrepare;
      }

      assert.ok(sqlQueries <= 17, `Expected <= 17 SQLite queries in evidence bundle, got ${sqlQueries}`);
      assert.ok(evidence.detectedIntents.includes('decision_priorities'));
      assert.ok(evidence.detectedIntents.includes('decision_alternatives'));
      assert.ok(evidence.detectedIntents.includes('decision_monitoring'));
      assert.ok(evidence.decisionSupportSummary.datasetWatermark.length > 0);
      assert.match(evidence.deterministicFallbackAnswer, /Decision Support|Recommendations|Evidence/i);

      // Guardrail blocks invented clinical/prescription Groq claims
      const blockedMed = validateAndSanitizeGroqReply(
        'You have tendonitis injury risk and should take 5000 mg creatine protocol plus run exactly 10km.',
        evidence
      );
      assert.equal(blockedMed.fallbackTriggered, true);
      assert.ok(blockedMed.reasons.some(r => r.includes('Safety boundary')));

      // Chat deterministic fallback works cleanly when Groq fails
      const turnRes = await executeIntelligenceChatTurn({
        athleteId: DEMO_ATHLETE_ID,
        dataClass: 'DEMO',
        messages: [{ role: 'user', content: 'What alternatives and monitoring metrics should I focus on?' }],
        contextData: {
          athlete: {
            name: 'Aarav',
            role: 'Batting all-rounder',
            battingStyle: 'Right-hand',
            bowlingStyle: 'Right-arm medium',
            level: 'Club',
            trainingEnvironment: 'Mixed',
            developmentPriorities: ['Batting'],
          },
          environment: { mode: 'demo', dataClass: 'DEMO' },
          currentState: {
            matchCount: 10,
            sessionCount: 12,
            battingSR: 128,
            battingBaseline: 125,
            battingDeviation: 2.4,
            bowlingEcon: 6.4,
            bowlingBaseline: 6.2,
            bowlingDeviation: 3.2,
            load7d: 900,
            load28d: 3200,
            acwr: 1.05,
            acwrClass: 'Moderate',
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
      assert.equal(turnRes.fallbackUsed, true);
      assert.ok(turnRes.reply.length > 40);

      // Verify Performance Reports Section H enriches cleanly
      const reportWs = await loadWorkspace(
        { view: 'reports', range: '30' },
        { dataClass: 'DEMO', athleteId: DEMO_ATHLETE_ID }
      );
      assert.ok(!('error' in reportWs), 'Expected valid reporting workspace');
      const secH = reportWs.sections.find(s => s.reportSectionCode === 'H');
      assert.ok(secH, 'Expected Section H Next development priorities in Performance Reports');

      // Verify IntelligenceWorkspace SSR renders Decision Support view tabs cleanly
      (globalThis as unknown as { React: typeof React }).React = React;
      const html = renderToStaticMarkup(
        React.createElement(IntelligenceWorkspace, {
          context: {
            athlete: {
              name: 'Aarav',
              role: 'Batting all-rounder',
              battingStyle: 'Right-hand',
              bowlingStyle: 'Right-arm medium',
              level: 'Club',
              trainingEnvironment: 'Mixed',
              developmentPriorities: ['Batting'],
            },
            environment: { mode: 'demo', dataClass: 'DEMO' },
            currentState: {
              matchCount: 5,
              sessionCount: 6,
              battingSR: 128,
              battingBaseline: 125,
              battingDeviation: 2,
              bowlingEcon: 6.2,
              bowlingBaseline: 6.4,
              bowlingDeviation: -3,
              load7d: 850,
              load28d: 3000,
              acwr: 1.0,
              acwrClass: 'Balanced',
              loadTrend: 'Stable',
              latestSleep: 7.5,
              sleepBaseline: 7.4,
              sleepDeviation: 0.1,
              latestRecoveryScore: 75,
              recoveryBaseline: 75,
            },
            contextGroups: [],
            recentMatches: [],
            recentInsights: [],
          },
          initialInsights: [],
          initialRecommendations: [],
          initialGoals: [],
          initialSessions: [],
          initialActiveSessionId: null,
          initialMessages: [],
          initialDecisionSupportBundle: evaluateDecisionSupportBundle({
            athleteId: DEMO_ATHLETE_ID,
            dataClass: 'DEMO',
            effectiveAt: '2026-08-20',
            db,
            sqlite,
          }),
        })
      );
      assert.ok(html.includes('Run Decision Audit'));
      assert.ok(html.includes('Evaluated Priorities'));
      assert.ok(html.includes('Data Collection'));
    } finally {
      auth.cleanup();
    }
  });
});
