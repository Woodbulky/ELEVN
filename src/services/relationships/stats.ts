import {
  classifyCorrelationStrength,
  classifyDirection,
  computePearsonCorrelationDetailed,
  computeSimpleLinearRegression,
  computeSpearmanCorrelationDetailed,
  twoTailedPValueFromR,
} from '@/services/analytics/statistical-relations';
import { roundTo } from '@/services/analytics/utils';
import type {
  DescriptiveGroupedSummary,
  GroupedDistributionBucket,
  KendallTauResult,
  MultivariableAnalysisResult,
  MultivariableCoefficient,
  OutlierRobustnessResult,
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

function erfcApprox(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const ans =
    t *
    Math.exp(
      -z * z -
        1.26551223 +
        t *
          (1.00002368 +
            t *
              (0.37409196 +
                t *
                  (0.09678418 +
                    t *
                      (-0.18628806 +
                        t *
                          (0.27886807 +
                            t *
                              (-1.13520398 +
                                t * (1.48851587 + t * (-0.82215223 + t * 0.17087277))))))))
    );
  return x >= 0 ? ans : 2 - ans;
}

function twoTailedNormalPValue(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return roundTo(Math.max(0, Math.min(1, erfcApprox(Math.abs(z) / Math.SQRT2))), 4);
}

function summarizeSpread(values: number[]): { mean: number; median: number; mad: number; iqr: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((s, v) => s + v, 0) / values.length;
  const median = percentileSorted(sorted, 50);
  const mad = percentileSorted(
    sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b),
    50
  );
  const iqr = percentileSorted(sorted, 75) - percentileSorted(sorted, 25);
  return {
    mean: roundTo(mean, 2),
    median: roundTo(median, 2),
    mad: roundTo(mad, 2),
    iqr: roundTo(iqr, 2),
  };
}

/**
 * Exact Kendall's tau-b with tie correction and asymptotic normal p-value (Kendall 1955 / SciPy formula).
 */
export function computeKendallTauB(
  xValues: number[],
  yValues: number[],
  minSampleSize = 5
): KendallTauResult | null {
  const n = Math.min(xValues.length, yValues.length);
  if (n < minSampleSize || n < 3) return null;

  const xs = xValues.slice(0, n);
  const ys = yValues.slice(0, n);

  let concordant = 0;
  let discordant = 0;
  let tiesX = 0;
  let tiesY = 0;

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = xs[j] - xs[i];
      const dy = ys[j] - ys[i];
      const zeroX = Math.abs(dx) <= 1e-12;
      const zeroY = Math.abs(dy) <= 1e-12;
      if (zeroX && !zeroY) {
        tiesX++;
      } else if (!zeroX && zeroY) {
        tiesY++;
      } else if (!zeroX && !zeroY) {
        if (dx * dy > 0) concordant++;
        else discordant++;
      }
    }
  }

  // Compute exact group tie multiplicities for denominator & variance
  const tieCounts = (arr: number[]): number[] => {
    const map = new Map<number, number>();
    for (const v of arr) {
      const key = Number(v.toFixed(9));
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return Array.from(map.values()).filter((c) => c > 1);
  };

  const tGroups = tieCounts(xs);
  const uGroups = tieCounts(ys);
  const n0 = (n * (n - 1)) / 2;
  const xTiePairs = tGroups.reduce((s, t) => s + (t * (t - 1)) / 2, 0);
  const yTiePairs = uGroups.reduce((s, u) => s + (u * (u - 1)) / 2, 0);

  const denom = Math.sqrt((n0 - xTiePairs) * (n0 - yTiePairs));
  if (denom <= 1e-12) return null;

  const rawTau = (concordant - discordant) / denom;
  const clampedTau = Math.max(-1, Math.min(1, rawTau));

  // Asymptotic p-value (requires n >= 4 cleanly; exact normal approx matching scipy default when ties or n >= 4)
  let pValue: number | null = null;
  if (n >= 4) {
    const v0 = n * (n - 1) * (2 * n + 5);
    const vt = tGroups.reduce((s, t) => s + t * (t - 1) * (2 * t + 5), 0);
    const vu = uGroups.reduce((s, u) => s + u * (u - 1) * (2 * u + 5), 0);
    const sumT2 = tGroups.reduce((s, t) => s + t * (t - 1), 0);
    const sumU2 = uGroups.reduce((s, u) => s + u * (u - 1), 0);
    const v1 = (sumT2 * sumU2) / (2 * n * (n - 1));
    const sumT3 = tGroups.reduce((s, t) => s + t * (t - 1) * (t - 2), 0);
    const sumU3 = uGroups.reduce((s, u) => s + u * (u - 1) * (u - 2), 0);
    const v2 = n > 2 ? (sumT3 * sumU3) / (9 * n * (n - 1) * (n - 2)) : 0;
    const variance = (v0 - vt - vu) / 18 + v1 + v2;
    if (variance > 1e-12) {
      const z = (concordant - discordant) / Math.sqrt(variance);
      pValue = twoTailedNormalPValue(z);
    }
  }

  return {
    tauB: roundTo(clampedTau, 4),
    pValue,
    sampleSize: n,
    concordantPairs: concordant,
    discordantPairs: discordant,
    tiesX,
    tiesY,
    direction: classifyDirection(clampedTau),
    strength: classifyCorrelationStrength(clampedTau),
  };
}

