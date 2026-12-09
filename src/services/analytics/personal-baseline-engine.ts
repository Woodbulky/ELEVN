import { and, eq, like } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { classifySqliteError } from '@/lib/errors/normalize';
import type { DeviationClass } from '@/engines/personal-baseline';
import { classifyDeviation } from '@/engines/personal-baseline';
import { oversToBalls } from '@/engines/cricket-metrics';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  FieldingPerformance,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import { CRICKET_ACTIVITY_TYPES, PHYSICAL_ACTIVITY_TYPES, type DataClass } from '@/types';
import {
  buildCricketContextIdentity,
  type CricketContextFilter,
  type CricketContextIdentity,
} from './cricket-performance';
import { extractExerciseEntries } from './athletic-development';
import {
  type AnalyticsDb,
  type AnalyticsScopeParams,
  resolveAnalyticsContext,
  roundTo,
  sortChronologicalAsc,
  subtractDaysIso,
  todayIsoDate,
} from './utils';
import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';

// ─── Core Types ──────────────────────────────────────────────────────────────

export type BaselineDomain = 'cricket' | 'athletic' | 'recovery';
export type BaselineWindow = '7d' | '14d' | '28d' | 'all';
export type MetricPolarity = 'higher_is_better' | 'lower_is_better' | 'neutral';
export type BaselineSufficiency = 'insufficient' | 'emerging' | 'moderate' | 'strong';
export type RawTrendDirection = 'increasing' | 'stable' | 'decreasing' | 'insufficient_data';
export type TrendDirection =
  | 'improving'
  | 'stable'
  | 'declining'
  | 'neutral_change'
  | 'insufficient_data';

export interface DatedObservation {
  date: string;
  value: number;
}

export interface PercentileDistribution {
  p10: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p90: number | null;
}

export interface WindowBaselineResult {
  metric: string;
  label: string;
  domain: BaselineDomain;
  unit: string;
  polarity: MetricPolarity;
  contextSignature?: string;
  contextLabel?: string;
  window: BaselineWindow;
  windowDays: number | null;
  periodStart: string;
  periodEnd: string;
  observationEarliestDate: string | null;
  observationLatestDate: string | null;
  sampleSize: number;
  minSamplesRequired: number;
  sufficient: boolean;
  sufficiency: BaselineSufficiency;
  sufficiencyMessage: string;
  // Core statistical measures
  mean: number | null;
  median: number | null;
  rollingAverage: number | null;
  rollingWindowSize: number;
  stdDev: number | null;
  ewma: number | null;
  ewmaAlpha: number;
  percentiles: PercentileDistribution;
  // Latest observation & percentage deviation against baseline
  currentValue: number | null;
  currentDate: string | null;
  currentPercentile: number | null;
  absoluteDeviation: number | null;
  percentDeviation: number | null;
  zScore: number | null;
  deviationClassification: DeviationClass | null;
  // Trend analysis
  rawTrend: RawTrendDirection;
  trendDirection: TrendDirection;
}

export interface MultiWindowMetricBaseline {
  metric: string;
  label: string;
  domain: BaselineDomain;
  unit: string;
  polarity: MetricPolarity;
  windows: Record<BaselineWindow, WindowBaselineResult>;
}

export interface ContextCricketBaselines {
  context: CricketContextIdentity;
  matchCount: number;
  batting: MultiWindowMetricBaseline[];
  bowling: MultiWindowMetricBaseline[];
  fielding: MultiWindowMetricBaseline[];
}

export interface PersonalBaselinesReport {
  domainScope: BaselineDomain | 'all';
  referenceDate: string;
  minSamplesRequired: number;
  cricket: {
    incompatibleContextsDetected: boolean;
    mixedBaselinesSuppressed: boolean;
    separationNotice: string;
    byContext: ContextCricketBaselines[];
  };
  athleticDevelopment: {
    strengthTraining: MultiWindowMetricBaseline[];
    running: MultiWindowMetricBaseline[];
    conditioning: MultiWindowMetricBaseline[];
    mobility: MultiWindowMetricBaseline[];
    physicalWorkload: MultiWindowMetricBaseline[];
  };
  recovery: {
    sleep: MultiWindowMetricBaseline[];
    energy: MultiWindowMetricBaseline[];
    fatigue: MultiWindowMetricBaseline[];
    soreness: MultiWindowMetricBaseline[];
    stress: MultiWindowMetricBaseline[];
  };
}

