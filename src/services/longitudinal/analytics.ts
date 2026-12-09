import type {
  ActivitySession,
  Athlete,
  AthleteGoal,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Insight,
  Match,
  NutritionRecord,
  PhysicalTraining,
  Recommendation,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import { oversToBalls } from '@/engines/cricket-metrics';
import { calculateSessionLoad } from '@/engines/training-load';
import { assertAnalyticsDataClass } from '@/lib/environment';
import {
  buildCricketContextIdentity,
  computeBattingAnalytics,
  computeBowlingAnalytics,
} from '@/services/analytics/cricket-performance';
import { computeAthleticDevelopmentAnalytics } from '@/services/analytics/athletic-development';
import { aggregateRecordedNutrition, computeSharedWellnessAnalytics } from '@/services/analytics/shared-wellness';
import { meanOrNull, roundTo, subtractDaysIso, summarizeSeries, todayIsoDate } from '@/services/analytics/utils';
import type { GoalEvaluationDTO, GoalRelatedMatchDTO } from '@/services/goals/goal-monitor';
import type { MLFoundationBundle } from '@/services/ml/types';
import { CRICKET_ACTIVITY_TYPES, type DataClass } from '@/types';
import type {
  BaselineEvolutionPeriod,
  BaselineEvolutionRecord,
  DevelopmentPhaseSegment,
  DevelopmentPhaseType,
  LongitudinalConsistencySummary,
  LongitudinalMetricSnapshot,
  LongitudinalTimescaleId,
  LongitudinalTrendClassification,
  PersonalBestRecord,
  RecoveryAndNutritionProfile,
  RoleEvolutionSummary,
  RoleParticipationPeriod,
  TimescaleStateWindow,
  TrainingDevelopmentProfile,
  TrainingSkillShare,
} from './types';

export const LONGITUDINAL_MODEL_VERSION = 'elevn-longitudinal-v1.0.0';

export interface LongitudinalSourceInput {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  athlete: Athlete | null;
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  fieldingPerformances: FieldingPerformance[];
  activitySessions: ActivitySession[];
  cricketSkillTraining: CricketSkillTraining[];
  physicalTraining: PhysicalTraining[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  nutritionRecords: NutritionRecord[];
  goals: AthleteGoal[];
  goalEvaluations: GoalEvaluationDTO[];
  goalRelatedMatchesByGoalId?: Record<string, GoalRelatedMatchDTO[]>;
  insights: Insight[];
  recommendations: Recommendation[];
  mlBundle?: MLFoundationBundle | null;
  phaseNotesByPhaseId?: Record<string, string>;
}

export interface ScopedLongitudinalRecords {
  effectiveAt: string;
  matches: Match[];
  batting: BattingPerformance[];
  bowling: BowlingPerformance[];
  fielding: FieldingPerformance[];
  sessions: ActivitySession[];
  cricketSkill: CricketSkillTraining[];
  physical: PhysicalTraining[];
  sleep: SleepRecord[];
  recovery: RecoveryRecord[];
  nutrition: NutritionRecord[];
  goals: AthleteGoal[];
  insights: Insight[];
  recommendations: Recommendation[];
}

export function scopeRecordsToEffectiveDate(input: LongitudinalSourceInput): ScopedLongitudinalRecords {
  assertAnalyticsDataClass(input.dataClass);
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const keep = <T extends { athleteId: string; dataClass: DataClass; recordStatus: string; date?: string | null }>(
    rows: T[],
    fallbackDate?: (row: T) => string
  ): T[] =>
    rows
      .filter((r) => {
        if (r.athleteId !== input.athleteId || r.dataClass !== input.dataClass || r.recordStatus !== 'active') {
          return false;
        }
        const d = r.date ?? fallbackDate?.(r) ?? '';
        return Boolean(d) && d <= effectiveAt;
      })
      .sort((a, b) => {
        const da = a.date ?? fallbackDate?.(a) ?? '';
        const db = b.date ?? fallbackDate?.(b) ?? '';
        return da.localeCompare(db);
      });

  const matches = keep(input.matches);
  const matchDateById = new Map(matches.map((m) => [m.id, m.date]));

  return {
    effectiveAt,
    matches,
    batting: keep(input.battingPerformances, (b) => matchDateById.get(b.matchId) ?? ''),
    bowling: keep(input.bowlingPerformances, (b) => matchDateById.get(b.matchId) ?? ''),
    fielding: keep(input.fieldingPerformances, (f) => matchDateById.get(f.matchId) ?? ''),
    sessions: keep(input.activitySessions),
    cricketSkill: keep(input.cricketSkillTraining),
    physical: keep(input.physicalTraining),
    sleep: keep(input.sleepRecords),
    recovery: keep(input.recoveryRecords),
    nutrition: keep(input.nutritionRecords),
    goals: keep(input.goals, (g) => g.startDate ?? g.date),
    insights: keep(input.insights),
    recommendations: keep(input.recommendations),
  };
}

export function isValidBattingRow(b: BattingPerformance): boolean {
  const dis = (b.dismissal || '').trim().toLowerCase();
  if (dis === 'did not bat' || dis === 'dnb' || dis === 'did_not_bat') return false;
  if (dis === 'not out' && b.runs === 0 && b.balls === 0) return false;
  return b.balls > 0 || b.runs > 0;
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (idx - lo) * (sorted[hi] - sorted[lo]);
}

function parseArrayJson(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
  } catch {
    return [];
  }
}

export function parseClockMinutes(s: string | null | undefined, noonWrap: boolean): number | null {
  if (!s || !/^\d{2}:\d{2}/.test(s)) return null;
  const [h, m] = s.slice(0, 5).split(':').map(Number);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) return null;
  return (h + (noonWrap && h < 12 ? 24 : 0)) * 60 + m;
}

