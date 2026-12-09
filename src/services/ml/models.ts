import { createHash } from 'node:crypto';
import { roundTo } from '@/services/analytics/utils';
import { ML_FEATURE_DICTIONARY, ML_FEATURE_SET_VERSION, ML_MODEL_CODE_VERSION, ML_TARGET_DEFINITIONS } from './dataset-builder';
import { fitNumericPreprocessor, transformWithPreprocessor } from './preprocessing';
import type {
  MLAlgorithmEvaluation,
  MLDatasetRow,
  MLEvaluationMetrics,
  MLModelAlgorithmId,
  MLModelEligibilityStatus,
  MLModelMonitoringSummary,
  MLModelRegistryEntry,
  MLMonitoringPredictionRecord,
  MLQualifiedPrediction,
  MLRegistryLifecycleStatus,
  MLScalingMethod,
  MLTargetId,
  MLWalkForwardStep,
} from './types';

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

function solveLinearSystemGaussian(A: number[][], b: number[]): number[] | null {
  const n = A.length;
  if (n === 0 || b.length !== n) return null;

  const aug = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const candidate = Math.abs(aug[r][col]);
      if (candidate > maxVal) {
        maxVal = candidate;
        pivotRow = r;
      }
    }
    if (maxVal < 1e-10) return null;

    if (pivotRow !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivotRow];
      aug[pivotRow] = tmp;
    }

    const pivot = aug[col][col];
    for (let r = col + 1; r < n; r++) {
      const factor = aug[r][col] / pivot;
      for (let c = col; c <= n; c++) {
        aug[r][c] -= factor * aug[col][c];
      }
    }
  }

  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = aug[i][n];
    for (let j = i + 1; j < n; j++) {
      sum -= aug[i][j] * x[j];
    }
    x[i] = sum / aug[i][i];
    if (!Number.isFinite(x[i])) return null;
  }
  return x;
}

// ─── Baseline Predictors (Phase 8) ───────────────────────────────────────────

export function predictWithBaseline(
  algorithmId: MLModelAlgorithmId,
  trainRows: MLDatasetRow[],
  targetContextSignature: string
): number | null {
  if (trainRows.length === 0) return null;
  const targets = trainRows.map((r) => r.targetValue);

  switch (algorithmId) {
    case 'historical_mean':
      return roundTo(targets.reduce((s, v) => s + v, 0) / targets.length, 3);
    case 'historical_median': {
      const sorted = [...targets].sort((a, b) => a - b);
      return roundTo(percentileSorted(sorted, 50), 3);
    }
    case 'recent_observation':
      return roundTo(targets[targets.length - 1], 3);
    case 'rolling_5_mean': {
      const slice = targets.slice(-5);
      return roundTo(slice.reduce((s, v) => s + v, 0) / slice.length, 3);
    }
    case 'ewma_0_3': {
      let ewma = targets[0];
      for (let i = 1; i < targets.length; i++) {
        ewma = 0.3 * targets[i] + 0.7 * ewma;
      }
      return roundTo(ewma, 3);
    }
    case 'contextual_baseline': {
      const cohort = trainRows.filter((r) => r.contextSignature === targetContextSignature);
      const vals = (cohort.length > 0 ? cohort : trainRows).map((r) => r.targetValue);
      return roundTo(vals.reduce((s, v) => s + v, 0) / vals.length, 3);
    }
    default:
      return null;
  }
}

// ─── Interpretable Ridge Regression (L2, Unpenalized Intercept) ─────────────

export interface FittedRidgeModel {
  intercept: number;
  weights: number[];
  activeFeatureKeys: string[];
}

export function fitRidgeModel(
  trainVectors: number[][],
  trainTargets: number[],
  activeFeatureKeys: string[],
  lambda = 1.5
): FittedRidgeModel | null {
  const n = trainVectors.length;
  if (n < 4 || trainTargets.length !== n) return null;

  const p = activeFeatureKeys.length;
  if (p === 0) {
    const meanY = trainTargets.reduce((s, v) => s + v, 0) / n;
    return { intercept: meanY, weights: [], activeFeatureKeys: [] };
  }

  // Design matrix columns: [1 (unpenalized intercept), z_1, ..., z_p]
  const cols = p + 1;
  const xtx = Array.from({ length: cols }, () => new Array<number>(cols).fill(0));
  const xty = new Array<number>(cols).fill(0);

  for (let i = 0; i < n; i++) {
    const row = [1, ...trainVectors[i]];
    const y = trainTargets[i];
    for (let r = 0; r < cols; r++) {
      xty[r] += row[r] * y;
      for (let c = 0; c < cols; c++) {
        xtx[r][c] += row[r] * row[c];
      }
    }
  }

  for (let j = 1; j < cols; j++) {
    xtx[j][j] += lambda;
  }
  xtx[0][0] += 1e-8; // Tiny numerical guard on intercept only

  const beta = solveLinearSystemGaussian(xtx, xty);
  if (!beta) return null;

  return {
    intercept: beta[0],
    weights: beta.slice(1),
    activeFeatureKeys,
  };
}