export interface FullBaselineDataset {
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  fieldingPerformances: FieldingPerformance[];
  physicalTraining: PhysicalTraining[];
  activitySessions: ActivitySession[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
}

// ─── Pure Statistical Primitives ─────────────────────────────────────────────

export const BASELINE_WINDOWS: readonly BaselineWindow[] = ['7d', '14d', '28d', 'all'] as const;

export const WINDOW_DAYS_MAP: Record<BaselineWindow, number | null> = {
  '7d': 7,
  '14d': 14,
  '28d': 28,
  'all': null,
};

// Standard EMA smoothing alpha = 2 / (N + 1)
export const EWMA_WINDOW_ALPHA: Record<BaselineWindow, number> = {
  '7d': 0.25,
  '14d': 0.1333,
  '28d': 0.069,
  'all': 0.1,
};

export function calculateMean(values: number[], decimals = 2): number | null {
  if (values.length === 0) return null;
  return roundTo(values.reduce((s, v) => s + v, 0) / values.length, decimals);
}

export function calculatePercentile(sortedValues: number[], p: number, decimals = 2): number | null {
  if (sortedValues.length === 0) return null;
  if (sortedValues.length === 1) return roundTo(sortedValues[0], decimals);
  const index = (p / 100) * (sortedValues.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  if (lower === upper) return roundTo(sortedValues[lower], decimals);
  const fraction = index - lower;
  return roundTo(sortedValues[lower] + fraction * (sortedValues[upper] - sortedValues[lower]), decimals);
}

export function calculatePercentileRank(sortedValues: number[], value: number): number | null {
  if (sortedValues.length === 0) return null;
  let below = 0;
  let equal = 0;
  for (const v of sortedValues) {
    if (v < value) below++;
    else if (v === value) equal++;
  }
  return roundTo(((below + 0.5 * equal) / sortedValues.length) * 100, 1);
}

export function calculateStdDev(values: number[], mean: number, decimals = 2): number | null {
  if (values.length < 2) return null;
  const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
  return roundTo(Math.sqrt(variance), decimals);
}

export function calculateChronologicalEWMA(
  chronologicalValues: number[],
  alpha: number,
  decimals = 2
): number | null {
  if (chronologicalValues.length === 0) return null;
  let ewma = chronologicalValues[0];
  for (let i = 1; i < chronologicalValues.length; i++) {
    ewma = alpha * chronologicalValues[i] + (1 - alpha) * ewma;
  }
  return roundTo(ewma, decimals);
}

export function calculateRollingAverage(
  chronologicalValues: number[],
  trailingCount = 5,
  decimals = 2
): number | null {
  if (chronologicalValues.length === 0) return null;
  const slice = chronologicalValues.slice(Math.max(0, chronologicalValues.length - trailingCount));
  return roundTo(slice.reduce((s, v) => s + v, 0) / slice.length, decimals);
}

export function calculateLinearSlope(chronologicalValues: number[]): number {
  const n = chronologicalValues.length;
  if (n < 2) return 0;
  const meanX = (n - 1) / 2;
  const meanY = chronologicalValues.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = i - meanX;
    num += dx * (chronologicalValues[i] - meanY);
    den += dx * dx;
  }
  return den > 0 ? num / den : 0;
}

export function detectTrendDirection(
  chronologicalValues: number[],
  mean: number,
  stdDev: number | null,
  polarity: MetricPolarity
): { rawTrend: RawTrendDirection; trendDirection: TrendDirection } {
  if (chronologicalValues.length < 3) {
    return { rawTrend: 'insufficient_data', trendDirection: 'insufficient_data' };
  }
  const slope = calculateLinearSlope(chronologicalValues);
  const totalSpanChange = slope * (chronologicalValues.length - 1);
  const deadband = Math.max(
    Math.abs(mean) * 0.05,
    stdDev != null && stdDev > 0 ? stdDev * 0.35 : 0.15
  );

  let rawTrend: RawTrendDirection = 'stable';
  if (totalSpanChange > deadband) rawTrend = 'increasing';
  else if (totalSpanChange < -deadband) rawTrend = 'decreasing';

  if (rawTrend === 'stable') {
    return { rawTrend, trendDirection: 'stable' };
  }
  if (polarity === 'neutral') {
    return { rawTrend, trendDirection: 'neutral_change' };
  }
  const improving =
    (polarity === 'higher_is_better' && rawTrend === 'increasing') ||
    (polarity === 'lower_is_better' && rawTrend === 'decreasing');

  return {
    rawTrend,
    trendDirection: improving ? 'improving' : 'declining',
  };
}

function classifySufficiency(sampleSize: number, minSamplesRequired: number): BaselineSufficiency {
  if (sampleSize < minSamplesRequired) return 'insufficient';
  if (sampleSize <= 5) return 'emerging';
  if (sampleSize <= 14) return 'moderate';
  return 'strong';
}

// ─── Core Windowed Baseline & Trend Computation ─────────────────────────────

export interface ComputeBaselineConfig {
  metric: string;
  label: string;
  domain: BaselineDomain;
  unit: string;
  polarity: MetricPolarity;
  observations: DatedObservation[];
  window: BaselineWindow;
  referenceDate?: string;
  minSamplesRequired?: number;
  rollingWindowSize?: number;
  contextSignature?: string;
  contextLabel?: string;
  decimals?: number;
}

export function computeWindowBaselineAndTrend(config: ComputeBaselineConfig): WindowBaselineResult {
  const referenceDate = todayIsoDate(config.referenceDate);
  const windowDays = WINDOW_DAYS_MAP[config.window];
  const minSamplesRequired = config.minSamplesRequired ?? 3;
  const rollingWindowSize = config.rollingWindowSize ?? 5;
  const decimals = config.decimals ?? 2;
  const alpha = EWMA_WINDOW_ALPHA[config.window];

  const validObs = sortChronologicalAsc(
    config.observations.filter(o => Number.isFinite(o.value) && o.date <= referenceDate)
  );

  const periodEnd = referenceDate;
  const windowObs =
    windowDays != null
      ? validObs.filter(o => o.date >= subtractDaysIso(referenceDate, windowDays - 1))
      : validObs;

  const periodStart =
    windowDays != null
      ? subtractDaysIso(referenceDate, windowDays - 1)
      : windowObs[0]?.date ?? referenceDate;

  const sampleSize = windowObs.length;
  const observationEarliestDate = windowObs[0]?.date ?? null;
  const observationLatestDate = windowObs[sampleSize - 1]?.date ?? null;
  const currentObs = sampleSize > 0 ? windowObs[sampleSize - 1] : null;
  const sufficiency = classifySufficiency(sampleSize, minSamplesRequired);
  const sufficient = sampleSize >= minSamplesRequired;

  if (!sufficient) {
    return {
      metric: config.metric,
      label: config.label,
      domain: config.domain,
      unit: config.unit,
      polarity: config.polarity,
      ...(config.contextSignature ? { contextSignature: config.contextSignature } : {}),
      ...(config.contextLabel ? { contextLabel: config.contextLabel } : {}),
      window: config.window,
      windowDays,
      periodStart,
      periodEnd,
      observationEarliestDate,
      observationLatestDate,
      sampleSize,
      minSamplesRequired,
      sufficient: false,
      sufficiency: 'insufficient',
      sufficiencyMessage:
        sampleSize === 0
          ? `No observations recorded in ${config.window} window (${periodStart} to ${periodEnd})`
          : `Only ${sampleSize} observation${sampleSize === 1 ? '' : 's'} in ${config.window} window (minimum ${minSamplesRequired} required)`,
      mean: null,
      median: null,
      rollingAverage: null,
      rollingWindowSize,
      stdDev: null,
      ewma: null,
      ewmaAlpha: alpha,
      percentiles: { p10: null, p25: null, p50: null, p75: null, p90: null },
      currentValue: currentObs ? roundTo(currentObs.value, decimals) : null,
      currentDate: currentObs?.date ?? null,
      currentPercentile: null,
      absoluteDeviation: null,
      percentDeviation: null,
      zScore: null,
      deviationClassification: null,
      rawTrend: 'insufficient_data',
      trendDirection: 'insufficient_data',
    };
  }

  const values = windowObs.map(o => o.value);
  const sorted = [...values].sort((a, b) => a - b);
  const rawMean = values.reduce((s, v) => s + v, 0) / sampleSize;
  const mean = roundTo(rawMean, decimals);
  const median = calculatePercentile(sorted, 50, decimals)!;
  const p10 = calculatePercentile(sorted, 10, decimals)!;
  const p25 = calculatePercentile(sorted, 25, decimals)!;
  const p75 = calculatePercentile(sorted, 75, decimals)!;
  const p90 = calculatePercentile(sorted, 90, decimals)!;
  const stdDev = calculateStdDev(values, rawMean, decimals);
  const rollingAverage = calculateRollingAverage(values, rollingWindowSize, decimals);
  const ewma = calculateChronologicalEWMA(values, alpha, decimals);

  const currentValue = roundTo(currentObs!.value, decimals);
  const currentPercentile = calculatePercentileRank(sorted, currentObs!.value);
  const absDevRaw = currentObs!.value - rawMean;
  const absoluteDeviation = roundTo(absDevRaw, decimals);
  const percentDeviation =
    rawMean !== 0
      ? roundTo((absDevRaw / Math.abs(rawMean)) * 100, 1)
      : currentObs!.value === 0
        ? 0
        : null;

  const varianceForZ = stdDev != null && stdDev > 0 ? Math.sqrt(values.reduce((s, v) => s + (v - rawMean) ** 2, 0) / sampleSize) : 0;
  const zScore = varianceForZ > 0 ? roundTo(absDevRaw / varianceForZ, 2) : null;
  const deviationClassification: DeviationClass =
    zScore != null
      ? classifyDeviation(zScore)
      : percentDeviation == null
        ? 'within'
        : percentDeviation > 15
          ? 'above'
          : percentDeviation < -15
            ? 'below'
            : 'within';

  const { rawTrend, trendDirection } = detectTrendDirection(values, rawMean, stdDev, config.polarity);

  return {
    metric: config.metric,
    label: config.label,
    domain: config.domain,
    unit: config.unit,
    polarity: config.polarity,
    ...(config.contextSignature ? { contextSignature: config.contextSignature } : {}),
    ...(config.contextLabel ? { contextLabel: config.contextLabel } : {}),
    window: config.window,
    windowDays,
    periodStart,
    periodEnd,
    observationEarliestDate,
    observationLatestDate,
    sampleSize,
    minSamplesRequired,
    sufficient: true,
    sufficiency,
    sufficiencyMessage: `${sampleSize} observations (${sufficiency} sample) from ${observationEarliestDate} to ${observationLatestDate}`,
    mean,
    median,
    rollingAverage,
    rollingWindowSize: Math.min(sampleSize, rollingWindowSize),
    stdDev,
    ewma,
    ewmaAlpha: alpha,
    percentiles: { p10, p25, p50: median, p75, p90 },
    currentValue,
    currentDate: currentObs!.date,
    currentPercentile,
    absoluteDeviation,
    percentDeviation,
    zScore,
    deviationClassification,
    rawTrend,
    trendDirection,
  };
}

export function computeMultiWindowBaseline(
  baseConfig: Omit<ComputeBaselineConfig, 'window'>
): MultiWindowMetricBaseline {
  const windows = {} as Record<BaselineWindow, WindowBaselineResult>;
  for (const w of BASELINE_WINDOWS) {
    windows[w] = computeWindowBaselineAndTrend({ ...baseConfig, window: w });
  }
  return {
    metric: baseConfig.metric,
    label: baseConfig.label,
    domain: baseConfig.domain,
    unit: baseConfig.unit,
    polarity: baseConfig.polarity,
    windows,
  };
}

// ─── Domain Series Extractors ────────────────────────────────────────────────

interface MetricSpec {
  metric: string;
  label: string;
  domain: BaselineDomain;
  unit: string;
  polarity: MetricPolarity;
  observations: DatedObservation[];
  contextSignature?: string;
  contextLabel?: string;
  decimals?: number;
}

function buildMetricGroup(
  specs: MetricSpec[],
  referenceDate: string,
  minSamplesRequired: number
): MultiWindowMetricBaseline[] {
  return specs.map(spec =>
    computeMultiWindowBaseline({
      ...spec,
      referenceDate,
      minSamplesRequired,
    })
  );
}

function extractCricketContextBaselines(
  dataset: FullBaselineDataset,
  referenceDate: string,
  minSamplesRequired: number,
  filter?: CricketContextFilter
): PersonalBaselinesReport['cricket'] {
  const matchContextMap = new Map<string, { context: CricketContextIdentity; matches: Match[]; matchIds: Set<string> }>();

  for (const m of dataset.matches) {
    if (m.date > referenceDate) continue;
    const ctx = buildCricketContextIdentity(m);
    if (filter?.contextSignature && ctx.contextSignature !== filter.contextSignature) continue;
    if (filter?.ballType && ctx.ballType !== filter.ballType.toUpperCase()) continue;
    if (filter?.matchEnvironment && ctx.matchEnvironment !== filter.matchEnvironment.toUpperCase()) continue;
    if (filter?.format && ctx.format !== filter.format.toUpperCase()) continue;
    if (filter?.pitchType && ctx.pitchType !== filter.pitchType.toUpperCase()) continue;
    if (filter?.matchOvers != null && ctx.matchOvers !== filter.matchOvers) continue;

    if (!matchContextMap.has(ctx.contextSignature)) {
      matchContextMap.set(ctx.contextSignature, { context: ctx, matches: [], matchIds: new Set() });
    }
    const bucket = matchContextMap.get(ctx.contextSignature)!;
    bucket.matches.push(m);
    bucket.matchIds.add(m.id);
  }

  const byContext: ContextCricketBaselines[] = Array.from(matchContextMap.values())
    .map(({ context, matches, matchIds }) => {
      const dateByMatch = new Map(matches.map(m => [m.id, m.date]));
      const suffix = `@${context.contextSignature}`;

      const validBat = dataset.battingPerformances.filter(
        b =>
          matchIds.has(b.matchId) &&
          b.dismissal !== 'Did Not Bat' &&
          !(b.runs === 0 && b.balls === 0 && b.dismissal === 'Not Out')
      );

      const batRunsObs: DatedObservation[] = validBat.map(b => ({
        date: b.date || dateByMatch.get(b.matchId) || '',
        value: b.runs,
      }));
      const batSrObs: DatedObservation[] = validBat
        .filter(b => b.balls > 0)
        .map(b => ({
          date: b.date || dateByMatch.get(b.matchId) || '',
          value: (b.runs / b.balls) * 100,
        }));
      const batBoundaryFreqObs: DatedObservation[] = validBat
        .filter(b => b.balls > 0)
        .map(b => ({
          date: b.date || dateByMatch.get(b.matchId) || '',
          value: (((b.fours || 0) + (b.sixes || 0)) / b.balls) * 100,
        }));

      const validBowl = dataset.bowlingPerformances.filter(
        bw => matchIds.has(bw.matchId) && oversToBalls(bw.overs) > 0
      );
      const bowlEconObs: DatedObservation[] = validBowl.map(bw => ({
        date: bw.date || dateByMatch.get(bw.matchId) || '',
        value: bw.runsConceded / (oversToBalls(bw.overs) / 6),
      }));
      const bowlSrObs: DatedObservation[] = validBowl
        .filter(bw => (bw.wickets || 0) > 0)
        .map(bw => ({
          date: bw.date || dateByMatch.get(bw.matchId) || '',
          value: oversToBalls(bw.overs) / (bw.wickets || 1),
        }));
      const bowlWicketsObs: DatedObservation[] = validBowl.map(bw => ({
        date: bw.date || dateByMatch.get(bw.matchId) || '',
        value: bw.wickets || 0,
      }));

      const validField = dataset.fieldingPerformances.filter(f => matchIds.has(f.matchId));
      const fieldCatchesObs: DatedObservation[] = validField.map(f => ({
        date: f.date || dateByMatch.get(f.matchId) || '',
        value: f.catches || 0,
      }));
      const fieldContribObs: DatedObservation[] = validField.map(f => ({
        date: f.date || dateByMatch.get(f.matchId) || '',
        value: (f.catches || 0) + (f.runOuts || 0) + (f.stumpings || 0),
      }));
      const fieldErrorsObs: DatedObservation[] = validField.map(f => ({
        date: f.date || dateByMatch.get(f.matchId) || '',
        value: f.errors || 0,
      }));

      const ctxMeta = {
        contextSignature: context.contextSignature,
        contextLabel: context.contextLabel,
      };

      return {
        context,
        matchCount: matches.length,
        batting: buildMetricGroup(
          [
            { metric: `cricket:batting_runs${suffix}`, label: 'Batting Runs', domain: 'cricket', unit: 'count', polarity: 'higher_is_better', observations: batRunsObs, decimals: 1, ...ctxMeta },
            { metric: `cricket:batting_strike_rate${suffix}`, label: 'Batting Strike Rate', domain: 'cricket', unit: 'runs_per_100_balls', polarity: 'higher_is_better', observations: batSrObs, ...ctxMeta },
            { metric: `cricket:batting_boundary_frequency_pct${suffix}`, label: 'Boundary Frequency (%)', domain: 'cricket', unit: 'percent_0_100', polarity: 'higher_is_better', observations: batBoundaryFreqObs, ...ctxMeta },
          ],
          referenceDate,
          minSamplesRequired
        ),
        bowling: buildMetricGroup(
          [
            { metric: `cricket:bowling_economy${suffix}`, label: 'Bowling Economy', domain: 'cricket', unit: 'runs_per_over', polarity: 'lower_is_better', observations: bowlEconObs, ...ctxMeta },
            { metric: `cricket:bowling_strike_rate${suffix}`, label: 'Bowling Strike Rate', domain: 'cricket', unit: 'count', polarity: 'lower_is_better', observations: bowlSrObs, decimals: 1, ...ctxMeta },
            { metric: `cricket:bowling_wickets${suffix}`, label: 'Bowling Wickets', domain: 'cricket', unit: 'count', polarity: 'higher_is_better', observations: bowlWicketsObs, ...ctxMeta },
          ],
          referenceDate,
          minSamplesRequired
        ),
        fielding: buildMetricGroup(
          [
            { metric: `cricket:fielding_catches${suffix}`, label: 'Fielding Catches', domain: 'cricket', unit: 'count', polarity: 'higher_is_better', observations: fieldCatchesObs, ...ctxMeta },
            { metric: `cricket:fielding_dismissal_contributions${suffix}`, label: 'Fielding Dismissals', domain: 'cricket', unit: 'count', polarity: 'higher_is_better', observations: fieldContribObs, ...ctxMeta },
            { metric: `cricket:fielding_errors${suffix}`, label: 'Fielding Errors', domain: 'cricket', unit: 'count', polarity: 'lower_is_better', observations: fieldErrorsObs, ...ctxMeta },
          ],
          referenceDate,
          minSamplesRequired
        ),
      };
    })
    .sort((a, b) => b.matchCount - a.matchCount);

  const incompatibleContextsDetected = byContext.length > 1;
  return {
    incompatibleContextsDetected,
    mixedBaselinesSuppressed: incompatibleContextsDetected,
    separationNotice:
      byContext.length === 0
        ? 'No matches found for cricket baseline calculation.'
        : byContext.length === 1
          ? `Cricket baselines isolated within single compatible context (${byContext[0].context.contextLabel}).`
          : `${byContext.length} incompatible cricket contexts separated; baselines are strictly isolated per context.`,
    byContext,
  };
}

function resolvePhysicalRowsForBaselines(dataset: FullBaselineDataset): PhysicalTraining[] {
  const seen = new Set<string>();
  const rows: PhysicalTraining[] = [];
  const physicalMods = new Set<string>([...PHYSICAL_ACTIVITY_TYPES, 'mobility', 'recovery']);
  const cricketMods = new Set<string>(CRICKET_ACTIVITY_TYPES);

  for (const p of dataset.physicalTraining) {
    if (p.sessionId) seen.add(p.sessionId);
    rows.push(p);
  }
  for (const a of dataset.activitySessions) {
    if (seen.has(a.id)) continue;
    const mod = a.activityType.toLowerCase();
    if (cricketMods.has(mod) || a.trainingDomain === 'CRICKET_SKILL') continue;
    if (a.trainingDomain === 'PHYSICAL' || a.trainingDomain === 'RECOVERY' || physicalMods.has(mod)) {
      rows.push({
        id: a.id,
        sessionId: a.id,
        athleteId: a.athleteId,
        goalId: null,
        date: a.date,
        modality: mod,
        durationMinutes: a.durationMinutes,
        intensity: a.intensity,
        rpe: a.rpe,
        distanceMeters: null,
        elevationGainMeters: null,
        avgHeartRateBpm: null,
        maxHeartRateBpm: null,
        activeCaloriesKcal: null,
        strainScore: null,
        setsCompleted: null,
        totalVolumeKg: null,
        notes: a.notes,
        source: a.source,
        dataClass: a.dataClass,
        measurementUnits: a.measurementUnits,
        recordStatus: a.recordStatus,
        externalId: a.externalId,
        sourceSyncedAt: a.sourceSyncedAt,
        sourceMetadata: a.sourceMetadata,
        recordedAt: a.recordedAt,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
      });
    }
  }
  return rows;
}

function extractAthleticBaselines(
  dataset: FullBaselineDataset,
  referenceDate: string,
  minSamplesRequired: number
): PersonalBaselinesReport['athleticDevelopment'] {
  const phys = resolvePhysicalRowsForBaselines(dataset).filter(p => p.date <= referenceDate);

  const gymRows = phys.filter(p => p.modality.toLowerCase() === 'gym');
  const gymDurationObs: DatedObservation[] = gymRows.map(g => ({ date: g.date, value: g.durationMinutes }));
  const gymVolumeObs: DatedObservation[] = [];
  for (const g of gymRows) {
    if (g.totalVolumeKg != null) {
      gymVolumeObs.push({ date: g.date, value: g.totalVolumeKg });
    } else {
      const parsed = extractExerciseEntries(g);
      const vols = parsed.map(e => e.volumeKg).filter((v): v is number => v != null);
      if (vols.length > 0) {
        gymVolumeObs.push({ date: g.date, value: roundTo(vols.reduce((a, b) => a + b, 0), 1) });
      }
    }
  }
  const gymLoadObs: DatedObservation[] = gymRows
    .filter(g => g.rpe != null)
    .map(g => ({ date: g.date, value: g.durationMinutes * g.rpe! }));

  const runRows = phys.filter(p => p.modality.toLowerCase() === 'running');
  const runDurObs: DatedObservation[] = runRows.map(r => ({ date: r.date, value: r.durationMinutes }));
  const runDistObs: DatedObservation[] = runRows
    .filter(r => r.distanceMeters != null && r.distanceMeters > 0)
    .map(r => ({ date: r.date, value: roundTo(r.distanceMeters! / 1000, 2) }));
  const runPaceObs: DatedObservation[] = runRows
    .filter(r => r.distanceMeters != null && r.distanceMeters > 0 && r.durationMinutes > 0)
    .map(r => ({ date: r.date, value: roundTo(r.durationMinutes / (r.distanceMeters! / 1000), 2) }));

  const condRows = phys.filter(p => p.modality.toLowerCase() === 'conditioning');
  const condDurObs: DatedObservation[] = condRows.map(c => ({ date: c.date, value: c.durationMinutes }));
  const condLoadObs: DatedObservation[] = condRows
    .filter(c => c.rpe != null)
    .map(c => ({ date: c.date, value: c.durationMinutes * c.rpe! }));

  const mobRows = phys.filter(p => p.modality.toLowerCase() === 'mobility');
  const mobDurObs: DatedObservation[] = mobRows.map(m => ({ date: m.date, value: m.durationMinutes }));
  const mobLoadObs: DatedObservation[] = mobRows
    .filter(m => m.rpe != null)
    .map(m => ({ date: m.date, value: m.durationMinutes * m.rpe! }));

  // Daily physical workload across rated physical sessions (one entry per active training day)
  const dailyLoadMap = new Map<string, number>();
  for (const p of phys) {
    if (p.rpe == null) continue;
    dailyLoadMap.set(p.date, (dailyLoadMap.get(p.date) ?? 0) + p.durationMinutes * p.rpe);
  }
  const dailyWorkloadObs: DatedObservation[] = Array.from(dailyLoadMap.entries()).map(([date, value]) => ({
    date,
    value,
  }));
  const allPhysDurObs: DatedObservation[] = phys.map(p => ({ date: p.date, value: p.durationMinutes }));
  const allPhysRpeObs: DatedObservation[] = phys
    .filter(p => p.rpe != null)
    .map(p => ({ date: p.date, value: p.rpe! }));

  return {
    strengthTraining: buildMetricGroup(
      [
        { metric: 'athletic:strength_duration_minutes', label: 'Strength Duration', domain: 'athletic', unit: 'minutes', polarity: 'higher_is_better', observations: gymDurationObs, decimals: 1 },
        { metric: 'athletic:strength_volume_kg', label: 'Strength Volume (kg)', domain: 'athletic', unit: 'kg', polarity: 'higher_is_better', observations: gymVolumeObs, decimals: 1 },
        { metric: 'athletic:strength_session_load', label: 'Strength Session Load', domain: 'athletic', unit: 'rpe_x_minutes', polarity: 'neutral', observations: gymLoadObs, decimals: 0 },
      ],
      referenceDate,
      minSamplesRequired
    ),
    running: buildMetricGroup(
      [
        { metric: 'athletic:running_duration_minutes', label: 'Running Duration', domain: 'athletic', unit: 'minutes', polarity: 'higher_is_better', observations: runDurObs, decimals: 1 },
        { metric: 'athletic:running_distance_km', label: 'Running Distance (km)', domain: 'athletic', unit: 'km', polarity: 'higher_is_better', observations: runDistObs, decimals: 2 },
        { metric: 'athletic:running_pace_min_per_km', label: 'Running Pace (min/km)', domain: 'athletic', unit: 'min_per_km', polarity: 'lower_is_better', observations: runPaceObs, decimals: 2 },
      ],
      referenceDate,
      minSamplesRequired
    ),
    conditioning: buildMetricGroup(
      [
        { metric: 'athletic:conditioning_duration_minutes', label: 'Conditioning Duration', domain: 'athletic', unit: 'minutes', polarity: 'neutral', observations: condDurObs, decimals: 1 },
        { metric: 'athletic:conditioning_session_load', label: 'Conditioning Session Load', domain: 'athletic', unit: 'rpe_x_minutes', polarity: 'neutral', observations: condLoadObs, decimals: 0 },
      ],
      referenceDate,
      minSamplesRequired
    ),
    mobility: buildMetricGroup(
      [
        { metric: 'athletic:mobility_duration_minutes', label: 'Mobility Duration', domain: 'athletic', unit: 'minutes', polarity: 'higher_is_better', observations: mobDurObs, decimals: 1 },
        { metric: 'athletic:mobility_session_load', label: 'Mobility Session Load', domain: 'athletic', unit: 'rpe_x_minutes', polarity: 'neutral', observations: mobLoadObs, decimals: 0 },
      ],
      referenceDate,
      minSamplesRequired
    ),
    physicalWorkload: buildMetricGroup(
      [
        { metric: 'athletic:physical_daily_load', label: 'Daily Physical Workload', domain: 'athletic', unit: 'rpe_x_minutes', polarity: 'neutral', observations: dailyWorkloadObs, decimals: 0 },
        { metric: 'athletic:physical_session_duration_minutes', label: 'Physical Session Duration', domain: 'athletic', unit: 'minutes', polarity: 'neutral', observations: allPhysDurObs, decimals: 1 },
        { metric: 'athletic:physical_session_rpe', label: 'Physical Session RPE', domain: 'athletic', unit: 'scale_1_10', polarity: 'neutral', observations: allPhysRpeObs, decimals: 1 },
      ],
      referenceDate,
      minSamplesRequired
    ),
  };
}

function extractRecoveryBaselines(
  dataset: FullBaselineDataset,
  referenceDate: string,
  minSamplesRequired: number
): PersonalBaselinesReport['recovery'] {
  const sleepDurObs: DatedObservation[] = dataset.sleepRecords
    .filter(s => s.date <= referenceDate)
    .map(s => ({ date: s.date, value: s.durationHours }));
  const sleepQualObs: DatedObservation[] = dataset.sleepRecords
    .filter(s => s.date <= referenceDate && s.quality != null)
    .map(s => ({ date: s.date, value: s.quality! }));

  const rec = dataset.recoveryRecords.filter(r => r.date <= referenceDate);
  const pickRec = (fn: (r: RecoveryRecord) => number | null): DatedObservation[] =>
    rec.filter(r => fn(r) != null).map(r => ({ date: r.date, value: fn(r)! }));

  return {
    sleep: buildMetricGroup(
      [
        { metric: 'recovery:sleep_duration_hours', label: 'Sleep Duration (hours)', domain: 'recovery', unit: 'hours', polarity: 'higher_is_better', observations: sleepDurObs, decimals: 2 },
        { metric: 'recovery:sleep_quality', label: 'Sleep Quality (1-5)', domain: 'recovery', unit: 'scale_1_5', polarity: 'higher_is_better', observations: sleepQualObs, decimals: 2 },
      ],
      referenceDate,
      minSamplesRequired
    ),
    energy: buildMetricGroup(
      [{ metric: 'recovery:energy', label: 'Energy Rating', domain: 'recovery', unit: 'scale_1_10', polarity: 'higher_is_better', observations: pickRec(r => r.energy), decimals: 1 }],
      referenceDate,
      minSamplesRequired
    ),
    fatigue: buildMetricGroup(
      [{ metric: 'recovery:fatigue', label: 'Fatigue Rating', domain: 'recovery', unit: 'scale_1_10', polarity: 'lower_is_better', observations: pickRec(r => r.fatigue), decimals: 1 }],
      referenceDate,
      minSamplesRequired
    ),
    soreness: buildMetricGroup(
      [{ metric: 'recovery:soreness', label: 'Soreness Rating', domain: 'recovery', unit: 'scale_1_10', polarity: 'lower_is_better', observations: pickRec(r => r.soreness), decimals: 1 }],
      referenceDate,
      minSamplesRequired
    ),
    stress: buildMetricGroup(
      [{ metric: 'recovery:stress', label: 'Stress Rating', domain: 'recovery', unit: 'scale_1_10', polarity: 'lower_is_better', observations: pickRec(r => r.stress), decimals: 1 }],
      referenceDate,
      minSamplesRequired
    ),
  };
}

// ─── Full Pure Baseline Engine Orchestrator ──────────────────────────────────

export function computeAllPersonalBaselines(
  dataset: FullBaselineDataset,
  options?: {
    referenceDate?: string;
    domain?: BaselineDomain | 'all';
    minSamplesRequired?: number;
    cricketFilter?: CricketContextFilter;
  }
): PersonalBaselinesReport {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const domainScope = options?.domain ?? 'all';
  const minSamplesRequired = options?.minSamplesRequired ?? 3;

  const cricket =
    domainScope === 'all' || domainScope === 'cricket'
      ? extractCricketContextBaselines(dataset, referenceDate, minSamplesRequired, options?.cricketFilter)
      : {
          incompatibleContextsDetected: false,
          mixedBaselinesSuppressed: false,
          separationNotice: 'Filtered out by domain parameter.',
          byContext: [],
        };

  const athleticDevelopment =
    domainScope === 'all' || domainScope === 'athletic'
      ? extractAthleticBaselines(dataset, referenceDate, minSamplesRequired)
      : {
          strengthTraining: [],
          running: [],
          conditioning: [],
          mobility: [],
          physicalWorkload: [],
        };

  const recovery =
    domainScope === 'all' || domainScope === 'recovery'
      ? extractRecoveryBaselines(dataset, referenceDate, minSamplesRequired)
      : {
          sleep: [],
          energy: [],
          fatigue: [],
          soreness: [],
          stress: [],
        };

  return {
    domainScope,
    referenceDate,
    minSamplesRequired,
    cricket,
    athleticDevelopment,
    recovery,
  };
}

// ─── DB Query & Recalculation Persistence ────────────────────────────────────

function loadDatasetFromDb(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: DataClass,
  domains: Set<BaselineDomain>,
  datasetCache?: ScopedDatasetCache
): FullBaselineDataset {
  const ds = datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);
  const needCricket = domains.has('cricket');
  const needAthletic = domains.has('athletic');
  const needRecovery = domains.has('recovery');

