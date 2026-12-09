import { roundTo } from './utils';

// ─── Types ──────────────────────────────────────────────────────────────────

export type CorrelationStrength = 'negligible' | 'weak' | 'moderate' | 'strong' | 'very_strong';
export type RelationshipDirection = 'positive' | 'negative' | 'none';

export interface CorrelationStats {
  r: number;
  pValue: number | null;
  sampleSize: number;
  strength: CorrelationStrength;
  direction: RelationshipDirection;
}

export interface LinearRegressionResult {
  slope: number;
  intercept: number;
  rSquared: number;
  residualStdError: number | null;
  sampleSize: number;
  xMean: number;
  yMean: number;
  xMin: number;
  xMax: number;
  predictedAtMinX: number;
  predictedAtMaxX: number;
}

export interface BivariateStatistics {
  sampleSize: number;
  pearson: CorrelationStats | null;
  spearman: CorrelationStats | null;
  regression: LinearRegressionResult | null;
}

// ─── Mathematical Primitives (Deterministic, Zero External Deps) ─────────────

function logGamma(z: number): number {
  const coefficients = [
    76.18009172947146,
    -86.50532032941677,
    24.01409824083091,
    -1.231739572450155,
    0.1208650973866179e-2,
    -0.5395239384953e-5,
  ];
  const x = z;
  let y = z;
  let tmp = x + 5.5;
  tmp -= (x + 0.5) * Math.log(tmp);
  let ser = 1.000000000190015;
  for (let j = 0; j < coefficients.length; j++) {
    y += 1;
    ser += coefficients[j] / y;
  }
  return -tmp + Math.log((2.5066282746310005 * ser) / x);
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3.0e-11;
  const FPMIN = 1.0e-30;

  const qab = a + b;
  const qap = a + 1.0;
  const qam = a - 1.0;
  let c = 1.0;
  let d = 1.0 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1.0 / d;
  let h = d;

  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1.0 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1.0 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1.0 / d;
    h *= d * c;

    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1.0 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1.0 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1.0 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1.0) < EPS) break;
  }
  return h;
}

function regularizedIncompleteBeta(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  );
  if (x < (a + 1) / (a + b + 2)) {
    return (bt * betacf(a, b, x)) / a;
  }
  return 1.0 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * Exact two-tailed p-value from correlation coefficient r with df = n - 2.
 */
export function twoTailedPValueFromR(r: number, sampleSize: number): number | null {
  if (sampleSize < 3 || !Number.isFinite(r)) return null;
  const absR = Math.abs(r);
  if (absR >= 1 - 1e-12) return 0;
  if (absR <= 1e-12) return 1;
  const df = sampleSize - 2;
  const t2 = (df * absR * absR) / (1 - absR * absR);
  const x = df / (df + t2);
  const p = regularizedIncompleteBeta(df / 2, 0.5, x);
  return roundTo(Math.max(0, Math.min(1, p)), 4);
}

export function classifyCorrelationStrength(r: number): CorrelationStrength {
  const abs = Math.abs(r);
  if (abs >= 0.8) return 'very_strong';
  if (abs >= 0.6) return 'strong';
  if (abs >= 0.4) return 'moderate';
  if (abs >= 0.2) return 'weak';
  return 'negligible';
}

export function classifyDirection(r: number): RelationshipDirection {
  if (r > 0.05) return 'positive';
  if (r < -0.05) return 'negative';
  return 'none';
}

/**
 * Computes fractional 1-based ranks handling tied values cleanly via mid-ranks.
 */
