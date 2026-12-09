import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import * as schema from '@/lib/db/schema';
import { REAL_ATHLETE_ID } from '@/lib/environment-constants';
import type { AnalyticsDb } from '@/services/analytics';
import {
  applyMultipleComparisonAdjustments,
  computeDescriptiveGroupedSummary,
  computeKendallTauB,
  computeLeaveOneOutSensitivity,
  evaluateAndPersistRelationshipKB,
  evaluateContextualRelationships,
  generateSyntheticRelationshipScenario,
  getContextualRelationshipBundle,
  listRelationshipEvaluationHistory,
  RELATIONSHIP_HYPOTHESIS_REGISTRY,
  RELATIONSHIP_VARIABLE_DICTIONARY,
  solveMultivariableRegression,
} from '@/services/relationships';
import {
  enqueueBackgroundJob,
  executeIntelligenceChatTurn,
  processQueuedIntelligenceJobs,
  retrieveFreshQuestionEvidence,
  retryFailedIntelligenceJob,
  type IntelligenceContext,
} from '@/services/intelligence';
import { GET as relationshipsGet, POST as relationshipsPost } from '@/app/api/analytics/relationships/route';
import { POST as triggersPost } from '@/app/api/intelligence/triggers/route';
import { RelationshipExplorerClient } from '@/components/relationships/RelationshipExplorerClient';
import { loadWorkspace } from '@/services/reporting/workspace';
import { setupIsolatedTestAuthDb } from './helpers/auth-test-helper';

(globalThis as unknown as { React: typeof React }).React = React;

function makeIntelligenceContext(overrides?: Partial<IntelligenceContext['currentState']>): IntelligenceContext {
  return {
    environment: { mode: 'real', dataClass: 'REAL' },
    athlete: {
      name: 'Rohan RelTest',
      role: 'Batting all-rounder',
      battingStyle: 'Right-hand',
      bowlingStyle: 'Right-arm offbreak',
      level: 'Club',
    },
    currentState: {
      battingSR: 138.4,
      battingBaseline: 124.0,
      battingDeviation: 11.6,
      bowlingEcon: 6.4,
      bowlingBaseline: 6.8,
      bowlingDeviation: -5.9,
      load7d: 720,
      load28d: 2800,
      acwr: 1.03,
      acwrClass: 'Moderate',
      loadTrend: 'stable',
      latestSleep: 7.9,
      sleepBaseline: 7.4,
      sleepDeviation: 6.8,
      latestRecoveryScore: 8,
      recoveryBaseline: 7,
      matchCount: 10,
      sessionCount: 14,
      ...overrides,
    },
    recentMatches: [],
    recentInsights: [],
    contextGroups: [],
  };
}