/**
 * Benjamini-Hochberg FDR and Holm-Bonferroni multiple-comparison p-value adjustments.
 */
export function applyMultipleComparisonAdjustments(
  rawPValues: Array<{ id: string; pValue: number | null }>
): Record<string, { holmAdjusted: number | null; fdrAdjusted: number | null }> {
  const result: Record<string, { holmAdjusted: number | null; fdrAdjusted: number | null }> = {};
  const valid = rawPValues
    .filter((entry): entry is { id: string; pValue: number } => entry.pValue !== null && Number.isFinite(entry.pValue))
    .sort((a, b) => a.pValue - b.pValue);

  for (const item of rawPValues) {
    result[item.id] = { holmAdjusted: null, fdrAdjusted: null };
  }

  const m = valid.length;
  if (m === 0) return result;

  // Holm step-down
  let runningMaxHolm = 0;
  for (let i = 0; i < m; i++) {
    const rawAdj = Math.min(1, (m - i) * valid[i].pValue);
    runningMaxHolm = Math.max(runningMaxHolm, rawAdj);
    result[valid[i].id].holmAdjusted = roundTo(runningMaxHolm, 4);
  }

  // Benjamini-Hochberg step-up
  const bh = new Array<number>(m);
  let runningMinBh = 1;
  for (let i = m - 1; i >= 0; i--) {
    const candidate = Math.min(1, (m / (i + 1)) * valid[i].pValue);
    runningMinBh = Math.min(runningMinBh, candidate);
    bh[i] = roundTo(runningMinBh, 4);
  }
  for (let i = 0; i < m; i++) {
    result[valid[i].id].fdrAdjusted = bh[i];
  }

  return result;
}

/**
 * Descriptive grouped summary over matched pairs (lower vs middle vs upper tertiles or median split)
 * plus a 40/60 quantile split sensitivity note to guard against arbitrary bucket boundaries.
 */