  return {
    matches: needCricket ? ds.matches() : [],
    battingPerformances: needCricket ? ds.battingPerformances() : [],
    bowlingPerformances: needCricket ? ds.bowlingPerformances() : [],
    fieldingPerformances: needCricket ? ds.fieldingPerformances() : [],
    physicalTraining: needAthletic ? ds.physicalTraining() : [],
    activitySessions: needAthletic ? ds.activitySessions() : [],
    sleepRecords: needRecovery ? ds.sleepRecords() : [],
    recoveryRecords: needRecovery ? ds.recoveryRecords() : [],
  };
}

export async function getPersonalBaselines(
  params?: AnalyticsScopeParams & {
    referenceDate?: string;
    domain?: BaselineDomain | 'all';
    minSamplesRequired?: number;
    cricketFilter?: CricketContextFilter;
    datasetCache?: ScopedDatasetCache;
  }
): Promise<{ athleteId: string; dataClass: DataClass; report: PersonalBaselinesReport }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const scopeDomain = params?.domain ?? 'all';
  const domainSet = new Set<BaselineDomain>(
    scopeDomain === 'all' ? ['cricket', 'athletic', 'recovery'] : [scopeDomain]
  );

  const dataset = loadDatasetFromDb(db, athleteId, dataClass, domainSet, params?.datasetCache);
  const report = computeAllPersonalBaselines(dataset, {
    referenceDate: params?.referenceDate,
    domain: scopeDomain,
    minSamplesRequired: params?.minSamplesRequired,
    cricketFilter: params?.cricketFilter,
  });

  logger.perf('analytics.baselines', timer(), {
    athleteId,
    dataClass,
    domain: scopeDomain,
  });

  return { athleteId, dataClass, report };
}