export function rankWithTies(values: number[]): number[] {
  const n = values.length;
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(n);

  let idx = 0;
  while (idx < n) {
    let end = idx + 1;
    while (end < n && indexed[end].v === indexed[idx].v) {
      end++;
    }
    const avgRank = (idx + 1 + end) / 2;
    for (let k = idx; k < end; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    idx = end;
  }
  return ranks;
}

// ─── Pearson Correlation ────────────────────────────────────────────────────

export function computePearsonCorrelationDetailed(
  xValues: number[],
  yValues: number[],
  minSampleSize = 5
): CorrelationStats | null {
  const n = Math.min(xValues.length, yValues.length);
  if (n < minSampleSize || n < 3) return null;

  const xs = xValues.slice(0, n);
  const ys = yValues.slice(0, n);
  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = ys.reduce((s, v) => s + v, 0) / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 1e-12 || varY <= 1e-12) return null;

  const rawR = cov / Math.sqrt(varX * varY);
  const clampedR = Math.max(-1, Math.min(1, rawR));
  const r = roundTo(clampedR, 4);

  return {
    r,
    pValue: twoTailedPValueFromR(clampedR, n),
    sampleSize: n,
    strength: classifyCorrelationStrength(clampedR),
    direction: classifyDirection(clampedR),
  };
}

// ─── Spearman Rank Correlation ──────────────────────────────────────────────

export function computeSpearmanCorrelationDetailed(
  xValues: number[],
  yValues: number[],
  minSampleSize = 5
): CorrelationStats | null {
  const n = Math.min(xValues.length, yValues.length);
  if (n < minSampleSize || n < 3) return null;

  const rankedX = rankWithTies(xValues.slice(0, n));
  const rankedY = rankWithTies(yValues.slice(0, n));
  return computePearsonCorrelationDetailed(rankedX, rankedY, minSampleSize);
}

// ─── Simple Linear Regression (OLS) ─────────────────────────────────────────

export function computeSimpleLinearRegression(
  xValues: number[],
  yValues: number[],
  minSampleSize = 5
): LinearRegressionResult | null {
  const n = Math.min(xValues.length, yValues.length);
  if (n < minSampleSize || n < 3) return null;

  const xs = xValues.slice(0, n);
  const ys = yValues.slice(0, n);
  const xMeanRaw = xs.reduce((s, v) => s + v, 0) / n;
  const yMeanRaw = ys.reduce((s, v) => s + v, 0) / n;

  let sxx = 0;
  let sxy = 0;
  let sst = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - xMeanRaw;
    const dy = ys[i] - yMeanRaw;
    sxx += dx * dx;
    sxy += dx * dy;
    sst += dy * dy;
  }

  if (sxx <= 1e-12) return null;

  const slopeRaw = sxy / sxx;
  const interceptRaw = yMeanRaw - slopeRaw * xMeanRaw;

  let sse = 0;
  for (let i = 0; i < n; i++) {
    const pred = interceptRaw + slopeRaw * xs[i];
    const resid = ys[i] - pred;
    sse += resid * resid;
  }

  const rSquaredRaw = sst > 1e-12 ? Math.max(0, Math.min(1, 1 - sse / sst)) : 0;
  const rse = n > 2 ? Math.sqrt(sse / (n - 2)) : null;

  const xMin = Math.min(...xs);
  const xMax = Math.max(...xs);

  return {
    slope: roundTo(slopeRaw, 4),
    intercept: roundTo(interceptRaw, 3),
    rSquared: roundTo(rSquaredRaw, 4),
    residualStdError: rse !== null ? roundTo(rse, 3) : null,
    sampleSize: n,
    xMean: roundTo(xMeanRaw, 3),
    yMean: roundTo(yMeanRaw, 3),
    xMin: roundTo(xMin, 3),
    xMax: roundTo(xMax, 3),
    predictedAtMinX: roundTo(interceptRaw + slopeRaw * xMin, 2),
    predictedAtMaxX: roundTo(interceptRaw + slopeRaw * xMax, 2),
  };
}

export function computeBivariateStatistics(
  pairs: { x: number; y: number }[],
  minSampleSize = 5
): BivariateStatistics {
  const xs = pairs.map(p => p.x);
  const ys = pairs.map(p => p.y);

  return {
    sampleSize: pairs.length,
    pearson: computePearsonCorrelationDetailed(xs, ys, minSampleSize),
    spearman: computeSpearmanCorrelationDetailed(xs, ys, minSampleSize),
    regression: computeSimpleLinearRegression(xs, ys, minSampleSize),
  };
}
