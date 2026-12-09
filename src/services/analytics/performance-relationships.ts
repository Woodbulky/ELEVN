import { oversToBalls } from '@/engines/cricket-metrics';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  Match,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import { CRICKET_ACTIVITY_TYPES, PHYSICAL_ACTIVITY_TYPES, type DataClass } from '@/types';
import { buildCricketContextIdentity, type CricketContextFilter } from './cricket-performance';
import {
  type BivariateStatistics,
  computeBivariateStatistics,
} from './statistical-relations';
import {
  type AnalyticsScopeParams,
  filterByDateWindow,
  resolveAnalyticsContext,
  roundTo,
  sortChronologicalAsc,
  subtractDaysIso,
  todayIsoDate,
} from './utils';

// ─── Types ──────────────────────────────────────────────────────────────────

export type RelationshipCategory =
  | 'sleep_and_performance'
  | 'previous_day_training_and_performance'
  | 'accumulated_cricket_load_and_performance'
  | 'physical_training_and_cricket'
  | 'recovery_and_training_rpe';

export interface PairedObservationPoint {
  date: string;
  factorDate: string;
  xValue: number;
  yValue: number;
  note?: string;
}

export interface RelationshipEvidenceItem {
  id: string;
  category: RelationshipCategory;
  title: string;
  factorLabel: string;
  targetLabel: string;
  lagDays: number;
  lagDescription: string;
  contextScope: string;
  // Required Evidence fields
  numberOfRecords: number;
  minRequiredSampleSize: number;
  adequateSample: boolean;
  timePeriod: {
    earliestDate: string | null;
    latestDate: string | null;
  };
  // Statistical outputs (null whenever sample size < minRequiredSampleSize or zero variance)
  statistics: BivariateStatistics | null;
  comparableObservations: PairedObservationPoint[];
  missingData: {
    totalCandidateEvents: number;
    pairedRecordsCount: number;
    excludedCount: number;
    excludedMissingFactorCount: number;
    excludedUnratedLoadCount: number;
    details: string[];
  };
  limitations: string[];
  // Strictly associative wording — never causal!
  conclusion: string;
}