function collectMultiWindowResults(report: PersonalBaselinesReport, targetDomain: BaselineDomain): WindowBaselineResult[] {
  const groups: MultiWindowMetricBaseline[] = [];
  if (targetDomain === 'cricket') {
    for (const ctx of report.cricket.byContext) {
      groups.push(...ctx.batting, ...ctx.bowling, ...ctx.fielding);
    }
  } else if (targetDomain === 'athletic') {
    groups.push(
      ...report.athleticDevelopment.strengthTraining,
      ...report.athleticDevelopment.running,
      ...report.athleticDevelopment.conditioning,
      ...report.athleticDevelopment.mobility,
      ...report.athleticDevelopment.physicalWorkload
    );
  } else {
    groups.push(
      ...report.recovery.sleep,
      ...report.recovery.energy,
      ...report.recovery.fatigue,
      ...report.recovery.soreness,
      ...report.recovery.stress
    );
  }

  const flattened: WindowBaselineResult[] = [];
  for (const g of groups) {
    for (const w of BASELINE_WINDOWS) {
      flattened.push(g.windows[w]);
    }
  }
  return flattened;
}

/**
 * Recalculates and persists baselines ONLY for the specified affected domain(s)
 * (`cricket`, `athletic`, `recovery`) under `(athleteId, dataClass)` when records are edited,
 * created, or deleted. Leaves other domains' persisted baselines untouched.
 */
