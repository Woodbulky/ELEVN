import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { NextRequest } from 'next/server';
import { initializeDatabase } from '@/lib/db/init';
import * as schema from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import {
  ML_FEATURE_DICTIONARY,
  ML_TARGET_DEFINITIONS,
  assessAthleteDataReadiness,
  buildNextHorizonQueryRow,
  buildTemporalTargetDataset,
  detectPersonalAnomalies,
  evaluateAndPersistAthleteMLPipeline,
  evaluateTargetChronologically,
  fitNumericPreprocessor,
  fitRidgeModel,
  generateSyntheticMLScenario,
  getAthleteMLFoundationBundle,
  listAthleteMLRegistryHistory,
  predictRidgeModel,
  predictWeightedKnn,
  predictWithBaseline,
  transformWithPreprocessor,
  type MLDatasetRow,
  type SyntheticScenarioType,
} from '@/services/ml';
import { GET as mlGet, POST as mlPost } from '@/app/api/ml/route';
import { MLFoundationPanel } from '@/components/intelligence/MLFoundationPanel';
import {
  enqueueBackgroundJob,
  executeIntelligenceChatTurn,
  processQueuedIntelligenceJobs,
  retrieveFreshQuestionEvidence,
  retryFailedIntelligenceJob,
  validateAndSanitizeGroqReply,
  type IntelligenceContext,
} from '@/services/intelligence';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

(globalThis as unknown as { React: typeof React }).React = React;

const ALL_SCENARIOS: SyntheticScenarioType[] = [
  'stable_noise',
  'improving_trend',
  'declining_trend',
  'known_linear_relationship',
  'known_nonlinear_relationship',
  'missing_observations',
  'outliers_present',
  'regime_shift',
  'mixed_contexts',
  'insufficient_data',
  'constant_target',
  'deliberate_future_leakage_probe',
];

function makeSimpleRows(values: number[], contextSig = 'T20|LEATHER|GROUND|TURF'): MLDatasetRow[] {
  return values.map((v, i) => ({
    rowId: `row-${i}`,
    sourceRecordId: `rec-${i}`,
    sourceTable: 'batting_performances',
    date: `2026-05-${String(i + 1).padStart(2, '0')}`,
    athleteId: 'ath-unit',
    dataClass: 'REAL',
    contextSignature: contextSig,
    contextLabel: 'Leather · Ground · T20 · Turf',
    features: {
      pre_match_recent3_runs_mean: i === 0 ? null : values[i - 1],
      sleep_prev_night_hours: i % 2 === 0 ? 7.5 : null,
      match_sequence_index: i + 1,
    },
    missingIndicators: {
      pre_match_recent3_runs_mean: i === 0 ? 1 : 0,
      sleep_prev_night_hours: i % 2 === 0 ? 0 : 1,
      match_sequence_index: 0,
    },
    targetValue: v,
    provenanceNote: 'unit-test',
  }));
}

