import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type Database from 'better-sqlite3';

(globalThis as unknown as { React: typeof React }).React = React;

import { getDb, getSqlite, schema } from '@/lib/db';
import { auditDataQuality } from '@/lib/data-quality/service';
import { DEMO_ATHLETE_ID } from '@/lib/environment-constants';
import { Sparkline } from '@/components/charts/Sparkline';
import { MatchListClient } from '@/components/matches/MatchListClient';
import { TrainingListClient } from '@/components/training/TrainingListClient';
import { TimelineClient } from '@/components/timeline/TimelineClient';
import { getMatchesForScope } from '@/services/data/crud-service';
import {
  createScopedDatasetCache,
  getAthleticDevelopmentAnalytics,
  getComparableSessionsForMatch,
  getCricketPerformanceAnalytics,
  getPerformanceRelationships,
  getPersonalBaselines,
  getSharedWellnessAnalytics,
} from '@/services/analytics';
import { evaluateAllGoalsProgress } from '@/services/goals';
import {
  listConversationSessions,
  listStructuredInsights,
  retrieveFreshQuestionEvidence,
} from '@/services/intelligence/question-evidence';
import { listStructuredRecommendations } from '@/services/intelligence/recommendation-engine';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

function attachSqliteQueryCounter(sqlite: Database.Database) {
  let count = 0;
  const origPrepare = sqlite.prepare.bind(sqlite) as (sql: string) => Database.Statement;
  const wrappedPrepare = function (sql: string) {
    const stmt = origPrepare(sql);
    for (const fnName of ['get', 'all', 'run'] as const) {
      const orig = stmt[fnName].bind(stmt) as (...a: unknown[]) => unknown;
      (stmt as unknown as Record<string, (...a: unknown[]) => unknown>)[fnName] = (...args: unknown[]) => {
        count++;
        return orig(...args);
      };
    }
    return stmt;
  };
  (sqlite as unknown as { prepare: (sql: string) => Database.Statement }).prepare = wrappedPrepare;
  return {
    reset: () => {
      count = 0;
    },
    get count() {
      return count;
    },
    restore: () => {
      (sqlite as unknown as { prepare: (sql: string) => Database.Statement }).prepare = origPrepare;
    },
  };
}