export function predictRidgeModel(model: FittedRidgeModel, vector: number[]): number {
  let pred = model.intercept;
  for (let i = 0; i < model.weights.length && i < vector.length; i++) {
    pred += model.weights[i] * vector[i];
  }
  return roundTo(pred, 3);
}

// ─── Distance-Weighted K-Nearest Neighbors Regression ───────────────────────

export function predictWeightedKnn(
  trainVectors: number[][],
  trainRows: MLDatasetRow[],
  targetVector: number[],
  kOverride?: number
): {
  predicted: number;
  neighbors: Array<{ date: string; contextLabel: string; observedTarget: number; similarityPct: number }>;
} | null {
  if (trainRows.length === 0) return null;
  const k = Math.min(
    kOverride ?? Math.min(5, Math.max(3, Math.floor(Math.sqrt(trainRows.length)))),
    trainRows.length
  );

  const scored = trainRows.map((r, idx) => {
    const v = trainVectors[idx] ?? [];
    if (v.length === 0) {
      return { row: r, dist: 0, weight: 1 };
    }
    let sq = 0;
    for (let j = 0; j < v.length && j < targetVector.length; j++) {
      const diff = v[j] - targetVector[j];
      sq += diff * diff;
    }
    const rmsDist = Math.sqrt(sq / Math.max(1, v.length));
    return {
      row: r,
      dist: rmsDist,
      weight: 1 / (rmsDist + 0.1),
    };
  });

  scored.sort((a, b) => a.dist - b.dist || b.row.date.localeCompare(a.row.date));
  const top = scored.slice(0, k);
  const weightSum = top.reduce((s, item) => s + item.weight, 0);
  if (weightSum <= 0) return null;

  const pred = top.reduce((s, item) => s + item.weight * item.row.targetValue, 0) / weightSum;

  return {
    predicted: roundTo(pred, 3),
    neighbors: top.slice(0, 3).map((item) => ({
      date: item.row.date,
      contextLabel: item.row.contextLabel,
      observedTarget: roundTo(item.row.targetValue, 2),
      similarityPct: roundTo(Math.max(0, Math.min(100, (1 / (1 + item.dist)) * 100)), 1),
    })),
  };
}

// ─── Multi-Metric Regression Evaluation (Phase 11) ──────────────────────────

export function computeRegressionMetrics(steps: MLWalkForwardStep[]): MLEvaluationMetrics {
  const n = steps.length;
  if (n === 0) {
    return {
      evaluatedCount: 0,
      mae: null,
      rmse: null,
      medAe: null,
      meanBias: null,
      rSquared: null,
      empiricalInterval80Width: null,
      empiricalCoverage80Pct: null,
    };
  }

  const mae = steps.reduce((s, st) => s + st.absError, 0) / n;
  const rmse = Math.sqrt(steps.reduce((s, st) => s + st.residual * st.residual, 0) / n);
  const absSorted = steps.map((st) => st.absError).sort((a, b) => a - b);
  const medAe = percentileSorted(absSorted, 50);
  const meanBias = steps.reduce((s, st) => s + (st.predicted - st.actual), 0) / n;

  const actualMean = steps.reduce((s, st) => s + st.actual, 0) / n;
  const ssTot = steps.reduce((s, st) => s + (st.actual - actualMean) ** 2, 0);
  const ssRes = steps.reduce((s, st) => s + st.residual ** 2, 0);
  const rSquared = ssTot > 1e-8 ? roundTo(1 - ssRes / ssTot, 4) : null;

  let empiricalInterval80Width: number | null = null;
  let empiricalCoverage80Pct: number | null = null;
  if (n >= 8) {
    const residualsSorted = steps.map((st) => st.residual).sort((a, b) => a - b);
    const q10 = percentileSorted(residualsSorted, 10);
    const q90 = percentileSorted(residualsSorted, 90);
    empiricalInterval80Width = roundTo(q90 - q10, 2);
    const covered = steps.filter((st) => st.residual >= q10 && st.residual <= q90).length;
    empiricalCoverage80Pct = roundTo((covered / n) * 100, 1);
  }

  return {
    evaluatedCount: n,
    mae: roundTo(mae, 3),
    rmse: roundTo(rmse, 3),
    medAe: roundTo(medAe, 3),
    meanBias: roundTo(meanBias, 3),
    rSquared,
    empiricalInterval80Width,
    empiricalCoverage80Pct,
  };
}

// ─── Full Chronological Evaluation + Registry Builder (Phases 8-15, 22) ──────

