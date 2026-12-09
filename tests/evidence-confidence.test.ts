import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import {
  assembleDeterministicFindingPackage,
  sanitizeAssociativeLanguage,
  type StructuredFindingEvidence,
} from '@/services/analytics/confidence-rubric';
import {
  generateAthleticFindingEvidence,
  generateDomainMetricFindingFromDataset,
  generateMatchFindingEvidence,
  generateMatchFindingFromDataset,
  generateRecoveryFindingEvidence,
  type CompleteAnalyticsDataset,
} from '@/services/analytics/evidence-confidence-engine';
import { GET as getEvidenceApi } from '@/app/api/analytics/evidence/route';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';

const NOW = '2026-05-01T10:00:00.000Z';

function baseMeta(athleteId = 'ath-1', dataClass: 'REAL' | 'DEMO' = 'REAL') {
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

function addDays(dateStr: string, offset: number): string {
  const d = new Date(`${dateStr}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().split('T')[0];
}

function makeEvidenceSkeleton(
  overrides: Partial<StructuredFindingEvidence>
): Omit<StructuredFindingEvidence, 'limitations'> & { limitations?: string[] } {
  const base: Omit<StructuredFindingEvidence, 'limitations'> = {
    observation: {
      findingId: 'f-test',
      domain: 'cricket',
      summary: 'Scored 52 (32 balls) vs Strikers in Leather Ground T20',
      date: '2026-04-30',
      contextLabel: 'Leather · Ground · T20 · Turf (20 ov)',
      contextSignature: 'LEATHER|GROUND|T20|TURF|20OV',
      recordStatus: 'active',
    },
    currentMetric: {
      name: 'cricket:batting_strike_rate',
      label: 'Batting Strike Rate',
      value: 162.5,
      unit: 'runs_per_100_balls',
      polarity: 'higher_is_better',
    },
    personalBaseline: {
      window: '28d',
      periodStart: '2026-04-03',
      periodEnd: '2026-04-30',
      mean: 128,
      median: 126,
      rollingAverage: 145,
      stdDev: 14,
      ewma: 138,
      percentiles: { p10: 108, p25: 118, p50: 126, p75: 140, p90: 155 },
      sufficient: true,
      sufficiency: 'strong',
      trendDirection: 'improving',
    },
    deviation: {
      absoluteDeviation: 34.5,
      percentDeviation: 27.0,
      zScore: 2.46,
      currentPercentile: 95,
      classification: 'significantly_above',
      directionLabel: 'Above baseline',
    },
    historicalComparisons: {
      relevanceTier: 'L1_exact_context',
      compatibleContextLabel: 'Leather · Ground · T20 · Turf (20 ov)',
      incompatibleContextsExcluded: 2,
      knnApplied: true,
      knnBlockedReason: null,
      comparableCount: 8,
      belowBaselineCount: 0,
      withinBaselineCount: 1,
      aboveBaselineCount: 7,
      avgComparableOutcome: 148,
      avgFeatureSimilarityPct: 86,
      daysSinceLatestComparison: 4,
      neighborsPreview: [],
    },
    sampleSize: {
      baselineSampleSize: 20,
      comparableSampleSize: 8,
      statisticalSampleSize: 16,
      totalContextRecords: 21,
      effectiveSampleLabel: '20 observations',
    },
    statisticalFindings: {
      relationshipsEvaluated: 2,
      adequateRelationshipsCount: 2,
      bestPValue: 0.002,
      bestRSquared: 0.64,
      findings: [
        {
          id: 'sleep_vs_sr',
          title: 'Previous Night Sleep vs. Batting Strike Rate',
          factorLabel: 'Sleep Duration',
          targetLabel: 'Batting Strike Rate',
          lagDays: 1,
          sampleSize: 16,
          adequateSample: true,
          pearson: { r: 0.8, pValue: 0.002, sampleSize: 16, strength: 'very_strong', direction: 'positive' },
          spearman: { r: 0.78, pValue: 0.003, sampleSize: 16, strength: 'strong', direction: 'positive' },
          regression: null,
          summary: 'Observed strong positive association (r = 0.80, p = 0.002). Does not imply causation.',
        },
      ],
    },
    dataCompleteness: {
      completenessPercent: 95,
      presentFactorsCount: 5,
      totalExpectedFactorsCount: 5,
      missingFactors: [],
      unratedSessionsExcluded: 0,
      incompleteWarnings: [],
    },
    candidateContributingFactors: [
      {
        name: 'sleep_duration',
        label: 'Sleep Duration',
        currentValue: 8.5,
        baselineMean: 7.2,
        percentDeviation: 18.1,
        unit: 'hours',
        relevance: 'high',
        observationalNote: 'Higher sleep co-occurred with higher strike rate.',
      },
    ],
  };

  return {
    ...base,
    ...overrides,
    observation: { ...base.observation, ...overrides.observation },
    currentMetric: { ...base.currentMetric, ...overrides.currentMetric },
    personalBaseline: { ...base.personalBaseline, ...overrides.personalBaseline },
    deviation: { ...base.deviation, ...overrides.deviation },
    historicalComparisons: { ...base.historicalComparisons, ...overrides.historicalComparisons },
    sampleSize: { ...base.sampleSize, ...overrides.sampleSize },
    statisticalFindings: { ...base.statisticalFindings, ...overrides.statisticalFindings },
    dataCompleteness: { ...base.dataCompleteness, ...overrides.dataCompleteness },
  };
}

describe('Confidence Categories (High, Moderate, Low, Insufficient) Without Fixed Sample-Size Cliffs', () => {
  it('assigns HIGH confidence when all 5 pillars (sample size, quality, consistency, relevance, statistical precision) are strong', () => {
    const pkg = assembleDeterministicFindingPackage(makeEvidenceSkeleton({}));

    assert.equal(pkg.confidence.level, 'high');
    assert.ok(pkg.confidence.score >= 72);
    assert.equal(pkg.confidence.pillars.sampleSize.status, 'strong');
    assert.equal(pkg.confidence.pillars.dataQuality.status, 'strong');
    assert.equal(pkg.confidence.pillars.consistency.status, 'strong');
    assert.equal(pkg.confidence.pillars.relevance.status, 'strong');
    assert.equal(pkg.confidence.pillars.statisticalUncertainty.status, 'strong');
  });

  it('assigns MODERATE confidence and caps high-count findings when data quality is partial', () => {
    const pkg = assembleDeterministicFindingPackage(
      makeEvidenceSkeleton({
        dataCompleteness: {
          completenessPercent: 55,
          presentFactorsCount: 3,
          totalExpectedFactorsCount: 5,
          missingFactors: ['Sleep Duration', 'Fatigue Level'],
          unratedSessionsExcluded: 1,
          incompleteWarnings: [],
        },
        statisticalFindings: {
          relationshipsEvaluated: 1,
          adequateRelationshipsCount: 1,
          bestPValue: 0.04,
          bestRSquared: 0.35,
          findings: [],
        },
      })
    );

    assert.equal(pkg.confidence.level, 'moderate');
    assert.ok(pkg.confidence.score >= 46);
  });

  it('assigns LOW confidence even with large sample size (n=28) when quality, consistency, relevance, and uncertainty are poor', () => {
    const largeButWeakPkg = assembleDeterministicFindingPackage(
      makeEvidenceSkeleton({
        personalBaseline: {
          window: '28d',
          periodStart: '2026-04-03',
          periodEnd: '2026-04-30',
          mean: 90,
          median: 85,
          rollingAverage: 88,
          stdDev: 68, // Massive dispersion -> huge RSE
          ewma: 92,
          percentiles: { p10: 25, p25: 45, p50: 85, p75: 135, p90: 170 },
          sufficient: true,
          sufficiency: 'strong',
          trendDirection: 'declining', // Conflicts with above-baseline current!
        },
        historicalComparisons: {
          relevanceTier: 'relaxed',
          compatibleContextLabel: 'Relaxed Mixed Context',
          incompatibleContextsExcluded: 0,
          knnApplied: false,
          knnBlockedReason: 'Zero valid overlapping features',
          comparableCount: 6,
          belowBaselineCount: 4,
          withinBaselineCount: 1,
          aboveBaselineCount: 1, // Only 1/6 matches 'significantly_above' direction
          avgComparableOutcome: 75,
          avgFeatureSimilarityPct: null,
          daysSinceLatestComparison: 140,
          neighborsPreview: [],
        },
        sampleSize: {
          baselineSampleSize: 28,
          comparableSampleSize: 6,
          statisticalSampleSize: 20,
          totalContextRecords: 29,
          effectiveSampleLabel: '28 observations',
        },
        statisticalFindings: {
          relationshipsEvaluated: 1,
          adequateRelationshipsCount: 1,
          bestPValue: 0.72,
          bestRSquared: 0.01,
          findings: [],
        },
        dataCompleteness: {
          completenessPercent: 25,
          presentFactorsCount: 1,
          totalExpectedFactorsCount: 5,
          missingFactors: ['Sleep', 'Recovery', 'Fatigue', 'Prior Load'],
          unratedSessionsExcluded: 4,
          incompleteWarnings: [],
        },
      })
    );

    assert.equal(largeButWeakPkg.confidence.level, 'low');
    assert.ok(largeButWeakPkg.confidence.pillars.sampleSize.score > 18); // Large sample pillar was high...
    assert.ok(largeButWeakPkg.confidence.gatesTriggered.some(g => g.includes('Despite large sample count')));

    // Contrast: smaller sample (n=4, comp=3) with strong quality, L1 relevance, full consistency & p=0.04 reaches MODERATE
    // (proving high n=28 low-quality can be 'low' while clean smaller n=4 reaches 'moderate'!)
    const smallButCleanPkg = assembleDeterministicFindingPackage(
      makeEvidenceSkeleton({
        sampleSize: {
          baselineSampleSize: 4,
          comparableSampleSize: 3,
          statisticalSampleSize: 4,
          totalContextRecords: 5,
          effectiveSampleLabel: '4 observations',
        },
        historicalComparisons: {
          relevanceTier: 'L1_exact_context',
          compatibleContextLabel: 'Leather · Ground · T20 · Turf (20 ov)',
          incompatibleContextsExcluded: 0,
          knnApplied: true,
          knnBlockedReason: null,
          comparableCount: 3,
          belowBaselineCount: 0,
          withinBaselineCount: 0,
          aboveBaselineCount: 3,
          avgComparableOutcome: 152,
          avgFeatureSimilarityPct: 90,
          daysSinceLatestComparison: 5,
          neighborsPreview: [],
        },
        statisticalFindings: {
          relationshipsEvaluated: 1,
          adequateRelationshipsCount: 1,
          bestPValue: 0.04,
          bestRSquared: 0.65,
          findings: [],
        },
      })
    );
    assert.ok(['moderate', 'high'].includes(smallButCleanPkg.confidence.level));
    assert.ok(smallButCleanPkg.confidence.score > largeButWeakPkg.confidence.score);
  });

  it('assigns INSUFFICIENT confidence when metric is missing or historical samples are fewer than 2', () => {
    const missingValPkg = assembleDeterministicFindingPackage(
      makeEvidenceSkeleton({
        currentMetric: {
          name: 'cricket:batting_strike_rate',
          label: 'Batting Strike Rate',
          value: null,
          unit: 'runs_per_100_balls',
          polarity: 'higher_is_better',
        },
      })
    );
    assert.equal(missingValPkg.confidence.level, 'insufficient');

    const sparsePkg = assembleDeterministicFindingPackage(
      makeEvidenceSkeleton({
        sampleSize: {
          baselineSampleSize: 1,
          comparableSampleSize: 0,
          statisticalSampleSize: 0,
          totalContextRecords: 2,
          effectiveSampleLabel: '1 observation',
        },
        personalBaseline: {
          window: '28d',
          periodStart: '2026-04-03',
          periodEnd: '2026-04-30',
          mean: null,
          median: null,
          rollingAverage: null,
          stdDev: null,
          ewma: null,
          percentiles: { p10: null, p25: null, p50: null, p75: null, p90: null },
          sufficient: false,
          sufficiency: 'insufficient',
          trendDirection: 'insufficient_data',
        },
      })
    );
    assert.equal(sparsePkg.confidence.level, 'insufficient');
  });
});

describe('10-Field Evidence Structure, 5 Insight Questions & Anti-Causation Guardrail', () => {
  it('sanitizes causal wording and answers all 5 required questions cleanly from synthetic dataset', () => {
    assert.equal(
      sanitizeAssociativeLanguage('Poor performance caused by low sleep proves bad prep due to fatigue.'),
      'Poor performance statistically associated with low sleep indicates bad prep observed alongside fatigue.'
    );

    const baseDate = '2026-03-01';
    const matches: Match[] = [];
    const battingPerformances: BattingPerformance[] = [];
    const bowlingPerformances: BowlingPerformance[] = [];
    const sleepRecords: SleepRecord[] = [];
    const recoveryRecords: RecoveryRecord[] = [];
    const physicalTraining: PhysicalTraining[] = [];
    const activitySessions: ActivitySession[] = [];

    for (let i = 0; i < 8; i++) {
      const mDate = addDays(baseDate, i * 3 + 2);
      const mId = `m-${i}`;
      matches.push({
        ...baseMeta(),
        id: mId,
        date: mDate,
        startTime: null,
        opponent: `Club-${i}`,
        format: 'T20',
        venue: 'Arena',
        matchType: 'League',
        result: 'WON',
        notes: null,
        energyRating: 4 + (i % 5),
        fatigueRating: 7 - (i % 4),
        confidenceRating: 8,
        matchIntensity: 7 + (i % 2),
        ownTeamName: 'ELEVN',
        ballType: 'LEATHER',
        customBallType: null,
        pitchType: 'TURF',
        matchOvers: 20,
        matchEnvironment: 'GROUND',
      });
      const sleepH = 5.5 + i * 0.4;
      battingPerformances.push({
        ...baseMeta(),
        id: `b-${i}`,
        matchId: mId,
        date: mDate,
        runs: Math.round(20 + i * 5),
        balls: 25,
        fours: 3,
        sixes: 1,
        battingPosition: 3,
        dismissal: 'Caught',
      });
      sleepRecords.push({
        ...baseMeta(),
        id: `sl-${i}`,
        date: mDate,
        durationHours: sleepH,
        quality: 4,
        bedtime: null,
        wakeTime: null,
        deepSleepMinutes: null,
        remSleepMinutes: null,
        lightSleepMinutes: null,
        sleepEfficiencyPct: null,
        sleepScore: null,
        notes: null,
      });
      recoveryRecords.push({
        ...baseMeta(),
        id: `rc-${i}`,
        date: mDate,
        energy: Math.min(10, 4 + i),
        fatigue: Math.max(1, 8 - i),
        soreness: 4,
        stress: 3,
        restingHrBpm: null,
        hrvMs: null,
        readinessScore: null,
        spo2Pct: null,
        notes: null,
      });
    }

    const dataset: CompleteAnalyticsDataset = {
      matches,
      battingPerformances,
      bowlingPerformances,
      fieldingPerformances: [],
      activitySessions,
      cricketSkillTraining: [],
      physicalTraining,
      sleepRecords,
      recoveryRecords,
    };

    const pkg = generateMatchFindingFromDataset('m-7', dataset, {
      completenessPercentOverride: 95,
    });

    // Verify all 10 StructuredFindingEvidence keys populated
    assert.ok(pkg.evidence.observation.summary.length > 0);
    assert.ok(pkg.evidence.currentMetric.value !== null);
    assert.equal(pkg.evidence.personalBaseline.sufficient, true);
    assert.ok(pkg.evidence.deviation.percentDeviation !== null);
    assert.ok(pkg.evidence.historicalComparisons.comparableCount > 0);
    assert.ok(pkg.evidence.sampleSize.baselineSampleSize >= 7);
    assert.ok(pkg.evidence.statisticalFindings.relationshipsEvaluated > 0);
    assert.equal(pkg.evidence.dataCompleteness.completenessPercent, 95);
    assert.ok(pkg.evidence.candidateContributingFactors.length > 0);
    assert.ok(pkg.evidence.limitations.some(l => l.toLowerCase().includes('causation')));

    // Verify all 5 required communication answers
    assert.ok(pkg.communication.whatHappened.length > 10);
    assert.ok(pkg.communication.whatChanged.length > 10);
    assert.ok(pkg.communication.supportingEvidence.length > 10);
    assert.ok(pkg.communication.whatRemainsUnknown.length > 10);
    assert.ok(pkg.communication.confidenceAssessment.length > 10);

    // Ensure no causal wording leaked
    const allText = Object.values(pkg.communication).join(' ').toLowerCase();
    assert.equal(/\b(caused by|because of|due to|proves that)\b/.test(allText), false);

    // Recovery & Athletic domain finding sanity check
    const recPkg = generateDomainMetricFindingFromDataset('recovery', 'sleep_duration_hours', dataset, {
      referenceDate: matches[7].date,
      window: '28d',
    });
    assert.equal(recPkg.evidence.observation.domain, 'recovery');
    assert.equal(recPkg.evidence.personalBaseline.trendDirection, 'improving');
  });
});

describe('DB Integration & /api/analytics/evidence Validation', () => {
  it('generates cricket, athletic, and recovery findings from SQLite and guards REST inputs', async () => {
    const sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });

    sqlite.prepare(`INSERT INTO athletes (id, data_class, source, record_status, recorded_at, updated_at, name) VALUES (?, 'REAL', 'manual', 'active', ?, ?, ?)`).run('ath-real', NOW, NOW, 'Evidence Tester');
    sqlite.prepare(`INSERT INTO matches (id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, opponent, format, match_overs, ball_type, pitch_type, match_environment, venue, result) VALUES (?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('m-db', 'ath-real', NOW, NOW, '2026-04-20', 'Opponents', 'T20', 20, 'LEATHER', 'TURF', 'GROUND', 'Arena', 'WON');
    sqlite.prepare(`INSERT INTO batting_performances (id, match_id, athlete_id, data_class, source, record_status, recorded_at, updated_at, date, runs, balls, fours, sixes, dismissal) VALUES (?, ?, ?, 'REAL', 'manual', 'active', ?, ?, ?, ?, ?, ?, ?, ?)`).run('b-db', 'm-db', 'ath-real', NOW, NOW, '2026-04-20', 35, 25, 4, 1, 'Caught');

    const mFinding = await generateMatchFindingEvidence({ athleteId: 'ath-real', dataClass: 'REAL', matchId: 'm-db', db, sqlite });
    assert.equal(mFinding.finding.confidence.level, 'insufficient'); // Only 1 match -> insufficient

    const athFinding = await generateAthleticFindingEvidence({ athleteId: 'ath-real', dataClass: 'REAL', db, sqlite });
    assert.equal(athFinding.finding.confidence.level, 'insufficient');

    const recFinding = await generateRecoveryFindingEvidence({ athleteId: 'ath-real', dataClass: 'REAL', db, sqlite });
    assert.equal(recFinding.finding.confidence.level, 'insufficient');

    // API query guards (authenticated session)
    const auth = setupIsolatedTestAuthDb('evidence-api');
    try {
      const missingParams = await getEvidenceApi(
        new NextRequest('http://localhost:3000/api/analytics/evidence', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(missingParams.status, 400);

      const badMetric = await getEvidenceApi(
        new NextRequest('http://localhost:3000/api/analytics/evidence?domain=athletic&metric=batting_runs', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(badMetric.status, 400);

      const blockedTest = await getEvidenceApi(
        new NextRequest('http://localhost:3000/api/analytics/evidence?domain=recovery&dataClass=TEST', {
          headers: { cookie: auth.cookieHeader },
        })
      );
      assert.equal(blockedTest.status, 403);
    } finally {
      auth.cleanup();
    }
  });
});
