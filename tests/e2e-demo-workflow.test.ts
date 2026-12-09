import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  createMatchForScope as createMatch,
  getMatchesForScope as getMatches,
  createTrainingSessionForScope as createTrainingSession,
  getTrainingSessionsForScope as getTrainingSessions,
  createRecoveryRecordForScope as createRecoveryRecord,
  createSleepRecordForScope as createSleepRecord,
  getRecoveryRecordsForScope as getRecoveryRecords,
  getSleepRecordsForScope as getSleepRecords,
} from '@/services/data';
import { getCricketPerformanceAnalytics } from '@/services/analytics/cricket-performance';
import { getAthleticDevelopmentAnalytics } from '@/services/analytics/athletic-development';
import { getPersonalBaselines } from '@/services/analytics/personal-baseline-engine';
import { generateMatchFindingEvidence } from '@/services/analytics/evidence-confidence-engine';
import {
  dispatchEventIntelligenceTrigger,
  runDailyAnalysis,
  runWeeklyAnalysis,
} from '@/services/intelligence/triggers';
import {
  listStructuredRecommendations,
  updateRecommendationStatusAndFeedback,
} from '@/services/intelligence/recommendation-engine';
import { executeIntelligenceChatTurn, type IntelligenceContext } from '@/services/intelligence';
import { evaluateAllGoalsProgress } from '@/services/goals';

const NOW = '2026-12-07T10:00:00.000Z';

function isoDaysAgo(n: number): string {
  const dt = new Date('2026-12-07T00:00:00.000Z');
  dt.setUTCDate(dt.getUTCDate() - n);
  return dt.toISOString().split('T')[0];
}