describe('Prompt 43 — Contextual Performance Relationship Engine & Statistical Validation', () => {
  it('validates Registry & Variable Dictionary integrity across Categories A–G without missing definitions', () => {
    assert.ok(RELATIONSHIP_HYPOTHESIS_REGISTRY.length >= 12);
    for (const h of RELATIONSHIP_HYPOTHESIS_REGISTRY) {
      assert.ok(RELATIONSHIP_VARIABLE_DICTIONARY[h.predictorMetricId], `Missing predictor dict for ${h.predictorMetricId}`);
      assert.ok(RELATIONSHIP_VARIABLE_DICTIONARY[h.outcomeMetricId], `Missing outcome dict for ${h.outcomeMetricId}`);
      assert.ok(h.potentialConfounders.length > 0, `Hypothesis ${h.id} must declare potential confounders`);
      assert.ok(h.limitations.length > 0, `Hypothesis ${h.id} must declare limitations`);
    }
  });

  it('computes exact tie-corrected Kendall tau_b, Holm/BH-FDR adjustments, grouped quantile checks, and LOO influence', () => {
    // Kendall tau-b with tie on x: xs = [1, 2, 2, 3, 4], ys = [10, 20, 30, 40, 50]
    // n0 = 10, xTiePairs = 1, yTiePairs = 0 => denom = sqrt(90), Concordant = 9 => tauB = 9 / sqrt(90) = 0.9487
    const tau = computeKendallTauB([1, 2, 2, 3, 4], [10, 20, 30, 40, 50], 5);
    assert.ok(tau);
    assert.equal(tau.concordantPairs, 9);
    assert.equal(tau.discordantPairs, 0);
    assert.equal(tau.tiesX, 1);
    assert.ok(Math.abs(tau.tauB - 0.9487) < 0.001);

    // Constant vector returns null safely
    assert.equal(computeKendallTauB([5, 5, 5, 5, 5], [1, 2, 3, 4, 5], 5), null);

    // Exact Holm & Benjamini-Hochberg step-up formulas: p = [0.01, 0.04, 0.03, 0.20]
    const adj = applyMultipleComparisonAdjustments([
      { id: 'a', pValue: 0.01 },
      { id: 'b', pValue: 0.04 },
      { id: 'c', pValue: 0.03 },
      { id: 'd', pValue: 0.2 },
    ]);
    assert.equal(adj.a.holmAdjusted, 0.04);
    assert.equal(adj.c.holmAdjusted, 0.09);
    assert.equal(adj.b.holmAdjusted, 0.09);
    assert.equal(adj.d.holmAdjusted, 0.2);
    assert.equal(adj.a.fdrAdjusted, 0.04);
    assert.equal(adj.b.fdrAdjusted, 0.0533);
    assert.equal(adj.c.fdrAdjusted, 0.0533);
    assert.equal(adj.d.fdrAdjusted, 0.2);

    // Descriptive grouped quantiles & alternate threshold warning
    const grouped = computeDescriptiveGroupedSummary(
      [
        { x: 5.5, y: 100 },
        { x: 6.0, y: 108 },
        { x: 6.5, y: 112 },
        { x: 7.0, y: 132 },
        { x: 7.5, y: 136 },
        { x: 7.8, y: 140 },
        { x: 8.1, y: 150 },
        { x: 8.4, y: 156 },
        { x: 8.7, y: 162 },
      ],
      'Sleep Duration',
      'SR'
    );
    assert.ok(grouped);
    assert.equal(grouped.buckets.length, 3);
    assert.ok((grouped.meanDifferenceExtremeBuckets ?? 0) > 40);
    assert.ok(grouped.arbitraryThresholdWarning.includes('do not represent universal physiological thresholds'));

    // Direct LOO test: single extreme high-leverage tail flips strong r to negligible
    const loo = computeLeaveOneOutSensitivity([
      { date: '2026-01-01', x: 6.1, y: 110 },
      { date: '2026-01-09', x: 6.3, y: 108 },
      { date: '2026-01-17', x: 6.5, y: 111 },
      { date: '2026-01-25', x: 6.7, y: 109 },
      { date: '2026-02-02', x: 9.8, y: 230 },
    ]);
    assert.equal(loo.evaluated, true);
    assert.equal(loo.mostInfluentialDate, '2026-02-02');
    assert.equal(loo.classification, 'outlier_driven');
  });

  it('evaluates multivariable OLS/L2 Ridge with VIF diagnostics and suppresses underpowered models', () => {
    const small = solveMultivariableRegression({
      targetMetricId: 'batting_strike_rate',
      targetLabel: 'Batting SR',
      contextLabel: 'Leather T20',
      yValues: [110, 120, 130, 140, 150, 160],
      predictors: [
        { variableId: 'sleep', label: 'Sleep', values: [6, 6.5, 7, 7.5, 8, 8.5] },
        { variableId: 'load', label: 'Load', values: [200, 220, 240, 260, 280, 300] },
      ],
    });
    assert.equal(small.method, 'suppressed');
    assert.equal(small.evaluated, false);

    const x1 = [6.0, 6.5, 7.0, 7.5, 8.0, 8.5, 6.2, 6.8, 7.3, 7.9, 8.2, 8.7];
    const x2 = [150, 320, 180, 340, 200, 360, 310, 170, 350, 190, 330, 210];
    const y = x1.map((s, idx) => 80 + (s - 6) * 20 + (x2[idx] - 150) * 0.15);
    const ols = solveMultivariableRegression({
      targetMetricId: 'batting_strike_rate',
      targetLabel: 'Batting SR',
      contextLabel: 'Leather T20',
      yValues: y,
      predictors: [
        { variableId: 'sleep', label: 'Sleep', values: x1 },
        { variableId: 'load', label: 'Load', values: x2 },
      ],
    });
    assert.equal(ols.evaluated, true);
    assert.equal(ols.method, 'ols_standardized');
    assert.ok((ols.rSquared ?? 0) > 0.95);
    assert.ok((ols.maxVif ?? 99) < 2);

    const x2Collinear = x1.map((s, i) => 2 * s + (i % 2 === 0 ? 0.02 : -0.02));
    const ridge = solveMultivariableRegression({
      targetMetricId: 'batting_strike_rate',
      targetLabel: 'Batting SR',
      contextLabel: 'Leather T20',
      yValues: y,
      predictors: [
        { variableId: 'sleep', label: 'Sleep', values: x1 },
        { variableId: 'sleep_dup', label: 'Correlated Proxy', values: x2Collinear },
      ],
    });
    assert.equal(ridge.evaluated, true);
    assert.equal(ridge.method, 'ridge_l2_stabilized');
    assert.ok((ridge.maxVif ?? 0) >= 5);
  });

  it('verifies all 14 controlled synthetic scenarios satisfy analytical, confounding, stability, and leakage bounds', () => {
    // 1. Positive linear
    const pos = evaluateContextualRelationships(generateSyntheticRelationshipScenario('positive_linear').dataset);
    const posSr = pos.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.equal(posSr.eligibilityStatus, 'ROBUST_HISTORICAL_ASSOCIATION');
    assert.ok((posSr.relationshipEstimate.pearson?.r ?? 0) >= 0.85);
    assert.ok((posSr.relationshipEstimate.kendall?.tauB ?? 0) >= 0.65);

    // 2. Negative linear
    const neg = evaluateContextualRelationships(generateSyntheticRelationshipScenario('negative_linear').dataset);
    const negSr = neg.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.ok((negSr.relationshipEstimate.pearson?.r ?? 0) <= -0.85);
    assert.equal(negSr.eligibilityStatus, 'ROBUST_HISTORICAL_ASSOCIATION');

    // 3. No relationship
    const none = evaluateContextualRelationships(generateSyntheticRelationshipScenario('no_relationship').dataset);
    const noneSr = none.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.notEqual(noneSr.eligibilityStatus, 'ROBUST_HISTORICAL_ASSOCIATION');

    // 4. Nonlinear inverted-U curve -> middle tertile exceeds extreme tails
    const uCurve = evaluateContextualRelationships(generateSyntheticRelationshipScenario('nonlinear_u_curve').dataset);
    const uSr = uCurve.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.ok(uSr.relationshipEstimate.groupedComparison && uSr.relationshipEstimate.groupedComparison.buckets.length === 3);
    const buckets = uSr.relationshipEstimate.groupedComparison!.buckets;
    assert.ok(buckets[1].mean > buckets[0].mean && buckets[1].mean > buckets[2].mean);

    // 5. Simpson's paradox confounding -> pooled cross-context r > 0 flips/collapses inside dominant context
    const simpson = evaluateContextualRelationships(
      generateSyntheticRelationshipScenario('confounded_context_simpson').dataset
    );
    const simpSr = simpson.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.ok((simpSr.confoundingAudit.pooledCrossContextR ?? 0) > 0.25);
    assert.equal(simpSr.confoundingAudit.directionReversedOrCollapsedWhenStratified, true);
    assert.notEqual(simpSr.eligibilityStatus, 'ROBUST_HISTORICAL_ASSOCIATION');
    assert.notEqual(simpSr.eligibilityStatus, 'SUPPORTED_HISTORICAL_ASSOCIATION');

    // 6. Outlier-driven correlation
    const out = evaluateContextualRelationships(generateSyntheticRelationshipScenario('outlier_driven').dataset);
    const outSr = out.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.equal(outSr.robustnessResults.classification, 'outlier_driven');
    assert.equal(outSr.eligibilityStatus, 'EXPLORATORY_PATTERN');

    // 7. Lagged 7d response
    const lag = evaluateContextualRelationships(generateSyntheticRelationshipScenario('lagged_7d_response').dataset);
    const lagHyp = lag.evaluations.find((e) => e.hypothesisId === 'hyp_batting_training_dur_vs_sr')!;
    assert.ok((lagHyp.relationshipEstimate.pearson?.r ?? 0) > 0.8);

    // 8. Regime shift -> early positive vs recent negative
    const shift = evaluateContextualRelationships(
      generateSyntheticRelationshipScenario('regime_changing_relationship').dataset
    );
    const shiftSr = shift.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.equal(shiftSr.stabilityResults.stabilityStatus, 'shifted');

    // 9. Missing selection bias
    const miss = evaluateContextualRelationships(generateSyntheticRelationshipScenario('missing_selection_bias').dataset);
    const missSr = miss.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.ok(missSr.missingDataSummary.excludedMissingFactorCount >= 5);
    assert.notEqual(missSr.missingDataSummary.selectionBiasRisk, 'low');

    // 10. Insufficient data
    const insuf = evaluateContextualRelationships(generateSyntheticRelationshipScenario('insufficient_data').dataset);
    const insufSr = insuf.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.equal(insufSr.eligibilityStatus, 'INSUFFICIENT_EVIDENCE');
    assert.equal(insufSr.relationshipEstimate.pearson, null);

    // 11. Constant zero variance variables
    const zeroVar = evaluateContextualRelationships(generateSyntheticRelationshipScenario('constant_variables').dataset);
    const zeroSr = zeroVar.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!;
    assert.equal(zeroSr.eligibilityStatus, 'NOT_EVALUABLE');

    // 12. Multiple comparisons noise control
    const mc = evaluateContextualRelationships(
      generateSyntheticRelationshipScenario('multiple_comparisons_noise').dataset,
      { includeExploratoryLags: true }
    );
    const withP = mc.evaluations.filter((e) => e.relationshipEstimate.rawPValue !== null);
    for (const e of withP) {
      assert.ok((e.relationshipEstimate.holmAdjustedPValue ?? 0) >= (e.relationshipEstimate.rawPValue ?? 0));
      assert.ok((e.relationshipEstimate.fdrAdjustedPValue ?? 0) >= (e.relationshipEstimate.rawPValue ?? 0));
    }

    // 13. Temporal leakage probe -> future tail records after effectiveAt produce identical watermark & counts
    const leakBase = generateSyntheticRelationshipScenario('temporal_leakage_probe');
    const resBefore = evaluateContextualRelationships(leakBase.dataset);
    const leakMutated = structuredClone(leakBase.dataset);
    const futureDate = '2026-08-30';
    leakMutated.matches.push({
      ...leakMutated.matches[0],
      id: 'future-leak-match',
      date: futureDate,
    });
    leakMutated.battingPerformances.push({
      ...leakMutated.battingPerformances[0],
      id: 'future-leak-bat',
      matchId: 'future-leak-match',
      date: futureDate,
      runs: 199,
      balls: 45,
    });
    const resAfter = evaluateContextualRelationships(leakMutated);
    assert.equal(resBefore.datasetWatermark, resAfter.datasetWatermark);
    assert.equal(
      resBefore.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!.observationCount,
      resAfter.evaluations.find((e) => e.hypothesisId === 'hyp_sleep_batting_sr')!.observationCount
    );

    // 14. Role transition & incompatible context isolation
    const roleScen = generateSyntheticRelationshipScenario('role_transition_incompatible').dataset;
    roleScen.athlete = { ...roleScen.athlete!, playingRole: 'Batting all-rounder', bowlingStyle: 'Right-arm medium' };
    roleScen.matches = roleScen.matches.map((m, i) => ({
      ...m,
      notes: i >= 7 ? 'Switched from medium pace to leg-spin mid-season' : m.notes,
    }));
    const roleRes = evaluateContextualRelationships(roleScen);
    assert.ok(roleRes.contextStratifications.battingByContext.length >= 2);
  });

  it('enforces conservative same-day exclusion, unrated RPE omission, and < 50% nutrition completeness gate', () => {
    const base = generateSyntheticRelationshipScenario('positive_linear', { count: 8 }).dataset;
    const matchDates = base.matches.map((m) => m.date);

    matchDates.forEach((d, idx) => {
      base.activitySessions.push(
        {
          id: `same-day-ambig-${idx}`,
          athleteId: base.athleteId,
          date: d,
          startTime: null,
          durationMinutes: 90,
          activityType: 'batting_nets',
          trainingDomain: 'CRICKET_SKILL',
          intensity: 'high',
          rpe: 9,
          notes: null,
          source: 'manual',
          dataClass: base.dataClass,
          measurementUnits: '{}',
          recordStatus: 'active',
          externalId: null,
          sourceSyncedAt: null,
          sourceMetadata: null,
          recordedAt: `${d}T10:00:00.000Z`,
          createdAt: `${d}T10:00:00.000Z`,
          updatedAt: `${d}T10:00:00.000Z`,
        },
        {
          id: `unrated-phys-${idx}`,
          athleteId: base.athleteId,
          date: base.activitySessions[idx].date,
          startTime: null,
          durationMinutes: 60,
          activityType: 'gym',
          trainingDomain: 'PHYSICAL',
          intensity: null,
          rpe: null,
          notes: null,
          source: 'manual',
          dataClass: base.dataClass,
          measurementUnits: '{}',
          recordStatus: 'active',
          externalId: null,
          sourceSyncedAt: null,
          sourceMetadata: null,
          recordedAt: `${base.activitySessions[idx].date}T08:00:00.000Z`,
          createdAt: `${base.activitySessions[idx].date}T08:00:00.000Z`,
          updatedAt: `${base.activitySessions[idx].date}T08:00:00.000Z`,
        }
      );
    });

    for (let i = 0; i < 10; i++) {
      const rd = `2026-04-${String(1 + i * 2).padStart(2, '0')}`;
      base.activitySessions.push({
        id: `run-comp-${i}`,
        athleteId: base.athleteId,
        date: rd,
        startTime: null,
        durationMinutes: 25 + (i % 4),
        activityType: 'running',
        trainingDomain: 'PHYSICAL',
        intensity: 'moderate',
        rpe: 6,
        notes: null,
        source: 'manual',
        dataClass: base.dataClass,
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: `${rd}T07:00:00.000Z`,
        createdAt: `${rd}T07:00:00.000Z`,
        updatedAt: `${rd}T07:00:00.000Z`,
      });
      base.physicalTraining.push({
        id: `phys-run-${i}`,
        athleteId: base.athleteId,
        sessionId: `run-comp-${i}`,
        goalId: null,
        date: rd,
        modality: 'running',
        durationMinutes: 24 + (i % 4),
        intensity: 'moderate',
        rpe: 6,
        distanceMeters: 5000,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: '5km Tempo Run',
        source: 'manual',
        dataClass: base.dataClass,
        measurementUnits: '{}',
        recordStatus: 'active',
        externalId: null,
        sourceSyncedAt: null,
        sourceMetadata: null,
        recordedAt: `${rd}T07:00:00.000Z`,
        createdAt: `${rd}T07:00:00.000Z`,
        updatedAt: `${rd}T07:00:00.000Z`,
      });
    }
    base.nutritionRecords.push({
      id: 'nut-sparse-1',
      athleteId: base.athleteId,
      date: '2026-03-31',
      calories: 2400,
      proteinG: 120,
      carbohydratesG: 260,
      fatG: 70,
      fiberG: 25,
      waterMl: 2500,
      mealType: 'daily_total',
      notes: null,
      source: 'manual',
      dataClass: base.dataClass,
      measurementUnits: '{}',
      recordStatus: 'active',
      externalId: null,
      sourceSyncedAt: null,
      sourceMetadata: null,
      recordedAt: '2026-03-31T20:00:00.000Z',
      createdAt: '2026-03-31T20:00:00.000Z',
      updatedAt: '2026-03-31T20:00:00.000Z',
    });
    base.effectiveAt = '2026-04-30';

    const res = evaluateContextualRelationships(base);
    const batTrainHyp = res.evaluations.find((e) => e.hypothesisId === 'hyp_batting_training_dur_vs_sr')!;
    assert.ok(batTrainHyp.missingDataSummary.excludedSameDayAmbiguousCount >= 8);

    const physLoadHyp = res.evaluations.find((e) => e.hypothesisId === 'hyp_phys_load_vs_batting_sr')!;
    assert.ok(physLoadHyp.missingDataSummary.excludedUnratedLoadCount >= 8);

    const nutHyp = res.evaluations.find((e) => e.hypothesisId === 'hyp_protein_vs_running_pace')!;
    assert.equal(nutHyp.eligibilityStatus, 'NOT_EVALUABLE');
    assert.ok(nutHyp.limitations.some((l) => l.includes('50%') || l.toLowerCase().includes('completeness')));
  });

  it('persists KB snapshots, processes relationship_eval queue, serves API routes cleanly, grounds Groq, and renders Explorer UI', async () => {
    const authSetup = setupIsolatedTestAuthDb('elevn-p43-ctx');
    try {
      const { sqlite, db, user, cookieHeader } = authSetup;
      const athleteId = REAL_ATHLETE_ID;
      const syn = generateSyntheticRelationshipScenario('positive_linear', { count: 12, dataClass: 'REAL' }).dataset;

      for (const m of syn.matches) {
        db.insert(schema.matches).values({ ...m, athleteId }).run();
      }
      for (const b of syn.battingPerformances) {
        db.insert(schema.battingPerformances).values({ ...b, athleteId }).run();
      }
      for (const s of syn.sleepRecords) {
        db.insert(schema.sleepRecords).values({ ...s, athleteId }).run();
      }
      for (const sess of syn.activitySessions) {
        db.insert(schema.activitySessions).values({ ...sess, athleteId }).run();
      }

      // 1. KB snapshot & watermark deduplication
      const saved1 = evaluateAndPersistRelationshipKB({
        athleteId,
        dataClass: 'REAL',
        effectiveAt: syn.effectiveAt,
        db: db as unknown as AnalyticsDb,
        sqlite,
      });
      assert.equal(saved1.deduped, false);
      assert.ok(saved1.snapshot.supportedCount >= 1);

      const saved2 = evaluateAndPersistRelationshipKB({
        athleteId,
        dataClass: 'REAL',
        effectiveAt: syn.effectiveAt,
        db: db as unknown as AnalyticsDb,
        sqlite,
      });
      assert.equal(saved2.deduped, true);

      db.update(schema.sleepRecords)
        .set({ durationHours: 8.6, updatedAt: '2026-09-01T00:00:00.000Z' })
        .where(eq(schema.sleepRecords.id, syn.sleepRecords[0].id))
        .run();

      const saved3 = evaluateAndPersistRelationshipKB({
        athleteId,
        dataClass: 'REAL',
        effectiveAt: syn.effectiveAt,
        db: db as unknown as AnalyticsDb,
        sqlite,
      });
      assert.equal(saved3.deduped, false);
      assert.notEqual(saved3.snapshot.watermark, saved1.snapshot.watermark);

      const hist = listRelationshipEvaluationHistory({
        athleteId,
        dataClass: 'REAL',
        db: db as unknown as AnalyticsDb,
      });
      assert.equal(hist.length, 2);

      // 2. Background queue (`relationship_eval`) execution & failed-job retry
      const queued = enqueueBackgroundJob({
        jobKind: 'relationship_eval',
        athleteId,
        dataClass: 'REAL',
        referenceDate: syn.effectiveAt,
        forceNew: true,
        sqlite,
        db,
      });
      const drained = await processQueuedIntelligenceJobs({
        athleteId,
        dataClass: 'REAL',
        sqlite,
        db,
      });
      assert.ok(drained.processed.some((p) => p.lifecycleStatus === 'COMPLETED'));

      const queuedFail = enqueueBackgroundJob({
        jobKind: 'relationship_eval',
        athleteId,
        dataClass: 'REAL',
        referenceDate: syn.effectiveAt,
        forceNew: true,
        sqlite,
        db,
      });
      await processQueuedIntelligenceJobs({
        athleteId,
        dataClass: 'REAL',
        simulateFailure: true,
        sqlite,
        db,
      });
      const retried = await retryFailedIntelligenceJob(queuedFail.jobId, { force: true, sqlite, db });
      assert.equal(retried.status, 'completed');

      // 3. API Endpoint Tests (401, 403 TEST block, 400 validation, 200 GET/POST)
      const unauthRes = await relationshipsGet(new NextRequest('http://127.0.0.1:3000/api/analytics/relationships'));
      assert.equal(unauthRes.status, 401);

      const testBlockedRes = await relationshipsGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/relationships?dataClass=TEST', {
          headers: { cookie: cookieHeader },
        })
      );
      assert.equal(testBlockedRes.status, 403);

      const badParamRes = await relationshipsGet(
        new NextRequest('http://127.0.0.1:3000/api/analytics/relationships?effectiveAt=not-a-date', {
          headers: { cookie: cookieHeader },
        })
      );
      assert.equal(badParamRes.status, 400);

      const getRes = await relationshipsGet(
        new NextRequest(
          `http://127.0.0.1:3000/api/analytics/relationships?effectiveAt=${syn.effectiveAt}&categoryCode=C&includeExploratoryLags=true`,
          { headers: { cookie: cookieHeader } }
        )
      );
      assert.equal(getRes.status, 200);
      const getJson = (await getRes.json()) as {
        success: boolean;
        data: { relationships: unknown[]; contextualIntelligence: ReturnType<typeof getContextualRelationshipBundle> };
      };
      assert.equal(getJson.success, true);
      assert.ok(Array.isArray(getJson.data.relationships));
      assert.ok(getJson.data.contextualIntelligence.evaluations.every((ev) => ev.categoryCode === 'C'));

      const postSyncRes = await relationshipsPost(
        new NextRequest('http://127.0.0.1:3000/api/analytics/relationships', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
            cookie: cookieHeader,
          },
          body: JSON.stringify({ action: 'evaluate', effectiveAt: syn.effectiveAt, force: true }),
        })
      );
      assert.equal(postSyncRes.status, 200);
      const postJson = (await postSyncRes.json()) as { success: boolean; mode: string; contextualIntelligence: unknown };
      assert.equal(postJson.success, true);
      assert.equal(postJson.mode, 'synchronous');

      const postTriggerRes = await triggersPost(
        new NextRequest('http://127.0.0.1:3000/api/intelligence/triggers', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            host: '127.0.0.1:3000',
            origin: 'http://127.0.0.1:3000',
            cookie: cookieHeader,
          },
          body: JSON.stringify({ action: 'enqueue', jobKind: 'relationship_eval', referenceDate: syn.effectiveAt }),
        })
      );
      assert.equal(postTriggerRes.status, 202);

      // 4. Groq Q&A integration & hallucination safeguard
      const qEv = await retrieveFreshQuestionEvidence({
        athleteId,
        dataClass: 'REAL',
        question: 'Does my sleep relate to batting strike rate across match contexts or is it confounded?',
        sqlite,
        db,
      });
      assert.ok(qEv.detectedIntents.includes('workload_relationships'));
      assert.ok(qEv.contextualRelationshipsSummary.prioritizedEvaluations.length > 0);
      assert.ok(qEv.deterministicFallbackAnswer.includes('Contextual & Confounding Relationship Audit'));

      const groqTurn = await executeIntelligenceChatTurn({
        athleteId,
        dataClass: 'REAL',
        messages: [{ role: 'user', content: 'Does sleep cause higher strike rate?' }],
        contextData: makeIntelligenceContext(),
        groqClientOverride: {
          chat: {
            completions: {
              create: async () => ({
                choices: [
                  {
                    message: {
                      content: 'Kendall tau_b = 0.777 proves sleep caused +45.5% gain across T20 games.',
                    },
                  },
                ],
              }),
            },
          },
        },
        sqlite,
        db,
      });
      assert.equal(groqTurn.hallucinationGuarded, true);
      assert.equal(groqTurn.fallbackUsed, true);
      assert.equal(groqTurn.reply.includes('0.777'), false);
      assert.equal(groqTurn.reply.includes('45.5'), false);

      // 5. Workspace & UI SSR verification
      const workspaceOut = await loadWorkspace(
        { view: 'relationships', range: 'all', asOf: syn.effectiveAt },
        { athleteId, dataClass: 'REAL', mode: 'real', userId: user.id, userName: user.name }
      );
      assert.ok(!('error' in workspaceOut) && workspaceOut.contextualRelationships);
      const htmlPositive = renderToStaticMarkup(
        React.createElement(RelationshipExplorerClient, { initialBundle: workspaceOut.contextualRelationships })
      );
      assert.ok(htmlPositive.includes('Contextual Performance Relationship Explorer'));
      assert.ok(htmlPositive.includes('ROBUST HISTORICAL ASSOCIATION'));

      const exploratoryBundle = evaluateContextualRelationships(
        generateSyntheticRelationshipScenario('outlier_driven').dataset
      );
      const htmlExploratory = renderToStaticMarkup(
        React.createElement(RelationshipExplorerClient, { initialBundle: exploratoryBundle })
      );
      assert.ok(htmlExploratory.includes('Linear trend line suppressed') || htmlExploratory.includes('EXPLORATORY PATTERN'));

      assert.ok(queued.jobId);
    } finally {
      authSetup.cleanup();
    }
  });
});