export function computeDescriptiveGroupedSummary(
  pairs: Array<{ x: number; y: number }>,
  predictorLabel: string,
  unitLabel: string
): DescriptiveGroupedSummary | null {
  if (pairs.length < 4) return null;
  const sortedByX = [...pairs].sort((a, b) => a.x - b.x);
  const xs = sortedByX.map((p) => p.x);
  if (xs[xs.length - 1] - xs[0] <= 1e-9) return null;

  const useTertiles = pairs.length >= 9;
  const buckets: GroupedDistributionBucket[] = [];

  if (useTertiles) {
    const cut1 = percentileSorted(xs, 33.33);
    const cut2 = percentileSorted(xs, 66.67);
    const low = sortedByX.filter((p) => p.x <= cut1);
    const mid = sortedByX.filter((p) => p.x > cut1 && p.x <= cut2);
    const high = sortedByX.filter((p) => p.x > cut2);
    for (const [label, grp] of [
      [`Lower ${predictorLabel} tertile`, low],
      [`Middle ${predictorLabel} tertile`, mid],
      [`Upper ${predictorLabel} tertile`, high],
    ] as const) {
      if (grp.length === 0) continue;
      const stats = summarizeSpread(grp.map((g) => g.y));
      buckets.push({
        groupLabel: label,
        rangeMin: roundTo(Math.min(...grp.map((g) => g.x)), 2),
        rangeMax: roundTo(Math.max(...grp.map((g) => g.x)), 2),
        count: grp.length,
        ...stats,
      });
    }
  } else {
    const medCut = percentileSorted(xs, 50);
    const low = sortedByX.filter((p) => p.x <= medCut);
    const high = sortedByX.filter((p) => p.x > medCut);
    if (low.length > 0 && high.length > 0) {
      for (const [label, grp] of [
        [`Below-median ${predictorLabel}`, low],
        [`Above-median ${predictorLabel}`, high],
      ] as const) {
        const stats = summarizeSpread(grp.map((g) => g.y));
        buckets.push({
          groupLabel: label,
          rangeMin: roundTo(Math.min(...grp.map((g) => g.x)), 2),
          rangeMax: roundTo(Math.max(...grp.map((g) => g.x)), 2),
          count: grp.length,
          ...stats,
        });
      }
    }
  }

  if (buckets.length < 2) return null;
  const first = buckets[0];
  const last = buckets[buckets.length - 1];
  const meanDiff = roundTo(last.mean - first.mean, 2);
  const medianDiff = roundTo(last.median - first.median, 2);

  // Alternate 40/60 quantile split sensitivity check
  const p40 = percentileSorted(xs, 40);
  const altLow = sortedByX.filter((p) => p.x <= p40);
  const altHigh = sortedByX.filter((p) => p.x > p40);
  let alternateThresholdShiftNote = 'Alternate threshold sensitivity check withheld (< 2 pairs in shifted split).';
  if (altLow.length >= 2 && altHigh.length >= 2) {
    const mLow = altLow.reduce((s, v) => s + v.y, 0) / altLow.length;
    const mHigh = altHigh.reduce((s, v) => s + v.y, 0) / altHigh.length;
    const altDiff = roundTo(mHigh - mLow, 2);
    const sameSign = (meanDiff >= 0 && altDiff >= 0) || (meanDiff <= 0 && altDiff <= 0);
    alternateThresholdShiftNote = sameSign
      ? `Direction remains consistent under an alternate 40/60 predictor split (${altDiff >= 0 ? '+' : ''}${altDiff} ${unitLabel}).`
      : `Caution: group mean difference flips direction under an alternate 40/60 split (${altDiff >= 0 ? '+' : ''}${altDiff} ${unitLabel}), indicating sensitivity to cut-point placement.`;
  }

  return {
    method: useTertiles
      ? 'Quantile-tertile distribution comparison (Q1 vs Q2 vs Q3)'
      : 'Median-split distribution comparison (<= median vs > median)',
    buckets,
    meanDifferenceExtremeBuckets: meanDiff,
    medianDifferenceExtremeBuckets: medianDiff,
    alternateThresholdShiftNote,
    arbitraryThresholdWarning:
      'Quantile cut points divide the athlete’s recorded sample evenly and do not represent universal physiological thresholds.',
  };
}

/**
 * Leave-one-out sensitivity diagnostic assessing whether an observed correlation depends on one outlier.
 */