export interface PerformanceRelationshipsDataset {
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  activitySessions: ActivitySession[];
  cricketSkillTraining: CricketSkillTraining[];
  physicalTraining: PhysicalTraining[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
}

export interface PerformanceRelationshipsReport {
  domain: 'performance_relationships';
  referenceDate: string;
  windowDays: number | null;
  minRequiredSampleSize: number;
  cricketContextIsolation: {
    contextsEvaluated: number;
    mixedContextsPrevented: boolean;
    note: string;
  };
  relationships: RelationshipEvidenceItem[];
  adequateRelationshipsCount: number;
  insufficientRelationshipsCount: number;
  epistemicGuardrail: string;
}

// ─── Alignment Helpers ──────────────────────────────────────────────────────

interface DomainLoadEntry {
  date: string;
  durationMinutes: number;
  rpe: number | null;
  load: number | null;
  domain: 'CRICKET' | 'PHYSICAL';
}

function buildUnifiedLoadTimeline(dataset: PerformanceRelationshipsDataset): DomainLoadEntry[] {
  const entries: DomainLoadEntry[] = [];
  const seenSessions = new Set<string>();
  const cricketTypes = new Set<string>([...CRICKET_ACTIVITY_TYPES, 'wicket_keeping', 'all_round']);
  const physTypes = new Set<string>([...PHYSICAL_ACTIVITY_TYPES, 'mobility', 'recovery']);

  for (const s of dataset.activitySessions) {
    seenSessions.add(s.id);
    const actLower = s.activityType.toLowerCase();
    const isCricket = s.trainingDomain === 'CRICKET_SKILL' || cricketTypes.has(actLower);
    entries.push({
      date: s.date,
      durationMinutes: s.durationMinutes,
      rpe: s.rpe,
      load: s.rpe != null ? s.durationMinutes * s.rpe : null,
      domain: isCricket ? 'CRICKET' : 'PHYSICAL',
    });
  }

  for (const sk of dataset.cricketSkillTraining) {
    if (sk.sessionId && seenSessions.has(sk.sessionId)) continue;
    entries.push({
      date: sk.date,
      durationMinutes: sk.durationMinutes,
      rpe: sk.rpe,
      load: sk.rpe != null ? sk.durationMinutes * sk.rpe : null,
      domain: 'CRICKET',
    });
  }

  for (const ph of dataset.physicalTraining) {
    if (ph.sessionId && seenSessions.has(ph.sessionId)) continue;
    const modLower = ph.modality.toLowerCase();
    if (!physTypes.has(modLower) && ph.modality !== 'physical') continue;
    entries.push({
      date: ph.date,
      durationMinutes: ph.durationMinutes,
      rpe: ph.rpe,
      load: ph.rpe != null ? ph.durationMinutes * ph.rpe : null,
      domain: 'PHYSICAL',
    });
  }

  return sortChronologicalAsc(entries);
}

function getSleepForMatchDate(sleepByDate: Map<string, SleepRecord>, date: string): SleepRecord | null {
  if (sleepByDate.has(date)) return sleepByDate.get(date)!;
  const prev = subtractDaysIso(date, 1);
  return sleepByDate.get(prev) ?? null;
}

function computeWindowDomainLoad(
  entries: DomainLoadEntry[],
  windowStart: string,
  windowEnd: string,
  activeTrackingAnchorDate: string,
  domainFilter?: 'CRICKET' | 'PHYSICAL'
): { load: number | null; duration: number | null; reason: 'ok' | 'unrated' | 'untracked' } {
  const scopedAll = domainFilter ? entries.filter(e => e.domain === domainFilter) : entries;
  if (scopedAll.length === 0) return { load: null, duration: null, reason: 'untracked' };

  // Confirm athlete had active training logs around +/-30 days so a gap means genuine rest (0), not untracked life
  const nearStart = subtractDaysIso(activeTrackingAnchorDate, 30);
  const nearEnd = subtractDaysIso(activeTrackingAnchorDate, -30);
  const hasNearbyLogs = scopedAll.some(e => e.date >= nearStart && e.date <= nearEnd);
  if (!hasNearbyLogs) return { load: null, duration: null, reason: 'untracked' };

  const inWin = scopedAll.filter(e => e.date >= windowStart && e.date <= windowEnd);
  if (inWin.length === 0) return { load: 0, duration: 0, reason: 'ok' };

  const duration = inWin.reduce((s, e) => s + e.durationMinutes, 0);
  const rated = inWin.filter(e => e.load != null);
  if (rated.length === 0) {
    return { load: null, duration, reason: 'unrated' };
  }
  return {
    load: rated.reduce((s, e) => s + e.load!, 0),
    duration,
    reason: 'ok',
  };
}

function assembleRelationshipEvidence(params: {
  id: string;
  category: RelationshipCategory;
  title: string;
  factorLabel: string;
  targetLabel: string;
  lagDays: number;
  lagDescription: string;
  contextScope: string;
  totalCandidateEvents: number;
  pairedPoints: PairedObservationPoint[];
  excludedMissingFactorCount: number;
  excludedUnratedLoadCount: number;
  minRequiredSampleSize: number;
  extraLimitations?: string[];
}): RelationshipEvidenceItem {
  const sortedPoints = [...params.pairedPoints].sort((a, b) => a.date.localeCompare(b.date));
  const numberOfRecords = sortedPoints.length;
  const adequateSample = numberOfRecords >= params.minRequiredSampleSize;
  const excludedCount = Math.max(0, params.totalCandidateEvents - numberOfRecords);

  const timePeriod = {
    earliestDate: sortedPoints[0]?.date ?? null,
    latestDate: sortedPoints[sortedPoints.length - 1]?.date ?? null,
  };

  let statistics: BivariateStatistics | null = null;
  let zeroVariance = false;

  if (adequateSample) {
    const rawStats = computeBivariateStatistics(
      sortedPoints.map(p => ({ x: p.xValue, y: p.yValue })),
      params.minRequiredSampleSize
    );
    if (rawStats.pearson === null && rawStats.spearman === null) {
      zeroVariance = true;
      statistics = null;
    } else {
      statistics = rawStats;
    }
  }

  const missingDetails: string[] = [];
  if (params.excludedMissingFactorCount > 0) {
    missingDetails.push(`${params.excludedMissingFactorCount} event(s) excluded due to unrecorded ${params.factorLabel}`);
  }
  if (params.excludedUnratedLoadCount > 0) {
    missingDetails.push(`${params.excludedUnratedLoadCount} event(s) excluded because prior training sessions were missing RPE`);
  }

  const limitations: string[] = [
    'Observational association only — correlation and linear regression never prove causation.',
    'External confounders (match situation, opponent strength, playing conditions, travel, nutrition timing) are not held constant.',
  ];
  if (numberOfRecords > 0 && numberOfRecords < 12) {
    limitations.push(`Small sample (n = ${numberOfRecords}) increases sensitivity to individual outlier sessions.`);
  }
  if (zeroVariance) {
    limitations.push('One or both variables have zero variance across available observations; correlation is undefined.');
  }
  if (params.extraLimitations) {
    limitations.push(...params.extraLimitations);
  }

  let conclusion: string;
  if (!adequateSample) {
    conclusion = `Insufficient paired sample size (n = ${numberOfRecords}; minimum ${params.minRequiredSampleSize} required) — no statistical conclusion drawn.`;
  } else if (zeroVariance || !statistics?.pearson) {
    conclusion = `Statistical correlation unavailable (n = ${numberOfRecords}; zero variance in predictor or target) — no conclusion drawn.`;
  } else {
    const { pearson, spearman, regression } = statistics;
    const strengthWords: Record<string, string> = {
      negligible: 'negligible',
      weak: 'weak',
      moderate: 'moderate',
      strong: 'strong',
      very_strong: 'very strong',
    };
    const pText = pearson.pValue !== null ? `, p = ${pearson.pValue}` : '';
    const rhoText = spearman ? `; Spearman rho = ${spearman.r}` : '';
    const regText = regression
      ? `; simple linear fit: ${regression.slope >= 0 ? '+' : ''}${regression.slope} per +1 ${params.factorLabel} (R^2 = ${regression.rSquared})`
      : '';
    conclusion = `Observed a ${strengthWords[pearson.strength]} ${pearson.direction} association (Pearson r = ${pearson.r}${pText}${rhoText}${regText}) across n = ${numberOfRecords} records. Does not imply causation.`;
  }

  return {
    id: params.id,
    category: params.category,
    title: params.title,
    factorLabel: params.factorLabel,
    targetLabel: params.targetLabel,
    lagDays: params.lagDays,
    lagDescription: params.lagDescription,
    contextScope: params.contextScope,
    numberOfRecords,
    minRequiredSampleSize: params.minRequiredSampleSize,
    adequateSample: adequateSample && !zeroVariance,
    timePeriod,
    statistics,
    comparableObservations: sortedPoints.slice(-15), // Up to 15 most recent aligned pairs
    missingData: {
      totalCandidateEvents: params.totalCandidateEvents,
      pairedRecordsCount: numberOfRecords,
      excludedCount,
      excludedMissingFactorCount: params.excludedMissingFactorCount,
      excludedUnratedLoadCount: params.excludedUnratedLoadCount,
      details: missingDetails,
    },
    limitations,
    conclusion,
  };
}

// ─── Main Pure Orchestrator ─────────────────────────────────────────────────

export function computePerformanceRelationships(
  dataset: PerformanceRelationshipsDataset,
  options?: {
    referenceDate?: string;
    windowDays?: number;
    minRequiredSampleSize?: number;
    cricketFilter?: CricketContextFilter;
  }
): PerformanceRelationshipsReport {
  const referenceDate = todayIsoDate(options?.referenceDate);
  const windowDays = options?.windowDays && options.windowDays > 0 ? options.windowDays : null;
  const minN = options?.minRequiredSampleSize ?? 5;
  const filter = options?.cricketFilter;

  const sleepByDate = new Map(dataset.sleepRecords.map(s => [s.date, s]));
  const recoveryByDate = new Map(dataset.recoveryRecords.map(r => [r.date, r]));
  const batByMatch = new Map(dataset.battingPerformances.map(b => [b.matchId, b]));
  const bowlByMatch = new Map(dataset.bowlingPerformances.map(bw => [bw.matchId, bw]));
  const loadTimeline = buildUnifiedLoadTimeline(dataset);

  // Group matches strictly by compatible cricket context
  const windowedMatches = filterByDateWindow(dataset.matches, referenceDate, windowDays ?? undefined);
  const contextBuckets = new Map<string, { label: string; signature: string; matches: Match[] }>();

  for (const m of windowedMatches) {
    const ctx = buildCricketContextIdentity(m);
    if (filter?.contextSignature && ctx.contextSignature !== filter.contextSignature) continue;
    if (filter?.ballType && ctx.ballType !== filter.ballType.toUpperCase()) continue;
    if (filter?.matchEnvironment && ctx.matchEnvironment !== filter.matchEnvironment.toUpperCase()) continue;
    if (filter?.format && ctx.format !== filter.format.toUpperCase()) continue;
    if (filter?.pitchType && ctx.pitchType !== filter.pitchType.toUpperCase()) continue;
    if (filter?.matchOvers != null && ctx.matchOvers !== filter.matchOvers) continue;

    if (!contextBuckets.has(ctx.contextSignature)) {
      contextBuckets.set(ctx.contextSignature, {
        label: ctx.contextLabel,
        signature: ctx.contextSignature,
        matches: [],
      });
    }
    contextBuckets.get(ctx.contextSignature)!.matches.push(m);
  }

  const relationships: RelationshipEvidenceItem[] = [];

  // ── Groups 1–4: Cricket Performance Relationships per compatible context ───
  const sortedContexts = Array.from(contextBuckets.values()).sort(
    (a, b) => b.matches.length - a.matches.length
  );

  for (const bucket of sortedContexts) {
    const contextMatches = sortChronologicalAsc(bucket.matches);
    const contextNote = `Restricted strictly to compatible context: ${bucket.label}`;

    // Target helpers for matches in this context
    const batInnings = contextMatches
      .map(m => {
        const b = batByMatch.get(m.id);
        const valid =
          b &&
          b.balls > 0 &&
          b.dismissal !== 'Did Not Bat' &&
          !(b.runs === 0 && b.balls === 0 && b.dismissal === 'Not Out');
        return valid ? { match: m, runs: b!.runs, sr: roundTo((b!.runs / b!.balls) * 100, 2) } : null;
      })
      .filter((x): x is { match: Match; runs: number; sr: number } => x !== null);

    const bowlSpells = contextMatches
      .map(m => {
        const bw = bowlByMatch.get(m.id);
        const balls = bw ? oversToBalls(bw.overs) : 0;
        return bw && balls > 0
          ? { match: m, economy: roundTo(bw.runsConceded / (balls / 6), 2), wickets: bw.wickets ?? 0 }
          : null;
      })
      .filter((x): x is { match: Match; economy: number; wickets: number } => x !== null);

    // 1a. Previous Night Sleep Duration -> Batting Strike Rate
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      for (const item of batInnings) {
        const sl = getSleepForMatchDate(sleepByDate, item.match.date);
        if (!sl) {
          missingFactor++;
          continue;
        }
        points.push({ date: item.match.date, factorDate: sl.date, xValue: sl.durationHours, yValue: item.sr, note: `vs ${item.match.opponent || 'Opponent'}` });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `sleep_duration_vs_batting_sr@${bucket.signature}`,
          category: 'sleep_and_performance',
          title: 'Previous Night Sleep vs. Batting Strike Rate',
          factorLabel: 'Sleep Duration (hours)',
          targetLabel: 'Batting Strike Rate',
          lagDays: 1,
          lagDescription: 'Previous night sleep aligned to subsequent match batting performance',
          contextScope: bucket.label,
          totalCandidateEvents: batInnings.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: 0,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    // 1b. Previous Night Sleep Duration -> Batting Runs
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      for (const item of batInnings) {
        const sl = getSleepForMatchDate(sleepByDate, item.match.date);
        if (!sl) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: sl.date, xValue: sl.durationHours, yValue: item.runs });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `sleep_duration_vs_batting_runs@${bucket.signature}`,
          category: 'sleep_and_performance',
          title: 'Previous Night Sleep vs. Batting Runs',
          factorLabel: 'Sleep Duration (hours)',
          targetLabel: 'Batting Runs',
          lagDays: 1,
          lagDescription: 'Previous night sleep aligned to subsequent match runs',
          contextScope: bucket.label,
          totalCandidateEvents: batInnings.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: 0,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    // 1c. Previous Night Sleep Duration -> Bowling Economy
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      for (const item of bowlSpells) {
        const sl = getSleepForMatchDate(sleepByDate, item.match.date);
        if (!sl) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: sl.date, xValue: sl.durationHours, yValue: item.economy });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `sleep_duration_vs_bowling_economy@${bucket.signature}`,
          category: 'sleep_and_performance',
          title: 'Previous Night Sleep vs. Bowling Economy',
          factorLabel: 'Sleep Duration (hours)',
          targetLabel: 'Bowling Economy (runs/over)',
          lagDays: 1,
          lagDescription: 'Previous night sleep aligned to subsequent bowling spell economy',
          contextScope: bucket.label,
          totalCandidateEvents: bowlSpells.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: 0,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    // 2. Previous Day Training Load -> Subsequent Cricket Performance
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of batInnings) {
        const prevDate = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, prevDate, prevDate, item.match.date);
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: prevDate, xValue: res.load, yValue: item.sr });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `prev_day_training_load_vs_batting_sr@${bucket.signature}`,
          category: 'previous_day_training_and_performance',
          title: 'Previous Day Training Load vs. Batting Strike Rate',
          factorLabel: 'Previous Day Training Load (RPE×min)',
          targetLabel: 'Batting Strike Rate',
          lagDays: 1,
          lagDescription: 'Prior calendar day total training load (date - 1) vs match batting SR',
          contextScope: bucket.label,
          totalCandidateEvents: batInnings.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of bowlSpells) {
        const prevDate = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, prevDate, prevDate, item.match.date);
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: prevDate, xValue: res.load, yValue: item.economy });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `prev_day_training_load_vs_bowling_economy@${bucket.signature}`,
          category: 'previous_day_training_and_performance',
          title: 'Previous Day Training Load vs. Bowling Economy',
          factorLabel: 'Previous Day Training Load (RPE×min)',
          targetLabel: 'Bowling Economy (runs/over)',
          lagDays: 1,
          lagDescription: 'Prior calendar day total training load (date - 1) vs match bowling economy',
          contextScope: bucket.label,
          totalCandidateEvents: bowlSpells.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    // 3. Accumulated 7-Day Cricket Load -> Cricket Performance
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of batInnings) {
        const start = subtractDaysIso(item.match.date, 7);
        const end = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, start, end, item.match.date, 'CRICKET');
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: end, xValue: res.load, yValue: item.sr });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `accumulated_cricket_load_vs_batting_sr@${bucket.signature}`,
          category: 'accumulated_cricket_load_and_performance',
          title: '7-Day Accumulated Cricket Load vs. Batting Strike Rate',
          factorLabel: '7-Day Cricket Skill Load (RPE×min)',
          targetLabel: 'Batting Strike Rate',
          lagDays: 7,
          lagDescription: 'Rolling 7-day cricket skill load [date-7d .. date-1d] vs match batting SR',
          contextScope: bucket.label,
          totalCandidateEvents: batInnings.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of bowlSpells) {
        const start = subtractDaysIso(item.match.date, 7);
        const end = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, start, end, item.match.date, 'CRICKET');
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: end, xValue: res.load, yValue: item.economy });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `accumulated_cricket_load_vs_bowling_economy@${bucket.signature}`,
          category: 'accumulated_cricket_load_and_performance',
          title: '7-Day Accumulated Cricket Load vs. Bowling Economy',
          factorLabel: '7-Day Cricket Skill Load (RPE×min)',
          targetLabel: 'Bowling Economy (runs/over)',
          lagDays: 7,
          lagDescription: 'Rolling 7-day cricket skill load [date-7d .. date-1d] vs bowling economy',
          contextScope: bucket.label,
          totalCandidateEvents: bowlSpells.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    // 4. Physical Training -> Cricket Performance (7-Day Rolling Physical Workload)
    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of batInnings) {
        const start = subtractDaysIso(item.match.date, 7);
        const end = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, start, end, item.match.date, 'PHYSICAL');
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: end, xValue: res.load, yValue: item.sr });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `physical_training_load_vs_batting_sr@${bucket.signature}`,
          category: 'physical_training_and_cricket',
          title: '7-Day Physical Training Load vs. Batting Strike Rate',
          factorLabel: '7-Day Physical Load (RPE×min)',
          targetLabel: 'Batting Strike Rate',
          lagDays: 7,
          lagDescription: 'Rolling 7-day physical workload [date-7d .. date-1d] vs match batting SR',
          contextScope: bucket.label,
          totalCandidateEvents: batInnings.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }

    {
      const points: PairedObservationPoint[] = [];
      let missingFactor = 0;
      let unrated = 0;
      for (const item of bowlSpells) {
        const start = subtractDaysIso(item.match.date, 7);
        const end = subtractDaysIso(item.match.date, 1);
        const res = computeWindowDomainLoad(loadTimeline, start, end, item.match.date, 'PHYSICAL');
        if (res.reason === 'unrated') { unrated++; continue; }
        if (res.reason === 'untracked' || res.load == null) { missingFactor++; continue; }
        points.push({ date: item.match.date, factorDate: end, xValue: res.load, yValue: item.economy });
      }
      relationships.push(
        assembleRelationshipEvidence({
          id: `physical_training_load_vs_bowling_economy@${bucket.signature}`,
          category: 'physical_training_and_cricket',
          title: '7-Day Physical Training Load vs. Bowling Economy',
          factorLabel: '7-Day Physical Load (RPE×min)',
          targetLabel: 'Bowling Economy (runs/over)',
          lagDays: 7,
          lagDescription: 'Rolling 7-day physical workload [date-7d .. date-1d] vs bowling economy',
          contextScope: bucket.label,
          totalCandidateEvents: bowlSpells.length,
          pairedPoints: points,
          excludedMissingFactorCount: missingFactor,
          excludedUnratedLoadCount: unrated,
          minRequiredSampleSize: minN,
          extraLimitations: [contextNote],
        })
      );
    }
  }

  // ── Group 5: Recovery Measurements & Training RPE + Lagged Load -> Next-Day Fatigue/Soreness
  const windowedTraining = sortChronologicalAsc(
    filterByDateWindow(loadTimeline, referenceDate, windowDays ?? undefined)
  );
  const ratedTraining = windowedTraining.filter(s => s.rpe != null);

  const recoveryVsRpeMetrics: Array<{
    id: string;
    title: string;
    factorLabel: string;
    picker: (r: RecoveryRecord) => number | null;
  }> = [
    { id: 'recovery_fatigue_vs_training_rpe', title: 'Morning Fatigue vs. Training Session RPE', factorLabel: 'Fatigue Rating (1-10)', picker: r => r.fatigue },
    { id: 'recovery_energy_vs_training_rpe', title: 'Morning Energy vs. Training Session RPE', factorLabel: 'Energy Rating (1-10)', picker: r => r.energy },
    { id: 'recovery_soreness_vs_training_rpe', title: 'Morning Soreness vs. Training Session RPE', factorLabel: 'Soreness Rating (1-10)', picker: r => r.soreness },
    { id: 'recovery_stress_vs_training_rpe', title: 'Morning Stress vs. Training Session RPE', factorLabel: 'Stress Rating (1-10)', picker: r => r.stress },
  ];

  for (const spec of recoveryVsRpeMetrics) {
    const points: PairedObservationPoint[] = [];
    let missingFactor = 0;
    for (const sess of ratedTraining) {
      const rec = recoveryByDate.get(sess.date);
      const val = rec ? spec.picker(rec) : null;
      if (val == null) {
        missingFactor++;
        continue;
      }
      points.push({ date: sess.date, factorDate: sess.date, xValue: val, yValue: sess.rpe!, note: sess.domain });
    }
    relationships.push(
      assembleRelationshipEvidence({
        id: spec.id,
        category: 'recovery_and_training_rpe',
        title: spec.title,
        factorLabel: spec.factorLabel,
        targetLabel: 'Session RPE (1-10)',
        lagDays: 0,
        lagDescription: 'Same-day recovery measurement aligned with training session RPE',
        contextScope: 'All Rated Training Sessions',
        totalCandidateEvents: ratedTraining.length,
        pairedPoints: points,
        excludedMissingFactorCount: missingFactor,
        excludedUnratedLoadCount: windowedTraining.length - ratedTraining.length,
        minRequiredSampleSize: minN,
        extraLimitations: ['RPE also depends on prescribed session plan/drill intensity alongside morning readiness.'],
      })
    );
  }

  // Sleep Duration -> Next Training Session RPE
  {
    const points: PairedObservationPoint[] = [];
    let missingFactor = 0;
    for (const sess of ratedTraining) {
      const sl = getSleepForMatchDate(sleepByDate, sess.date);
      if (!sl) {
        missingFactor++;
        continue;
      }
      points.push({ date: sess.date, factorDate: sl.date, xValue: sl.durationHours, yValue: sess.rpe! });
    }
    relationships.push(
      assembleRelationshipEvidence({
        id: 'sleep_duration_vs_training_rpe',
        category: 'recovery_and_training_rpe',
        title: 'Previous Night Sleep vs. Training Session RPE',
        factorLabel: 'Sleep Duration (hours)',
        targetLabel: 'Session RPE (1-10)',
        lagDays: 1,
        lagDescription: 'Previous night sleep duration aligned with training session RPE',
        contextScope: 'All Rated Training Sessions',
        totalCandidateEvents: ratedTraining.length,
        pairedPoints: points,
        excludedMissingFactorCount: missingFactor,
        excludedUnratedLoadCount: windowedTraining.length - ratedTraining.length,
        minRequiredSampleSize: minN,
      })
    );
  }

  // Lagged daily physical training load -> Next-day Fatigue & Soreness (lagDays = 1)
  const dailyPhysicalLoadMap = new Map<string, number>();
  for (const s of windowedTraining) {
    if (s.domain !== 'PHYSICAL' || s.load == null) continue;
    dailyPhysicalLoadMap.set(s.date, (dailyPhysicalLoadMap.get(s.date) ?? 0) + s.load);
  }
  const physicalLoadDays = Array.from(dailyPhysicalLoadMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));

  for (const nextMetric of [
    { id: 'lagged_physical_load_vs_next_day_fatigue', title: 'Daily Physical Load vs. Next-Day Fatigue (Lag +1d)', targetLabel: 'Next-Day Fatigue (1-10)', picker: (r: RecoveryRecord) => r.fatigue },
    { id: 'lagged_physical_load_vs_next_day_soreness', title: 'Daily Physical Load vs. Next-Day Soreness (Lag +1d)', targetLabel: 'Next-Day Soreness (1-10)', picker: (r: RecoveryRecord) => r.soreness },
  ]) {
    const points: PairedObservationPoint[] = [];
    let missingNext = 0;
    for (const [trainDate, load] of physicalLoadDays) {
      const nextDate = subtractDaysIso(trainDate, -1); // +1 calendar day
      const nextRec = recoveryByDate.get(nextDate);
      const yVal = nextRec ? nextMetric.picker(nextRec) : null;
      if (yVal == null) {
        missingNext++;
        continue;
      }
      points.push({ date: nextDate, factorDate: trainDate, xValue: load, yValue: yVal });
    }
    relationships.push(
      assembleRelationshipEvidence({
        id: nextMetric.id,
        category: 'recovery_and_training_rpe',
        title: nextMetric.title,
        factorLabel: 'Daily Physical Load (RPE×min)',
        targetLabel: nextMetric.targetLabel,
        lagDays: 1,
        lagDescription: 'Daily physical load on date D aligned with recovery measurement on D + 1 day',
        contextScope: 'Physical Training Days',
        totalCandidateEvents: physicalLoadDays.length,
        pairedPoints: points,
        excludedMissingFactorCount: missingNext,
        excludedUnratedLoadCount: 0,
        minRequiredSampleSize: minN,
      })
    );
  }

  const adequateRelationshipsCount = relationships.filter(r => r.adequateSample).length;

  return {
    domain: 'performance_relationships',
    referenceDate,
    windowDays,
    minRequiredSampleSize: minN,
    cricketContextIsolation: {
      contextsEvaluated: sortedContexts.length,
      mixedContextsPrevented: sortedContexts.length > 1,
      note:
        sortedContexts.length > 1
          ? `${sortedContexts.length} incompatible cricket contexts evaluated separately; zero cross-context pooling.`
          : sortedContexts.length === 1
            ? `Evaluated strictly within single compatible cricket context (${sortedContexts[0].label}).`
            : 'No cricket matches matched active context filter.',
    },
    relationships,
    adequateRelationshipsCount,
    insufficientRelationshipsCount: relationships.length - adequateRelationshipsCount,
    epistemicGuardrail:
      'All statistical metrics reflect observational association within separated contexts. Correlation never proves causation, and statistical coefficients are omitted whenever aligned samples are below the minimum threshold.',
  };
}