export function computeSeriesConsistency(
  datedValues: Array<{ date: string; value: number }>,
  options?: { allowCv?: boolean; unitLabel?: string }
): LongitudinalConsistencySummary {
  const sortedByDate = [...datedValues]
    .filter((d) => Number.isFinite(d.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  const n = sortedByDate.length;
  if (n === 0) {
    return {
      sampleSize: 0,
      mean: null,
      median: null,
      stdDev: null,
      mad: null,
      iqr: null,
      cvPct: null,
      consistencyChange: 'insufficient_data',
      method: 'Sample SD, MAD, and IQR over chronological observations',
      observationPeriod: { start: null, end: null },
      limitations: ['No comparable observations recorded yet.'],
    };
  }

  const vals = sortedByDate.map((d) => d.value);
  const sortedVals = [...vals].sort((a, b) => a - b);
  const mean = vals.reduce((s, v) => s + v, 0) / n;
  const median = percentileSorted(sortedVals, 50);
  const absDevs = sortedVals.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = percentileSorted(absDevs, 50);
  const p25 = percentileSorted(sortedVals, 25);
  const p75 = percentileSorted(sortedVals, 75);
  const iqr = p75 - p25;
  const stdDev = n > 1 ? Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : 0;

  const hasNegative = vals.some((v) => v < 0);
  const allowCv = options?.allowCv !== false && !hasNegative && mean >= 0.5 && n >= 3;
  const cvPct = allowCv ? roundTo((stdDev / mean) * 100, 1) : null;

  let consistencyChange: LongitudinalConsistencySummary['consistencyChange'] = 'insufficient_data';
  if (n >= 6) {
    const mid = Math.floor(n / 2);
    const early = vals.slice(0, mid);
    const recent = vals.slice(mid);
    const sd = (arr: number[]) => {
      const m = arr.reduce((s, v) => s + v, 0) / arr.length;
      return Math.sqrt(arr.reduce((s, v) => s + (v - m) ** 2, 0) / Math.max(1, arr.length - 1));
    };
    const eSd = sd(early);
    const rSd = sd(recent);
    if (eSd > 1e-6) {
      if (rSd < eSd * 0.78) consistencyChange = 'more_consistent';
      else if (rSd > eSd * 1.25) consistencyChange = 'less_consistent';
      else consistencyChange = 'stable';
    } else {
      consistencyChange = 'stable';
    }
  }

  const limitations: string[] = [
    'Lower variability does not automatically indicate higher performance quality.',
  ];
  if (n < 6) {
    limitations.push(`Early-vs-recent consistency change requires >= 6 observations (currently ${n}).`);
  }
  if (!allowCv) {
    limitations.push('Coefficient of variation omitted due to insufficient count, near-zero mean, or unsuitable scale.');
  }

  return {
    sampleSize: n,
    mean: roundTo(mean, 2),
    median: roundTo(median, 2),
    stdDev: roundTo(stdDev, 2),
    mad: roundTo(mad, 2),
    iqr: roundTo(iqr, 2),
    cvPct,
    consistencyChange,
    method: 'Sample SD, Median Absolute Deviation (MAD), and Interquartile Range (IQR)',
    observationPeriod: {
      start: sortedByDate[0].date,
      end: sortedByDate[n - 1].date,
    },
    limitations,
  };
}

export function classifyLongitudinalTrend(
  datedValues: Array<{ date: string; value: number }>,
  options: {
    higherIsBetter: boolean | null;
    unit: string;
    comparableContext?: boolean;
  }
): { trend: LongitudinalTrendClassification; note: string; slopePerStep: number | null; absDelta: number | null; relDeltaPct: number | null } {
  if (options.comparableContext === false) {
    return {
      trend: 'not_comparable',
      note: 'Observations span incompatible playing contexts or measurement units and cannot be collapsed into a single trend.',
      slopePerStep: null,
      absDelta: null,
      relDeltaPct: null,
    };
  }

  const ordered = [...datedValues]
    .filter((d) => Number.isFinite(d.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  const n = ordered.length;
  if (n < 3) {
    const rawDelta = n === 2 ? roundTo(ordered[1].value - ordered[0].value, 2) : null;
    return {
      trend: 'insufficient_evidence',
      note:
        n === 2
          ? `Only 2 observations (${ordered[0].value} -> ${ordered[1].value} ${options.unit}; delta ${rawDelta! >= 0 ? '+' : ''}${rawDelta}); insufficient evidence for a reliable longitudinal trend.`
          : `Only ${n} comparable observation(s) available; minimum 3 required before estimating a trend.`,
      slopePerStep: null,
      absDelta: rawDelta,
      relDeltaPct: null,
    };
  }

  const vals = ordered.map((d) => d.value);
  const mid = Math.floor(n / 2);
  const early = vals.slice(0, mid);
  const recent = vals.slice(mid);
  const earlyMean = early.reduce((s, v) => s + v, 0) / early.length;
  const recentMean = recent.reduce((s, v) => s + v, 0) / recent.length;
  const absDelta = roundTo(recentMean - earlyMean, 2);
  const relDeltaPct = Math.abs(earlyMean) > 1e-6 ? roundTo(((recentMean - earlyMean) / Math.abs(earlyMean)) * 100, 1) : null;

  // OLS slope over index 0..n-1
  const xMean = (n - 1) / 2;
  const yMean = vals.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - xMean) * (vals[i] - yMean);
    den += (i - xMean) ** 2;
  }
  const slope = den > 1e-9 ? roundTo(num / den, 3) : 0;

  const sorted = [...vals].sort((a, b) => a - b);
  const median = percentileSorted(sorted, 50);
  const mad = percentileSorted(sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b), 50);
  const scaledSpread = Math.max(mad * 1.4826, percentileSorted(sorted, 75) - percentileSorted(sorted, 25));
  const cvApprox = Math.abs(yMean) > 1e-6 ? (scaledSpread / Math.abs(yMean)) * 100 : 0;

  if (options.higherIsBetter === null) {
    if (cvApprox > 45 && Math.abs(absDelta) < 0.35 * scaledSpread) {
      return {
        trend: 'highly_variable',
        note: `Neutral metric displays wide spread across ${n} observations (early mean ${roundTo(earlyMean, 2)} vs recent ${roundTo(recentMean, 2)} ${options.unit}).`,
        slopePerStep: slope,
        absDelta,
        relDeltaPct,
      };
    }
    return {
      trend: 'relatively_stable',
      note: `Observed neutral change: early mean ${roundTo(earlyMean, 2)} -> recent mean ${roundTo(recentMean, 2)} ${options.unit} (higher/lower is context-dependent, not automatically positive or negative).`,
      slopePerStep: slope,
      absDelta,
      relDeltaPct,
    };
  }

  const practicalThreshold = Math.max(0.28 * scaledSpread, 0.05 * Math.abs(earlyMean || 1));
  const slopeAgrees = (absDelta >= 0 && slope >= -1e-6) || (absDelta <= 0 && slope <= 1e-6);

  if (Math.abs(absDelta) < practicalThreshold || !slopeAgrees) {
    if (cvApprox > 50 && n >= 4) {
      return {
        trend: 'highly_variable',
        note: `Wide observation-to-observation spread (early ${roundTo(earlyMean, 2)} vs recent ${roundTo(recentMean, 2)} ${options.unit}, spread ${roundTo(scaledSpread, 2)}) prevents a clean directional trend.`,
        slopePerStep: slope,
        absDelta,
        relDeltaPct,
      };
    }
    return {
      trend: 'relatively_stable',
      note: `Relatively stable across ${n} observations (early mean ${roundTo(earlyMean, 2)} vs recent ${roundTo(recentMean, 2)} ${options.unit}).`,
      slopePerStep: slope,
      absDelta,
      relDeltaPct,
    };
  }

  const movingUp = absDelta > 0;
  const isImproving = options.higherIsBetter ? movingUp : !movingUp;
  return {
    trend: isImproving ? 'improving' : 'declining',
    note: `${isImproving ? 'Improving' : 'Declining'} trend across ${n} observations: early mean ${roundTo(earlyMean, 2)} -> recent ${roundTo(recentMean, 2)} ${options.unit} (${absDelta >= 0 ? '+' : ''}${absDelta}).`,
    slopePerStep: slope,
    absDelta,
    relDeltaPct,
  };
}

export function resolveWindowStart(windowId: LongitudinalTimescaleId, endIso: string, earliestIso: string): string {
  if (windowId === 'all') return earliestIso <= endIso ? earliestIso : endIso;
  if (windowId === '6m' || windowId === '12m') {
    const months = windowId === '6m' ? 6 : 12;
    const d = new Date(`${endIso}T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() - months);
    const candidate = subtractDaysIso(d.toISOString().slice(0, 10), -1);
    return candidate <= endIso ? candidate : endIso;
  }
  const days = Number(windowId.replace('d', ''));
  return subtractDaysIso(endIso, Math.max(0, days - 1));
}

export function computeMultiTimescaleWindows(
  scoped: ScopedLongitudinalRecords
): Record<LongitudinalTimescaleId, TimescaleStateWindow> {
  const end = scoped.effectiveAt;
  const allDates = [
    ...scoped.matches.map((m) => m.date),
    ...scoped.sessions.map((s) => s.date),
    ...scoped.sleep.map((s) => s.date),
    ...scoped.recovery.map((r) => r.date),
    ...scoped.nutrition.map((n) => n.date),
  ].sort();
  const earliest = allDates[0] ?? end;

  const specs: Array<{ id: LongitudinalTimescaleId; label: string }> = [
    { id: '7d', label: 'Last 7 days' },
    { id: '14d', label: 'Last 14 days' },
    { id: '28d', label: 'Last 28 days' },
    { id: '30d', label: 'Last 30 days' },
    { id: '90d', label: 'Last 90 days' },
    { id: '6m', label: 'Last 6 months' },
    { id: '12m', label: 'Last 12 months' },
    { id: 'all', label: 'All available history' },
  ];

  const out = {} as Record<LongitudinalTimescaleId, TimescaleStateWindow>;

  for (const spec of specs) {
    const start = resolveWindowStart(spec.id, end, earliest);
    const calendarDays = Math.max(
      1,
      Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000) + 1
    );

    const wMatches = scoped.matches.filter((m) => m.date >= start && m.date <= end);
    const wMatchIds = new Set(wMatches.map((m) => m.id));
    const wSessions = scoped.sessions.filter((s) => s.date >= start && s.date <= end);
    const wSleep = scoped.sleep.filter((s) => s.date >= start && s.date <= end);
    const wRecovery = scoped.recovery.filter((r) => r.date >= start && r.date <= end);
    const wNutrition = scoped.nutrition.filter((n) => n.date >= start && n.date <= end);

    const ctxCounts = new Map<string, { label: string; count: number }>();
    for (const m of wMatches) {
      const ctx = buildCricketContextIdentity(m);
      const prev = ctxCounts.get(ctx.contextSignature);
      if (prev) prev.count++;
      else ctxCounts.set(ctx.contextSignature, { label: ctx.contextLabel, count: 1 });
    }
    const dominantCtx = Array.from(ctxCounts.entries()).sort((a, b) => b[1].count - a[1].count)[0] ?? null;

    const domMatches = dominantCtx
      ? wMatches.filter((m) => buildCricketContextIdentity(m).contextSignature === dominantCtx[0])
      : [];
    const domIds = new Set(domMatches.map((m) => m.id));
    const wBats = scoped.batting.filter((b) => domIds.has(b.matchId) && isValidBattingRow(b));
    const wBowls = scoped.bowling.filter((b) => domIds.has(b.matchId) && oversToBalls(b.overs) > 0);
    const batStats = computeBattingAnalytics(wBats);
    const bowlStats = computeBowlingAnalytics(wBowls);

    const ratedSessions = wSessions.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
    const trainingDurationMinutes = wSessions.reduce((s, r) => s + r.durationMinutes, 0);
    const trainingLoadAU =
      ratedSessions.length > 0
        ? ratedSessions.reduce((s, r) => s + calculateSessionLoad(r.durationMinutes, r.rpe as number), 0)
        : null;
    const meanSleepHours = meanOrNull(wSleep.map((s) => s.durationHours));

    const missingDataLimitations: string[] = [];
    if (wMatches.length === 0) missingDataLimitations.push('No matches logged inside this window.');
    if (ctxCounts.size > 1) {
      missingDataLimitations.push(
        `Cricket summary isolated to dominant cohort (${dominantCtx?.[1].label}); ${ctxCounts.size - 1} other context(s) kept separate.`
      );
    }
    const unratedCount = wSessions.length - ratedSessions.length;
    if (unratedCount > 0) {
      missingDataLimitations.push(`${unratedCount} unrated training session(s) excluded from AU load.`);
    }
    if (wSleep.length === 0) missingDataLimitations.push('Zero sleep records in window.');
    if (wRecovery.length === 0) missingDataLimitations.push('Zero recovery check-ins in window.');
    if (wNutrition.length === 0) missingDataLimitations.push('Zero nutrition entries in window.');

    out[spec.id] = {
      windowId: spec.id,
      label: spec.label,
      startDate: start,
      endDate: end,
      calendarDays,
      contributingMatches: wMatchIds.size,
      contributingTrainingSessions: wSessions.length,
      contributingSleepLogs: wSleep.length,
      contributingRecoveryLogs: wRecovery.length,
      contributingNutritionLogs: wNutrition.length,
      cricketContextCount: ctxCounts.size,
      dominantContextLabel: dominantCtx?.[1].label ?? null,
      dataCoverageNote: `${wMatches.length} match(es), ${wSessions.length} session(s), ${wSleep.length} sleep, ${wRecovery.length} recovery, ${wNutrition.length} nutrition entries over ${calendarDays} calendar day(s).`,
      missingDataLimitations,
      summaryMetrics: {
        battingRuns: wBats.length > 0 ? batStats.totalRuns : null,
        battingAverage: wBats.length > 0 ? batStats.battingAverage : null,
        battingStrikeRate: wBats.length > 0 ? batStats.strikeRate : null,
        bowlingWickets: wBowls.length > 0 ? bowlStats.totalWickets : null,
        bowlingEconomy: wBowls.length > 0 ? bowlStats.economy : null,
        trainingDurationMinutes,
        trainingLoadAU,
        meanSleepHours: meanSleepHours !== null ? roundTo(meanSleepHours, 2) : null,
      },
    };
  }

  return out;
}

function buildBaselineEvolutionPeriods(
  dated: Array<{ date: string; value: number }>
): BaselineEvolutionPeriod[] {
  const n = dated.length;
  if (n < 6) return [];
  const sliceCount = n >= 12 ? 3 : 2;
  const chunkSize = Math.floor(n / sliceCount);
  const periods: BaselineEvolutionPeriod[] = [];

  for (let i = 0; i < sliceCount; i++) {
    const startIdx = i * chunkSize;
    const endIdx = i === sliceCount - 1 ? n : (i + 1) * chunkSize;
    const slice = dated.slice(startIdx, endIdx);
    const vals = slice.map((s) => s.value);
    const sorted = [...vals].sort((a, b) => a - b);
    const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
    const stdDev =
      vals.length > 1
        ? Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1))
        : 0;
    let ewma = vals[0];
    for (let k = 1; k < vals.length; k++) ewma = 0.3 * vals[k] + 0.7 * ewma;

    periods.push({
      periodLabel: `Epoch ${i + 1} (${slice[0].date} to ${slice[slice.length - 1].date})`,
      startDate: slice[0].date,
      endDate: slice[slice.length - 1].date,
      sampleSize: slice.length,
      mean: roundTo(mean, 2),
      median: roundTo(percentileSorted(sorted, 50), 2),
      ewma: roundTo(ewma, 2),
      stdDev: roundTo(stdDev, 2),
    });
  }
  return periods;
}

export function computeBaselineEvolution(scoped: ScopedLongitudinalRecords): BaselineEvolutionRecord[] {
  const matchById = new Map(scoped.matches.map((m) => [m.id, m]));
  const contextBuckets = new Map<string, { label: string; matches: Match[] }>();
  for (const m of scoped.matches) {
    const ctx = buildCricketContextIdentity(m);
    const cur = contextBuckets.get(ctx.contextSignature);
    if (cur) cur.matches.push(m);
    else contextBuckets.set(ctx.contextSignature, { label: ctx.contextLabel, matches: [m] });
  }
  const dominant = Array.from(contextBuckets.entries()).sort((a, b) => b[1].matches.length - a[1].matches.length)[0];

  const records: BaselineEvolutionRecord[] = [];
  if (dominant) {
    const [sig, { label, matches }] = dominant;
    const matchIds = new Set(matches.map((m) => m.id));

    const batSeries = scoped.batting
      .filter((b) => matchIds.has(b.matchId) && isValidBattingRow(b))
      .map((b) => ({
        date: matchById.get(b.matchId)!.date,
        runs: b.runs,
        balls: b.balls,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    const runsPeriods = buildBaselineEvolutionPeriods(batSeries.map((r) => ({ date: r.date, value: r.runs })));
    if (runsPeriods.length >= 2) {
      const first = runsPeriods[0];
      const last = runsPeriods[runsPeriods.length - 1];
      const delta = roundTo((last.mean ?? 0) - (first.mean ?? 0), 2);
      const rel = first.mean && Math.abs(first.mean) > 1e-6 ? roundTo((delta / Math.abs(first.mean)) * 100, 1) : null;
      const pooledSd = Math.max(first.stdDev ?? 0, last.stdDev ?? 0);
      const meaningful =
        first.sampleSize >= 3 &&
        last.sampleSize >= 3 &&
        Math.abs(delta) >= Math.max(0.5 * pooledSd, 4);
      records.push({
        metricId: 'cricket:batting_runs',
        label: 'Runs per Innings',
        unit: 'runs',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'higher_is_better',
        calculationMethod: 'Non-overlapping chronological epoch mean/median/EWMA strictly bounded by epoch end date (zero future leakage)',
        baselineVersion: 'baseline-evo-v1',
        periods: runsPeriods,
        earliestValue: first.mean,
        latestValue: last.mean,
        absoluteChange: delta,
        relativeChangePct: rel,
        meaningfulShift: meaningful,
        shiftSummary: meaningful
          ? `Epoch batting runs shifted from ${first.mean} to ${last.mean} runs (${delta >= 0 ? '+' : ''}${delta}) within ${label}.`
          : `Epoch batting runs (${first.mean} -> ${last.mean} runs) remain within historical variability (${label}).`,
        limitations: ['Epochs use matched-context innings only; opponent strength and pitch wear are unmodeled.'],
      });
    }

    const srSeries = batSeries
      .filter((b) => b.balls >= 5)
      .map((b) => ({ date: b.date, value: roundTo((b.runs / b.balls) * 100, 2) }));
    const srPeriods = buildBaselineEvolutionPeriods(srSeries);
    if (srPeriods.length >= 2) {
      const first = srPeriods[0];
      const last = srPeriods[srPeriods.length - 1];
      const delta = roundTo((last.mean ?? 0) - (first.mean ?? 0), 2);
      const rel = first.mean && Math.abs(first.mean) > 1e-6 ? roundTo((delta / Math.abs(first.mean)) * 100, 1) : null;
      const pooledSd = Math.max(first.stdDev ?? 0, last.stdDev ?? 0);
      const meaningful =
        first.sampleSize >= 3 && last.sampleSize >= 3 && Math.abs(delta) >= Math.max(0.5 * pooledSd, 10);
      records.push({
        metricId: 'cricket:batting_strike_rate',
        label: 'Batting Strike Rate (>= 5 balls)',
        unit: 'runs/100b',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'higher_is_better',
        calculationMethod: 'Epoch mean/median/EWMA over innings with >= 5 balls faced inside matched context',
        baselineVersion: 'baseline-evo-v1',
        periods: srPeriods,
        earliestValue: first.mean,
        latestValue: last.mean,
        absoluteChange: delta,
        relativeChangePct: rel,
        meaningfulShift: meaningful,
        shiftSummary: meaningful
          ? `Strike rate evolved from ${first.mean} to ${last.mean} (${delta >= 0 ? '+' : ''}${delta}) within ${label}.`
          : `Strike rate (${first.mean} -> ${last.mean}) remained statistically comparable across epochs.`,
        limitations: ['Excludes <5-ball innings to prevent tiny-sample division spikes.'],
      });
    }

    const bowlSeries = scoped.bowling
      .filter((bw) => matchIds.has(bw.matchId) && oversToBalls(bw.overs) >= 6)
      .map((bw) => {
        const balls = oversToBalls(bw.overs);
        return {
          date: matchById.get(bw.matchId)!.date,
          value: roundTo(bw.runsConceded / (balls / 6), 2),
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));
    const econPeriods = buildBaselineEvolutionPeriods(bowlSeries);
    if (econPeriods.length >= 2) {
      const first = econPeriods[0];
      const last = econPeriods[econPeriods.length - 1];
      const delta = roundTo((last.mean ?? 0) - (first.mean ?? 0), 2);
      const rel = first.mean && Math.abs(first.mean) > 1e-6 ? roundTo((delta / Math.abs(first.mean)) * 100, 1) : null;
      const pooledSd = Math.max(first.stdDev ?? 0, last.stdDev ?? 0);
      const meaningful =
        first.sampleSize >= 3 && last.sampleSize >= 3 && Math.abs(delta) >= Math.max(0.5 * pooledSd, 0.75);
      records.push({
        metricId: 'cricket:bowling_economy',
        label: 'Bowling Economy (>= 1.0 ov)',
        unit: 'runs/over',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'lower_is_better',
        calculationMethod: 'Chronological epoch mean/median/EWMA using base-6 legal deliveries (>= 1.0 over)',
        baselineVersion: 'baseline-evo-v1',
        periods: econPeriods,
        earliestValue: first.mean,
        latestValue: last.mean,
        absoluteChange: delta,
        relativeChangePct: rel,
        meaningfulShift: meaningful,
        shiftSummary: meaningful
          ? `Bowling economy shifted from ${first.mean} to ${last.mean} rpo (${delta >= 0 ? '+' : ''}${delta}) within ${label}.`
          : `Bowling economy (${first.mean} -> ${last.mean} rpo) stayed within normal historical variation.`,
        limitations: ['Spells under 1.0 over excluded; fielding drops/dew unrecorded.'],
      });
    }
  }

  // Sleep baseline evolution
  const sleepPeriods = buildBaselineEvolutionPeriods(
    scoped.sleep.map((s) => ({ date: s.date, value: s.durationHours }))
  );
  if (sleepPeriods.length >= 2) {
    const first = sleepPeriods[0];
    const last = sleepPeriods[sleepPeriods.length - 1];
    const delta = roundTo((last.mean ?? 0) - (first.mean ?? 0), 2);
    const rel = first.mean && Math.abs(first.mean) > 1e-6 ? roundTo((delta / Math.abs(first.mean)) * 100, 1) : null;
    const meaningful = first.sampleSize >= 3 && last.sampleSize >= 3 && Math.abs(delta) >= 0.6;
    records.push({
      metricId: 'recovery:sleep_duration',
      label: 'Recorded Sleep Duration',
      unit: 'hours',
      contextSignature: 'all_sleep_logs',
      contextLabel: 'Recorded sleep nights',
      polarity: 'higher_is_better',
      calculationMethod: 'Chronological epoch comparison of logged nightly sleep duration',
      baselineVersion: 'baseline-evo-v1',
      periods: sleepPeriods,
      earliestValue: first.mean,
      latestValue: last.mean,
      absoluteChange: delta,
      relativeChangePct: rel,
      meaningfulShift: meaningful,
      shiftSummary: meaningful
        ? `Recorded sleep duration shifted from ${first.mean}h to ${last.mean}h (${delta >= 0 ? '+' : ''}${delta}h).`
        : `Recorded sleep duration remained near ${last.mean}h across epochs.`,
      limitations: ['Reflects self-reported logged nights only; missing nights omitted.'],
    });
  }

  return records;
}

export function extractPersonalBests(
  scoped: ScopedLongitudinalRecords,
  goals: GoalEvaluationDTO[]
): PersonalBestRecord[] {
  const pbs: PersonalBestRecord[] = [];
  const matchById = new Map(scoped.matches.map((m) => [m.id, m]));

  // Group cricket matches by homogeneous context to avoid mixing Tennis vs Leather PBs silently
  const validBats = scoped.batting
    .filter((b) => matchById.has(b.matchId) && isValidBattingRow(b))
    .map((b) => {
      const m = matchById.get(b.matchId)!;
      return {
        b,
        m,
        ctx: buildCricketContextIdentity(m),
      };
    })
    .sort((a, b) => a.m.date.localeCompare(b.m.date) || a.b.id.localeCompare(b.b.id));

  // Highest batting score (overall & per context tracked cleanly — keep dominant or highest per metric with explicit context)
  if (validBats.length > 0) {
    let bestScore: { runs: number; balls: number; date: string; id: string; ctx: string; prevVal: number | null; prevDate: string | null } | null = null;
    for (const row of validBats) {
      if (!bestScore || row.b.runs > bestScore.runs) {
        bestScore = {
          runs: row.b.runs,
          balls: row.b.balls,
          date: row.m.date,
          id: row.m.id,
          ctx: row.ctx.contextLabel,
          prevVal: bestScore ? bestScore.runs : null,
          prevDate: bestScore ? bestScore.date : null,
        };
      }
    }
    if (bestScore) {
      pbs.push({
        id: `pb-bat-runs-${bestScore.id}`,
        domain: 'cricket',
        metric: 'highest_batting_score',
        label: 'Highest Batting Score',
        value: bestScore.runs,
        formattedValue: `${bestScore.runs} (${bestScore.balls}b)`,
        unit: 'runs',
        date: bestScore.date,
        contextLabel: bestScore.ctx,
        sourceRecordId: bestScore.id,
        sourceTable: 'batting_performances',
        previousBestValue: bestScore.prevVal,
        previousBestDate: bestScore.prevDate,
        eligibilityRule: 'Active non-DNB batting innings',
      });
    }

    // Highest Strike Rate strictly requiring >= 15 balls faced
    const eligibleSr = validBats.filter((r) => r.b.balls >= 15);
    if (eligibleSr.length > 0) {
      let bestSr: { sr: number; runs: number; balls: number; date: string; id: string; ctx: string; prevVal: number | null; prevDate: string | null } | null = null;
      for (const row of eligibleSr) {
        const sr = roundTo((row.b.runs / row.b.balls) * 100, 1);
        if (!bestSr || sr > bestSr.sr) {
          bestSr = {
            sr,
            runs: row.b.runs,
            balls: row.b.balls,
            date: row.m.date,
            id: row.m.id,
            ctx: row.ctx.contextLabel,
            prevVal: bestSr ? bestSr.sr : null,
            prevDate: bestSr ? bestSr.date : null,
          };
        }
      }
      if (bestSr) {
        pbs.push({
          id: `pb-bat-sr-${bestSr.id}`,
          domain: 'cricket',
          metric: 'highest_batting_strike_rate',
          label: 'Highest Batting Strike Rate (>= 15 balls)',
          value: bestSr.sr,
          formattedValue: `${bestSr.sr} (${bestSr.runs} off ${bestSr.balls}b)`,
          unit: 'SR',
          date: bestSr.date,
          contextLabel: bestSr.ctx,
          sourceRecordId: bestSr.id,
          sourceTable: 'batting_performances',
          previousBestValue: bestSr.prevVal,
          previousBestDate: bestSr.prevDate,
          eligibilityRule: 'Minimum 15 balls faced to exclude 1–2 ball cameo spikes',
        });
      }
    }
  }

  const validBowls = scoped.bowling
    .filter((bw) => matchById.has(bw.matchId) && oversToBalls(bw.overs) >= 6)
    .map((bw) => {
      const m = matchById.get(bw.matchId)!;
      const balls = oversToBalls(bw.overs);
      return {
        bw,
        m,
        balls,
        econ: roundTo(bw.runsConceded / (balls / 6), 2),
        ctx: buildCricketContextIdentity(m),
      };
    })
    .sort((a, b) => a.m.date.localeCompare(b.m.date) || a.bw.id.localeCompare(b.bw.id));

  if (validBowls.length > 0) {
    let bestFig: { wickets: number; runsConceded: number; overs: number; date: string; id: string; ctx: string; prevVal: number | null; prevDate: string | null } | null = null;
    for (const row of validBowls) {
      if (row.bw.wickets === null) continue;
      const w = row.bw.wickets;
      const isBetter =
        !bestFig ||
        w > bestFig.wickets ||
        (w === bestFig.wickets && row.bw.runsConceded < bestFig.runsConceded);
      if (isBetter) {
        bestFig = {
          wickets: w,
          runsConceded: row.bw.runsConceded,
          overs: row.bw.overs,
          date: row.m.date,
          id: row.m.id,
          ctx: row.ctx.contextLabel,
          prevVal: bestFig ? bestFig.wickets : null,
          prevDate: bestFig ? bestFig.date : null,
        };
      }
    }
    if (bestFig) {
      pbs.push({
        id: `pb-bowl-fig-${bestFig.id}`,
        domain: 'cricket',
        metric: 'best_bowling_figures',
        label: 'Best Bowling Figures',
        value: bestFig.wickets,
        formattedValue: `${bestFig.wickets}/${bestFig.runsConceded} (${bestFig.overs} ov)`,
        unit: 'wickets',
        date: bestFig.date,
        contextLabel: bestFig.ctx,
        sourceRecordId: bestFig.id,
        sourceTable: 'bowling_performances',
        previousBestValue: bestFig.prevVal,
        previousBestDate: bestFig.prevDate,
        eligibilityRule: 'Minimum 1.0 legal over (6 deliveries) bowled; ranked by wickets then runs conceded',
      });
    }

    // Lowest economy strictly requiring >= 2.0 overs (12 legal deliveries)
    const eligibleEcon = validBowls.filter((r) => r.balls >= 12);
    if (eligibleEcon.length > 0) {
      let bestEcon: { econ: number; overs: number; date: string; id: string; ctx: string; prevVal: number | null; prevDate: string | null } | null = null;
      for (const row of eligibleEcon) {
        if (!bestEcon || row.econ < bestEcon.econ) {
          bestEcon = {
            econ: row.econ,
            overs: row.bw.overs,
            date: row.m.date,
            id: row.m.id,
            ctx: row.ctx.contextLabel,
            prevVal: bestEcon ? bestEcon.econ : null,
            prevDate: bestEcon ? bestEcon.date : null,
          };
        }
      }
      if (bestEcon) {
        pbs.push({
          id: `pb-bowl-econ-${bestEcon.id}`,
          domain: 'cricket',
          metric: 'lowest_bowling_economy',
          label: 'Lowest Bowling Economy (>= 2.0 overs)',
          value: bestEcon.econ,
          formattedValue: `${bestEcon.econ} rpo (${bestEcon.overs} ov)`,
          unit: 'runs/over',
          date: bestEcon.date,
          contextLabel: bestEcon.ctx,
          sourceRecordId: bestEcon.id,
          sourceTable: 'bowling_performances',
          previousBestValue: bestEcon.prevVal,
          previousBestDate: bestEcon.prevDate,
          eligibilityRule: 'Minimum 2.0 overs (12 legal deliveries) so 1-ball spells never distort PBs',
        });
      }
    }
  }

  // Athletic PBs: fastest pace (>= 500m), longest run, peak strength exercise weight
  const runningRows = scoped.physical
    .filter((p) => p.modality === 'running' && (p.distanceMeters ?? 0) >= 500 && p.durationMinutes > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (runningRows.length > 0) {
    let bestPace: { pace: number; distKm: number; date: string; id: string; prevVal: number | null; prevDate: string | null } | null = null;
    for (const r of runningRows) {
      const distKm = (r.distanceMeters ?? 0) / 1000;
      const pace = roundTo(r.durationMinutes / distKm, 2);
      if (!bestPace || pace < bestPace.pace) {
        bestPace = {
          pace,
          distKm: roundTo(distKm, 2),
          date: r.date,
          id: r.sessionId ?? r.id,
          prevVal: bestPace ? bestPace.pace : null,
          prevDate: bestPace ? bestPace.date : null,
        };
      }
    }
    if (bestPace) {
      pbs.push({
        id: `pb-run-pace-${bestPace.id}`,
        domain: 'athletic',
        metric: 'fastest_running_pace',
        label: 'Fastest Running Pace (>= 0.5 km)',
        value: bestPace.pace,
        formattedValue: `${bestPace.pace} min/km (${bestPace.distKm} km)`,
        unit: 'min/km',
        date: bestPace.date,
        contextLabel: 'Running sessions (>= 500m)',
        sourceRecordId: bestPace.id,
        sourceTable: 'physical_training',
        previousBestValue: bestPace.prevVal,
        previousBestDate: bestPace.prevDate,
        eligibilityRule: 'Requires distance >= 500m and duration > 0 minutes',
      });
    }
  }

  const athleticSummary = computeAthleticDevelopmentAnalytics(
    {
      activitySessions: scoped.sessions,
      physicalTraining: scoped.physical,
      sharedWellness: {
        sleepRecords: scoped.sleep,
        recoveryRecords: scoped.recovery,
        nutritionRecords: scoped.nutrition,
      },
    },
    { referenceDate: scoped.effectiveAt, windowDays: 3650 }
  );
  for (const ex of athleticSummary.gym.exerciseProgression.exercises.slice(0, 2)) {
    if (ex.peakWeightKg !== null && ex.entries.length > 0) {
      const peakEntry = ex.entries.reduce((best, cur) =>
        (cur.weightKg ?? -1) > (best.weightKg ?? -1) ? cur : best
      );
      pbs.push({
        id: `pb-gym-${ex.exerciseName.toLowerCase().replace(/\s+/g, '-')}`,
        domain: 'athletic',
        metric: `peak_weight_${ex.exerciseName}`,
        label: `Peak ${ex.exerciseName} Load`,
        value: ex.peakWeightKg,
        formattedValue: `${ex.peakWeightKg} kg`,
        unit: 'kg',
        date: peakEntry.date,
        contextLabel: 'Strength training',
        sourceRecordId: peakEntry.sessionId,
        sourceTable: 'physical_training',
        previousBestValue: ex.startWeightKg !== ex.peakWeightKg ? ex.startWeightKg : null,
        previousBestDate: ex.entries[0]?.date ?? null,
        eligibilityRule: 'Recorded positive resistance load in physical_training',
      });
    }
  }

  // Achieved measurable goals as development milestones
  for (const g of goals) {
    if (g.goalStatus === 'achieved' && g.currentValue !== null) {
      pbs.push({
        id: `pb-goal-${g.id}`,
        domain: 'development',
        metric: `goal_${g.category}`,
        label: `Goal Achieved: ${g.title}`,
        value: g.currentValue,
        formattedValue: `${g.currentValue}${g.unit ? ` ${g.unit}` : ''}`,
        unit: g.unit ?? 'target',
        date: g.progressOverTime?.[g.progressOverTime.length - 1]?.date ?? g.startDate,
        contextLabel: g.categoryLabel,
        sourceRecordId: g.id,
        sourceTable: 'athlete_goals',
        previousBestValue: g.baselineValue,
        previousBestDate: g.startDate,
        eligibilityRule: 'Athlete goal confirmed achieved with verified post-start progress',
      });
    }
  }

  return pbs.sort((a, b) => b.date.localeCompare(a.date));
}

export function buildCricketAndPhysicalMetricSnapshots(
  scoped: ScopedLongitudinalRecords,
  pbs: PersonalBestRecord[]
): {
  cricketMetrics: LongitudinalMetricSnapshot[];
  physicalMetrics: LongitudinalMetricSnapshot[];
  dominantContextLabel: string | null;
  activeContextsCount: number;
} {
  const matchById = new Map(scoped.matches.map((m) => [m.id, m]));
  const contextBuckets = new Map<string, { label: string; matches: Match[] }>();
  for (const m of scoped.matches) {
    const ctx = buildCricketContextIdentity(m);
    const cur = contextBuckets.get(ctx.contextSignature);
    if (cur) cur.matches.push(m);
    else contextBuckets.set(ctx.contextSignature, { label: ctx.contextLabel, matches: [m] });
  }
  const sortedContexts = Array.from(contextBuckets.entries()).sort((a, b) => b[1].matches.length - a[1].matches.length);
  const dominant = sortedContexts[0] ?? null;

  const cricketMetrics: LongitudinalMetricSnapshot[] = [];
  if (dominant) {
    const [sig, { label, matches }] = dominant;
    const matchIds = new Set(matches.map((m) => m.id));
    const batRows = scoped.batting
      .filter((b) => matchIds.has(b.matchId) && isValidBattingRow(b))
      .map((b) => ({
        date: matchById.get(b.matchId)!.date,
        runs: b.runs,
        balls: b.balls,
        boundaryPct: b.runs > 0 ? roundTo((((b.fours ?? 0) * 4 + (b.sixes ?? 0) * 6) / b.runs) * 100, 1) : 0,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (batRows.length > 0) {
      const runsSeries = batRows.map((r) => ({ date: r.date, value: r.runs }));
      const runsCons = computeSeriesConsistency(runsSeries);
      const runsTrend = classifyLongitudinalTrend(runsSeries, { higherIsBetter: true, unit: 'runs' });
      const runsPb = pbs.find((p) => p.metric === 'highest_batting_score');
      cricketMetrics.push({
        metricId: 'cricket:runs_per_innings',
        label: 'Runs per Innings',
        unit: 'runs',
        domain: 'batting',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'higher_is_better',
        currentValue: batRows[batRows.length - 1].runs,
        baselineValue: runsCons.mean,
        previousValue: batRows.length >= 2 ? batRows[batRows.length - 2].runs : null,
        absoluteChange: runsTrend.absDelta,
        relativeChangePct: runsTrend.relDeltaPct,
        observationCount: batRows.length,
        dateRange: runsCons.observationPeriod,
        trend: runsTrend.trend,
        trendNote: runsTrend.note,
        consistency: runsCons,
        personalBestValue: runsPb?.value ?? null,
        personalBestDate: runsPb?.date ?? null,
        dataCoveragePct: roundTo((batRows.length / Math.max(1, matches.length)) * 100, 1),
        limitations: [
          'Scoped strictly to matched cricket context.',
          'Dot-ball percentage requires ball-by-ball telemetry (unavailable in current scorecard schema).',
        ],
      });

      const srSeries = batRows
        .filter((r) => r.balls >= 5)
        .map((r) => ({ date: r.date, value: roundTo((r.runs / r.balls) * 100, 1) }));
      if (srSeries.length > 0) {
        const srCons = computeSeriesConsistency(srSeries);
        const srTrend = classifyLongitudinalTrend(srSeries, { higherIsBetter: true, unit: 'SR' });
        const srPb = pbs.find((p) => p.metric === 'highest_batting_strike_rate');
        cricketMetrics.push({
          metricId: 'cricket:batting_strike_rate',
          label: 'Batting Strike Rate (>= 5 balls)',
          unit: 'SR',
          domain: 'batting',
          contextSignature: sig,
          contextLabel: label,
          polarity: 'higher_is_better',
          currentValue: srSeries[srSeries.length - 1].value,
          baselineValue: srCons.mean,
          previousValue: srSeries.length >= 2 ? srSeries[srSeries.length - 2].value : null,
          absoluteChange: srTrend.absDelta,
          relativeChangePct: srTrend.relDeltaPct,
          observationCount: srSeries.length,
          dateRange: srCons.observationPeriod,
          trend: srTrend.trend,
          trendNote: srTrend.note,
          consistency: srCons,
          personalBestValue: srPb?.value ?? null,
          personalBestDate: srPb?.date ?? null,
          dataCoveragePct: roundTo((srSeries.length / Math.max(1, matches.length)) * 100, 1),
          limitations: ['Excludes <5-ball innings; entry over and target pressure not recorded.'],
        });
      }
    }

    const bowlRows = scoped.bowling
      .filter((bw) => matchIds.has(bw.matchId) && oversToBalls(bw.overs) >= 6)
      .map((bw) => {
        const balls = oversToBalls(bw.overs);
        return {
          date: matchById.get(bw.matchId)!.date,
          econ: roundTo(bw.runsConceded / (balls / 6), 2),
          wickets: bw.wickets,
          balls,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    if (bowlRows.length > 0) {
      const econSeries = bowlRows.map((b) => ({ date: b.date, value: b.econ }));
      const econCons = computeSeriesConsistency(econSeries);
      const econTrend = classifyLongitudinalTrend(econSeries, { higherIsBetter: false, unit: 'rpo' });
      const econPb = pbs.find((p) => p.metric === 'lowest_bowling_economy');
      cricketMetrics.push({
        metricId: 'cricket:bowling_economy',
        label: 'Bowling Economy (>= 1.0 over)',
        unit: 'runs/over',
        domain: 'bowling',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'lower_is_better',
        currentValue: bowlRows[bowlRows.length - 1].econ,
        baselineValue: econCons.mean,
        previousValue: bowlRows.length >= 2 ? bowlRows[bowlRows.length - 2].econ : null,
        absoluteChange: econTrend.absDelta,
        relativeChangePct: econTrend.relDeltaPct,
        observationCount: bowlRows.length,
        dateRange: econCons.observationPeriod,
        trend: econTrend.trend,
        trendNote: econTrend.note,
        consistency: econCons,
        personalBestValue: econPb?.value ?? null,
        personalBestDate: econPb?.date ?? null,
        dataCoveragePct: roundTo((bowlRows.length / Math.max(1, matches.length)) * 100, 1),
        limitations: ['Computed strictly with base-6 legal deliveries; bowling dot-ball % unavailable without ball logs.'],
      });

      const ballSeries = bowlRows.map((b) => ({ date: b.date, value: b.balls }));
      const ballCons = computeSeriesConsistency(ballSeries);
      const ballTrend = classifyLongitudinalTrend(ballSeries, { higherIsBetter: null, unit: 'balls' });
      cricketMetrics.push({
        metricId: 'cricket:bowling_workload_balls',
        label: 'Bowling Spell Workload',
        unit: 'balls',
        domain: 'bowling',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'neutral',
        currentValue: bowlRows[bowlRows.length - 1].balls,
        baselineValue: ballCons.mean,
        previousValue: bowlRows.length >= 2 ? bowlRows[bowlRows.length - 2].balls : null,
        absoluteChange: ballTrend.absDelta,
        relativeChangePct: ballTrend.relDeltaPct,
        observationCount: bowlRows.length,
        dateRange: ballCons.observationPeriod,
        trend: ballTrend.trend,
        trendNote: ballTrend.note,
        consistency: ballCons,
        personalBestValue: Math.max(...bowlRows.map((b) => b.balls)),
        personalBestDate: bowlRows.reduce((best, cur) => (cur.balls > best.balls ? cur : best)).date,
        dataCoveragePct: roundTo((bowlRows.length / Math.max(1, matches.length)) * 100, 1),
        limitations: ['Workload reflects match deliveries bowled only (neutral polarity — higher is not automatically better).'],
      });
    }

    const fieldRows = scoped.fielding
      .filter((f) => matchIds.has(f.matchId))
      .map((f) => ({
        date: matchById.get(f.matchId)!.date,
        contributions: (f.catches ?? 0) + (f.runOuts ?? 0) + (f.stumpings ?? 0),
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (fieldRows.length > 0) {
      const fSeries = fieldRows.map((f) => ({ date: f.date, value: f.contributions }));
      const fCons = computeSeriesConsistency(fSeries, { allowCv: false });
      const fTrend = classifyLongitudinalTrend(fSeries, { higherIsBetter: true, unit: 'actions' });
      cricketMetrics.push({
        metricId: 'cricket:fielding_contributions',
        label: 'Fielding Dismissal Contributions',
        unit: 'actions',
        domain: 'fielding',
        contextSignature: sig,
        contextLabel: label,
        polarity: 'higher_is_better',
        currentValue: fieldRows[fieldRows.length - 1].contributions,
        baselineValue: fCons.mean,
        previousValue: fieldRows.length >= 2 ? fieldRows[fieldRows.length - 2].contributions : null,
        absoluteChange: fTrend.absDelta,
        relativeChangePct: fTrend.relDeltaPct,
        observationCount: fieldRows.length,
        dateRange: fCons.observationPeriod,
        trend: fTrend.trend,
        trendNote: fTrend.note,
        consistency: fCons,
        personalBestValue: Math.max(...fieldRows.map((f) => f.contributions)),
        personalBestDate: fieldRows.reduce((best, cur) => (cur.contributions > best.contributions ? cur : best)).date,
        dataCoveragePct: roundTo((fieldRows.length / Math.max(1, matches.length)) * 100, 1),
        limitations: ['Fielding efficiency/conversion rate is omitted because opportunity-level chances are not recorded.'],
      });
    }
  }

  // Physical development metrics (running pace & strength session volume)
  const physicalMetrics: LongitudinalMetricSnapshot[] = [];
  const runPaceSeries = scoped.physical
    .filter((p) => p.modality === 'running' && (p.distanceMeters ?? 0) >= 500 && p.durationMinutes > 0)
    .map((p) => ({
      date: p.date,
      value: roundTo(p.durationMinutes / ((p.distanceMeters ?? 0) / 1000), 2),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (runPaceSeries.length > 0) {
    const cons = computeSeriesConsistency(runPaceSeries);
    const tr = classifyLongitudinalTrend(runPaceSeries, { higherIsBetter: false, unit: 'min/km' });
    const pacePb = pbs.find((p) => p.metric === 'fastest_running_pace');
    physicalMetrics.push({
      metricId: 'athletic:running_pace',
      label: 'Running Pace (>= 0.5 km)',
      unit: 'min/km',
      domain: 'athletic',
      contextSignature: 'running_>=500m',
      contextLabel: 'Compatible running sessions (>= 500m)',
      polarity: 'lower_is_better',
      currentValue: runPaceSeries[runPaceSeries.length - 1].value,
      baselineValue: cons.mean,
      previousValue: runPaceSeries.length >= 2 ? runPaceSeries[runPaceSeries.length - 2].value : null,
      absoluteChange: tr.absDelta,
      relativeChangePct: tr.relDeltaPct,
      observationCount: runPaceSeries.length,
      dateRange: cons.observationPeriod,
      trend: tr.trend,
      trendNote: tr.note,
      consistency: cons,
      personalBestValue: pacePb?.value ?? null,
      personalBestDate: pacePb?.date ?? null,
      dataCoveragePct: 100,
      limitations: ['Terrain, wind, and intervals vs steady-state sub-type are not separated cleanly.'],
    });
  }

  const ratedLoads = scoped.sessions
    .filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe))
    .map((s) => ({
      date: s.date,
      value: calculateSessionLoad(s.durationMinutes, s.rpe as number),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  if (ratedLoads.length > 0) {
    const cons = computeSeriesConsistency(ratedLoads);
    const tr = classifyLongitudinalTrend(ratedLoads, { higherIsBetter: null, unit: 'AU' });
    physicalMetrics.push({
      metricId: 'athletic:session_load',
      label: 'Rated Session Training Load',
      unit: 'AU',
      domain: 'athletic',
      contextSignature: 'rated_sessions',
      contextLabel: 'All RPE-rated training sessions',
      polarity: 'neutral',
      currentValue: ratedLoads[ratedLoads.length - 1].value,
      baselineValue: cons.mean,
      previousValue: ratedLoads.length >= 2 ? ratedLoads[ratedLoads.length - 2].value : null,
      absoluteChange: tr.absDelta,
      relativeChangePct: tr.relDeltaPct,
      observationCount: ratedLoads.length,
      dateRange: cons.observationPeriod,
      trend: tr.trend,
      trendNote: tr.note,
      consistency: cons,
      personalBestValue: null,
      personalBestDate: null,
      dataCoveragePct: roundTo((ratedLoads.length / Math.max(1, scoped.sessions.length)) * 100, 1),
      limitations: ['Unrated sessions excluded cleanly; higher AU is neutral, not automatically better.'],
    });
  }

  return {
    cricketMetrics,
    physicalMetrics,
    dominantContextLabel: dominant?.[1].label ?? null,
    activeContextsCount: sortedContexts.length,
  };
}

export function identifyDevelopmentPhases(
  scoped: ScopedLongitudinalRecords,
  phaseNotesByPhaseId: Record<string, string> = {}
): DevelopmentPhaseSegment[] {
  const allDates = [
    ...scoped.matches.map((m) => m.date),
    ...scoped.sessions.map((s) => s.date),
  ].sort();
  if (allDates.length === 0) return [];

  // Group active history by calendar month YYYY-MM
  const monthBuckets = new Map<string, { matches: Match[]; sessions: ActivitySession[] }>();
  for (const m of scoped.matches) {
    const ym = m.date.slice(0, 7);
    const cur = monthBuckets.get(ym) ?? { matches: [], sessions: [] };
    cur.matches.push(m);
    monthBuckets.set(ym, cur);
  }
  for (const s of scoped.sessions) {
    const ym = s.date.slice(0, 7);
    const cur = monthBuckets.get(ym) ?? { matches: [], sessions: [] };
    cur.sessions.push(s);
    monthBuckets.set(ym, cur);
  }

  const months = Array.from(monthBuckets.keys()).sort();
  const matchById = new Map(scoped.matches.map((m) => [m.id, m]));
  const phases: DevelopmentPhaseSegment[] = [];

  let prevAvgDuration: number | null = null;
  let prevAvgRuns: number | null = null;

  for (let i = 0; i < months.length; i++) {
    const ym = months[i];
    const bucket = monthBuckets.get(ym)!;
    const dates = [...bucket.matches.map((m) => m.date), ...bucket.sessions.map((s) => s.date)].sort();
    const startDate = dates[0];
    const endDate = dates[dates.length - 1];
    const mIds = new Set(bucket.matches.map((m) => m.id));
    const bats = scoped.batting.filter((b) => mIds.has(b.matchId) && isValidBattingRow(b));
    const totalMins = bucket.sessions.reduce((s, r) => s + r.durationMinutes, 0);
    const avgRuns = bats.length > 0 ? bats.reduce((s, b) => s + b.runs, 0) / bats.length : null;

    let phaseType: DevelopmentPhaseType = 'stable_performance';
    let summary = `${bucket.matches.length} match(es) and ${bucket.sessions.length} training session(s) (${totalMins} min).`;
    let evidenceBasis = 'Monthly observed activity and match totals.';

    if (i === 0 && bucket.matches.length + bucket.sessions.length < 4) {
      phaseType = 'initial_collection';
      summary = `Initial observation window with ${bucket.matches.length} match(es) and ${bucket.sessions.length} session(s).`;
    } else if (prevAvgDuration !== null && prevAvgDuration > 0 && totalMins > prevAvgDuration * 1.35 && bucket.sessions.length >= 3) {
      phaseType = 'increased_training';
      summary = `Recorded training duration increased to ${totalMins} min (${bucket.sessions.length} sessions vs prior month ${prevAvgDuration} min).`;
      evidenceBasis = 'Observed training duration delta > +35% month-over-month.';
    } else if (prevAvgDuration !== null && prevAvgDuration > 0 && totalMins < prevAvgDuration * 0.65) {
      phaseType = 'reduced_training';
      summary = `Recorded training volume was lower (${totalMins} min vs prior month ${prevAvgDuration} min) — reflects logged entries only, without inferring cause.`;
      evidenceBasis = 'Observed logged training volume change > -35% month-over-month.';
    } else if (bats.length >= 3 && prevAvgRuns !== null && avgRuns !== null) {
      const sd = Math.sqrt(bats.reduce((s, b) => s + (b.runs - avgRuns) ** 2, 0) / bats.length);
      if (avgRuns > prevAvgRuns + 6) {
        phaseType = 'improving_performance';
        summary = `Batting output averaged ${roundTo(avgRuns, 1)} runs across ${bats.length} innings vs prior month ${roundTo(prevAvgRuns, 1)}.`;
        evidenceBasis = 'Chronological monthly batting mean progression.';
      } else if (avgRuns < prevAvgRuns - 6) {
        phaseType = 'declining_performance';
        summary = `Batting output averaged ${roundTo(avgRuns, 1)} runs across ${bats.length} innings vs prior month ${roundTo(prevAvgRuns, 1)}.`;
        evidenceBasis = 'Chronological monthly batting mean comparison.';
      } else if (sd > avgRuns * 0.75) {
        phaseType = 'high_variability';
        summary = `Batting scores showed high spread (SD ${roundTo(sd, 1)} runs around mean ${roundTo(avgRuns, 1)}).`;
        evidenceBasis = 'Monthly standard deviation relative to mean.';
      }
    }

    const phaseId = `phase-${ym}`;
    phases.push({
      id: phaseId,
      label: ym,
      phaseType,
      startDate,
      endDate,
      contributingMatches: bucket.matches.length,
      contributingSessions: bucket.sessions.length,
      summary,
      evidenceBasis,
      athleteContextNote: phaseNotesByPhaseId[phaseId] ?? null,
      limitations: [
        'Monthly segment labels describe recorded changes only and never infer physiological injury, illness, or motivation.',
      ],
    });

    if (totalMins > 0) prevAvgDuration = totalMins;
    if (avgRuns !== null && bats.length >= 2) prevAvgRuns = avgRuns;
  }

  // Note: matchById retained for validation of context matches
  void matchById;
  return phases.sort((a, b) => b.label.localeCompare(a.label));
}

export function analyzeRoleEvolution(
  athlete: Athlete | null,
  scoped: ScopedLongitudinalRecords
): RoleEvolutionSummary {
  const declared = {
    playingRole: athlete?.playingRole ?? null,
    battingStyle: athlete?.battingStyle ?? null,
    bowlingStyle: athlete?.bowlingStyle ?? null,
    preferredBattingPosition: athlete?.preferredBattingPosition ?? null,
    primaryFormats: parseArrayJson(athlete?.primaryFormatsJson),
    developmentPriorities: parseArrayJson(athlete?.developmentPrioritiesJson),
    trainingEnvironment: athlete?.trainingEnvironment ?? null,
    updatedAt: athlete?.updatedAt ?? null,
  };

  const batByMatch = new Map(scoped.batting.map((b) => [b.matchId, b]));
  const bowlByMatch = new Map(scoped.bowling.map((b) => [b.matchId, b]));

  const buildPeriod = (label: string, subset: Match[]): RoleParticipationPeriod => {
    let batCount = 0;
    let bowlCount = 0;
    let totalBallsBowled = 0;
    const batPositions: number[] = [];
    const formatCounts = new Map<string, number>();
    const ctxCounts = new Map<string, { label: string; count: number }>();

    for (const m of subset) {
      const bat = batByMatch.get(m.id);
      if (bat && isValidBattingRow(bat)) {
        batCount++;
        if (typeof bat.battingPosition === 'number' && bat.battingPosition > 0) {
          batPositions.push(bat.battingPosition);
        }
      }
      const bw = bowlByMatch.get(m.id);
      if (bw && oversToBalls(bw.overs) > 0) {
        bowlCount++;
        totalBallsBowled += oversToBalls(bw.overs);
      }
      formatCounts.set(m.format, (formatCounts.get(m.format) ?? 0) + 1);
      const ctx = buildCricketContextIdentity(m);
      const cur = ctxCounts.get(ctx.contextSignature);
      if (cur) cur.count++;
      else ctxCounts.set(ctx.contextSignature, { label: ctx.contextLabel, count: 1 });
    }

    const domFormat = Array.from(formatCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const domCtx = Array.from(ctxCounts.values()).sort((a, b) => b.count - a.count)[0]?.label ?? null;
    let observedBalance: RoleParticipationPeriod['observedBalance'] = 'limited_matches';
    if (subset.length >= 3) {
      const batRatio = batCount / subset.length;
      const bowlRatio = bowlCount / subset.length;
      if (batRatio >= 0.6 && bowlRatio >= 0.5) observedBalance = 'all_round';
      else if (batRatio > bowlRatio + 0.25) observedBalance = 'batting_heavy';
      else if (bowlRatio > batRatio + 0.25) observedBalance = 'bowling_heavy';
      else observedBalance = 'all_round';
    }

    return {
      periodLabel: label,
      startDate: subset[0].date,
      endDate: subset[subset.length - 1].date,
      matchesCount: subset.length,
      battingInnings: batCount,
      bowlingSpells: bowlCount,
      bowlingBalls: totalBallsBowled,
      avgBattingPosition:
        batPositions.length > 0
          ? roundTo(batPositions.reduce((s, v) => s + v, 0) / batPositions.length, 1)
          : null,
      dominantFormat: domFormat,
      dominantContextLabel: domCtx,
      observedBalance,
    };
  };

  const periods: RoleParticipationPeriod[] = [];
  if (scoped.matches.length >= 6) {
    const mid = Math.floor(scoped.matches.length / 2);
    periods.push(buildPeriod('Earlier History', scoped.matches.slice(0, mid)));
    periods.push(buildPeriod('Recent History', scoped.matches.slice(mid)));
  } else if (scoped.matches.length > 0) {
    periods.push(buildPeriod('Recorded History', scoped.matches));
  }

  let roleTransitionObserved = false;
  let roleTransitionNote: string | null = null;
  if (periods.length === 2) {
    const [early, recent] = periods;
    if (
      early.observedBalance !== 'limited_matches' &&
      recent.observedBalance !== 'limited_matches' &&
      early.observedBalance !== recent.observedBalance
    ) {
      roleTransitionObserved = true;
      roleTransitionNote = `Observed match participation shifted from ${early.observedBalance.replace('_', ' ')} (${early.battingInnings} bat / ${early.bowlingSpells} bowl in ${early.matchesCount} matches) to ${recent.observedBalance.replace('_', ' ')} (${recent.battingInnings} bat / ${recent.bowlingSpells} bowl in ${recent.matchesCount} matches). Athlete-declared role remains preserved unless updated by the athlete.`;
    } else if (
      early.avgBattingPosition !== null &&
      recent.avgBattingPosition !== null &&
      Math.abs(recent.avgBattingPosition - early.avgBattingPosition) >= 1.8
    ) {
      roleTransitionObserved = true;
      roleTransitionNote = `Average recorded batting entry shifted from #${early.avgBattingPosition} to #${recent.avgBattingPosition} across comparable windows.`;
    }
  }

  const allContexts = new Set(scoped.matches.map((m) => buildCricketContextIdentity(m).contextLabel));
  const incompatibleContextWarnings: string[] = [];
  if (allContexts.size > 1) {
    incompatibleContextWarnings.push(
      `Matches span ${allContexts.size} distinct playing contexts (${Array.from(allContexts).join('; ')}); cross-context statistics are isolated rather than merged.`
    );
  }
  if (declared.bowlingStyle) {
    incompatibleContextWarnings.push(
      `Current declared bowling style is '${declared.bowlingStyle}'; historical spells logged prior to a style change are not directly interchangeable.`
    );
  }

  const totalBat = scoped.batting.filter(isValidBattingRow).length;
  const totalBowl = scoped.bowling.filter((b) => oversToBalls(b.overs) > 0).length;
  const inferredParticipationSummary =
    scoped.matches.length === 0
      ? 'No active matches recorded yet; only athlete-declared profile context is available.'
      : `Across ${scoped.matches.length} active match(es): batted in ${totalBat} innings and bowled in ${totalBowl} spell(s). ${
          periods[periods.length - 1]?.observedBalance !== 'limited_matches'
            ? `Recent participation leans ${periods[periods.length - 1].observedBalance.replace('_', ' ')}.`
            : 'Match count is too small to infer role balance reliably.'
        }`;

  return {
    declared,
    inferredParticipationSummary,
    periods,
    roleTransitionObserved,
    roleTransitionNote,
    incompatibleContextWarnings,
    limitations: [
      'ELEVN never rewrites an athlete-declared cricket role automatically from match sample patterns.',
      'Historical bowling records do not track per-spell pace-vs-spin metadata when style changes in profile.',
    ],
  };
}

export function analyzeTrainingAndWellnessProfiles(
  scoped: ScopedLongitudinalRecords,
  windowDays = 30,
  declaredPriorities: string[] = []
): {
  trainingProfile: TrainingDevelopmentProfile;
  recoveryNutritionProfile: RecoveryAndNutritionProfile;
} {
  const end = scoped.effectiveAt;
  const start = subtractDaysIso(end, Math.max(0, windowDays - 1));
  const prevEnd = subtractDaysIso(start, 1);
  const prevStart = subtractDaysIso(prevEnd, Math.max(0, windowDays - 1));

  const curSessions = scoped.sessions.filter((s) => s.date >= start && s.date <= end);
  const prevSessions = scoped.sessions.filter((s) => s.date >= prevStart && s.date <= prevEnd);

  const curDuration = curSessions.reduce((s, r) => s + r.durationMinutes, 0);
  const prevDuration = prevSessions.reduce((s, r) => s + r.durationMinutes, 0);
  const curRated = curSessions.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
  const prevRated = prevSessions.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
  const curLoad = curRated.length > 0 ? curRated.reduce((s, r) => s + calculateSessionLoad(r.durationMinutes, r.rpe as number), 0) : null;
  const prevLoad = prevRated.length > 0 ? prevRated.reduce((s, r) => s + calculateSessionLoad(r.durationMinutes, r.rpe as number), 0) : null;

  const cricketSessions = curSessions.filter((s) => s.trainingDomain === 'CRICKET_SKILL');
  const physicalSessions = curSessions.filter((s) => s.trainingDomain === 'PHYSICAL');
  const recoverySessions = curSessions.filter((s) => s.trainingDomain === 'RECOVERY');

  const activityMap = new Map<string, { sessions: number; durationMinutes: number }>();
  for (const s of curSessions) {
    const key = s.activityType;
    const prev = activityMap.get(key) ?? { sessions: 0, durationMinutes: 0 };
    prev.sessions++;
    prev.durationMinutes += s.durationMinutes;
    activityMap.set(key, prev);
  }
  const skillDistribution: TrainingSkillShare[] = Array.from(activityMap.entries())
    .map(([activityType, stats]) => ({
      activityType,
      sessions: stats.sessions,
      durationMinutes: stats.durationMinutes,
      sharePct: curDuration > 0 ? roundTo((stats.durationMinutes / curDuration) * 100, 1) : 0,
    }))
    .sort((a, b) => b.durationMinutes - a.durationMinutes);

  const activeTrainingDates = new Set(curSessions.map((s) => s.date));
  const activeMatchDates = new Set(scoped.matches.filter((m) => m.date >= start && m.date <= end).map((m) => m.date));
  const activeAnyDates = new Set([...activeTrainingDates, ...activeMatchDates]);
  const restDaysInWindow = Math.max(0, windowDays - activeAnyDates.size);

  const durationDeltaPct =
    prevDuration > 0 ? roundTo(((curDuration - prevDuration) / prevDuration) * 100, 1) : null;
  const loadDeltaPct =
    curLoad !== null && prevLoad !== null && prevLoad > 0
      ? roundTo(((curLoad - prevLoad) / prevLoad) * 100, 1)
      : null;

  const battingShare = skillDistribution
    .filter((d) => /bat|net/i.test(d.activityType))
    .reduce((s, d) => s + d.sharePct, 0);
  const bowlingShare = skillDistribution
    .filter((d) => /bowl/i.test(d.activityType))
    .reduce((s, d) => s + d.sharePct, 0);

  let priorityEvolutionNote = 'No athlete development priorities recorded yet.';
  if (declaredPriorities.length > 0) {
    if (curSessions.length === 0) {
      priorityEvolutionNote = `Declared priorities (${declaredPriorities.join(', ')}) have 0 training sessions logged inside the last ${windowDays} days.`;
    } else {
      priorityEvolutionNote = `Declared priorities (${declaredPriorities.join(', ')}) vs recent ${windowDays}d recorded allocation: Cricket skill ${roundTo((cricketSessions.reduce((s, r) => s + r.durationMinutes, 0) / Math.max(1, curDuration)) * 100, 1)}% (batting/nets ${roundTo(battingShare, 1)}%, bowling ${roundTo(bowlingShare, 1)}%), Physical ${roundTo((physicalSessions.reduce((s, r) => s + r.durationMinutes, 0) / Math.max(1, curDuration)) * 100, 1)}%.`;
    }
  }

  const trainingProfile: TrainingDevelopmentProfile = {
    windowLabel: `Last ${windowDays} days (${start} to ${end})`,
    sessionCount: curSessions.length,
    cricketSkillSessions: cricketSessions.length,
    physicalSessions: physicalSessions.length,
    recoverySessions: recoverySessions.length,
    totalDurationMinutes: curDuration,
    cricketDurationMinutes: cricketSessions.reduce((s, r) => s + r.durationMinutes, 0),
    physicalDurationMinutes: physicalSessions.reduce((s, r) => s + r.durationMinutes, 0),
    ratedSessionsCount: curRated.length,
    unratedSessionsCount: curSessions.length - curRated.length,
    totalLoadAU: curLoad,
    avgSessionsPerWeek: curSessions.length > 0 ? roundTo((curSessions.length / windowDays) * 7, 1) : null,
    restDaysInWindow,
    skillDistribution,
    recentVsPriorDurationDeltaPct: durationDeltaPct,
    recentVsPriorLoadDeltaPct: loadDeltaPct,
    consistencyNote:
      curSessions.length >= 4
        ? `Logged ${curSessions.length} session(s) across ${activeTrainingDates.size} day(s) in ${windowDays} days (~${roundTo((curSessions.length / windowDays) * 7, 1)}/week); ${restDaysInWindow} non-logged rest/inactive day(s).`
        : `Only ${curSessions.length} session(s) logged inside the last ${windowDays} days.`,
    priorityEvolutionNote,
    limitations: [
      'Unrated sessions (RPE null) are retained in duration and session counts but omitted from AU load totals.',
      'Higher training volume is descriptive only and never interpreted as superior preparation or injury/overtraining risk.',
    ],
  };

  // Recovery & Nutrition across the same window (excluding ambiguous nutrition totals)
  const wSleep = scoped.sleep.filter((s) => s.date >= start && s.date <= end);
  const wRec = scoped.recovery.filter((r) => r.date >= start && r.date <= end);
  const wNutRaw = scoped.nutrition.filter((n) => n.date >= start && n.date <= end);
  const nutByDay = new Map<string, NutritionRecord[]>();
  for (const row of wNutRaw) {
    const arr = nutByDay.get(row.date) ?? [];
    arr.push(row);
    nutByDay.set(row.date, arr);
  }
  const ambiguousDays = new Set(
    Array.from(nutByDay.entries())
      .filter(([, rows]) => rows.length > 1 && rows.some((r) => !r.mealType || r.mealType === 'daily_total'))
      .map(([d]) => d)
  );
  const validNut = wNutRaw.filter((r) => !ambiguousDays.has(r.date));

  const wellnessReport = computeSharedWellnessAnalytics(
    { sleepRecords: wSleep, recoveryRecords: wRec, nutritionRecords: validNut },
    { referenceDate: end, windowDays }
  );
  const sleepCons = computeSeriesConsistency(wSleep.map((s) => ({ date: s.date, value: s.durationHours })));
  const sleepTrend = classifyLongitudinalTrend(
    wSleep.map((s) => ({ date: s.date, value: s.durationHours })),
    { higherIsBetter: true, unit: 'hours' }
  );
  const bedtimeStats = summarizeSeries(wSleep.map((s) => parseClockMinutes(s.bedtime, true)));
  const wakeStats = summarizeSeries(wSleep.map((s) => parseClockMinutes(s.wakeTime, false)));

  const energySeries = wRec
    .filter((r) => typeof r.energy === 'number')
    .map((r) => ({ date: r.date, value: r.energy as number }));
  const fatigueSeries = wRec
    .filter((r) => typeof r.fatigue === 'number')
    .map((r) => ({ date: r.date, value: r.fatigue as number }));
  const energyTrend = classifyLongitudinalTrend(energySeries, { higherIsBetter: true, unit: 'pts' });
  const fatigueTrend = classifyLongitudinalTrend(fatigueSeries, { higherIsBetter: false, unit: 'pts' });

  const nutAgg = aggregateRecordedNutrition(validNut);
  const loggedSleepDays = new Set(wSleep.map((s) => s.date)).size;
  const loggedRecDays = new Set(wRec.map((r) => r.date)).size;

  const recoveryNutritionProfile: RecoveryAndNutritionProfile = {
    sleep: {
      loggedNights: wSleep.length,
      windowDays,
      loggingCompletenessPct: roundTo((loggedSleepDays / windowDays) * 100, 1),
      meanDurationHours: wellnessReport.sleep.durationHours.mean,
      stdDevHours: sleepCons.stdDev,
      madHours: sleepCons.mad,
      bedtimeConsistencySdMinutes: bedtimeStats.stdDev !== null ? roundTo(bedtimeStats.stdDev, 1) : null,
      wakeConsistencySdMinutes: wakeStats.stdDev !== null ? roundTo(wakeStats.stdDev, 1) : null,
      trend: sleepTrend.trend,
    },
    recovery: {
      checkInCount: wRec.length,
      loggingCompletenessPct: roundTo((loggedRecDays / windowDays) * 100, 1),
      meanEnergy: wellnessReport.recovery.energy.mean,
      meanFatigue: wellnessReport.recovery.fatigue.mean,
      meanSoreness: wellnessReport.recovery.soreness.mean,
      meanStress: wellnessReport.recovery.stress.mean,
      energyTrend: energyTrend.trend,
      fatigueTrend: fatigueTrend.trend,
    },
    nutrition: {
      loggedDays: nutAgg.dailySeries.length,
      windowDays,
      loggingCompletenessPct: roundTo((nutByDay.size / windowDays) * 100, 1),
      ambiguousDaysExcluded: ambiguousDays.size,
      meanCaloriesKcal: wellnessReport.nutrition.dailyCaloriesKcal.mean,
      meanProteinG: wellnessReport.nutrition.dailyProteinG.mean,
      meanCarbohydratesG: wellnessReport.nutrition.dailyCarbohydratesG.mean,
      meanFatG: wellnessReport.nutrition.dailyFatG.mean,
      meanWaterMl: wellnessReport.nutrition.dailyWaterMl.mean,
    },
    limitations: [
      'Missing sleep, recovery, or nutrition logs indicate unrecorded days — never insufficient sleep, zero intake, or poor physiology.',
      'ELEVN preserves recovery and nutrition scales independently without synthesizing an unvalidated readiness score or medical inference.',
    ],
  };

  void CRICKET_ACTIVITY_TYPES;
  return { trainingProfile, recoveryNutritionProfile };
}