export async function recalculateAffectedBaselines(
  params: AnalyticsScopeParams & {
    domains: BaselineDomain[];
    referenceDate?: string;
    minSamplesRequired?: number;
    sqlite?: Database.Database;
  }
): Promise<{
  athleteId: string;
  dataClass: DataClass;
  recalculatedDomains: BaselineDomain[];
  rowsPersisted: number;
}> {
  const timer = startDurationTimer();
  const uniqueDomains = Array.from(new Set(params.domains));
  if (uniqueDomains.length === 0) {
    const { athleteId, dataClass } = await resolveAnalyticsContext(params);
    return { athleteId, dataClass, recalculatedDomains: [], rowsPersisted: 0 };
  }

  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const sqlite = resolveSqliteClient(db, params.sqlite);
  const referenceDate = todayIsoDate(params.referenceDate);
  const minSamplesRequired = params.minSamplesRequired ?? 3;
  const nowIso = new Date().toISOString();

  let rowsPersisted = 0;
  try {
    rowsPersisted = runWriteTransaction(sqlite, () => {
      const dataset = loadDatasetFromDb(db, athleteId, dataClass, new Set(uniqueDomains));
      const allRowsToInsert: (typeof schema.baselines.$inferInsert)[] = [];
      for (const dom of uniqueDomains) {
        const partialReport = computeAllPersonalBaselines(dataset, {
          referenceDate,
          domain: dom,
          minSamplesRequired,
        });
        const results = collectMultiWindowResults(partialReport, dom);
        for (const r of results) {
          allRowsToInsert.push({
            id: crypto.randomUUID(),
            athleteId,
            date: r.periodEnd,
            metric: r.metric,
            window: r.window,
            mean: r.mean,
            median: r.median,
            stdDev: r.stdDev,
            p25: r.percentiles.p25,
            p75: r.percentiles.p75,
            ewma: r.ewma,
            sampleCount: r.sampleSize,
            source: 'system',
            dataClass,
            measurementUnits: JSON.stringify({ stat: r.unit }),
            recordStatus: 'active',
            recordedAt: nowIso,
            computedAt: nowIso,
            updatedAt: nowIso,
          });
        }
      }

      for (const dom of uniqueDomains) {
        db.delete(schema.baselines)
          .where(
            and(
              eq(schema.baselines.athleteId, athleteId),
              eq(schema.baselines.dataClass, dataClass),
              like(schema.baselines.metric, `${dom}:%`)
            )
          )
          .run();
      }
      if (allRowsToInsert.length > 0) {
        for (const row of allRowsToInsert) {
          db.insert(schema.baselines).values(row).run();
        }
      }
      return allRowsToInsert.length;
    });
  } catch (err) {
    const mapped = classifySqliteError(err);
    throw mapped ?? err;
  }

  logger.perf('analytics.baselines.recalculate', timer(), {
    athleteId,
    dataClass,
    domainCount: uniqueDomains.length,
    rowsPersisted,
  });

  return {
    athleteId,
    dataClass,
    recalculatedDomains: uniqueDomains,
    rowsPersisted,
  };
}

export async function getPersistedBaselines(
  params?: AnalyticsScopeParams & { domain?: BaselineDomain | 'all'; window?: BaselineWindow }
) {
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const rows = db
    .select()
    .from(schema.baselines)
    .where(
      and(
        eq(schema.baselines.athleteId, athleteId),
        eq(schema.baselines.dataClass, dataClass),
        eq(schema.baselines.recordStatus, 'active'),
        ...(params?.domain && params.domain !== 'all'
          ? [like(schema.baselines.metric, `${params.domain}:%`)]
          : []),
        ...(params?.window ? [eq(schema.baselines.window, params.window)] : [])
      )
    )
    .all();

  return { athleteId, dataClass, baselines: rows };
}