describe('Prompt 41 — ML Foundation, Leak-Free Datasets, Baselines & Eligibility', () => {
  it('defines complete feature dictionary and target definitions with explicit non-leakage rules', () => {
    const featureKeys = Object.keys(ML_FEATURE_DICTIONARY);
    assert.ok(featureKeys.length >= 14);
    for (const key of featureKeys) {
      const f = ML_FEATURE_DICTIONARY[key];
      assert.ok(f.formula.length > 5);
      assert.ok(f.unit.length > 0);
      assert.ok(f.missingBehavior.length > 5);
      assert.ok(f.limitations.length > 5);
      assert.ok(f.requiredFields.length >= 1);
    }

    const targets = Object.keys(ML_TARGET_DEFINITIONS);
    assert.deepEqual(targets.sort(), [
      'batting_runs_next_innings',
      'batting_sr_next_innings',
      'bowling_economy_next_match',
      'training_weekly_load_au',
    ]);
  });

  it('constructs strictly ordered chronological datasets even when input records are shuffled', () => {
    const src = generateSyntheticMLScenario('known_linear_relationship', { seed: 2026 });
    const shuffled = {
      ...src,
      matches: [...src.matches].reverse(),
      battingPerformances: [...src.battingPerformances].sort((a, b) => b.id.localeCompare(a.id)),
      sleepRecords: [...src.sleepRecords].reverse(),
      activitySessions: [...src.activitySessions].reverse(),
    };

    const orderedDs = buildTemporalTargetDataset('batting_runs_next_innings', src);
    const shuffledDs = buildTemporalTargetDataset('batting_runs_next_innings', shuffled);

    assert.equal(orderedDs.rows.length, shuffledDs.rows.length);
    for (let i = 1; i < shuffledDs.rows.length; i++) {
      assert.ok(shuffledDs.rows[i - 1].date <= shuffledDs.rows[i].date);
      assert.equal(shuffledDs.rows[i].targetValue, orderedDs.rows[i].targetValue);
      assert.deepEqual(shuffledDs.rows[i].features, orderedDs.rows[i].features);
    }
  });

  it('passes deliberate future-data leakage probe: future outliers never alter earlier features, scalers, or predictions', () => {
    const baselineSrc = generateSyntheticMLScenario('deliberate_future_leakage_probe', { seed: 2026 });
    const poisonedSrc = generateSyntheticMLScenario('deliberate_future_leakage_probe', { seed: 2026 });

    // Poison future (last 2 matches) with extreme scores & future sleep/load
    const lastIdx = poisonedSrc.battingPerformances.length - 1;
    poisonedSrc.battingPerformances[lastIdx] = {
      ...poisonedSrc.battingPerformances[lastIdx],
      runs: 199,
      balls: 22,
    };
    poisonedSrc.sleepRecords[lastIdx] = {
      ...poisonedSrc.sleepRecords[lastIdx],
      durationHours: 11.9,
    };
    poisonedSrc.activitySessions[lastIdx] = {
      ...poisonedSrc.activitySessions[lastIdx],
      durationMinutes: 400,
      rpe: 10,
    };

    const dsClean = buildTemporalTargetDataset('batting_runs_next_innings', baselineSrc);
    const dsPoison = buildTemporalTargetDataset('batting_runs_next_innings', poisonedSrc);
    const probePrefix = dsClean.rows.length - 2;

    // Historical dataset rows before corrupted tail must match bit-for-bit
    for (let i = 0; i < probePrefix; i++) {
      assert.equal(dsClean.rows[i].targetValue, dsPoison.rows[i].targetValue);
      assert.deepEqual(dsClean.rows[i].features, dsPoison.rows[i].features);
      assert.deepEqual(dsClean.rows[i].missingIndicators, dsPoison.rows[i].missingIndicators);
    }

    // Walk-forward predictions up to index probePrefix - 1 must match bit-for-bit
    const prefixClean = dsClean.rows.slice(0, probePrefix);
    const prefixPoison = dsPoison.rows.slice(0, probePrefix);
    const resClean = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: baselineSrc.athleteId,
      dataClass: 'DEMO',
      rows: prefixClean,
      datasetFingerprint: 'leak-check-clean',
      contextSignature: dsClean.dominantContextSignature,
      contextLabel: dsClean.dominantContextLabel,
    });
    const resPoison = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: poisonedSrc.athleteId,
      dataClass: 'DEMO',
      rows: prefixPoison,
      datasetFingerprint: 'leak-check-poison',
      contextSignature: dsPoison.dominantContextSignature,
      contextLabel: dsPoison.dominantContextLabel,
    });
    assert.deepEqual(resClean.registryEntry.candidateEvaluations, resPoison.registryEntry.candidateEvaluations);
  });

  it('handles missing values explicitly without silent zero replacement and fits scaler only on train slices', () => {
    const src = generateSyntheticMLScenario('known_linear_relationship', { seed: 2026 });
    // Remove first 6 sleep records & first 6 RPE values so earliest rows strictly lack both sleep & rated load
    const sparseSrc = {
      ...src,
      sleepRecords: src.sleepRecords.slice(6),
      activitySessions: src.activitySessions.map((s, idx) => (idx < 6 ? { ...s, rpe: null } : s)),
    };
    const ds = buildTemporalTargetDataset('batting_runs_next_innings', sparseSrc);

    const rowsWithMissingSleep = ds.rows.filter((r) => r.features.pre_match_sleep_7d_mean === null);
    assert.ok(rowsWithMissingSleep.length >= 4);
    for (const r of rowsWithMissingSleep) {
      assert.equal(r.missingIndicators.pre_match_sleep_7d_mean, 1);
      assert.equal(r.features.pre_match_sleep_7d_mean, null);
    }

    const rowsWithMissingLoad = ds.rows.filter((r) => r.features.pre_match_load_7d === null);
    assert.ok(rowsWithMissingLoad.length >= 4);
    for (const r of rowsWithMissingLoad) {
      assert.equal(r.missingIndicators.pre_match_load_7d, 1);
      assert.equal(r.features.pre_match_load_7d, null);
    }

    // Moderate missing rate (rows 3..19 have >70% present) retains feature with train-median imputation
    const trainSubset = ds.rows.slice(3, 19);
    const spec = fitNumericPreprocessor(trainSubset, ML_TARGET_DEFINITIONS.batting_runs_next_innings.featureKeys, 'zscore');
    const transformed = transformWithPreprocessor(ds.rows.slice(19), spec);
    const activeKeys = transformed[0].activeFeatureKeys;
    assert.ok(activeKeys.includes('pre_match_sleep_7d_mean'));
    assert.ok(spec.statsByFeature.pre_match_sleep_7d_mean.median > 4);

    // High missing rate (>65% missing in first 6 rows) automatically drops pre_match_sleep_7d_mean cleanly
    const sparseSpec = fitNumericPreprocessor(
      ds.rows.slice(0, 6),
      ML_TARGET_DEFINITIONS.batting_runs_next_innings.featureKeys,
      'zscore'
    );
    const sparseTransformed = transformWithPreprocessor(ds.rows.slice(6), sparseSpec);
    assert.equal(sparseTransformed[0].activeFeatureKeys.includes('pre_match_sleep_7d_mean'), false);
  });

  it('computes exact hand-verified reference baselines and Ridge / Weighted KNN estimates', () => {
    const seq = makeSimpleRows([10, 20, 30, 40, 50, 70]);
    assert.equal(predictWithBaseline('historical_mean', seq, 'T20|LEATHER|GROUND|TURF'), 36.667);
    assert.equal(predictWithBaseline('historical_median', seq, 'T20|LEATHER|GROUND|TURF'), 35);
    assert.equal(predictWithBaseline('recent_observation', seq, 'T20|LEATHER|GROUND|TURF'), 70);
    assert.equal(predictWithBaseline('rolling_5_mean', seq, 'T20|LEATHER|GROUND|TURF'), 42);
    // EWMA (alpha=0.3) starting at 10 -> 10, 13, 18.1, 24.67, 32.269, 43.588
    assert.equal(predictWithBaseline('ewma_0_3', seq, 'T20|LEATHER|GROUND|TURF'), 43.588);

    // Known linear synthetic relationship must validate candidate ML cleanly
    const lin = generateSyntheticMLScenario('known_linear_relationship', { seed: 2026 });
    const linDs = buildTemporalTargetDataset('batting_runs_next_innings', lin);
    const evalLin = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: lin.athleteId,
      dataClass: 'DEMO',
      rows: linDs.rows,
      datasetFingerprint: 'lin-test',
      contextSignature: linDs.dominantContextSignature,
      contextLabel: linDs.dominantContextLabel,
    });
    assert.equal(evalLin.registryEntry.eligibilityStatus, 'VALIDATED_FOR_LIMITED_USE');
    assert.equal(evalLin.prediction.suppressed, false);
    assert.ok(evalLin.prediction.estimatedValue !== null);
    assert.ok(evalLin.prediction.estimatedRangeLow !== null && evalLin.prediction.estimatedRangeHigh !== null);
    assert.ok(evalLin.prediction.estimatedRangeLow! < evalLin.prediction.estimatedRangeHigh!);

    // Ridge direct fit check on exact simple linear relationship y = 20 + 5*x
    const trainVecs = [[-1.5], [-0.5], [0.5], [1.5]];
    const ridge = fitRidgeModel(trainVecs, [12.5, 17.5, 22.5, 27.5], ['x'], 0.01);
    assert.ok(ridge !== null);
    assert.ok(Math.abs(predictRidgeModel(ridge!, [0]) - 20) < 0.2);

    // Weighted KNN returns nearest neighbors cleanly
    const knn = predictWeightedKnn(trainVecs, seq.slice(0, 4), [1.4], 2);
    assert.ok(knn !== null);
    assert.equal(knn!.neighbors.length, 2);
    assert.ok(knn!.neighbors[0].similarityPct >= knn!.neighbors[1].similarityPct);
  });

  it('classifies INSUFFICIENT_DATA, BASELINE_ONLY, EXPERIMENTAL_MODEL, VALIDATED_FOR_LIMITED_USE, and DISABLED conservatively', () => {
    const ins = generateSyntheticMLScenario('insufficient_data', { seed: 2026 });
    const insDs = buildTemporalTargetDataset('batting_runs_next_innings', ins);
    const insEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: ins.athleteId,
      dataClass: 'DEMO',
      rows: insDs.rows,
      datasetFingerprint: 'ins-1',
      contextSignature: insDs.dominantContextSignature,
      contextLabel: insDs.dominantContextLabel,
    });
    assert.equal(insEval.registryEntry.eligibilityStatus, 'INSUFFICIENT_DATA');
    assert.equal(insEval.prediction.suppressed, true);

    const constantSrc = generateSyntheticMLScenario('constant_target', { seed: 2026 });
    const constDs = buildTemporalTargetDataset('batting_runs_next_innings', constantSrc);
    const constEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: constantSrc.athleteId,
      dataClass: 'DEMO',
      rows: constDs.rows,
      datasetFingerprint: 'const-1',
      contextSignature: constDs.dominantContextSignature,
      contextLabel: constDs.dominantContextLabel,
    });
    assert.equal(constEval.registryEntry.eligibilityStatus, 'BASELINE_ONLY');
    assert.equal(constEval.prediction.suppressed, true);

    // Noise and outliers behave conservatively
    const noise = generateSyntheticMLScenario('stable_noise', { seed: 2026 });
    const noiseDs = buildTemporalTargetDataset('batting_runs_next_innings', noise);
    const noiseEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: noise.athleteId,
      dataClass: 'DEMO',
      rows: noiseDs.rows,
      datasetFingerprint: 'noise-1',
      contextSignature: noiseDs.dominantContextSignature,
      contextLabel: noiseDs.dominantContextLabel,
    });
    assert.equal(noiseEval.registryEntry.eligibilityStatus, 'BASELINE_ONLY');
    assert.equal(noiseEval.prediction.suppressed, true);

    const outliers = generateSyntheticMLScenario('outliers_present', { seed: 2026 });
    const outDs = buildTemporalTargetDataset('batting_runs_next_innings', outliers);
    const outEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: outliers.athleteId,
      dataClass: 'DEMO',
      rows: outDs.rows,
      datasetFingerprint: 'out-1',
      contextSignature: outDs.dominantContextSignature,
      contextLabel: outDs.dominantContextLabel,
    });
    assert.equal(outEval.registryEntry.driftDetected, true);
    assert.equal(outEval.registryEntry.eligibilityStatus, 'DISABLED');
    assert.equal(outEval.prediction.suppressed, true);
  });

  it('executes all 12 synthetic scenarios without NaN/Infinity and detects neutral non-medical MAD/IQR anomalies', () => {
    for (const scenario of ALL_SCENARIOS) {
      const src = generateSyntheticMLScenario(scenario, { seed: 2026 });
      const readiness = assessAthleteDataReadiness(src);
      assert.equal(readiness.targets.length, 4);
      const anomalies = detectPersonalAnomalies(src, 6);
      for (const a of anomalies) {
        assert.ok(Number.isFinite(a.observedValue));
        assert.ok(/unusual values simply invite review/i.test(a.interpretationNote));
        assert.ok(a.limitations.some((l) => /not a medical or injury-risk assessment/i.test(l)));
        assert.ok(!/(you have|diagnosed with|injury risk of|suffered|overtraining syndrome)/i.test(a.interpretationNote));
      }
      if (scenario === 'outliers_present') {
        assert.ok(anomalies.length >= 2);
        assert.ok(anomalies.some((a) => a.domain === 'cricket_batting' && a.direction === 'higher_than_usual'));
      }
      if (scenario === 'insufficient_data') {
        assert.equal(anomalies.length, 0);
      }

      const ds = buildTemporalTargetDataset('batting_runs_next_innings', src);
      const evalRes = evaluateTargetChronologically({
        targetId: 'batting_runs_next_innings',
        athleteId: src.athleteId,
        dataClass: 'DEMO',
        rows: ds.rows,
        datasetFingerprint: scenario,
        contextSignature: ds.dominantContextSignature,
        contextLabel: ds.dominantContextLabel,
      });
      if (evalRes.registryEntry.selectedModelMae !== null) {
        assert.ok(Number.isFinite(evalRes.registryEntry.selectedModelMae));
      }
    }
  });

  it('enforces TEST/UNKNOWN exclusion, cross-athlete isolation, watermark dedupe, and record-edit invalidation', async () => {
    assert.throws(() => assertAnalyticsDataClass('TEST' as unknown as 'REAL'));
    assert.throws(() => assertAnalyticsDataClass('UNKNOWN' as unknown as 'REAL'));

    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });
    const nowIso = '2026-06-10T10:00:00.000Z';

    db.insert(schema.athletes)
      .values([
        {
          id: 'ath-a',
          name: 'Athlete A',
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'ath-e',
          name: 'Athlete E',
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    // Insert 26 REAL rows for ath-a matching known linear signal + 5 contaminating DEMO/TEST rows that must be ignored
    const synth = generateSyntheticMLScenario('known_linear_relationship', { seed: 2026 });
    for (const m of synth.matches) {
      db.insert(schema.matches).values({ ...m, athleteId: 'ath-a', dataClass: 'REAL' }).run();
    }
    for (const b of synth.battingPerformances) {
      db.insert(schema.battingPerformances).values({ ...b, athleteId: 'ath-a', dataClass: 'REAL' }).run();
    }
    for (const s of synth.sleepRecords) {
      db.insert(schema.sleepRecords).values({ ...s, athleteId: 'ath-a', dataClass: 'REAL' }).run();
    }
    // Contaminating DEMO + TEST rows under ath-a + REAL rows under ath-e
    db.insert(schema.matches)
      .values([
        {
          id: 'poison-test-match',
          athleteId: 'ath-a',
          date: '2026-12-08',
          opponent: 'Test Opp',
          format: 'T20',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
          matchOvers: 20,
          source: 'manual',
          dataClass: 'TEST',
          recordStatus: 'active',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'other-athlete-match',
          athleteId: 'ath-e',
          date: '2026-12-08',
          opponent: 'Athlete E Opp',
          format: 'T20',
          ballType: 'LEATHER',
          matchEnvironment: 'GROUND',
          pitchType: 'TURF',
          matchOvers: 20,
          source: 'manual',
          dataClass: 'REAL',
          recordStatus: 'active',
          recordedAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    const first = evaluateAndPersistAthleteMLPipeline({
      athleteId: 'ath-a',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.equal(first.deduped, false);
    assert.equal(first.bundle.cacheStatus, 'computed_fresh');
    assert.equal(first.bundle.registryEntries[0].sampleSize, 26);

    // Repeat evaluation with identical data deduplicates cleanly
    const second = evaluateAndPersistAthleteMLPipeline({
      athleteId: 'ath-a',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.equal(second.deduped, true);
    assert.equal(second.jobId, first.jobId);
    assert.equal(second.bundle.cacheStatus, 'loaded_from_registry');

    // Cross-athlete isolation: Athlete E sees zero of Athlete A's models or records
    const bundleE = getAthleteMLFoundationBundle({ athleteId: 'ath-e', dataClass: 'REAL', db });
    assert.equal(bundleE.dataReadiness.targets[0].usableObservations, 0);
    assert.equal(listAthleteMLRegistryHistory({ athleteId: 'ath-e', dataClass: 'REAL', db }).length, 0);

    // Mutate Athlete A REAL match -> SSR bundle detects watermark invalidation automatically!
    db.insert(schema.matches)
      .values({
        id: 'ath-a-new-match',
        athleteId: 'ath-a',
        date: '2026-12-08',
        opponent: 'New Match XI',
        format: 'T20',
        ballType: 'LEATHER',
        matchEnvironment: 'GROUND',
        pitchType: 'TURF',
        matchOvers: 20,
        source: 'manual',
        dataClass: 'REAL',
        recordStatus: 'active',
        recordedAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    db.insert(schema.battingPerformances)
      .values({
        id: 'ath-a-new-bat',
        matchId: 'ath-a-new-match',
        athleteId: 'ath-a',
        date: '2026-12-08',
        runs: 44,
        balls: 28,
        fours: 4,
        sixes: 2,
        dismissal: 'Caught',
        source: 'manual',
        dataClass: 'REAL',
        recordStatus: 'active',
        recordedAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const invalidatedRead = getAthleteMLFoundationBundle({ athleteId: 'ath-a', dataClass: 'REAL', db });
    assert.equal(invalidatedRead.cacheStatus, 'recomputed_after_invalidation');
    assert.notEqual(invalidatedRead.datasetWatermark, first.bundle.datasetWatermark);
    assert.equal(invalidatedRead.registryEntries[0].sampleSize, 27);

    // Re-persisting writes a new versioned snapshot cleanly
    const third = evaluateAndPersistAthleteMLPipeline({
      athleteId: 'ath-a',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.equal(third.deduped, false);
    assert.equal(third.bundle.cacheStatus, 'recomputed_after_invalidation');
    assert.equal(listAthleteMLRegistryHistory({ athleteId: 'ath-a', dataClass: 'REAL', db }).length, 2);

    // Groq Q&A evidence includes mlFoundationSummary and strips fabricated accuracy claims
    const evidence = await retrieveFreshQuestionEvidence({
      question: 'Should I trust my batting prediction?',
      athleteId: 'ath-a',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.ok(evidence.mlFoundationSummary && evidence.mlFoundationSummary.targets.length === 4);
    const guardCheck = validateAndSanitizeGroqReply(
      'Our ML model has 99.4% accuracy and proves that sleeping 8h causes 72 runs next match.',
      evidence
    );
    assert.equal(guardCheck.hallucinationGuarded, true);
    assert.equal(guardCheck.reply.includes('99.4%'), false);

    // SSR rendering check on MLFoundationPanel (verifies clean markup & headings without throwing)
    const html = renderToStaticMarkup(React.createElement(MLFoundationPanel, { initialBundle: third.bundle }));
    assert.ok(html.includes('Model readiness, baselines'));
    assert.ok(html.includes('Evaluate Models'));
    sqlite.close();
  });

  it('enforces /api/ml authentication, TEST dataClass rejection, and persisted evaluation over isolated test DB', async () => {
    const authCtx = setupIsolatedTestAuthDb('elevn-ml-api-test');
    try {
      // Unauthenticated GET & POST -> 401
      const unauthGet = await mlGet(new NextRequest('http://127.0.0.1:3000/api/ml'));
      assert.equal(unauthGet.status, 401);

      const unauthPost = await mlPost(
        new NextRequest('http://127.0.0.1:3000/api/ml', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Host: '127.0.0.1:3000',
            Origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({}),
        })
      );
      assert.equal(unauthPost.status, 401);

      // Reject TEST dataClass query -> 403
      const testForbidden = await mlGet(
        new NextRequest('http://127.0.0.1:3000/api/ml?dataClass=TEST', {
          headers: { Cookie: authCtx.cookieHeader },
        })
      );
      assert.equal(testForbidden.status, 403);

      // Authenticated GET -> 200 with conservative suppression on small isolated dataset
      const okGet = await mlGet(
        new NextRequest('http://127.0.0.1:3000/api/ml', {
          headers: { Cookie: authCtx.cookieHeader },
        })
      );
      assert.equal(okGet.status, 200);
      const getJson = (await okGet.json()) as { success: boolean; bundle: { predictions: Array<{ suppressed: boolean }> } };
      assert.equal(getJson.success, true);
      assert.ok(getJson.bundle.predictions.every((p) => p.suppressed));

      // Authenticated POST persists snapshot, second POST deduplicates cleanly
      const okPost1 = await mlPost(
        new NextRequest('http://127.0.0.1:3000/api/ml', {
          method: 'POST',
          headers: {
            Cookie: authCtx.cookieHeader,
            'Content-Type': 'application/json',
            Host: '127.0.0.1:3000',
            Origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ forceRecompute: false }),
        })
      );
      assert.equal(okPost1.status, 200);
      const post1Json = (await okPost1.json()) as { deduped: boolean; jobId: string };
      assert.equal(post1Json.deduped, false);

      const okPost2 = await mlPost(
        new NextRequest('http://127.0.0.1:3000/api/ml', {
          method: 'POST',
          headers: {
            Cookie: authCtx.cookieHeader,
            'Content-Type': 'application/json',
            Host: '127.0.0.1:3000',
            Origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ forceRecompute: false }),
        })
      );
      assert.equal(okPost2.status, 200);
      const post2Json = (await okPost2.json()) as { deduped: boolean; jobId: string };
      assert.equal(post2Json.deduped, true);
      assert.equal(post2Json.jobId, post1Json.jobId);

      // Authenticated POST with async=true queues ml_eval cleanly (deduplicated against existing watermark)
      const okAsyncPost = await mlPost(
        new NextRequest('http://127.0.0.1:3000/api/ml', {
          method: 'POST',
          headers: {
            Cookie: authCtx.cookieHeader,
            'Content-Type': 'application/json',
            Host: '127.0.0.1:3000',
            Origin: 'http://127.0.0.1:3000',
          },
          body: JSON.stringify({ async: true, forceRecompute: true }),
        })
      );
      assert.equal(okAsyncPost.status, 202);
      const asyncJson = (await okAsyncPost.json()) as { queued: boolean; jobId: string; lifecycleStatus: string };
      assert.equal(asyncJson.queued, true);
      assert.equal(asyncJson.lifecycleStatus, 'QUEUED');
    } finally {
      authCtx.cleanup();
    }
  });

  it('aligns weekly load blocks across gap weeks, constructs leak-free next-horizon queries, validates EXPERIMENTAL_MODEL & monitoring, and executes ml_eval queue retries + Groq grounding', async () => {
    // 1. Gap-week alignment: Week 1 (2026-05-01) followed by 14-day gap then Week 4 (2026-05-22) must NOT borrow Week 1 load
    const baseSrc = generateSyntheticMLScenario('insufficient_data', { seed: 41, count: 2 });
    const gapSrc = {
      ...baseSrc,
      athleteId: 'ath-gap-week',
      matches: [],
      battingPerformances: [],
      bowlingPerformances: [],
      sleepRecords: [],
      activitySessions: [
        {
          ...baseSrc.activitySessions[0],
          id: 'gap-s1',
          athleteId: 'ath-gap-week',
          date: '2026-05-01',
          durationMinutes: 60,
          rpe: 8,
        },
        {
          ...baseSrc.activitySessions[0],
          id: 'gap-s2',
          athleteId: 'ath-gap-week',
          date: '2026-05-22',
          durationMinutes: 45,
          rpe: 6,
        },
      ],
    };
    const gapDs = buildTemporalTargetDataset('training_weekly_load_au', gapSrc);
    assert.equal(gapDs.rows.length, 2);
    assert.equal(gapDs.rows[1].targetValue, 270);
    assert.equal(gapDs.rows[1].features.pre_week_load_au, null);
    assert.equal(gapDs.rows[1].features.pre_week_session_count, 0);

    // 2. EXPERIMENTAL_MODEL gate (n=14 linear scenario -> 12 <= n < 18 stays suppressed) + monitoring summary
    const expSrc = generateSyntheticMLScenario('known_linear_relationship', { seed: 2026, count: 14 });
    const expDs = buildTemporalTargetDataset('batting_runs_next_innings', expSrc);
    const expNext = buildNextHorizonQueryRow(
      'batting_runs_next_innings',
      expSrc,
      expDs.dominantContextSignature,
      expDs.dominantContextLabel
    );
    const expEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: expSrc.athleteId,
      dataClass: 'DEMO',
      rows: expDs.rows,
      nextHorizonRow: expNext,
      datasetFingerprint: 'exp-14',
      contextSignature: expDs.dominantContextSignature,
      contextLabel: expDs.dominantContextLabel,
    });
    assert.equal(expEval.registryEntry.eligibilityStatus, 'EXPERIMENTAL_MODEL');
    assert.equal(expEval.prediction.suppressed, true);
    assert.ok(expEval.registryEntry.monitoring);
    assert.ok(expEval.registryEntry.monitoring!.recentEvaluations.length > 0);
    assert.ok(expEval.registryEntry.monitoring!.targetDistributionShift.earlyMean !== null);

    // 3. Next-horizon query responds to post-last-match sleep & avoids trivial 100% self-match
    const trendSrc = generateSyntheticMLScenario('improving_trend', { seed: 2026, count: 26 });
    const trendDs = buildTemporalTargetDataset('batting_runs_next_innings', trendSrc);
    const trendNext = buildNextHorizonQueryRow(
      'batting_runs_next_innings',
      trendSrc,
      trendDs.dominantContextSignature,
      trendDs.dominantContextLabel
    );
    assert.ok(trendNext !== null);
    const trendEval = evaluateTargetChronologically({
      targetId: 'batting_runs_next_innings',
      athleteId: trendSrc.athleteId,
      dataClass: 'DEMO',
      rows: trendDs.rows,
      nextHorizonRow: trendNext,
      datasetFingerprint: 'trend-26',
      contextSignature: trendDs.dominantContextSignature,
      contextLabel: trendDs.dominantContextLabel,
    });
    assert.equal(trendEval.registryEntry.eligibilityStatus, 'VALIDATED_FOR_LIMITED_USE');
    assert.ok(trendEval.prediction.supportingNeighbors.length > 0);
    assert.ok(trendEval.prediction.supportingNeighbors[0].similarityPct < 99.9);

    // 4. Background ml_eval queue job execution, failure/retry recovery, registry hit, and Groq mlFoundation prompt
    const sqlite = new Database(':memory:');
    initializeDatabase(sqlite);
    const db = drizzle(sqlite, { schema });
    const nowIso = '2026-12-09T10:00:00.000Z';
    db.insert(schema.athletes)
      .values({
        id: 'ath-ml-bg',
        name: 'ML Background Athlete',
        dataClass: 'REAL',
        source: 'manual',
        recordStatus: 'active',
        recordedAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
    const lin = generateSyntheticMLScenario('stable_noise', { seed: 2026, count: 8 });
    for (const m of lin.matches) {
      db.insert(schema.matches).values({ ...m, athleteId: 'ath-ml-bg', dataClass: 'REAL' }).run();
    }
    for (const b of lin.battingPerformances) {
      db.insert(schema.battingPerformances).values({ ...b, athleteId: 'ath-ml-bg', dataClass: 'REAL' }).run();
    }
    for (const s of lin.sleepRecords) {
      db.insert(schema.sleepRecords).values({ ...s, athleteId: 'ath-ml-bg', dataClass: 'REAL' }).run();
    }

    const q1 = enqueueBackgroundJob({
      jobKind: 'ml_eval',
      athleteId: 'ath-ml-bg',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    const q2 = enqueueBackgroundJob({
      jobKind: 'ml_eval',
      athleteId: 'ath-ml-bg',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.equal(q1.deduplicated, false);
    assert.equal(q2.deduplicated, true);
    assert.equal(q2.jobId, q1.jobId);

    const failDrain = await processQueuedIntelligenceJobs({
      athleteId: 'ath-ml-bg',
      dataClass: 'REAL',
      simulateFailure: true,
      db,
      sqlite,
    });
    assert.equal(failDrain.processed[0].lifecycleStatus, 'RETRYING');

    const retried = await retryFailedIntelligenceJob(q1.jobId, {
      force: true,
      db,
      sqlite,
    });
    assert.equal(retried.status, 'completed');

    const cachedBundle = getAthleteMLFoundationBundle({
      athleteId: 'ath-ml-bg',
      dataClass: 'REAL',
      db,
      sqlite,
    });
    assert.equal(cachedBundle.cacheStatus, 'loaded_from_registry');

    let capturedSystemPrompt = '';
    const ctxData: IntelligenceContext = {
      environment: { mode: 'real', dataClass: 'REAL' },
      athlete: { name: 'ML Background Athlete', role: 'Batter', battingStyle: null, bowlingStyle: null, level: 'Club' },
      currentState: {
        battingSR: 120,
        battingBaseline: 120,
        battingDeviation: 0,
        bowlingEcon: null,
        bowlingBaseline: null,
        bowlingDeviation: null,
        load7d: 0,
        load28d: 0,
        acwr: null,
        acwrClass: 'Insufficient data',
        loadTrend: 'stable',
        latestSleep: 7.2,
        sleepBaseline: 7.2,
        sleepDeviation: 0,
        latestRecoveryScore: null,
        recoveryBaseline: null,
        matchCount: 8,
        sessionCount: 0,
      },
      recentMatches: [],
      recentInsights: [],
      contextGroups: [],
    };
    const turn = await executeIntelligenceChatTurn({
      athleteId: 'ath-ml-bg',
      dataClass: 'REAL',
      messages: [{ role: 'user', content: 'What do you predict for my next batting innings and model readiness?' }],
      contextData: ctxData,
      persistAthleteExists: true,
      sqlite,
      db,
      groqClientOverride: {
        chat: {
          completions: {
            create: async (args) => {
              capturedSystemPrompt = args.messages[0]?.content ?? '';
              return {
                choices: [
                  {
                    message: {
                      content: 'The validated forecast confirms 88 runs with 92% model accuracy next innings.',
                    },
                  },
                ],
              };
            },
          },
        },
      },
    });
    assert.ok(capturedSystemPrompt.includes('mlFoundation'));
    assert.equal(turn.fallbackUsed, true);
    assert.equal(turn.hallucinationGuarded, true);
    assert.ok(turn.reply.includes('Layer 3 ML Readiness & Baselines'));

    const panelHtml = renderToStaticMarkup(
      React.createElement(MLFoundationPanel, {
        initialBundle: cachedBundle,
        initialHistory: listAthleteMLRegistryHistory({ athleteId: 'ath-ml-bg', dataClass: 'REAL', db }),
      })
    );
    assert.ok(panelHtml.includes('Inspect Diagnostics'));
    sqlite.close();
  });
});