const ALGORITHM_LABELS: Record<MLModelAlgorithmId, string> = {
  historical_mean: 'Historical Mean Baseline',
  historical_median: 'Historical Median Baseline',
  recent_observation: 'Most Recent Match Baseline',
  rolling_5_mean: 'Rolling 5-Observation Mean',
  ewma_0_3: 'EWMA (alpha = 0.3) Baseline',
  contextual_baseline: 'Contextual Historical Mean',
  ridge_regression: 'Ridge Regression (L2 Standardized)',
  weighted_knn: 'Distance-Weighted KNN (Train Z-Scaled)',
};

function buildMonitoringSummary(params: {
  rows: MLDatasetRow[];
  featureKeys: string[];
  winnerSteps: MLWalkForwardStep[];
  baselineSteps: MLWalkForwardStep[];
  modelVersion: string;
  contextLabel: string;
  unit: string;
  driftDetected: boolean;
  driftDetail: string | null;
}): MLModelMonitoringSummary {
  const { rows, featureKeys, winnerSteps, baselineSteps, modelVersion, contextLabel, unit } = params;
  const n = rows.length;
  const splitIdx = Math.floor(n / 2);
  const earlyRows = splitIdx > 0 ? rows.slice(0, splitIdx) : [];
  const recentRows = splitIdx > 0 ? rows.slice(splitIdx) : rows;

  const computeAvailability = (slice: MLDatasetRow[]) => {
    if (slice.length === 0 || featureKeys.length === 0) return null;
    let present = 0;
    const total = slice.length * featureKeys.length;
    for (const r of slice) {
      for (const fk of featureKeys) {
        if (r.features[fk] !== null && Number.isFinite(r.features[fk] as number)) present++;
      }
    }
    return (present / total) * 100;
  };

  const earlyAvail = computeAvailability(earlyRows);
  const recentAvail = computeAvailability(recentRows);
  const featureAvailabilityDeltaPct =
    earlyAvail !== null && recentAvail !== null ? roundTo(recentAvail - earlyAvail, 1) : null;

  const meanStd = (vals: number[]) => {
    if (vals.length === 0) return { mean: null, stdDev: null };
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const std = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / vals.length);
    return { mean: roundTo(mean, 2), stdDev: roundTo(std, 2) };
  };
  const earlyDist = meanStd(earlyRows.map((r) => r.targetValue));
  const recentDist = meanStd(recentRows.map((r) => r.targetValue));

  const m = winnerSteps.length;
  let errorTrend: MLModelMonitoringSummary['errorTrend'] = 'insufficient_steps';
  let earlyHalfMae: number | null = null;
  let recentHalfMae: number | null = null;
  if (m >= 6) {
    const mid = Math.floor(m / 2);
    const firstHalf = winnerSteps.slice(0, mid);
    const secondHalf = winnerSteps.slice(mid);
    earlyHalfMae = roundTo(firstHalf.reduce((s, st) => s + st.absError, 0) / firstHalf.length, 3);
    recentHalfMae = roundTo(secondHalf.reduce((s, st) => s + st.absError, 0) / secondHalf.length, 3);
    if (recentHalfMae < earlyHalfMae * 0.9) errorTrend = 'improving';
    else if (recentHalfMae > earlyHalfMae * 1.15) errorTrend = 'worsening';
    else errorTrend = 'stable';
  }

  const baseByIndex = new Map(baselineSteps.map((s) => [s.index, s]));
  const recent5Winner = winnerSteps.slice(-5);
  const recent5Base = recent5Winner
    .map((w) => baseByIndex.get(w.index))
    .filter((b): b is MLWalkForwardStep => Boolean(b));
  const recentVsBaselineDeltaMae =
    recent5Winner.length > 0 && recent5Base.length === recent5Winner.length
      ? roundTo(
          recent5Winner.reduce((s, w) => s + w.absError, 0) / recent5Winner.length -
            recent5Base.reduce((s, b) => s + b.absError, 0) / recent5Base.length,
          3
        )
      : null;

  const recentEvaluations: MLMonitoringPredictionRecord[] = recent5Winner.map((w) => {
    const base = baseByIndex.get(w.index);
    return {
      predictionDate: w.date,
      sourceRecordId: w.sourceRecordId,
      predictedValue: roundTo(w.predicted, 2),
      actualValue: roundTo(w.actual, 2),
      absError: roundTo(w.absError, 2),
      residual: roundTo(w.residual, 2),
      baselinePredictedValue: base ? roundTo(base.predicted, 2) : null,
      baselineAbsError: base ? roundTo(base.absError, 2) : null,
      modelVersion,
      contextLabel,
    };
  });

  const monitoringNotes: string[] = [];
  if (params.driftDetected && params.driftDetail) {
    monitoringNotes.push(params.driftDetail);
  } else if (errorTrend !== 'insufficient_steps') {
    monitoringNotes.push(
      `Out-of-sample error trend is ${errorTrend} (early half MAE ${earlyHalfMae} vs recent half MAE ${recentHalfMae} ${unit}).`
    );
  } else {
    monitoringNotes.push(
      `Monitoring requires >= 6 out-of-sample walk-forward evaluations to establish an error trend (currently ${m}).`
    );
  }
  if (featureAvailabilityDeltaPct !== null && Math.abs(featureAvailabilityDeltaPct) >= 15) {
    monitoringNotes.push(
      `Feature availability shifted by ${featureAvailabilityDeltaPct > 0 ? '+' : ''}${featureAvailabilityDeltaPct}% between early and recent records.`
    );
  }

  return {
    errorTrend,
    earlyHalfMae,
    recentHalfMae,
    recentVsBaselineDeltaMae,
    featureAvailabilityDeltaPct,
    targetDistributionShift: {
      earlyMean: earlyDist.mean,
      recentMean: recentDist.mean,
      earlyStdDev: earlyDist.stdDev,
      recentStdDev: recentDist.stdDev,
    },
    recentEvaluations,
    monitoringNotes,
  };
}