import { createScopedDatasetCache, type ScopedDatasetCache } from './shared-dataset';

// ─── DB-Backed Service Function ─────────────────────────────────────────────

export async function getPerformanceRelationships(
  params?: AnalyticsScopeParams & {
    referenceDate?: string;
    windowDays?: number;
    minRequiredSampleSize?: number;
    cricketFilter?: CricketContextFilter;
    datasetCache?: ScopedDatasetCache;
  }
): Promise<{ athleteId: string; dataClass: DataClass; report: PerformanceRelationshipsReport }> {
  const timer = startDurationTimer();
  const { athleteId, dataClass, db } = await resolveAnalyticsContext(params);
  const ds = params?.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);

  const dataset: PerformanceRelationshipsDataset = {
    matches: ds.matches(),
    battingPerformances: ds.battingPerformances(),
    bowlingPerformances: ds.bowlingPerformances(),
    activitySessions: ds.activitySessions(),
    cricketSkillTraining: ds.cricketSkillTraining(),
    physicalTraining: ds.physicalTraining(),
    sleepRecords: ds.sleepRecords(),
    recoveryRecords: ds.recoveryRecords(),
  };

  const report = computePerformanceRelationships(dataset, {
    referenceDate: params?.referenceDate,
    windowDays: params?.windowDays,
    minRequiredSampleSize: params?.minRequiredSampleSize,
    cricketFilter: params?.cricketFilter,
  });

  logger.perf('analytics.relationships', timer(), {
    athleteId,
    dataClass,
    relationshipCount: report.relationships.length,
  });

  return { athleteId, dataClass, report };
}