export function computeLeaveOneOutSensitivity(
  points: Array<{ date: string; x: number; y: number }>
): OutlierRobustnessResult {
  const n = points.length;
  if (n < 5) {
    return {
      evaluated: false,
      sampleSize: n,
      fullPearsonR: null,
      minLooPearsonR: null,
      maxLooPearsonR: null,
      maxAbsDeltaR: null,
      mostInfluentialDate: null,
      mostInfluentialPointValue: null,
      directionFlipped: false,
      collapsedToNegligible: false,
      classification: 'not_evaluated',
      summary: `Leave-one-out influence check requires at least 5 aligned points (currently ${n}).`,
    };
  }

  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const fullStats = computePearsonCorrelationDetailed(xs, ys, 5);
  if (!fullStats) {
    return {
      evaluated: false,
      sampleSize: n,
      fullPearsonR: null,
      minLooPearsonR: null,
      maxLooPearsonR: null,
      maxAbsDeltaR: null,
      mostInfluentialDate: null,
      mostInfluentialPointValue: null,
      directionFlipped: false,
      collapsedToNegligible: false,
      classification: 'not_evaluated',
      summary: 'Leave-one-out check skipped because predictor or outcome has zero variance.',
    };
  }

  const fullR = fullStats.r;
  let minR = fullR;
  let maxR = fullR;
  let maxDelta = 0;
  let infDate: string | null = null;
  let infPoint: { x: number; y: number } | null = null;
  let directionFlipped = false;
  let collapsedToNegligible = false;

  for (let i = 0; i < n; i++) {
    const subX = xs.filter((_, idx) => idx !== i);
    const subY = ys.filter((_, idx) => idx !== i);
    const subStats = computePearsonCorrelationDetailed(subX, subY, 4);
    if (!subStats) continue;
    const subR = subStats.r;
    if (subR < minR) minR = subR;
    if (subR > maxR) maxR = subR;
    const delta = Math.abs(subR - fullR);
    if (delta > maxDelta) {
      maxDelta = delta;
      infDate = points[i].date;
      infPoint = { x: points[i].x, y: points[i].y };
    }
    if (Math.abs(fullR) >= 0.25 && fullR * subR < 0) {
      directionFlipped = true;
    }
    if (Math.abs(fullR) >= 0.3 && Math.abs(subR) < 0.15) {
      collapsedToNegligible = true;
    }
  }

  maxDelta = roundTo(maxDelta, 4);
  let classification: OutlierRobustnessResult['classification'] = 'robust';
  if (directionFlipped || collapsedToNegligible) {
    classification = 'outlier_driven';
  } else if (maxDelta >= 0.2) {
    classification = 'moderately_sensitive';
  }

  const summary =
    classification === 'outlier_driven'
      ? `Outlier-sensitive: omitting ${infDate} changes Pearson r from ${fullR} (max LOO Δr = ${maxDelta}), collapsing or reversing the pattern. Do not delete valid match records silently.`
      : classification === 'moderately_sensitive'
        ? `Moderately sensitive to individual sessions (LOO range ${roundTo(minR, 3)}..${roundTo(maxR, 3)}; max Δr = ${maxDelta} at ${infDate}).`
        : `Stable under leave-one-out checks across n = ${n} points (LOO r range ${roundTo(minR, 3)}..${roundTo(maxR, 3)}; max Δr = ${maxDelta}).`;

  return {
    evaluated: true,
    sampleSize: n,
    fullPearsonR: fullR,
    minLooPearsonR: roundTo(minR, 4),
    maxLooPearsonR: roundTo(maxR, 4),
    maxAbsDeltaR: maxDelta,
    mostInfluentialDate: infDate,
    mostInfluentialPointValue: infPoint,
    directionFlipped,
    collapsedToNegligible,
    classification,
    summary,
  };
}