describe('Prompt 30 Performance Optimization & Equivalence Audit', () => {
  it('renders Sparkline with native lightweight SVG and zero recharts runtime dependency', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'src/components/charts/Sparkline.tsx'), 'utf8');
    assert.ok(!src.includes('recharts'), 'Sparkline must not import heavyweight recharts bundle');

    const emptyHtml = renderToStaticMarkup(React.createElement(Sparkline, { data: [] }));
    assert.equal(emptyHtml, '', 'Empty state safely renders null without charting overhead');

    const trendHtml = renderToStaticMarkup(
      React.createElement(Sparkline, {
        data: [
          { value: 108, label: '01 Jun' },
          { value: 124, label: '05 Jun' },
          { value: 142, label: '10 Jun' },
        ],
        baseline: 118,
        valuePrefix: 'SR: ',
        decimals: 1,
        ariaLabel: 'Batting strike rate sparkline',
      })
    );
    assert.ok(trendHtml.includes('<svg'), 'Sparkline outputs inline SVG');
    assert.ok(trendHtml.includes('<path'), 'Sparkline plots cubic Bezier path');
    assert.ok(trendHtml.includes('stroke-dasharray="2 2"'), 'Baseline guide line renders');
    assert.ok(trendHtml.includes('SR: 142.0'), 'Screen-reader summary includes formatted latest value');
    assert.ok(trendHtml.includes('Batting strike rate sparkline'));
  });

  it('bounds initial client list rendering with progressive pagination while preserving small lists', () => {
    const smallMatches = Array.from({ length: 5 }, (_, i) => ({
      match: {
        id: `m-${i}`,
        date: `2026-06-0${i + 1}`,
        opponent: `Club ${i + 1}`,
        format: 'T20',
        result: 'WIN',
        venue: 'Oval',
        ownTeamName: 'ELEVN XI',
        ballType: 'LEATHER',
        matchEnvironment: 'GROUND',
        pitchType: 'TURF',
        matchOvers: 20,
      },
      batting: { runs: 32 + i, balls: 24, dismissal: 'Caught' },
      bowling: null,
      contextLabel: 'Leather • T20 • Ground',
    }));
    const smallHtml = renderToStaticMarkup(React.createElement(MatchListClient, { matches: smallMatches }));
    assert.ok(!smallHtml.includes('Show More'), 'Small list does not render Show More pagination control');

    const largeMatches = Array.from({ length: 55 }, (_, i) => ({
      ...smallMatches[0],
      match: { ...smallMatches[0].match, id: `lm-${i}`, opponent: `Opponent ${i}` },
    }));
    const stripHtmlComments = (html: string) => html.replace(/<!-- -->/g, '');
    const largeMatchHtml = stripHtmlComments(
      renderToStaticMarkup(React.createElement(MatchListClient, { matches: largeMatches }))
    );
    assert.ok(largeMatchHtml.includes('Show More Matches (15 remaining)'), 'Match list slices to 40 initially');

    const largeTraining = Array.from({ length: 52 }, (_, i) => ({
      id: `ts-${i}`,
      date: '2026-06-10',
      startTime: '07:00',
      durationMinutes: 60,
      activityType: 'cricket_nets',
      intensity: 'high',
      rpe: 7,
      notes: null,
    }));
    const largeTrainHtml = stripHtmlComments(
      renderToStaticMarkup(React.createElement(TrainingListClient, { sessions: largeTraining }))
    );
    assert.ok(largeTrainHtml.includes('Show More Sessions (12 remaining)'), 'Training list slices to 40 initially');

    const largeTimeline = Array.from({ length: 75 }, (_, i) => ({
      key: `tl-${i}`,
      date: '2026-06-10',
      time: '09:00',
      type: 'training' as const,
      categoryLabel: 'Training',
      title: `Session ${i}`,
      summary: '60m RPE 7',
      entryClassName: 'tl-training',
    }));
    const largeTimelineHtml = stripHtmlComments(
      renderToStaticMarkup(React.createElement(TimelineClient, { items: largeTimeline }))
    );
    assert.ok(largeTimelineHtml.includes('Show Earlier Entries (15 remaining)'), 'Timeline slices to 60 initially');
  });

  it('uses compact JSON prompts, memory-backed SQLite pragmas, and removes unused recharts without altering schema', () => {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    assert.equal(pkgJson.dependencies?.recharts, undefined, 'recharts should be removed from dependencies');

    const dbSrc = fs.readFileSync(path.join(process.cwd(), 'src/lib/db/index.ts'), 'utf8');
    assert.ok(dbSrc.includes("sqlite.pragma('temp_store = MEMORY');"));
    assert.ok(dbSrc.includes("sqlite.pragma('cache_size = -16000');"));

    const chatSrc = fs.readFileSync(path.join(process.cwd(), 'src/services/intelligence/chat-service.ts'), 'utf8');
    assert.ok(!chatSrc.includes('groundedPayloadJson = JSON.stringify(\n    {\n      headline:'), 'Compact chat payload expected');
    assert.ok(!chatSrc.includes('null,\n    2'), 'Chat evidence prompt uses compact JSON serialization');

    const intelActionSrc = fs.readFileSync(path.join(process.cwd(), 'src/actions/intelligence.ts'), 'utf8');
    assert.ok(intelActionSrc.includes('const raw = JSON.stringify(payload);'));
  });

  it('eliminates N+1 queries and guarantees mathematical equivalence across ScopedDatasetCache engines', async () => {
    const ctx = setupIsolatedTestAuthDb('elevn-p30-perf');
    try {
      const db = getDb();
      const sqlite = getSqlite();
      const now = '2026-06-20T10:00:00.000Z';
      const meta = {
        athleteId: DEMO_ATHLETE_ID,
        dataClass: 'DEMO' as const,
        source: 'manual' as const,
        recordStatus: 'active' as const,
        measurementUnits: '{}',
        recordedAt: now,
        createdAt: now,
        updatedAt: now,
      };

      // Seed 6 additional matches with batting/bowling/fielding across distinct dates
      for (let i = 1; i <= 6; i++) {
        const matchId = `perf-match-${i}`;
        const date = `2026-06-0${i}`;
        db.insert(schema.matches)
          .values({
            id: matchId,
            ...meta,
            date,
            opponent: `Rivals ${i}`,
            format: 'T20',
            result: i % 2 === 0 ? 'WIN' : 'LOSS',
            ballType: 'LEATHER',
            matchEnvironment: 'GROUND',
            pitchType: 'TURF',
            matchOvers: 20,
          })
          .run();
        db.insert(schema.battingPerformances)
          .values({
            id: `perf-bat-${i}`,
            ...meta,
            matchId,
            date,
            runs: 25 + i * 7,
            balls: 20 + i * 2,
            fours: 3 + (i % 3),
            sixes: 1,
            dismissal: i === 6 ? 'Not Out' : 'Caught',
          })
          .run();
        db.insert(schema.bowlingPerformances)
          .values({
            id: `perf-bowl-${i}`,
            ...meta,
            matchId,
            date,
            overs: 4,
            maidens: 0,
            runsConceded: 24 + i * 2,
            wickets: i % 3,
          })
          .run();
        db.insert(schema.fieldingPerformances)
          .values({
            id: `perf-fld-${i}`,
            ...meta,
            matchId,
            date,
            catches: i % 2,
            runOuts: 0,
            stumpings: 0,
            errors: 0,
          })
          .run();
      }

      // Seed multi-domain activity, sleep, recovery, nutrition, goals, insights, recommendations & conversations
      const activityDates = ['2026-06-01', '2026-06-03', '2026-06-05', '2026-06-07'];
      for (let i = 0; i < activityDates.length; i++) {
        const d = activityDates[i];
        const sid = `perf-sess-${i}`;
        db.insert(schema.activitySessions)
          .values({
            id: sid,
            ...meta,
            date: d,
            trainingDomain: i % 2 === 0 ? 'CRICKET_SKILL' : 'PHYSICAL',
            activityType: i % 2 === 0 ? 'cricket_nets' : 'gym',
            durationMinutes: 60 + i * 10,
            rpe: 6 + (i % 3),
            intensity: 'high',
          })
          .run();
        if (i % 2 === 0) {
          db.insert(schema.cricketSkillTraining)
            .values({
              id: `perf-skill-${i}`,
              ...meta,
              sessionId: sid,
              date: d,
              skillType: 'batting',
              drillFocus: 'middle_overs_rotation',
              durationMinutes: 60 + i * 10,
              rpe: 6,
            })
            .run();
        } else {
          db.insert(schema.physicalTraining)
            .values({
              id: `perf-phys-${i}`,
              ...meta,
              sessionId: sid,
              date: d,
              modality: 'gym',
              durationMinutes: 60 + i * 10,
              rpe: 7,
              totalVolumeKg: 3200 + i * 200,
            })
            .run();
        }
        db.insert(schema.sleepRecords)
          .values({
            id: `perf-sleep-${i}`,
            ...meta,
            date: d,
            durationHours: 7.2 + i * 0.2,
            quality: 4,
          })
          .run();
        db.insert(schema.recoveryRecords)
          .values({
            id: `perf-recov-${i}`,
            ...meta,
            date: d,
            energy: 7,
            fatigue: 4,
            soreness: 3,
            stress: 3,
          })
          .run();
        db.insert(schema.nutritionRecords)
          .values({
            id: `perf-nut-${i}`,
            ...meta,
            date: d,
            mealType: 'daily_total',
            calories: 2550,
            proteinG: 145,
            carbohydratesG: 290,
            fatG: 75,
            waterMl: 3100,
          })
          .run();
      }

      db.insert(schema.athleteGoals)
        .values([
          {
            id: 'perf-goal-1',
            ...meta,
            date: '2026-06-03',
            startDate: '2026-06-03',
            domain: 'batting',
            category: 'batting',
            title: 'Lift T20 strike rate',
            targetMetric: 'batting_strike_rate',
            baselineValue: 120,
            targetValue: 145,
            unit: 'SR',
            goalStatus: 'active',
          },
          {
            id: 'perf-goal-2',
            ...meta,
            date: '2026-06-02',
            startDate: '2026-06-02',
            domain: 'sleep_consistency',
            category: 'sleep_consistency',
            title: 'Average 7.5h sleep',
            targetMetric: 'sleep_duration',
            targetValue: 7.5,
            unit: 'hrs',
            goalStatus: 'active',
          },
          {
            id: 'perf-goal-3',
            ...meta,
            date: '2026-06-02',
            startDate: '2026-06-02',
            domain: 'strength',
            category: 'strength',
            title: 'Maintain gym volume',
            targetMetric: 'strength_volume',
            baselineValue: 3000,
            targetValue: 3500,
            unit: 'kg',
            goalStatus: 'active',
          },
        ])
        .run();

      db.insert(schema.insights)
        .values({
          id: 'perf-ins-1',
          ...meta,
          date: '2026-06-08',
          category: 'batting',
          title: 'Boundary efficiency trending upward',
          explanation: 'Observational summary of recent T20 innings.',
          confidence: 'moderate',
          evidence: JSON.stringify({ sampleSize: 6 }),
          goalId: 'perf-goal-1',
        })
        .run();

      db.insert(schema.recommendations)
        .values({
          id: 'perf-rec-1',
          ...meta,
          date: '2026-06-08',
          category: 'batting',
          recommendationType: 'weekly',
          topicKey: 'batting:sr:general',
          headline: 'Maintain middle-overs tempo',
          observation: 'Recent strike rate trending higher in T20 club innings.',
          summary: 'Monitor strike rotation and boundary rate over upcoming innings.',
          actionText: 'Complete two middle-overs scenario net sessions.',
          confidence: 'moderate',
          goalId: 'perf-goal-1',
          insightId: 'perf-ins-1',
          feedbackStatus: 'new',
        })
        .run();

      for (let c = 1; c <= 4; c++) {
        const sid = `perf-conv-${c}`;
        db.insert(schema.conversationSessions)
          .values({
            id: sid,
            ...meta,
            date: `2026-06-0${c}`,
            title: `Session ${c}`,
          })
          .run();
        for (let m = 1; m <= 3; m++) {
          db.insert(schema.conversationMessages)
            .values({
              id: `perf-cmsg-${c}-${m}`,
              ...meta,
              date: `2026-06-0${c}`,
              sessionId: sid,
              role: m % 2 === 1 ? 'user' : 'assistant',
              content: `Message ${m}`,
            })
            .run();
        }
      }

      const counter = attachSqliteQueryCounter(sqlite);
      try {
        // 1. O(1) match scope batching (7 active matches should still take <= 5 queries, not 22)
        counter.reset();
        const matchesRes = await getMatchesForScope({ athleteId: DEMO_ATHLETE_ID, dataClass: 'DEMO', sqlite, db });
        assert.equal(matchesRes.success, true);
        assert.equal(matchesRes.data?.length, 7);
        assert.ok(counter.count <= 5, `Expected batched getMatchesForScope <= 5 queries, got ${counter.count}`);

        // 2. O(1) conversation session count batching (4 sessions -> 2 queries total)
        counter.reset();
        const sessions = listConversationSessions({ athleteId: DEMO_ATHLETE_ID, dataClass: 'DEMO', sqlite, db });
        assert.equal(sessions.length, 4);
        assert.ok(sessions.every(s => s.messageCount === 3));
        assert.equal(counter.count, 2, `Expected 2 queries for listConversationSessions, got ${counter.count}`);

        // 3. Mathematical identity: uncached vs ScopedDatasetCache across analytics + goals + recs + insights
        const sharedCache = createScopedDatasetCache(db, DEMO_ATHLETE_ID, 'DEMO');
        const refDate = '2026-06-15';

        const uncachedCricket = await getCricketPerformanceAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
        });
        const cachedCricket = await getCricketPerformanceAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedCricket.report, uncachedCricket.report);

        const uncachedBaselines = await getPersonalBaselines({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
          sqlite,
        });
        const cachedBaselines = await getPersonalBaselines({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
          sqlite,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedBaselines.report, uncachedBaselines.report);

        const uncachedRel = await getPerformanceRelationships({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
        });
        const cachedRel = await getPerformanceRelationships({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedRel.report, uncachedRel.report);

        const uncachedWellness = await getSharedWellnessAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          windowDays: 28,
          db,
        });
        const cachedWellness = await getSharedWellnessAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          windowDays: 28,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedWellness.report, uncachedWellness.report);

        const uncachedAthletic = await getAthleticDevelopmentAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
        });
        const cachedAthletic = await getAthleticDevelopmentAnalytics({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedAthletic.report, uncachedAthletic.report);

        const uncachedGoals = evaluateAllGoalsProgress({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          sqlite,
          db,
        });
        counter.reset();
        const freshGoalCache = createScopedDatasetCache(db, DEMO_ATHLETE_ID, 'DEMO');
        const cachedGoals = evaluateAllGoalsProgress({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          sqlite,
          db,
          datasetCache: freshGoalCache,
        });
        assert.deepEqual(cachedGoals, uncachedGoals);
        assert.ok(
          counter.count <= 11,
          `Expected shared-cache evaluateAllGoalsProgress across 3 goals <= 11 queries, got ${counter.count}`
        );

        const uncachedRecs = listStructuredRecommendations({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          sqlite,
          db,
        });
        const cachedRecs = listStructuredRecommendations({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          sqlite,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedRecs, uncachedRecs);

        const uncachedInsights = listStructuredInsights({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          sqlite,
          db,
        });
        const cachedInsights = listStructuredInsights({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          sqlite,
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedInsights, uncachedInsights);

        // Comparable sessions parity with shared dataset cache
        const uncachedComp = await getComparableSessionsForMatch({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          matchId: 'perf-match-6',
          db,
        });
        const cachedComp = await getComparableSessionsForMatch({
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          matchId: 'perf-match-6',
          db,
          datasetCache: sharedCache,
        });
        assert.deepEqual(cachedComp.result, uncachedComp.result);

        // auditDataQuality parity with shared dataset cache (ignore generatedAt timestamp)
        const { generatedAt: _g1, ...uncachedAudit } = auditDataQuality(sqlite, DEMO_ATHLETE_ID, 'DEMO');
        const { generatedAt: _g2, ...cachedAudit } = auditDataQuality(sqlite, DEMO_ATHLETE_ID, 'DEMO', sharedCache);
        void _g1;
        void _g2;
        assert.deepEqual(cachedAudit, uncachedAudit);

        // 4. Question evidence retrieval bounded query budget + full content intact
        counter.reset();
        const bundle = await retrieveFreshQuestionEvidence({
          question: 'Why did my batting strike rate change and how are my goals tracking?',
          athleteId: DEMO_ATHLETE_ID,
          dataClass: 'DEMO',
          referenceDate: refDate,
          sqlite,
          db,
        });
        assert.equal(bundle.goalEvaluations.length, 3);
        assert.ok(bundle.keyMetrics.length > 0);
        assert.ok(bundle.deterministicFallbackAnswer.length > 20);
        assert.ok(
          counter.count <= 17,
          `Expected retrieveFreshQuestionEvidence <= 17 queries (down from 76 baseline), got ${counter.count}`
        );
      } finally {
        counter.restore();
      }
    } finally {
      ctx.cleanup();
    }
  });
});
