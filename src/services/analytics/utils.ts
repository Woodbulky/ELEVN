import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type Database from 'better-sqlite3';
import { getDb, schema } from '@/lib/db';
import {
  DEMO_ATHLETE_ID,
  assertAnalyticsDataClass,
  getActiveScope,
} from '@/lib/environment';
import type { DataClass, EnvironmentMode } from '@/types';

export type AnalyticsDb = BetterSQLite3Database<typeof schema> | ReturnType<typeof getDb>;

export interface MetricSummary {
  count: number;
  mean: number | null;
  median: number | null;
  stdDev: number | null;
  iqr: number | null;
  min: number | null;
  max: number | null;
  latest: number | null;
}

export interface AnalyticsScopeParams {
  athleteId?: string;
  dataClass?: DataClass;
  env?: EnvironmentMode;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}

export interface ResolvedAnalyticsContext {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  db: AnalyticsDb;
}

export function roundTo(value: number, decimals = 2): number {
  return Number(value.toFixed(decimals));
}

export function meanOrNull(values: (number | null | undefined)[], decimals = 2): number | null {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  if (valid.length === 0) return null;
  return roundTo(valid.reduce((s, v) => s + v, 0) / valid.length, decimals);
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

/**
 * Computes statistical summary strictly from recorded (non-null) numeric entries.
 * Never substitutes zero for absent entries. Expects chronological or newest-first input:
 * pass latestValue explicitly when chronology differs.
 */
export function summarizeSeries(
  values: (number | null | undefined)[],
  latestValue: number | null = null,
  decimals = 2
): MetricSummary {
  const valid = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const count = valid.length;
  if (count === 0) {
    return {
      count: 0,
      mean: null,
      median: null,
      stdDev: null,
      iqr: null,
      min: null,
      max: null,
      latest: null,
    };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const mean = valid.reduce((s, v) => s + v, 0) / count;
  const median = percentileSorted(sorted, 50);
  const p25 = percentileSorted(sorted, 25);
  const p75 = percentileSorted(sorted, 75);
  const variance = count > 1
    ? valid.reduce((sum, v) => sum + (v - mean) ** 2, 0) / count
    : null;

  return {
    count,
    mean: roundTo(mean, decimals),
    median: roundTo(median, decimals),
    stdDev: variance !== null ? roundTo(Math.sqrt(variance), decimals) : null,
    iqr: count > 1 ? roundTo(p75 - p25, decimals) : null,
    min: roundTo(sorted[0], decimals),
    max: roundTo(sorted[count - 1], decimals),
    latest: latestValue != null && Number.isFinite(latestValue)
      ? roundTo(latestValue, decimals)
      : roundTo(valid[valid.length - 1], decimals),
  };
}

/**
 * Pearson correlation coefficient across paired measurements (requires n >= 5 and non-zero variance).
 */
export function computePearsonCorrelation(
  pairs: { x: number; y: number }[],
  minSamples = 5
): { r: number; sampleSize: number } | null {
  if (pairs.length < minSamples) return null;
  const n = pairs.length;
  const meanX = pairs.reduce((s, p) => s + p.x, 0) / n;
  const meanY = pairs.reduce((s, p) => s + p.y, 0) / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (const p of pairs) {
    const dx = p.x - meanX;
    const dy = p.y - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX <= 0 || varY <= 0) return null;
  return {
    r: roundTo(cov / Math.sqrt(varX * varY), 3),
    sampleSize: n,
  };
}

export function todayIsoDate(referenceDate?: string): string {
  return referenceDate || new Date().toISOString().split('T')[0];
}

export function subtractDaysIso(referenceDate: string, days: number): string {
  const d = new Date(`${referenceDate}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().split('T')[0];
}

export function filterByDateWindow<T extends { date: string }>(
  records: T[],
  referenceDate: string,
  windowDays?: number
): T[] {
  const minDate = windowDays && windowDays > 0
    ? subtractDaysIso(referenceDate, windowDays - 1)
    : null;

  return records.filter(r => {
    if (r.date > referenceDate) return false;
    if (minDate && r.date < minDate) return false;
    return true;
  });
}

export function sortChronologicalAsc<T extends { date: string }>(records: T[]): T[] {
  return [...records].sort((a, b) => a.date.localeCompare(b.date));
}

export function computeHalfSplitTrend(
  chronologicalValues: number[],
  tolerance: number,
  lowerIsBetter = false
): 'improving' | 'stable' | 'declining' | 'insufficient_data' {
  if (chronologicalValues.length < 4) return 'insufficient_data';
  const mid = Math.floor(chronologicalValues.length / 2);
  const earlier = chronologicalValues.slice(0, mid);
  const recent = chronologicalValues.slice(mid);
  const earlierMean = earlier.reduce((s, v) => s + v, 0) / earlier.length;
  const recentMean = recent.reduce((s, v) => s + v, 0) / recent.length;
  const diff = recentMean - earlierMean;

  if (Math.abs(diff) <= tolerance) return 'stable';
  if (lowerIsBetter) {
    return diff < 0 ? 'improving' : 'declining';
  }
  return diff > 0 ? 'improving' : 'declining';
}

export async function resolveAnalyticsContext(
  params?: AnalyticsScopeParams
): Promise<ResolvedAnalyticsContext> {
  let athleteId = params?.athleteId;
  let dataClass = params?.dataClass;

  // Enforce authenticated scope whenever caller did not supply explicit trusted (athleteId, dataClass)
  if (!athleteId || !dataClass) {
    const scope = await getActiveScope();
    if (params?.env === 'demo') {
      dataClass = 'DEMO';
      athleteId = athleteId || DEMO_ATHLETE_ID;
    } else if (params?.env === 'real') {
      dataClass = 'REAL';
      athleteId = athleteId || scope.userRealAthleteId;
    } else {
      dataClass = dataClass || scope.dataClass;
      athleteId = athleteId || (dataClass === 'DEMO' ? DEMO_ATHLETE_ID : scope.userRealAthleteId);
    }
  }

  assertAnalyticsDataClass(dataClass);

  const db = (params?.db
    ? params.db
    : params?.sqlite
      ? drizzle(params.sqlite, { schema })
      : getDb()) as BetterSQLite3Database<typeof schema>;

  return { athleteId, dataClass, db };
}