function solveLinearSystem(A: number[][], b: number[]): number[] | null {
  const n = A.length;
  if (n === 0 || b.length !== n) return null;
  const aug = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxVal = Math.abs(aug[col][col]);
    for (let r = col + 1; r < n; r++) {
      const c = Math.abs(aug[r][col]);
      if (c > maxVal) {
        maxVal = c;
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
      const f = aug[r][col] / pivot;
      for (let c = col; c <= n; c++) aug[r][c] -= f * aug[col][c];
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let sum = aug[i][n];
    for (let j = i + 1; j < n; j++) sum -= aug[i][j] * x[j];
    x[i] = sum / aug[i][i];
    if (!Number.isFinite(x[i])) return null;
  }
  return x;
}

/**
 * Constrained multivariable regression over aligned pre-outcome covariates with VIF collinearity checks.
 * Strictly suppressed below `max(10, 4 * p)` complete rows or zero-variance columns.
 */
export function solveMultivariableRegression(params: {
  targetMetricId: string;
  targetLabel: string;
  contextLabel: string;
  yValues: number[];
  predictors: Array<{ variableId: string; label: string; values: number[] }>;
}): MultivariableAnalysisResult {
  const { targetMetricId, targetLabel, contextLabel, yValues, predictors } = params;
  const p = predictors.length;
  const n = yValues.length;
  const minRequired = Math.max(10, p * 4);

  if (p < 2 || n < minRequired) {
    return {
      evaluated: false,
      targetMetricId,
      targetLabel,
      contextLabel,
      sampleSize: n,
      predictorCount: p,
      method: 'suppressed',
      ridgeLambda: 0,
      rSquared: null,
      adjustedRSquared: null,
      rmse: null,
      maxVif: null,
      coefficients: [],
      blockReason: `Multivariable regression requires at least ${minRequired} complete observations for ${p} covariates (currently ${n}).`,
      summary: `Suppressed (${n}/${minRequired} complete matched rows); simpler descriptive/bivariate checks retained.`,
      limitations: ['Observational covariates cannot adjust for unrecorded confounders like opposition strength or match pressure.'],
    };
  }

  // Filter out near-constant predictors before fitting
  const meansX: number[] = [];
  const sdsX: number[] = [];
  const activePredictors: typeof predictors = [];
  for (const pred of predictors) {
    const vals = pred.values.slice(0, n);
    const mean = vals.reduce((s, v) => s + v, 0) / n;
    const sd = Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1));
    if (sd > 1e-6) {
      activePredictors.push(pred);
      meansX.push(mean);
      sdsX.push(sd);
    }
  }

  const pActive = activePredictors.length;
  if (pActive < 2) {
    return {
      evaluated: false,
      targetMetricId,
      targetLabel,
      contextLabel,
      sampleSize: n,
      predictorCount: pActive,
      method: 'suppressed',
      ridgeLambda: 0,
      rSquared: null,
      adjustedRSquared: null,
      rmse: null,
      maxVif: null,
      coefficients: [],
      blockReason: 'Fewer than 2 predictors had non-zero variation in the aligned sample.',
      summary: 'Multivariable adjustment suppressed due to constant covariates.',
      limitations: ['Zero-variance covariates omitted safely.'],
    };
  }

  const yMean = yValues.reduce((s, v) => s + v, 0) / n;
  const ySd = Math.sqrt(yValues.reduce((s, v) => s + (v - yMean) ** 2, 0) / (n - 1));
  if (ySd <= 1e-9) {
    return {
      evaluated: false,
      targetMetricId,
      targetLabel,
      contextLabel,
      sampleSize: n,
      predictorCount: pActive,
      method: 'suppressed',
      ridgeLambda: 0,
      rSquared: null,
      adjustedRSquared: null,
      rmse: null,
      maxVif: null,
      coefficients: [],
      blockReason: 'Outcome variable has zero variance across aligned records.',
      summary: 'Multivariable fit suppressed due to constant outcome values.',
      limitations: ['Constant outcome yields undefined partial regression slopes.'],
    };
  }

  const Z: number[][] = Array.from({ length: n }, (_, i) =>
    activePredictors.map((pred, j) => (pred.values[i] - meansX[j]) / sdsX[j])
  );
  const yCentered = yValues.map((y) => y - yMean);

  // Check pairwise predictor collinearity / VIF
  const vifs: number[] = [];
  for (let j = 0; j < pActive; j++) {
    const targetCol = Z.map((row) => row[j]);
    const otherCols = Z.map((row) => row.filter((_, idx) => idx !== j));
    const k = otherCols[0].length;
    const AtA = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const Atb = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      for (let a = 0; a < k; a++) {
        Atb[a] += otherCols[i][a] * targetCol[i];
        for (let b = 0; b < k; b++) {
          AtA[a][b] += otherCols[i][a] * otherCols[i][b];
        }
      }
    }
    for (let a = 0; a < k; a++) AtA[a][a] += 1e-6;
    const wAux = solveLinearSystem(AtA, Atb);
    if (!wAux) {
      vifs.push(10);
      continue;
    }
    let sseAux = 0;
    let sstAux = 0;
    for (let i = 0; i < n; i++) {
      const predAux = otherCols[i].reduce((s, val, a) => s + val * wAux[a], 0);
      sseAux += (targetCol[i] - predAux) ** 2;
      sstAux += targetCol[i] ** 2;
    }
    const r2Aux = sstAux > 1e-12 ? Math.max(0, Math.min(0.99, 1 - sseAux / sstAux)) : 0;
    vifs.push(roundTo(1 / Math.max(0.01, 1 - r2Aux), 2));
  }

  const maxVif = Math.max(...vifs);
  const useRidge = maxVif >= 5 || n < pActive * 6;
  const ridgeLambda = useRidge ? 0.5 : 0;

  const ZtZ = Array.from({ length: pActive }, () => new Array<number>(pActive).fill(0));
  const Zty = new Array<number>(pActive).fill(0);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < pActive; a++) {
      Zty[a] += Z[i][a] * yCentered[i];
      for (let b = 0; b < pActive; b++) {
        ZtZ[a][b] += Z[i][a] * Z[i][b];
      }
    }
  }
  for (let a = 0; a < pActive; a++) ZtZ[a][a] += ridgeLambda;

  const betaZ = solveLinearSystem(ZtZ, Zty);
  if (!betaZ) {
    return {
      evaluated: false,
      targetMetricId,
      targetLabel,
      contextLabel,
      sampleSize: n,
      predictorCount: pActive,
      method: 'suppressed',
      ridgeLambda,
      rSquared: null,
      adjustedRSquared: null,
      rmse: null,
      maxVif,
      coefficients: [],
      blockReason: 'Singular predictor matrix prevented stable regression estimation.',
      summary: 'Multivariable model suppressed due to linear singularity.',
      limitations: ['Predictors are collinear in available sample.'],
    };
  }

  let sse = 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    const predCentered = Z[i].reduce((s, val, j) => s + val * betaZ[j], 0);
    sse += (yCentered[i] - predCentered) ** 2;
    sst += yCentered[i] ** 2;
  }
  const r2 = sst > 1e-12 ? Math.max(0, Math.min(1, 1 - sse / sst)) : 0;
  const adjR2 = n > pActive + 1 ? 1 - ((1 - r2) * (n - 1)) / (n - pActive - 1) : r2;
  const rmse = Math.sqrt(sse / n);

  const coefficients: MultivariableCoefficient[] = activePredictors.map((pred, j) => ({
    variableId: pred.variableId,
    label: pred.label,
    standardizedBeta: roundTo(betaZ[j] / ySd, 3),
    rawSlope: roundTo(betaZ[j] / sdsX[j], 4),
    vif: vifs[j],
  }));

  return {
    evaluated: true,
    targetMetricId,
    targetLabel,
    contextLabel,
    sampleSize: n,
    predictorCount: pActive,
    method: useRidge ? 'ridge_l2_stabilized' : 'ols_standardized',
    ridgeLambda,
    rSquared: roundTo(r2, 4),
    adjustedRSquared: roundTo(adjR2, 4),
    rmse: roundTo(rmse, 3),
    maxVif: roundTo(maxVif, 2),
    coefficients,
    blockReason: null,
    summary: `Adjusted ${useRidge ? 'L2-stabilized ' : 'OLS '}model over n = ${n} (${contextLabel}) explains R² = ${roundTo(
      r2,
      3
    )} (adj. R² = ${roundTo(adjR2, 3)}); partial slopes reflect co-variation rather than causal effect.`,
    limitations: [
      'Partial regression adjusts only for the included recorded predictors and matched context; unrecorded confounders remain.',
      useRidge
        ? `Light L2 Ridge stabilization (lambda=${ridgeLambda}) applied for sample/collinearity stability.`
        : 'Standard OLS fit satisfied VIF < 5 and observation-per-predictor bounds.',
    ],
  };
}

export {
  computePearsonCorrelationDetailed,
  computeSimpleLinearRegression,
  computeSpearmanCorrelationDetailed,
  twoTailedPValueFromR,
};
