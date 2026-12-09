/**
 * ELEVN Personal Baseline Engine
 * 
 * Computes statistical baselines for all athlete metrics using:
 * Mean, Median, Standard Deviation, Percentiles (P25, P75), EWMA
 */

// ─── Types ──────────────────────────────────────────────────────────────────

export interface BaselineResult {
  metric: string;
  window: string;
  mean: number;
  median: number;
  stdDev: number;
  p25: number;
  p75: number;
  ewma: number;
  sampleCount: number;
}

export interface DeviationResult {
  current: number;
  baselineMean: number;
  absoluteDeviation: number;
  percentDeviation: number;
  zScore: number;
  classification: DeviationClass;
}

export type DeviationClass =
  | 'significantly_above'
  | 'above'
  | 'within'
  | 'below'
  | 'significantly_below';

// ─── EWMA Alpha Values ─────────────────────────────────────────────────────

const EWMA_ALPHA: Record<string, number> = {
  '7d': 0.3,
  '14d': 0.15,
  '28d': 0.07,
  'all': 0.05,
};

// ─── Core Calculations ──────────────────────────────────────────────────────

/**
 * Compute a complete baseline from a set of values
 */
export function computeBaseline(values: number[], metric: string, window: string): BaselineResult {
  if (values.length === 0) {
    return {
      metric, window,
      mean: 0, median: 0, stdDev: 0, p25: 0, p75: 0, ewma: 0,
      sampleCount: 0,
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const mean = values.reduce((s, v) => s + v, 0) / n;

  return {
    metric,
    window,
    mean: round(mean),
    median: round(percentile(sorted, 50)),
    stdDev: round(standardDeviation(values, mean)),
    p25: round(percentile(sorted, 25)),
    p75: round(percentile(sorted, 75)),
    ewma: round(computeEWMA(values, EWMA_ALPHA[window] || 0.1)),
    sampleCount: n,
  };
}

/**
 * Compute deviation of a current value from a baseline
 */
export function computeDeviation(current: number, baseline: BaselineResult): DeviationResult {
  const absoluteDeviation = current - baseline.mean;
  const percentDeviation = baseline.mean !== 0
    ? ((current - baseline.mean) / Math.abs(baseline.mean)) * 100
    : 0;
  const zScore = baseline.stdDev > 0
    ? (current - baseline.mean) / baseline.stdDev
    : 0;

  return {
    current,
    baselineMean: baseline.mean,
    absoluteDeviation: round(absoluteDeviation),
    percentDeviation: round(percentDeviation),
    zScore: round(zScore),
    classification: classifyDeviation(zScore),
  };
}

/**
 * Classify deviation based on z-score
 */
export function classifyDeviation(zScore: number): DeviationClass {
  if (zScore > 2.0) return 'significantly_above';
  if (zScore > 1.0) return 'above';
  if (zScore >= -1.0) return 'within';
  if (zScore >= -2.0) return 'below';
  return 'significantly_below';
}

/**
 * Exponentially Weighted Moving Average
 * More recent values have higher weight
 */
export function computeEWMA(values: number[], alpha: number): number {
  if (values.length === 0) return 0;
  
  let ewma = values[values.length - 1]; // Start from oldest (end of reversed array)
  // Process from oldest to newest
  for (let i = values.length - 2; i >= 0; i--) {
    ewma = alpha * values[i] + (1 - alpha) * ewma;
  }
  return ewma;
}

// ─── Statistical Helpers ────────────────────────────────────────────────────

function standardDeviation(values: number[], mean: number): number {
  if (values.length < 2) return 0;
  const variance = values.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  
  const index = (p / 100) * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  
  if (lower === upper) return sorted[lower];
  
  const fraction = index - lower;
  return sorted[lower] + fraction * (sorted[upper] - sorted[lower]);
}

function round(value: number, decimals: number = 2): number {
  return Number(value.toFixed(decimals));
}

// ─── Deviation Formatting ───────────────────────────────────────────────────

export function formatDeviation(deviation: DeviationResult): string {
  const sign = deviation.percentDeviation >= 0 ? '+' : '';
  return `${sign}${deviation.percentDeviation.toFixed(1)}%`;
}

export function deviationLabel(classification: DeviationClass): string {
  switch (classification) {
    case 'significantly_above': return 'Significantly above baseline';
    case 'above': return 'Above baseline';
    case 'within': return 'Within baseline';
    case 'below': return 'Below baseline';
    case 'significantly_below': return 'Significantly below baseline';
  }
}