function buildDemoStubContext(): IntelligenceContext {
  return {
    environment: { mode: 'demo', dataClass: 'DEMO' },
    athlete: {
      name: 'Arjun Mehta (Demo)',
      role: 'All-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm medium',
      level: 'Club',
    },
    currentState: {
      battingSR: 138.0,
      battingBaseline: 122.0,
      battingDeviation: 13.1,
      bowlingEcon: 6.4,
      bowlingBaseline: 7.2,
      bowlingDeviation: -11.1,
      load7d: 1450,
      load28d: 4200,
      acwr: 1.15,
      acwrClass: 'Optimal',
      loadTrend: 'stable',
      latestSleep: 7.8,
      sleepBaseline: 7.3,
      sleepDeviation: 6.8,
      latestRecoveryScore: 80,
      recoveryBaseline: 74,
      matchCount: 5,
      sessionCount: 6,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

describe('End-to-End 18-Step Product Demonstration Workflow (Isolated DEMO Athlete vs REAL Athlete)', () => {
  it('executes complete steps 1-18 cleanly on DEMO athlete while keeping REAL athlete data 100% untouched', async () => {
    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    const demoAthleteId = 'demo-athlete-e2e';
    const realAthleteId = 'real-athlete-e2e';
    const demoScope = { athleteId: demoAthleteId, dataClass: 'DEMO' as const, sqlite, db };
    const realScope = { athleteId: realAthleteId, dataClass: 'REAL' as const, sqlite, db };

    // Step 1: Separate Demo Athlete vs Real Athlete Profile
    db.insert(schema.athletes)
      .values([
        {
          id: demoAthleteId,
          name: 'Arjun Mehta (Demo)',
          playingRole: 'All-rounder',
          battingStyle: 'Right-hand',
          bowlingStyle: 'Right-arm medium',
          heightCm: 178,
          weightKg: 74,
          experienceLevel: 'Club',
          dataClass: 'DEMO',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        },
        {
          id: realAthleteId,
          name: 'Real User Protected',
          playingRole: 'Batter',
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: NOW,
          createdAt: NOW,
          updatedAt: NOW,
        },
      ])
      .run();

    // Seed baseline REAL match that must never be contaminated or modified by DEMO actions
    const realInitialMatch = await createMatch(
      {
        date: isoDaysAgo(3),
        ownTeamName: 'Real CC',
        opponent: 'Real Challengers',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Real Ground',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 101, balls: 55, fours: 10, sixes: 4, dismissal: 'Not Out' },
      },
      realScope
    );
    assert.equal(realInitialMatch.success, true);

    // Seed DEMO baseline history (prior 4 compatible matches + training + sleep/recovery + active goal)
    const demoGoalId = 'demo-goal-bat-sr';
    db.insert(schema.athleteGoals)
      .values({
        id: demoGoalId,
        athleteId: demoAthleteId,
        dataClass: 'DEMO',
        date: isoDaysAgo(20),
        startDate: isoDaysAgo(20),
        title: 'Sustain 130+ Leather T20 Strike Rate',
        domain: 'batting',
        category: 'batting',
        targetMetric: 'batting_strike_rate',
        unit: 'runs_per_100_balls',
        baselineValue: 118.0,
        targetValue: 130.0,
        targetDate: '2026-12-31',
        goalStatus: 'active',
        progressStatus: 'not_started',
        relevantMetricsJson: '["batting_strike_rate","runs_per_innings"]',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchEnvironment: 'GROUND',
        format: 'T20',
        targetOvers: 20,
        source: 'manual',
        recordStatus: 'active',
        recordedAt: NOW,
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run();

    const histDays = [18, 14, 10, 6];
    const histRuns = [38, 42, 48, 22];
    const histBalls = [32, 34, 36, 26];
    const histSleeps = [7.4, 7.6, 8.0, 5.9];
    const histEnergies = [7, 8, 8, 4];

    for (let i = 0; i < histDays.length; i++) {
      const d = isoDaysAgo(histDays[i]);
      await createMatch(
        {
          date: d,
          ownTeamName: 'Metro Strikers',
          opponent: `Demo History XI ${i + 1}`,
          format: 'T20',
          matchEnvironment: 'GROUND',
          venue: 'Metro Oval',
          result: i === 3 ? 'LOST' : 'WON',
          ballType: 'LEATHER',
          pitchType: 'TURF',
          matchOvers: 20,
          batting: { runs: histRuns[i], balls: histBalls[i], fours: 4, sixes: 1, dismissal: 'Caught' },
          bowling: { overs: 4.0, runsConceded: 28 + i * 2, wickets: 2 },
        },
        demoScope
      );
      await createSleepRecord({ date: d, durationHours: histSleeps[i], quality: histSleeps[i] >= 7 ? 4 : 2 }, demoScope);
      await createRecoveryRecord(
        { date: d, energy: histEnergies[i], fatigue: 10 - histEnergies[i], soreness: 3, stress: 3 },
        demoScope
      );
      await createTrainingSession(
        { date: isoDaysAgo(histDays[i] + 1), durationMinutes: 55, activityType: 'gym', intensity: 'Moderate', rpe: 7, goalId: demoGoalId },
        demoScope
      );
    }

    // Step 2: Log a new Cricket Match (with .4 overs = 22 balls base-6 check)
    const loggedMatch = await createMatch(
      {
        date: isoDaysAgo(2),
        ownTeamName: 'Metro Strikers',
        opponent: 'Finals Mavericks XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Central Stadium',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 66, balls: 40, fours: 6, sixes: 3, dismissal: 'Caught' },
        bowling: { overs: 3.4, runsConceded: 22, wickets: 3 },
        fielding: { catches: 2, errors: 0 },
      },
      demoScope
    );
    assert.equal(loggedMatch.success, true, !loggedMatch.success ? loggedMatch.error : undefined);
    if (!loggedMatch.success) return;
    const matchId = loggedMatch.data.match.id;

    // Step 3: Log a Cricket Training Session linked to active goal
    const loggedCricketTraining = await createTrainingSession(
      {
        date: isoDaysAgo(1),
        startTime: '16:30',
        durationMinutes: 60,
        activityType: 'batting',
        intensity: 'Moderate',
        rpe: 6,
        goalId: demoGoalId,
        notes: 'Powerplay sweep and straight-drive net drill',
      },
      demoScope
    );
    assert.equal(loggedCricketTraining.success, true);

    // Step 4: Log Physical Training
    const loggedPhysicalTraining = await createTrainingSession(
      {
        date: isoDaysAgo(1),
        startTime: '07:15',
        durationMinutes: 50,
        activityType: 'gym',
        intensity: 'High',
        rpe: 8,
        notes: 'Lower-body power + rotational core work',
      },
      demoScope
    );
    assert.equal(loggedPhysicalTraining.success, true);

    // Step 5: Enter Sleep and Recovery
    const loggedSleep = await createSleepRecord(
      { date: isoDaysAgo(2), durationHours: 8.1, quality: 5 },
      demoScope
    );
    const loggedRecov = await createRecoveryRecord(
      { date: isoDaysAgo(2), energy: 9, fatigue: 2, soreness: 2, stress: 2 },
      demoScope
    );
    assert.equal(loggedSleep.success && loggedRecov.success, true);

    // Step 6: Verify Unified Multi-Domain Records Feed (Timeline)
    const [demoMatchesRes, demoSessionsRes, demoSleepRes, demoRecRes] = await Promise.all([
      getMatches(demoScope),
      getTrainingSessions(demoScope),
      getSleepRecords(demoScope),
      getRecoveryRecords(demoScope),
    ]);
    assert.equal(demoMatchesRes.success && demoMatchesRes.data.length, 5);
    assert.equal(demoSessionsRes.success && demoSessionsRes.data.length, 6);
    assert.equal(demoSleepRes.success && demoSleepRes.data.length, 5);
    assert.equal(demoRecRes.success && demoRecRes.data.length, 5);

    // Step 7: View Cricket Performance Analytics (accurate SR, Avg, Economy, Base-6 overs, context separation)
    const cricketRes = await getCricketPerformanceAnalytics({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      db,
    });
    assert.equal(cricketRes.report.cohorts.length, 1);
    const batStats = cricketRes.report.cohorts[0].batting;
    const bowlStats = cricketRes.report.cohorts[0].bowling;
    assert.equal(batStats.totalRuns, 38 + 42 + 48 + 22 + 66); // 216
    assert.equal(batStats.totalBalls, 32 + 34 + 36 + 26 + 40); // 168 -> SR = 128.57
    assert.equal(batStats.strikeRate, 128.57);
    assert.equal(bowlStats.totalBallsBowled, 4 * 24 + 22); // 118 balls (3.4 = 22 balls, not 20.4!)

    // Step 8: View Athletic Development Analytics
    const athRes = await getAthleticDevelopmentAnalytics({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      db,
    });
    assert.equal(athRes.report.loadAndDuration.totalSessions, 5); // Cricket skill nets strictly excluded from Service B Athletic Development!
    assert.equal(athRes.report.gym.sessionCount, 5); // 4 history gym + 1 new gym (batting net separated!)
    assert.equal(
      cricketRes.report.unscopedSkillTraining.sessionCount +
        cricketRes.report.cohorts.reduce((s, c) => s + c.skillTraining.sessionCount, 0),
      1
    );

    // Step 9: View Personal Baselines (7d/14d/28d)
    const baseRes = await getPersonalBaselines({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      db,
    });
    assert.ok(baseRes.report.cricket.byContext.length >= 1);
    assert.ok(baseRes.report.cricket.byContext[0].batting[0].windows['28d'].mean != null);
    assert.ok(baseRes.report.recovery.sleep[0].windows['28d'].mean != null);

    // Step 10: Open Event-Driven Intelligence (after match)
    const eventTrigger = await dispatchEventIntelligenceTrigger({
      eventName: 'match.created',
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      entityId: matchId,
      date: isoDaysAgo(2),
      changedHint: 'T20',
      sqlite,
      db,
    });
    assert.equal(eventTrigger.status, 'completed');
    assert.equal(eventTrigger.triggerType, 'EVENT');

    // Step 11: Open Daily Intelligence
    const dailyTrigger = await runDailyAnalysis({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      sqlite,
      db,
    });
    assert.equal(dailyTrigger.status, 'completed');
    assert.equal(dailyTrigger.triggerType, 'DAILY');

    // Step 12: Open Weekly Intelligence
    const weeklyTrigger = await runWeeklyAnalysis({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      sqlite,
      db,
    });
    assert.equal(weeklyTrigger.status, 'completed');
    assert.equal(weeklyTrigger.triggerType, 'WEEKLY');

    // Steps 13 & 14: Inspect Supporting Evidence & Multi-Factor Confidence
    const findingRes = await generateMatchFindingEvidence({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      matchId,
      metric: 'batting_strike_rate',
      sqlite,
      db,
    });
    assert.ok(findingRes.finding.evidence.observation.contextLabel.includes('Leather'));
    assert.ok(['high', 'moderate', 'low', 'insufficient'].includes(findingRes.finding.confidence.level));
    assert.ok(findingRes.finding.communication.whatHappened.length > 0);
    assert.ok(findingRes.finding.communication.whatChanged.length > 0);
    assert.ok(findingRes.finding.communication.supportingEvidence.length > 0);
    assert.ok(findingRes.finding.communication.whatRemainsUnknown.length > 0);
    assert.ok(findingRes.finding.communication.confidenceAssessment.length > 0);

    // Step 15: Open a Recommendation across persisted Immediate / Daily / Weekly items
    const recsList = listStructuredRecommendations({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      sqlite,
      db,
    });
    assert.ok(recsList.length >= 1);
    const targetRec = recsList[0];

    // Step 16: Ask a Follow-Up Question in the Same Intelligence Section
    const chatTurn = await executeIntelligenceChatTurn({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      messages: [
        {
          role: 'user',
          content: `Explain the evidence behind "${targetRec.title}" and compare my latest batting matches.`,
        },
      ],
      contextData: buildDemoStubContext(),
      focusRecommendationId: targetRec.id,
      focusGoalId: demoGoalId,
      simulateGroqFailure: true, // Verify deterministic Intelligence access cleanly
      sqlite,
      db,
    });
    assert.ok(chatTurn.sessionId);
    assert.ok(chatTurn.evidenceBundle.focusedItem);
    assert.ok(chatTurn.reply.includes('Validated Metrics'));

    // Step 17: Accept a Recommendation
    const acceptedRec = updateRecommendationStatusAndFeedback({
      recommendationId: targetRec.id,
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      status: 'accepted',
      userFeedbackNote: 'Will protect 7.5h sleep and trim pre-match gym volume.',
      sqlite,
      db,
    });
    assert.equal(acceptedRec.status, 'accepted');
    assert.ok(acceptedRec.outcomeNote?.includes('Observational tracking only'));

    // Step 18: Monitor Subsequent Measurements & Goal Progress + Verify Non-Contamination of REAL Athlete
    const postMatch = await createMatch(
      {
        date: isoDaysAgo(0),
        ownTeamName: 'Metro Strikers',
        opponent: 'Subsequent Monitor XI',
        format: 'T20',
        matchEnvironment: 'GROUND',
        venue: 'Metro Oval',
        result: 'WON',
        ballType: 'LEATHER',
        pitchType: 'TURF',
        matchOvers: 20,
        batting: { runs: 75, balls: 42, fours: 8, sixes: 3, dismissal: 'Not Out' },
      },
      demoScope
    );
    assert.equal(postMatch.success, true);

    const postGoals = evaluateAllGoalsProgress({
      athleteId: demoAthleteId,
      dataClass: 'DEMO',
      referenceDate: isoDaysAgo(0),
      sqlite,
      db,
    });
    const trackedBatGoal = postGoals.find(g => g.id === demoGoalId)!;
    assert.equal(trackedBatGoal.trainingCompleted.sessionsCount, 5);
    assert.equal(trackedBatGoal.trainingCompleted.explicitlyLinkedCount, 5); // 4 linked gyms + 1 linked cricket net (unlinked gym excluded!)
    assert.ok(trackedBatGoal.currentValue != null && trackedBatGoal.currentValue > 130); // Exceeded target 130 after 75 (42)!

    // CRITICAL ISOLATION INVARIANT: REAL Athlete must remain 100% untouched by all 18 Demo steps
    const realMatchesAfter = await getMatches(realScope);
    assert.equal(realMatchesAfter.success && realMatchesAfter.data.length, 1);
    assert.equal(realMatchesAfter.success && realMatchesAfter.data[0].match.opponent, 'Real Challengers');
    assert.equal(
      db.select().from(schema.activitySessions).where(eq(schema.activitySessions.athleteId, realAthleteId)).all().length,
      0
    );
    assert.equal(
      db.select().from(schema.recommendations).where(eq(schema.recommendations.athleteId, realAthleteId)).all().length,
      0
    );
  });
});