export function evaluateTargetChronologically(params: {
  targetId: MLTargetId;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  rows: MLDatasetRow[];
  nextHorizonRow?: MLDatasetRow | null;
  datasetFingerprint: string;
  contextSignature: string | null;
  contextLabel: string | null;
  scalingMethod?: MLScalingMethod;
}): {
  registryEntry: MLModelRegistryEntry;
  prediction: MLQualifiedPrediction;
} {
  const def = ML_TARGET_DEFINITIONS[params.targetId];
  const rows = params.rows;
  const n = rows.length;
  const scalingMethod = params.scalingMethod ?? 'zscore';
  const ctxLabel = params.contextLabel ?? 'Primary comparable cohort';
  const ctxSig = params.contextSignature ?? 'unscoped';
  const nowIso = new Date().toISOString();
  const modelId = createHash('sha256')
    .update(`${params.athleteId}|${params.dataClass}|${params.targetId}|${params.datasetFingerprint}`)
    .digest('hex')
    .slice(0, 16);

  const buildSuppressedResult = (
    status: MLModelEligibilityStatus,
    lifecycle: MLRegistryLifecycleStatus,
    reason: string,
    selectedAlgo: MLModelAlgorithmId = def.primaryBaseline,
    evals: MLAlgorithmEvaluation[] = [],
    bestBaseId: MLModelAlgorithmId = def.primaryBaseline,
    bestBaseMae: number | null = null,
    selMae: number | null = null,
    driftDetected = false,
    driftDetail: string | null = null
  ) => {
    const registryEntry: MLModelRegistryEntry = {
      modelId,
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      targetId: params.targetId,
      targetLabel: def.label,
      unit: def.unit,
      selectedAlgorithm: selectedAlgo,
      selectedAlgorithmLabel: ALGORITHM_LABELS[selectedAlgo],
      candidateEvaluatedAlgorithm: null,
      modelVersion: ML_MODEL_CODE_VERSION,
      featureSetVersion: ML_FEATURE_SET_VERSION,
      datasetFingerprint: params.datasetFingerprint,
      contextSignature: ctxSig,
      contextLabel: ctxLabel,
      trainedAt: nowIso,
      trainingPeriod: {
        start: rows[0]?.date ?? null,
        end: rows[n - 1]?.date ?? null,
      },
      evaluationPeriod: {
        start: null,
        end: null,
      },
      sampleSize: n,
      evaluatedSteps: evals[0]?.metrics.evaluatedCount ?? 0,
      featureCount: def.featureKeys.length,
      preprocessingMethod: scalingMethod,
      eligibilityStatus: status,
      lifecycleStatus: lifecycle,
      bestBaselineId: bestBaseId,
      bestBaselineMae: bestBaseMae,
      selectedModelMae: selMae,
      candidateEvaluations: evals,
      driftDetected,
      driftDetail,
      limitations: [def.limitations, reason],
      explainabilityNotes: [reason],
    };

    const prediction: MLQualifiedPrediction = {
      predictionId: `pred-${modelId}`,
      targetId: params.targetId,
      targetLabel: def.label,
      unit: def.unit,
      estimatedValue: null,
      estimatedRangeLow: null,
      estimatedRangeHigh: null,
      rangeNote: 'Prediction suppressed cleanly under conservative ELEVN eligibility rules.',
      predictionDate: nowIso.slice(0, 10),
      horizon: def.horizon,
      contextLabel: ctxLabel,
      modelId,
      modelVersion: ML_MODEL_CODE_VERSION,
      selectedAlgorithmLabel: ALGORITHM_LABELS[selectedAlgo],
      eligibilityStatus: status,
      historicalSampleSize: n,
      baselineReferenceValue:
        n >= 3 ? predictWithBaseline(bestBaseId, rows, ctxSig) : null,
      baselineMae: bestBaseMae,
      modelMae: selMae,
      supportingNeighbors: [],
      explainabilitySummary: reason,
      limitations: [def.limitations],
      suppressed: true,
      suppressionReason: reason,
    };
    return { registryEntry, prediction };
  };

  if (n < def.minBaselineSamples) {
    return buildSuppressedResult(
      'INSUFFICIENT_DATA',
      'failed',
      `Only ${n} comparable observation(s) available for ${def.label} (minimum ${def.minBaselineSamples} required before baseline/model evaluation).`
    );
  }

  // Verify non-constant target variance cleanly
  const targetValues = rows.map((r) => r.targetValue);
  const tMean = targetValues.reduce((s, v) => s + v, 0) / n;
  const tVariance = targetValues.reduce((s, v) => s + (v - tMean) ** 2, 0) / n;
  if (tVariance < 1e-8) {
    return buildSuppressedResult(
      'BASELINE_ONLY',
      'evaluated',
      `Recorded target values show zero variance (${roundTo(tMean, 2)} ${def.unit}); historical constant baseline applies cleanly without supervised ML.`,
      'historical_mean'
    );
  }

  // Chronological Expanding-Window Walk-Forward Split
  const minTrain = Math.max(4, Math.min(Math.floor(n * 0.5), 10));
  if (n - minTrain < 3) {
    return buildSuppressedResult(
      'BASELINE_ONLY',
      'evaluated',
      `${n} observations available; expanding-window chronological test requires additional observations beyond minimum training warm-up.`
    );
  }

  const baselineIds: MLModelAlgorithmId[] = [
    'historical_mean',
    'historical_median',
    'recent_observation',
    'rolling_5_mean',
    'ewma_0_3',
    'contextual_baseline',
  ];
  const candidateIds: MLModelAlgorithmId[] = ['ridge_regression', 'weighted_knn'];
  const stepMap = new Map<MLModelAlgorithmId, MLWalkForwardStep[]>();
  for (const id of [...baselineIds, ...candidateIds]) stepMap.set(id, []);

  for (let i = minTrain; i < n; i++) {
    const trainSlice = rows.slice(0, i);
    const evalRow = rows[i];

    // Baselines fit strictly on trainSlice
    for (const bId of baselineIds) {
      const pred = predictWithBaseline(bId, trainSlice, evalRow.contextSignature);
      if (pred !== null) {
        const res = evalRow.targetValue - pred;
        stepMap.get(bId)!.push({
          index: i,
          date: evalRow.date,
          sourceRecordId: evalRow.sourceRecordId,
          actual: evalRow.targetValue,
          predicted: pred,
          residual: roundTo(res, 3),
          absError: roundTo(Math.abs(res), 3),
        });
      }
    }

    // Fit leak-free scaler strictly on trainSlice!
    const fittedSpec = fitNumericPreprocessor(trainSlice, def.featureKeys, scalingMethod);
    const transformedTrain = transformWithPreprocessor(trainSlice, fittedSpec);
    const [transformedEval] = transformWithPreprocessor([evalRow], fittedSpec);
    const activeKeys = transformedTrain[0]?.activeFeatureKeys ?? [];
    const trainVecs = transformedTrain.map((t) => t.vector);
    const trainY = trainSlice.map((r) => r.targetValue);

    const ridge = fitRidgeModel(trainVecs, trainY, activeKeys, 1.5);
    if (ridge) {
      const pred = predictRidgeModel(ridge, transformedEval.vector);
      const res = evalRow.targetValue - pred;
      stepMap.get('ridge_regression')!.push({
        index: i,
        date: evalRow.date,
        sourceRecordId: evalRow.sourceRecordId,
        actual: evalRow.targetValue,
        predicted: pred,
        residual: roundTo(res, 3),
        absError: roundTo(Math.abs(res), 3),
      });
    }

    const knnOut = predictWeightedKnn(trainVecs, trainSlice, transformedEval.vector);
    if (knnOut) {
      const res = evalRow.targetValue - knnOut.predicted;
      stepMap.get('weighted_knn')!.push({
        index: i,
        date: evalRow.date,
        sourceRecordId: evalRow.sourceRecordId,
        actual: evalRow.targetValue,
        predicted: knnOut.predicted,
        residual: roundTo(res, 3),
        absError: roundTo(Math.abs(res), 3),
      });
    }
  }

  // Evaluate best baseline first
  const baselineEvals: MLAlgorithmEvaluation[] = baselineIds
    .map((id) => {
      const steps = stepMap.get(id) ?? [];
      const metrics = computeRegressionMetrics(steps);
      const recent5 = steps.slice(-5);
      const recent5Mae =
        recent5.length > 0 ? roundTo(recent5.reduce((s, r) => s + r.absError, 0) / recent5.length, 3) : null;
      return {
        algorithmId: id,
        label: ALGORITHM_LABELS[id],
        kind: 'baseline' as const,
        metrics,
        recent5Mae,
        errorDeltaVsBestBaseline: null,
        errorImprovementPctVsBestBaseline: null,
        steps,
      };
    })
    .filter((e) => e.metrics.mae !== null)
    .sort((a, b) => (a.metrics.mae ?? Infinity) - (b.metrics.mae ?? Infinity));

  const bestBaseline = baselineEvals[0];
  if (!bestBaseline || bestBaseline.metrics.mae === null) {
    return buildSuppressedResult('INSUFFICIENT_DATA', 'failed', 'Unable to compute chronological baseline errors.');
  }

  const baseMae = bestBaseline.metrics.mae;

  // Evaluate candidate ML models against bestBaseline cleanly
  const finalSpec = fitNumericPreprocessor(rows, def.featureKeys, scalingMethod);
  const finalTransformed = transformWithPreprocessor(rows, finalSpec);
  const finalRidge = fitRidgeModel(
    finalTransformed.map((t) => t.vector),
    rows.map((r) => r.targetValue),
    finalTransformed[0]?.activeFeatureKeys ?? [],
    1.5
  );

  const mlEvals: MLAlgorithmEvaluation[] = candidateIds
    .map((id) => {
      const steps = stepMap.get(id) ?? [];
      const metrics = computeRegressionMetrics(steps);
      const recent5 = steps.slice(-5);
      const recent5Mae =
        recent5.length > 0 ? roundTo(recent5.reduce((s, r) => s + r.absError, 0) / recent5.length, 3) : null;
      const maeDelta = metrics.mae !== null ? roundTo(metrics.mae - baseMae, 3) : null;
      const impPct =
        metrics.mae !== null && baseMae > 1e-6
          ? roundTo(((baseMae - metrics.mae) / baseMae) * 100, 2)
          : null;

      let contributions: MLAlgorithmEvaluation['featureContributions'];
      if (id === 'ridge_regression' && finalRidge) {
        contributions = finalRidge.activeFeatureKeys
          .map((fk, idx) => {
            const w = roundTo(finalRidge.weights[idx] ?? 0, 3);
            return {
              featureId: fk,
              label: ML_FEATURE_DICTIONARY[fk]?.label ?? fk,
              standardizedWeight: w,
              direction:
                w > 0.05
                  ? ('positive_association' as const)
                  : w < -0.05
                    ? ('negative_association' as const)
                    : ('neutral' as const),
            };
          })
          .sort((a, b) => Math.abs(b.standardizedWeight) - Math.abs(a.standardizedWeight));
      }

      return {
        algorithmId: id,
        label: ALGORITHM_LABELS[id],
        kind: 'candidate_ml' as const,
        metrics,
        recent5Mae,
        errorDeltaVsBestBaseline: maeDelta,
        errorImprovementPctVsBestBaseline: impPct,
        featureContributions: contributions,
        steps,
      };
    })
    .filter((e) => e.metrics.mae !== null)
    .sort((a, b) => (a.metrics.mae ?? Infinity) - (b.metrics.mae ?? Infinity));

  const bestCandidate = mlEvals[0] ?? null;
  const allEvaluations = [...mlEvals, ...baselineEvals];

  // Phase 22 Drift Check on candidate ML error stability (avoids sub-noise rounding spikes triggering false drift)
  let driftDetected = false;
  let driftDetail: string | null = null;
  const candidateMae = bestCandidate?.metrics.mae ?? null;
  const candidateBeatsBaseline =
    candidateMae !== null &&
    baseMae > 1e-6 &&
    candidateMae < baseMae * (1 - def.requiredMaeImprovementRatio);
  const tStd = Math.sqrt(tVariance);

  if (
    bestCandidate &&
    bestCandidate.metrics.evaluatedCount >= 8 &&
    bestCandidate.recent5Mae !== null &&
    candidateMae !== null &&
    bestCandidate.recent5Mae > Math.max(candidateMae * 1.45, candidateMae + tStd * 0.35)
  ) {
    driftDetected = true;
    driftDetail = `Recent 5-event error (${bestCandidate.recent5Mae} ${def.unit}) exceeded historical MAE (${candidateMae} ${def.unit}) significantly; downgraded conservatively to simpler baseline.`;
  }

  let eligibility: MLModelEligibilityStatus;
  let lifecycle: MLRegistryLifecycleStatus;
  let selectedId: MLModelAlgorithmId;
  let rationale: string;

  if (driftDetected) {
    eligibility = 'DISABLED';
    lifecycle = 'disabled';
    selectedId = bestBaseline.algorithmId;
    rationale = driftDetail!;
  } else if (n < def.minExperimentalSamples) {
    eligibility = 'BASELINE_ONLY';
    lifecycle = 'evaluated';
    selectedId = bestBaseline.algorithmId;
    rationale = `${n} comparable observations evaluated. Below minimum ${def.minExperimentalSamples} samples required before trusting supervised ML over ${bestBaseline.label} (MAE ${baseMae} ${def.unit}).`;
  } else if (!bestCandidate || !candidateBeatsBaseline) {
    eligibility = 'BASELINE_ONLY';
    lifecycle = 'evaluated';
    selectedId = bestBaseline.algorithmId;
    const candNote = bestCandidate
      ? `${bestCandidate.label} MAE (${candidateMae}) did not beat ${bestBaseline.label} MAE (${baseMae}) by the required ${(def.requiredMaeImprovementRatio * 100).toFixed(0)}% threshold.`
      : 'Candidate ML model did not converge cleanly.';
    rationale = `${candNote} Simpler baseline retained transparently.`;
  } else if (
    n < def.minValidatedSamples ||
    bestCandidate.metrics.evaluatedCount < def.minEvaluatedSteps ||
    (bestCandidate.metrics.rSquared ?? 0) < 0.15
  ) {
    eligibility = 'EXPERIMENTAL_MODEL';
    lifecycle = 'experimental';
    selectedId = bestCandidate.algorithmId;
    rationale = `Experimental ${bestCandidate.label} reduced walk-forward MAE to ${candidateMae} vs baseline ${baseMae} (-${roundTo(baseMae - candidateMae!, 2)} ${def.unit}), awaiting >= ${def.minValidatedSamples} observations, >= ${def.minEvaluatedSteps} walk-forward steps, and R² >= 0.15 before athlete-facing forecast activation.`;
  } else {
    eligibility = 'VALIDATED_FOR_LIMITED_USE';
    lifecycle = 'active';
    selectedId = bestCandidate.algorithmId;
    rationale = `Validated ${bestCandidate.label} improved chronological walk-forward MAE from baseline ${baseMae} to ${candidateMae} ${def.unit} (${bestCandidate.errorImprovementPctVsBestBaseline}% improvement across ${bestCandidate.metrics.evaluatedCount} out-of-sample evaluations).`;
  }

  const evalStepsForWinner =
    (allEvaluations.find((e) => e.algorithmId === selectedId)?.steps ?? []) as MLWalkForwardStep[];
  const evalStepsForBestBaseline =
    (allEvaluations.find((e) => e.algorithmId === bestBaseline.algorithmId)?.steps ?? []) as MLWalkForwardStep[];
  const evalMetricsWinner = allEvaluations.find((e) => e.algorithmId === selectedId)?.metrics;
  const monitoring = buildMonitoringSummary({
    rows,
    featureKeys: def.featureKeys,
    winnerSteps: evalStepsForWinner,
    baselineSteps: evalStepsForBestBaseline,
    modelVersion: ML_MODEL_CODE_VERSION,
    contextLabel: ctxLabel,
    unit: def.unit,
    driftDetected,
    driftDetail,
  });

  // Compute Next Horizon Forecast cleanly ONLY from historical records; suppressed unless VALIDATED_FOR_LIMITED_USE
  const queryTransformed = params.nextHorizonRow
    ? transformWithPreprocessor([params.nextHorizonRow], finalSpec)[0]
    : finalTransformed[finalTransformed.length - 1];
  const knnPoolVectors = params.nextHorizonRow
    ? finalTransformed.map((t) => t.vector)
    : finalTransformed.slice(0, Math.max(1, n - 1)).map((t) => t.vector);
  const knnPoolRows = params.nextHorizonRow ? rows : rows.slice(0, Math.max(1, n - 1));

  let estimatedVal: number | null = null;
  let rangeLow: number | null = null;
  let rangeHigh: number | null = null;
  let rangeNote = 'Empirical uncertainty range unavailable until >= 8 out-of-sample walk-forward evaluations exist.';
  let neighbors: MLQualifiedPrediction['supportingNeighbors'] = [];

  const knnAll = predictWeightedKnn(knnPoolVectors, knnPoolRows, queryTransformed.vector);
  if (knnAll) neighbors = knnAll.neighbors;

  const isPredictionCleared = eligibility === 'VALIDATED_FOR_LIMITED_USE';

  if (isPredictionCleared) {
    if (selectedId === 'ridge_regression' && finalRidge) {
      estimatedVal = Math.max(0, roundTo(predictRidgeModel(finalRidge, queryTransformed.vector), 2));
    } else if (selectedId === 'weighted_knn' && knnAll) {
      estimatedVal = Math.max(0, roundTo(knnAll.predicted, 2));
    } else {
      const basePred = predictWithBaseline(selectedId, rows, ctxSig);
      estimatedVal = basePred !== null ? Math.max(0, roundTo(basePred, 2)) : null;
    }

    if (estimatedVal !== null && evalStepsForWinner.length >= 8) {
      const residualsSorted = evalStepsForWinner.map((s) => s.residual).sort((a, b) => a - b);
      const q10 = percentileSorted(residualsSorted, 10);
      const q90 = percentileSorted(residualsSorted, 90);
      rangeLow = roundTo(Math.max(0, estimatedVal + q10), 2);
      rangeHigh = roundTo(Math.max(rangeLow, estimatedVal + q90), 2);
      rangeNote = `Empirical 10th–90th walk-forward residual band (${evalStepsForWinner.length} out-of-sample checks, observed coverage ${evalMetricsWinner?.empiricalCoverage80Pct ?? '—'}%). Not a statistical certainty guarantee.`;
    }
  }

  const explainNotes: string[] = [rationale];
  if (bestCandidate?.featureContributions && bestCandidate.featureContributions.length > 0) {
    const topPos = bestCandidate.featureContributions.slice(0, 2);
    explainNotes.push(
      `Leading standardized regression weights: ${topPos
        .map((c) => `${c.label} (${c.standardizedWeight >= 0 ? '+' : ''}${c.standardizedWeight})`)
        .join(', ')} — descriptive model weights, not causal proof.`
    );
  }

  const registryEntry: MLModelRegistryEntry = {
    modelId,
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    targetId: params.targetId,
    targetLabel: def.label,
    unit: def.unit,
    selectedAlgorithm: selectedId,
    selectedAlgorithmLabel: ALGORITHM_LABELS[selectedId],
    candidateEvaluatedAlgorithm: bestCandidate?.algorithmId ?? null,
    modelVersion: ML_MODEL_CODE_VERSION,
    featureSetVersion: ML_FEATURE_SET_VERSION,
    datasetFingerprint: params.datasetFingerprint,
    contextSignature: ctxSig,
    contextLabel: ctxLabel,
    trainedAt: nowIso,
    trainingPeriod: { start: rows[0]?.date ?? null, end: rows[n - 1]?.date ?? null },
    evaluationPeriod: {
      start: rows[minTrain]?.date ?? null,
      end: rows[n - 1]?.date ?? null,
    },
    sampleSize: n,
    evaluatedSteps: evalMetricsWinner?.evaluatedCount ?? 0,
    featureCount: finalTransformed[0]?.activeFeatureKeys.length ?? 0,
    preprocessingMethod: scalingMethod,
    eligibilityStatus: eligibility,
    lifecycleStatus: lifecycle,
    bestBaselineId: bestBaseline.algorithmId,
    bestBaselineMae: baseMae,
    selectedModelMae: evalMetricsWinner?.mae ?? null,
    candidateEvaluations: allEvaluations.map((ev) => ({
      algorithmId: ev.algorithmId,
      label: ev.label,
      kind: ev.kind,
      metrics: ev.metrics,
      recent5Mae: ev.recent5Mae,
      errorDeltaVsBestBaseline: ev.errorDeltaVsBestBaseline,
      errorImprovementPctVsBestBaseline: ev.errorImprovementPctVsBestBaseline,
      featureContributions: ev.featureContributions,
    })),
    driftDetected,
    driftDetail,
    monitoring,
    limitations: [
      def.limitations,
      `Active standardized features after leakage-free train filter: ${finalTransformed[0]?.activeFeatureKeys.join(', ') || 'none'}.`,
    ],
    explainabilityNotes: explainNotes,
  };

  const baselineRef = predictWithBaseline(bestBaseline.algorithmId, rows, ctxSig);

  const prediction: MLQualifiedPrediction = {
    predictionId: `pred-${modelId}`,
    targetId: params.targetId,
    targetLabel: def.label,
    unit: def.unit,
    estimatedValue: estimatedVal,
    estimatedRangeLow: rangeLow,
    estimatedRangeHigh: rangeHigh,
    rangeNote: isPredictionCleared
      ? rangeNote
      : 'Forecast suppressed cleanly because this target has not cleared strict VALIDATED_FOR_LIMITED_USE evaluation criteria.',
    predictionDate: nowIso.slice(0, 10),
    horizon: def.horizon,
    contextLabel: ctxLabel,
    modelId,
    modelVersion: ML_MODEL_CODE_VERSION,
    selectedAlgorithmLabel: ALGORITHM_LABELS[selectedId],
    eligibilityStatus: eligibility,
    historicalSampleSize: n,
    baselineReferenceValue: baselineRef,
    baselineMae: baseMae,
    modelMae: evalMetricsWinner?.mae ?? null,
    supportingNeighbors: neighbors,
    explainabilitySummary: rationale,
    limitations: registryEntry.limitations,
    suppressed: !isPredictionCleared,
    suppressionReason: isPredictionCleared ? null : rationale,
  };

  return { registryEntry, prediction };
}
