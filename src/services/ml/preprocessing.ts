import { roundTo } from '@/services/analytics/utils';
import type { MLDatasetRow, MLPreprocessingSpec, MLScalingMethod } from './types';

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Fits feature scaling & train-median imputation strictly on the training slice.
 * Never consumes validation, test, or future rows.
 * Never substitutes unmeasured values with zero unless the true median is zero.
 */
export function fitNumericPreprocessor(
  trainRows: MLDatasetRow[],
  featureKeys: string[],
  scalingMethod: MLScalingMethod = 'zscore'
): MLPreprocessingSpec {
  const statsByFeature: MLPreprocessingSpec['statsByFeature'] = {};

  for (const key of featureKeys) {
    const valid = trainRows
      .map((r) => r.features[key])
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

    const missingCount = trainRows.length - valid.length;
    const missingRateTrain = trainRows.length > 0 ? roundTo(missingCount / trainRows.length, 4) : 1;

    if (valid.length === 0) {
      statsByFeature[key] = {
        mean: 0,
        stdDev: 0,
        median: 0,
        iqr: 0,
        min: 0,
        max: 0,
        missingRateTrain,
      };
      continue;
    }

    const sorted = [...valid].sort((a, b) => a - b);
    const mean = valid.reduce((s, v) => s + v, 0) / valid.length;
    const variance =
      valid.length > 1
        ? valid.reduce((s, v) => s + (v - mean) ** 2, 0) / valid.length
        : 0;
    const stdDev = Math.sqrt(variance);
    const median = percentileSorted(sorted, 50);
    const p25 = percentileSorted(sorted, 25);
    const p75 = percentileSorted(sorted, 75);

    statsByFeature[key] = {
      mean: roundTo(mean, 6),
      stdDev: roundTo(stdDev, 6),
      median: roundTo(median, 6),
      iqr: roundTo(p75 - p25, 6),
      min: sorted[0],
      max: sorted[sorted.length - 1],
      missingRateTrain,
    };
  }

  return {
    scalingMethod,
    featureKeys,
    trainSampleCount: trainRows.length,
    statsByFeature,
  };
}

export interface TransformedFeatureRow {
  row: MLDatasetRow;
  activeFeatureKeys: string[];
  vector: number[];
}

/**
 * Applies previously fitted training statistics to rows without refitting or leaking evaluation stats.
 * Drops features that have zero train variance or > 65% missingness in training slice.
 */
export function transformWithPreprocessor(
  rows: MLDatasetRow[],
  spec: MLPreprocessingSpec
): TransformedFeatureRow[] {
  const activeFeatureKeys = spec.featureKeys.filter((k) => {
    const st = spec.statsByFeature[k];
    if (!st) return false;
    if (st.missingRateTrain > 0.65) return false;
    if (spec.scalingMethod === 'zscore') return st.stdDev > 1e-6;
    if (spec.scalingMethod === 'minmax') return st.max - st.min > 1e-6;
    return st.iqr > 1e-6 || st.stdDev > 1e-6;
  });

  return rows.map((row) => {
    const vec = activeFeatureKeys.map((k) => {
      const st = spec.statsByFeature[k];
      const raw = row.features[k];
      const imputed = typeof raw === 'number' && Number.isFinite(raw) ? raw : st.median;

      if (spec.scalingMethod === 'minmax') {
        return (imputed - st.min) / (st.max - st.min);
      }
      if (spec.scalingMethod === 'robust_iqr') {
        const denom = st.iqr > 1e-6 ? st.iqr : st.stdDev > 1e-6 ? st.stdDev : 1;
        return (imputed - st.median) / denom;
      }
      return (imputed - st.mean) / st.stdDev;
    });

    return { row, activeFeatureKeys, vector: vec };
  });
}
