import { createHash } from 'node:crypto';
import { oversToBalls } from '@/engines/cricket-metrics';
import { assertAnalyticsDataClass } from '@/lib/environment';
import type {
  ActivitySession,
  Athlete,
  AthleteGoal,
  BattingPerformance,
  BowlingPerformance,
  CricketSkillTraining,
  FieldingPerformance,
  Match,
  NutritionRecord,
  PhysicalTraining,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import { buildCricketContextIdentity, type CricketContextFilter } from '@/services/analytics/cricket-performance';
import { findComparableMatches } from '@/services/analytics/comparable-sessions';
import { aggregateRecordedNutrition } from '@/services/analytics/shared-wellness';
import { roundTo, sortChronologicalAsc, subtractDaysIso, todayIsoDate } from '@/services/analytics/utils';
import {
  analyzeRoleEvolution,
  computeSeriesConsistency,
  scopeRecordsToEffectiveDate,
} from '@/services/longitudinal';
import { CRICKET_ACTIVITY_TYPES, type DataClass } from '@/types';
import {
  RELATIONSHIP_CALCULATION_VERSION,
  RELATIONSHIP_HYPOTHESIS_REGISTRY,
  RELATIONSHIP_VARIABLE_DICTIONARY,
} from './registry';
import {
  applyMultipleComparisonAdjustments,
  computeDescriptiveGroupedSummary,
  computeKendallTauB,
  computeLeaveOneOutSensitivity,
  computePearsonCorrelationDetailed,
  computeSimpleLinearRegression,
  computeSpearmanCorrelationDetailed,
  solveMultivariableRegression,
} from './stats';
import type {
  ConfoundingAuditResult,
  ContextComparisonStratificationRow,
  ContextualRelationshipBundle,
  ExtendedPairedObservation,
  LagSensitivityPoint,
  MultivariableAnalysisResult,
  PerformanceRelationshipEvidence,
  Prompt44RecommendationInputBrief,
  RelationshipEligibilityStatus,
  RelationshipHypothesis,
  RelationshipHypothesisStatus,
  RelationshipStabilityResult,
} from './types';

export interface RelationshipEngineInput {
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
}

interface UnifiedTrainingEntry {
  id: string;
  date: string;
  durationMinutes: number;
  rpe: number | null;
  load: number | null;
  domain: 'CRICKET' | 'PHYSICAL' | 'RECOVERY';
  activityLower: string;
}

function buildUnifiedTrainingTimeline(
  sessions: ActivitySession[],
  skillTraining: CricketSkillTraining[],
  physicalTraining: PhysicalTraining[]
): UnifiedTrainingEntry[] {
  const entries: UnifiedTrainingEntry[] = [];
  const seenSessions = new Set<string>();
  const cricketSet = new Set<string>([...CRICKET_ACTIVITY_TYPES, 'wicket_keeping', 'all_round']);

  for (const s of sessions) {
    seenSessions.add(s.id);
    const actLower = s.activityType.toLowerCase();
    const dom: 'CRICKET' | 'PHYSICAL' | 'RECOVERY' =
      s.trainingDomain === 'RECOVERY'
        ? 'RECOVERY'
        : s.trainingDomain === 'CRICKET_SKILL' || cricketSet.has(actLower)
          ? 'CRICKET'
          : 'PHYSICAL';
    entries.push({
      id: s.id,
      date: s.date,
      durationMinutes: s.durationMinutes,
      rpe: s.rpe,
      load: s.rpe != null && Number.isFinite(s.rpe) ? s.durationMinutes * s.rpe : null,
      domain: dom,
      activityLower: actLower,
    });
  }

  for (const sk of skillTraining) {
    if (sk.sessionId && seenSessions.has(sk.sessionId)) continue;
    entries.push({
      id: sk.id,
      date: sk.date,
      durationMinutes: sk.durationMinutes,
      rpe: sk.rpe,
      load: sk.rpe != null && Number.isFinite(sk.rpe) ? sk.durationMinutes * sk.rpe : null,
      domain: 'CRICKET',
      activityLower: sk.skillType.toLowerCase(),
    });
  }

  for (const ph of physicalTraining) {
    if (ph.sessionId && seenSessions.has(ph.sessionId)) continue;
    entries.push({
      id: ph.id,
      date: ph.date,
      durationMinutes: ph.durationMinutes,
      rpe: ph.rpe,
      load: ph.rpe != null && Number.isFinite(ph.rpe) ? ph.durationMinutes * ph.rpe : null,
      domain: ph.modality.toLowerCase() === 'recovery' ? 'RECOVERY' : 'PHYSICAL',
      activityLower: ph.modality.toLowerCase(),
    });
  }

  return sortChronologicalAsc(entries);
}

function getPreEventSleep(sleepByDate: Map<string, SleepRecord>, eventDate: string): SleepRecord | null {
  // Morning wakeup on `eventDate` logs sleep from night T-1 -> morning T; else check T-1 strictly
  if (sleepByDate.has(eventDate)) return sleepByDate.get(eventDate)!;
  const prev = subtractDaysIso(eventDate, 1);
  return sleepByDate.get(prev) ?? null;
}

function computeRollingSleepSD(
  chronSleep: SleepRecord[],
  eventDate: string,
  windowDays = 7
): { sd: number | null; ids: string[] } {
  const end = subtractDaysIso(eventDate, 1);
  const start = subtractDaysIso(eventDate, windowDays);
  const rows = chronSleep.filter((s) => s.date >= start && s.date <= end && s.durationHours > 0);
  if (rows.length < 4) return { sd: null, ids: [] };
  const vals = rows.map((r) => r.durationHours);
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  const variance = vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (vals.length - 1);
  return { sd: roundTo(Math.sqrt(variance), 3), ids: rows.map((r) => r.id) };
}

function computePreMatchWindowMetric(params: {
  entries: UnifiedTrainingEntry[];
  outcomeDate: string;
  windowDays: number;
  domain?: 'CRICKET' | 'PHYSICAL';
  activityFilter?: string;
  mode: 'load' | 'duration' | 'session_count' | 'active_days';
}): {
  value: number | null;
  factorIds: string[];
  reason: 'ok' | 'unrated' | 'untracked';
  sameDayExcludedCount: number;
} {
  const { entries, outcomeDate, windowDays, domain, activityFilter, mode } = params;
  // Conservative same-day boundary: never leak same-day training logs whose order vs match is unknown
  const sameDayExcludedCount = entries.filter(
    (e) =>
      e.date === outcomeDate &&
      (!domain || e.domain === domain) &&
      (!activityFilter || e.activityLower.includes(activityFilter))
  ).length;

  const scopedPool = entries.filter(
    (e) =>
      e.date < outcomeDate &&
      (!domain || e.domain === domain) &&
      (!activityFilter || e.activityLower.includes(activityFilter))
  );
  if (scopedPool.length === 0) {
    return { value: null, factorIds: [], reason: 'untracked', sameDayExcludedCount };
  }

  const nearStart = subtractDaysIso(outcomeDate, 30);
  const nearEnd = subtractDaysIso(outcomeDate, -30);
  const hasNearbyLogs = entries.some((e) => e.date >= nearStart && e.date <= nearEnd && e.date <= outcomeDate);
  if (!hasNearbyLogs) {
    return { value: null, factorIds: [], reason: 'untracked', sameDayExcludedCount };
  }

  const start = subtractDaysIso(outcomeDate, Math.max(1, windowDays));
  const end = subtractDaysIso(outcomeDate, 1);
  const inWindow = scopedPool.filter((e) => e.date >= start && e.date <= end);

  if (mode === 'session_count') {
    return { value: inWindow.length, factorIds: inWindow.map((e) => e.id), reason: 'ok', sameDayExcludedCount };
  }
  if (mode === 'active_days') {
    const distinctDays = new Set(inWindow.map((e) => e.date));
    return { value: distinctDays.size, factorIds: inWindow.map((e) => e.id), reason: 'ok', sameDayExcludedCount };
  }
  if (mode === 'duration') {
    return {
      value: inWindow.reduce((s, e) => s + e.durationMinutes, 0),
      factorIds: inWindow.map((e) => e.id),
      reason: 'ok',
      sameDayExcludedCount,
    };
  }

  // Load mode (AU = duration * RPE; missing RPE is NEVER zero-filled)
  if (inWindow.length === 0) {
    return { value: 0, factorIds: [], reason: 'ok', sameDayExcludedCount };
  }
  const rated = inWindow.filter((e) => e.load !== null);
  if (rated.length === 0) {
    return { value: null, factorIds: [], reason: 'unrated', sameDayExcludedCount };
  }
  return {
    value: rated.reduce((s, e) => s + (e.load ?? 0), 0),
    factorIds: rated.map((e) => e.id),
    reason: 'ok',
    sameDayExcludedCount,
  };
}

function isValidBatting(b: BattingPerformance | undefined): b is BattingPerformance {
  if (!b || b.balls <= 0) return false;
  const dis = (b.dismissal || '').trim().toLowerCase();
  if (dis === 'did not bat' || dis === 'dnb' || dis === 'did_not_bat') return false;
  if (b.runs === 0 && b.balls === 0 && dis === 'not out') return false;
  return true;
}

function matchesCricketFilter(
  ctx: ReturnType<typeof buildCricketContextIdentity>,
  filter?: CricketContextFilter
): boolean {
  if (!filter) return true;
  if (filter.contextSignature && ctx.contextSignature !== filter.contextSignature) return false;
  if (filter.ballType && ctx.ballType !== filter.ballType.toUpperCase()) return false;
  if (filter.matchEnvironment && ctx.matchEnvironment !== filter.matchEnvironment.toUpperCase()) return false;
  if (filter.format && ctx.format !== filter.format.toUpperCase()) return false;
  if (filter.pitchType && ctx.pitchType !== filter.pitchType.toUpperCase()) return false;
  if (filter.matchOvers != null && ctx.matchOvers !== filter.matchOvers) return false;
  return true;
}

function computeRelWatermark(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt: string;
  matchesCount: number;
  sessionsCount: number;
  sleepCount: number;
  recoveryCount: number;
  nutCount: number;
  latestMatchDate: string | null;
  latestSessionDate: string | null;
  runSum: number;
  sleepHoursSum: number;
  durationSum: number;
  proteinSum: number;
}): string {
  return createHash('sha256')
    .update(
      [
        RELATIONSHIP_CALCULATION_VERSION,
        input.athleteId,
        input.dataClass,
        input.effectiveAt,
        input.matchesCount,
        input.sessionsCount,
        input.sleepCount,
        input.recoveryCount,
        input.nutCount,
        input.latestMatchDate ?? '',
        input.latestSessionDate ?? '',
        input.runSum,
        roundTo(input.sleepHoursSum, 2),
        input.durationSum,
        roundTo(input.proteinSum, 2),
      ].join('|')
    )
    .digest('hex')
    .slice(0, 16);
}

export function evaluateContextualRelationships(
  input: RelationshipEngineInput,
  options?: {
    cricketFilter?: CricketContextFilter;
    includeExploratoryLags?: boolean;
    includeMultivariable?: boolean;
  }
): ContextualRelationshipBundle {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const scoped = scopeRecordsToEffectiveDate({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    athlete: input.athlete,
    matches: input.matches,
    battingPerformances: input.battingPerformances,
    bowlingPerformances: input.bowlingPerformances,
    fieldingPerformances: input.fieldingPerformances,
    activitySessions: input.activitySessions,
    cricketSkillTraining: input.cricketSkillTraining,
    physicalTraining: input.physicalTraining,
    sleepRecords: input.sleepRecords,
    recoveryRecords: input.recoveryRecords,
    nutritionRecords: input.nutritionRecords,
    goals: input.goals,
    goalEvaluations: [],
    insights: [],
    recommendations: [],
  });

  const roleEvolution = analyzeRoleEvolution(input.athlete, scoped);
  const chronMatches = sortChronologicalAsc(scoped.matches);
  const chronSleep = sortChronologicalAsc(scoped.sleep);
  const sleepByDate = new Map(chronSleep.map((s) => [s.date, s]));
  const recoveryByDate = new Map(sortChronologicalAsc(scoped.recovery).map((r) => [r.date, r]));
  const batByMatch = new Map(scoped.batting.map((b) => [b.matchId, b]));
  const bowlByMatch = new Map(scoped.bowling.map((b) => [b.matchId, b]));
  const trainingTimeline = buildUnifiedTrainingTimeline(scoped.sessions, scoped.cricketSkill, scoped.physical);

  // Clean daily nutrition series & completeness gate across 90d tracking span
  const nutAgg = aggregateRecordedNutrition(scoped.nutrition);
  const nutByDate = new Map(nutAgg.dailySeries.map((d) => [d.date, d]));
  const window90Start = subtractDaysIso(effectiveAt, 89);
  const nutWindowDaysCount = nutAgg.dailySeries.filter((d) => d.date >= window90Start && d.date <= effectiveAt).length;
  const nutritionCompletenessPct = roundTo((nutWindowDaysCount / 90) * 100, 1);

  // Context Stratification (Category F comparisons — separate compatible cohorts cleanly)
  const allCricketContexts = new Map<
    string,
    { label: string; sig: string; matches: Match[]; runs: number[]; srs: number[]; econs: number[] }
  >();
  for (const m of chronMatches) {
    const ctx = buildCricketContextIdentity(m);
    if (!matchesCricketFilter(ctx, options?.cricketFilter)) continue;
    let bucket = allCricketContexts.get(ctx.contextSignature);
    if (!bucket) {
      bucket = { label: ctx.contextLabel, sig: ctx.contextSignature, matches: [], runs: [], srs: [], econs: [] };
      allCricketContexts.set(ctx.contextSignature, bucket);
    }
    bucket.matches.push(m);
    const bat = batByMatch.get(m.id);
    if (isValidBatting(bat)) {
      bucket.runs.push(bat.runs);
      bucket.srs.push(roundTo((bat.runs / bat.balls) * 100, 2));
    }
    const bw = bowlByMatch.get(m.id);
    const balls = bw ? oversToBalls(bw.overs) : 0;
    if (bw && balls >= 6) {
      bucket.econs.push(roundTo(bw.runsConceded / (balls / 6), 2));
    }
  }

  const sortedContexts = Array.from(allCricketContexts.values()).sort((a, b) => b.matches.length - a.matches.length);
  const dominantContext = sortedContexts[0] ?? null;

  const battingByContext: ContextComparisonStratificationRow[] = sortedContexts
    .filter((c) => c.runs.length > 0)
    .map((c, idx) => {
      const cons = computeSeriesConsistency(c.runs.map((v, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, value: v })));
      return {
        contextSignature: c.sig,
        contextLabel: c.label,
        matchTier: idx === 0 ? 'EXACT_CONTEXT' : 'INCOMPATIBLE_CONTEXT',
        sampleSize: c.runs.length,
        outcomeMean: cons.mean,
        outcomeMedian: cons.median,
        outcomeMad: cons.mad,
        contextLimitations: ['Distinct ball type / format / surface context must not be pooled with primary cohort.'],
      };
    });

  const bowlingByContext: ContextComparisonStratificationRow[] = sortedContexts
    .filter((c) => c.econs.length > 0)
    .map((c, idx) => {
      const cons = computeSeriesConsistency(c.econs.map((v, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, value: v })));
      return {
        contextSignature: c.sig,
        contextLabel: c.label,
        matchTier: idx === 0 ? 'EXACT_CONTEXT' : 'INCOMPATIBLE_CONTEXT',
        sampleSize: c.econs.length,
        outcomeMean: cons.mean,
        outcomeMedian: cons.median,
        outcomeMad: cons.mad,
        contextLimitations: [
          'Compatible base-6 economy inside same context only.',
          ...(roleEvolution.incompatibleContextWarnings.length > 0 ? ['Bowling style changes separate historical eras.'] : []),
        ],
      };
    });

  // ── Shared Helper: Align Paired Points for Any Registered Hypothesis + Lag ──
  const buildPairsForHypothesis = (
    hyp: RelationshipHypothesis,
    lagOverrideDays?: number
  ): {
    contextSignature: string;
    contextLabel: string;
    totalCandidateEvents: number;
    pairs: ExtendedPairedObservation[];
    pooledPairsAllContexts: Array<{ x: number; y: number }>;
    excludedMissingFactorCount: number;
    excludedUnratedLoadCount: number;
    excludedSameDayAmbiguousCount: number;
    excludedIncompatibleContextCount: number;
    blockedReason: string | null;
  } => {
    const lag = lagOverrideDays ?? hyp.temporalLagDays;
    const isCricketOutcome =
      hyp.outcomeMetricId === 'batting_strike_rate' ||
      hyp.outcomeMetricId === 'batting_runs' ||
      hyp.outcomeMetricId === 'bowling_economy' ||
      hyp.outcomeMetricId === 'bowling_wickets';

    if (isCricketOutcome) {
      if (!dominantContext) {
        return {
          contextSignature: 'NONE',
          contextLabel: 'No matched cricket context',
          totalCandidateEvents: 0,
          pairs: [],
          pooledPairsAllContexts: [],
          excludedMissingFactorCount: 0,
          excludedUnratedLoadCount: 0,
          excludedSameDayAmbiguousCount: 0,
          excludedIncompatibleContextCount: 0,
          blockedReason: 'No cricket matches matched active context filter.',
        };
      }

      const domIds = new Set(dominantContext.matches.map((m) => m.id));
      let totalDomCandidates = 0;
      let missingFactor = 0;
      let unrated = 0;
      let sameDayAmb = 0;
      let incompatibleCount = 0;
      const domPairs: ExtendedPairedObservation[] = [];
      const pooledPairs: Array<{ x: number; y: number }> = [];

      for (const m of chronMatches) {
        const ctx = buildCricketContextIdentity(m);
        if (!matchesCricketFilter(ctx, options?.cricketFilter)) continue;

        let yVal: number | null = null;
        let outcomeId = m.id;
        if (hyp.outcomeMetricId === 'batting_strike_rate' || hyp.outcomeMetricId === 'batting_runs') {
          const b = batByMatch.get(m.id);
          if (!isValidBatting(b)) continue;
          yVal = hyp.outcomeMetricId === 'batting_runs' ? b.runs : roundTo((b.runs / b.balls) * 100, 2);
          outcomeId = b.id;
        } else {
          const bw = bowlByMatch.get(m.id);
          const balls = bw ? oversToBalls(bw.overs) : 0;
          if (!bw || balls < 6) continue;
          if (hyp.outcomeMetricId === 'bowling_wickets') {
            if (bw.wickets == null) continue;
            yVal = bw.wickets;
          } else {
            yVal = roundTo(bw.runsConceded / (balls / 6), 2);
          }
          outcomeId = bw.id;
        }

        const inDom = domIds.has(m.id);
        if (inDom) totalDomCandidates++;
        else incompatibleCount++;

        let xVal: number | null = null;
        let factorDate = m.date;
        let factorIds: string[] = [];

        if (hyp.predictorMetricId === 'previous_night_sleep_hours') {
          const sl = getPreEventSleep(sleepByDate, m.date);
          if (!sl || sl.durationHours <= 0) {
            if (inDom) missingFactor++;
            continue;
          }
          xVal = sl.durationHours;
          factorDate = sl.date;
          factorIds = [sl.id];
        } else if (hyp.predictorMetricId === 'prev_day_training_load_au') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: Math.max(1, lag),
            mode: 'load',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.reason === 'unrated') { if (inDom) unrated++; continue; }
          if (res.reason === 'untracked' || res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        } else if (hyp.predictorMetricId === 'rolling_7d_batting_duration_min') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: lag,
            domain: 'CRICKET',
            activityFilter: 'bat',
            mode: 'duration',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        } else if (hyp.predictorMetricId === 'rolling_7d_cricket_load_au') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: lag,
            domain: 'CRICKET',
            mode: 'load',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.reason === 'unrated') { if (inDom) unrated++; continue; }
          if (res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        } else if (hyp.predictorMetricId === 'rolling_14d_cricket_sessions_count') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: lag,
            domain: 'CRICKET',
            mode: 'session_count',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        } else if (hyp.predictorMetricId === 'rolling_7d_physical_load_au') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: lag,
            domain: 'PHYSICAL',
            mode: 'load',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.reason === 'unrated') { if (inDom) unrated++; continue; }
          if (res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        } else if (hyp.predictorMetricId === 'training_consistency_14d_days') {
          const res = computePreMatchWindowMetric({
            entries: trainingTimeline,
            outcomeDate: m.date,
            windowDays: lag,
            mode: 'active_days',
          });
          if (inDom) sameDayAmb += res.sameDayExcludedCount;
          if (res.value === null) { if (inDom) missingFactor++; continue; }
          xVal = res.value;
          factorDate = subtractDaysIso(m.date, 1);
          factorIds = res.factorIds;
        }

        if (xVal === null) continue;
        pooledPairs.push({ x: xVal, y: yVal });
        if (inDom) {
          domPairs.push({
            date: m.date,
            factorDate,
            xValue: xVal,
            yValue: yVal,
            sourceOutcomeId: outcomeId,
            sourceFactorIds: factorIds,
            contextSignature: ctx.contextSignature,
            contextLabel: ctx.contextLabel,
            note: m.opponent ? `vs ${m.opponent}` : undefined,
          });
        }
      }

      return {
        contextSignature: dominantContext.sig,
        contextLabel: dominantContext.label,
        totalCandidateEvents: totalDomCandidates,
        pairs: domPairs,
        pooledPairsAllContexts: pooledPairs,
        excludedMissingFactorCount: missingFactor,
        excludedUnratedLoadCount: unrated,
        excludedSameDayAmbiguousCount: sameDayAmb,
        excludedIncompatibleContextCount: incompatibleCount,
        blockedReason: null,
      };
    }

    // Non-cricket outcomes (running pace >= 500m, rated Session RPE, next-day fatigue D+1)
    if (hyp.outcomeMetricId === 'running_pace_min_km') {
      const runs = sortChronologicalAsc(
        scoped.physical.filter(
          (p) => p.modality.toLowerCase() === 'running' && (p.distanceMeters ?? 0) >= 500 && p.durationMinutes > 0
        )
      );

      if (hyp.predictorMetricId === 'daily_recorded_protein_g' && nutritionCompletenessPct < 50) {
        return {
          contextSignature: 'ATHLETIC_RUNNING_500M',
          contextLabel: 'Running sessions (>= 500m)',
          totalCandidateEvents: runs.length,
          pairs: [],
          pooledPairsAllContexts: [],
          excludedMissingFactorCount: runs.length,
          excludedUnratedLoadCount: 0,
          excludedSameDayAmbiguousCount: 0,
          excludedIncompatibleContextCount: 0,
          blockedReason: `Nutrition logging completeness is ${nutritionCompletenessPct}% (minimum 50% required so missing logs are never conflated with low intake).`,
        };
      }

      const pairs: ExtendedPairedObservation[] = [];
      let missing = 0;
      for (const r of runs) {
        const pace = roundTo(r.durationMinutes / ((r.distanceMeters ?? 1) / 1000), 2);
        if (hyp.predictorMetricId === 'sleep_schedule_sd_7d') {
          const sdRes = computeRollingSleepSD(chronSleep, r.date, 7);
          if (sdRes.sd === null) { missing++; continue; }
          pairs.push({
            date: r.date,
            factorDate: subtractDaysIso(r.date, 1),
            xValue: sdRes.sd,
            yValue: pace,
            sourceOutcomeId: r.id,
            sourceFactorIds: sdRes.ids,
            contextSignature: 'ATHLETIC_RUNNING_500M',
            contextLabel: 'Running sessions (>= 500m)',
          });
        } else if (hyp.predictorMetricId === 'daily_recorded_protein_g') {
          const prevDay = subtractDaysIso(r.date, 1);
          const nutDay = nutByDate.get(prevDay);
          if (!nutDay || nutDay.proteinG === null) { missing++; continue; }
          pairs.push({
            date: r.date,
            factorDate: prevDay,
            xValue: nutDay.proteinG,
            yValue: pace,
            sourceOutcomeId: r.id,
            sourceFactorIds: [`nut:${prevDay}`],
            contextSignature: 'ATHLETIC_RUNNING_500M',
            contextLabel: 'Running sessions (>= 500m)',
          });
        }
      }
      return {
        contextSignature: 'ATHLETIC_RUNNING_500M',
        contextLabel: 'Running sessions (>= 500m)',
        totalCandidateEvents: runs.length,
        pairs,
        pooledPairsAllContexts: pairs.map((p) => ({ x: p.xValue, y: p.yValue })),
        excludedMissingFactorCount: missing,
        excludedUnratedLoadCount: 0,
        excludedSameDayAmbiguousCount: 0,
        excludedIncompatibleContextCount: 0,
        blockedReason: null,
      };
    }

    if (hyp.outcomeMetricId === 'training_session_rpe') {
      const rated = trainingTimeline.filter((t) => t.rpe !== null);
      const unratedCount = trainingTimeline.length - rated.length;
      const pairs: ExtendedPairedObservation[] = [];
      let missing = 0;
      for (const s of rated) {
        const rec = recoveryByDate.get(s.date);
        if (!rec || rec.energy == null) { missing++; continue; }
        pairs.push({
          date: s.date,
          factorDate: s.date,
          xValue: rec.energy,
          yValue: s.rpe!,
          sourceOutcomeId: s.id,
          sourceFactorIds: [rec.id],
          contextSignature: 'TRAINING_RATED_SESSIONS',
          contextLabel: 'All Rated Training Sessions',
          note: s.domain,
        });
      }
      return {
        contextSignature: 'TRAINING_RATED_SESSIONS',
        contextLabel: 'All Rated Training Sessions',
        totalCandidateEvents: rated.length,
        pairs,
        pooledPairsAllContexts: pairs.map((p) => ({ x: p.xValue, y: p.yValue })),
        excludedMissingFactorCount: missing,
        excludedUnratedLoadCount: unratedCount,
        excludedSameDayAmbiguousCount: 0,
        excludedIncompatibleContextCount: 0,
        blockedReason: null,
      };
    }

    if (hyp.outcomeMetricId === 'next_day_fatigue_1_10') {
      const dailyPhysLoad = new Map<string, { load: number; ids: string[] }>();
      for (const s of trainingTimeline) {
        if (s.domain !== 'PHYSICAL' || s.load === null) continue;
        const cur = dailyPhysLoad.get(s.date) ?? { load: 0, ids: [] };
        cur.load += s.load;
        cur.ids.push(s.id);
        dailyPhysLoad.set(s.date, cur);
      }
      const days = Array.from(dailyPhysLoad.entries()).sort((a, b) => a[0].localeCompare(b[0]));
      const pairs: ExtendedPairedObservation[] = [];
      let missing = 0;
      for (const [d, item] of days) {
        const nextD = subtractDaysIso(d, -lag);
        if (nextD > effectiveAt) continue;
        const rec = recoveryByDate.get(nextD);
        if (!rec || rec.fatigue == null) { missing++; continue; }
        pairs.push({
          date: nextD,
          factorDate: d,
          xValue: item.load,
          yValue: rec.fatigue,
          sourceOutcomeId: rec.id,
          sourceFactorIds: item.ids,
          contextSignature: 'PHYSICAL_TRAINING_RECOVERY_LAG',
          contextLabel: 'Physical Training Days (+1d Recovery)',
        });
      }
      return {
        contextSignature: 'PHYSICAL_TRAINING_RECOVERY_LAG',
        contextLabel: 'Physical Training Days (+1d Recovery)',
        totalCandidateEvents: days.length,
        pairs,
        pooledPairsAllContexts: pairs.map((p) => ({ x: p.xValue, y: p.yValue })),
        excludedMissingFactorCount: missing,
        excludedUnratedLoadCount: 0,
        excludedSameDayAmbiguousCount: 0,
        excludedIncompatibleContextCount: 0,
        blockedReason: null,
      };
    }

    return {
      contextSignature: 'NONE',
      contextLabel: 'Unsupported target',
      totalCandidateEvents: 0,
      pairs: [],
      pooledPairsAllContexts: [],
      excludedMissingFactorCount: 0,
      excludedUnratedLoadCount: 0,
      excludedSameDayAmbiguousCount: 0,
      excludedIncompatibleContextCount: 0,
      blockedReason: 'Outcome mapping unavailable.',
    };
  };

  // Comparable historical peers on latest match inside dominant context
  let comparablePeersUsed: ContextualRelationshipBundle['comparablePeersUsed'] = [];
  if (dominantContext && dominantContext.matches.length >= 2) {
    const latestMatch = sortChronologicalAsc(dominantContext.matches).slice(-1)[0];
    try {
      const comp = findComparableMatches(
        latestMatch.id,
        {
          matches: scoped.matches,
          battingPerformances: scoped.batting,
          bowlingPerformances: scoped.bowling,
          fieldingPerformances: scoped.fielding,
          activitySessions: scoped.sessions,
          sleepRecords: scoped.sleep,
          recoveryRecords: scoped.recovery,
        },
        { k: 5, strictContext: true, historicalOnly: true, enableKNN: true }
      );
      comparablePeersUsed = comp.comparableMatches;
    } catch {
      comparablePeersUsed = [];
    }
  }

  // First pass: evaluate raw stats for each hypothesis so multiple-comparison family corrections apply accurately
  const preliminary: Array<{
    hyp: RelationshipHypothesis;
    built: ReturnType<typeof buildPairsForHypothesis>;
    pearson: ReturnType<typeof computePearsonCorrelationDetailed>;
    spearman: ReturnType<typeof computeSpearmanCorrelationDetailed>;
    kendall: ReturnType<typeof computeKendallTauB>;
    reg: ReturnType<typeof computeSimpleLinearRegression>;
    grouped: ReturnType<typeof computeDescriptiveGroupedSummary>;
    rawP: number | null;
    zeroVariance: boolean;
    lagSeries: LagSensitivityPoint[];
  }> = [];

  for (const hyp of RELATIONSHIP_HYPOTHESIS_REGISTRY) {
    const built = buildPairsForHypothesis(hyp);
    const xs = built.pairs.map((p) => p.xValue);
    const ys = built.pairs.map((p) => p.yValue);
    const predDef = RELATIONSHIP_VARIABLE_DICTIONARY[hyp.predictorMetricId];
    const outDef = RELATIONSHIP_VARIABLE_DICTIONARY[hyp.outcomeMetricId];

    const minN = hyp.minimumDataRequirements.minPairedObservations;
    const adequate = !built.blockedReason && built.pairs.length >= minN;
    const pearson = adequate ? computePearsonCorrelationDetailed(xs, ys, minN) : null;
    const spearman = adequate ? computeSpearmanCorrelationDetailed(xs, ys, minN) : null;
    const kendall = adequate ? computeKendallTauB(xs, ys, minN) : null;
    const reg = adequate && hyp.eligibleMethods.includes('simple_ols') ? computeSimpleLinearRegression(xs, ys, minN) : null;
    const zeroVariance = adequate && pearson === null && spearman === null && kendall === null;

    const grouped =
      !built.blockedReason && built.pairs.length >= 4
        ? computeDescriptiveGroupedSummary(
            built.pairs.map((p) => ({ x: p.xValue, y: p.yValue })),
            predDef?.label ?? hyp.predictorMetricId,
            outDef?.unit ?? ''
          )
        : null;

    const useNonParametricP = hyp.predictorMetricId === 'morning_energy_1_10' || hyp.outcomeMetricId === 'next_day_fatigue_1_10';
    const rawP = useNonParametricP ? (spearman?.pValue ?? kendall?.pValue ?? pearson?.pValue ?? null) : (pearson?.pValue ?? spearman?.pValue ?? null);

    // Optional exploratory multi-lag evaluation (transparent — never cherry-picks best lag!)
    const lagSeries: LagSensitivityPoint[] = [];
    if (options?.includeExploratoryLags !== false && hyp.exploratoryLagOptions && hyp.exploratoryLagOptions.length > 1) {
      const lagRawRows: Array<{
        lagDays: number;
        n: number;
        pR: number | null;
        sR: number | null;
        rawP: number | null;
      }> = [];
      for (const l of hyp.exploratoryLagOptions) {
        const sub = buildPairsForHypothesis(hyp, l);
        const sX = sub.pairs.map((p) => p.xValue);
        const sY = sub.pairs.map((p) => p.yValue);
        const lP = sub.pairs.length >= minN ? computePearsonCorrelationDetailed(sX, sY, minN) : null;
        const lS = sub.pairs.length >= minN ? computeSpearmanCorrelationDetailed(sX, sY, minN) : null;
        lagRawRows.push({
          lagDays: l,
          n: sub.pairs.length,
          pR: lP?.r ?? null,
          sR: lS?.r ?? null,
          rawP: lP?.pValue ?? lS?.pValue ?? null,
        });
      }
      const lagAdj = applyMultipleComparisonAdjustments(
        lagRawRows.map((lr) => ({ id: `lag-${lr.lagDays}`, pValue: lr.rawP }))
      );
      for (const lr of lagRawRows) {
        const fdrP = lagAdj[`lag-${lr.lagDays}`]?.fdrAdjusted ?? null;
        const st: RelationshipEligibilityStatus =
          lr.n < minN
            ? 'INSUFFICIENT_EVIDENCE'
            : lr.pR === null
              ? 'NOT_EVALUABLE'
              : 'EXPLORATORY_PATTERN';
        lagSeries.push({
          lagDays: lr.lagDays,
          lagLabel: lr.lagDays === 1 ? '1-day window' : `${lr.lagDays}-day window`,
          sampleSize: lr.n,
          pearsonR: lr.pR,
          spearmanR: lr.sR,
          pValueRaw: lr.rawP,
          pValueFdrAdjusted: fdrP,
          eligibleStatus: st,
        });
      }
    }

    preliminary.push({ hyp, built, pearson, spearman, kendall, reg, grouped, rawP, zeroVariance, lagSeries });
  }

  // Family-wise Holm & Benjamini-Hochberg FDR across comparison families
  const familyBuckets = new Map<string, Array<{ id: string; pValue: number | null }>>();
  for (const item of preliminary) {
    const fam = item.hyp.analysisFamily;
    const arr = familyBuckets.get(fam) ?? [];
    arr.push({ id: item.hyp.id, pValue: item.rawP });
    familyBuckets.set(fam, arr);
  }
  const familyAdjustments = new Map<string, Record<string, { holmAdjusted: number | null; fdrAdjusted: number | null }>>();
  for (const [fam, list] of familyBuckets.entries()) {
    familyAdjustments.set(fam, applyMultipleComparisonAdjustments(list));
  }

  const priorityStrings = roleEvolution.declared.developmentPriorities.map((p) => p.toLowerCase());
  const activeGoalCategories = scoped.goals
    .filter((g) => g.goalStatus === 'active')
    .map((g) => `${g.category} ${g.title} ${g.targetMetric ?? ''}`.toLowerCase());

  const evaluations: PerformanceRelationshipEvidence[] = [];

  for (const item of preliminary) {
    const { hyp, built, pearson, spearman, kendall, reg, grouped, rawP, zeroVariance, lagSeries } = item;
    const predDef = RELATIONSHIP_VARIABLE_DICTIONARY[hyp.predictorMetricId];
    const outDef = RELATIONSHIP_VARIABLE_DICTIONARY[hyp.outcomeMetricId];
    const famAdjMap = familyAdjustments.get(hyp.analysisFamily) ?? {};
    const adj = famAdjMap[hyp.id] ?? { holmAdjusted: null, fdrAdjusted: null };
    const famSize = (familyBuckets.get(hyp.analysisFamily) ?? []).filter((x) => x.pValue !== null).length;

    // 1. Outlier LOO robustness
    const robustnessResults = computeLeaveOneOutSensitivity(
      built.pairs.map((p) => ({ date: p.date, x: p.xValue, y: p.yValue }))
    );

    // 2. Confounding audit (stratified context vs naive cross-context pool + role transitions)
    let pooledCrossContextR: number | null = null;
    if (built.pooledPairsAllContexts.length >= 6 && built.excludedIncompatibleContextCount > 0) {
      pooledCrossContextR =
        computePearsonCorrelationDetailed(
          built.pooledPairsAllContexts.map((p) => p.x),
          built.pooledPairsAllContexts.map((p) => p.y),
          5
        )?.r ?? null;
    }
    const withinR = pearson?.r ?? spearman?.r ?? null;
    const directionReversedOrCollapsedWhenStratified = Boolean(
      pooledCrossContextR !== null &&
        Math.abs(pooledCrossContextR) >= 0.25 &&
        (withinR === null || pooledCrossContextR * withinR <= 0 || Math.abs(withinR) < 0.15)
    );
    const confoundingNotes = [...hyp.potentialConfounders];
    const confoundingSummary = directionReversedOrCollapsedWhenStratified
      ? `Confounding alert: pooling across ${sortedContexts.length} contexts yields r = ${pooledCrossContextR}, which reverses or vanishes inside ${built.contextLabel} (stratified r = ${withinR ?? 'none'}). Mixed contexts must remain separated.`
      : built.excludedIncompatibleContextCount > 0
        ? `${built.excludedIncompatibleContextCount} incompatible-context observation(s) isolated cleanly to avoid cross-context bias.`
        : 'Evaluated inside a single compatible context tier; unrecorded factors (opposition quality, situational tactical state) remain uncontrolled.';
    const confoundingAudit: ConfoundingAuditResult = {
      pooledCrossContextR,
      pooledSampleSize: built.pooledPairsAllContexts.length,
      stratifiedContextCount: sortedContexts.length,
      directionReversedOrCollapsedWhenStratified,
      identifiedConfounders: confoundingNotes,
      roleTransitionAffected: roleEvolution.roleTransitionObserved && hyp.categoryCode !== 'D',
      summary: confoundingSummary,
    };

    // 3. Relationship Stability over Time (Early vs Recent Split)
    let stabilityResults: RelationshipStabilityResult;
    if (built.pairs.length >= 8) {
      const mid = Math.floor(built.pairs.length / 2);
      const early = built.pairs.slice(0, mid);
      const recent = built.pairs.slice(mid);
      const eP = computePearsonCorrelationDetailed(early.map((p) => p.xValue), early.map((p) => p.yValue), 4);
      const eS = computeSpearmanCorrelationDetailed(early.map((p) => p.xValue), early.map((p) => p.yValue), 4);
      const rP = computePearsonCorrelationDetailed(recent.map((p) => p.xValue), recent.map((p) => p.yValue), 4);
      const rS = computeSpearmanCorrelationDetailed(recent.map((p) => p.xValue), recent.map((p) => p.yValue), 4);
      const earlyEst = eP?.r ?? eS?.r ?? null;
      const recEst = rP?.r ?? rS?.r ?? null;
      let stabStatus: RelationshipStabilityResult['stabilityStatus'] = 'consistent';
      if (roleEvolution.roleTransitionObserved && hyp.categoryCode !== 'D') {
        stabStatus = 'divergent_context';
      } else if (
        earlyEst !== null &&
        recEst !== null &&
        ((earlyEst * recEst < 0 && Math.abs(earlyEst) >= 0.25 && Math.abs(recEst) >= 0.25) ||
          Math.abs(earlyEst - recEst) >= 0.55)
      ) {
        stabStatus = 'shifted';
      }
      stabilityResults = {
        evaluated: true,
        earlyPeriod: {
          startDate: early[0]?.date ?? null,
          endDate: early[early.length - 1]?.date ?? null,
          sampleSize: early.length,
          pearsonR: eP?.r ?? null,
          spearmanR: eS?.r ?? null,
        },
        recentPeriod: {
          startDate: recent[0]?.date ?? null,
          endDate: recent[recent.length - 1]?.date ?? null,
          sampleSize: recent.length,
          pearsonR: rP?.r ?? null,
          spearmanR: rS?.r ?? null,
        },
        stabilityStatus: stabStatus,
        summary:
          stabStatus === 'consistent'
            ? `Direction and strength remain consistent between early (n=${early.length}, r=${earlyEst ?? '—'}) and recent (n=${recent.length}, r=${recEst ?? '—'}) slices.`
            : stabStatus === 'divergent_context'
              ? `Role transition observed across history; early (r=${earlyEst ?? '—'}) vs recent (r=${recEst ?? '—'}) associations may reflect tactical/role shifts.`
              : `Relationship shifted across periods (early r=${earlyEst ?? '—'} vs recent r=${recEst ?? '—'}). Avoid assuming constant sensitivity over time.`,
      };
    } else {
      stabilityResults = {
        evaluated: false,
        earlyPeriod: null,
        recentPeriod: null,
        stabilityStatus: 'insufficient_history',
        summary: `Stability split requires >= 8 matched pairs (currently ${built.pairs.length}).`,
      };
    }

    // 4. Missing Data & Selection Bias Audit
    const factorCompletenessPct =
      built.totalCandidateEvents > 0
        ? roundTo((built.pairs.length / built.totalCandidateEvents) * 100, 1)
        : 0;
    const selectionBiasNotes: string[] = [];
    if (built.excludedMissingFactorCount > 0) {
      selectionBiasNotes.push(`${built.excludedMissingFactorCount} event(s) omitted due to missing ${predDef?.label ?? hyp.predictorMetricId}.`);
    }
    if (built.excludedUnratedLoadCount > 0) {
      selectionBiasNotes.push(`${built.excludedUnratedLoadCount} event(s) excluded due to unrated session RPE (never zero-filled).`);
    }
    if (built.excludedSameDayAmbiguousCount > 0) {
      selectionBiasNotes.push(
        `${built.excludedSameDayAmbiguousCount} same-day training session(s) excluded conservatively because intra-day sequence vs match is unknown.`
      );
    }
    const selectionBiasRisk: 'low' | 'moderate' | 'high' =
      factorCompletenessPct >= 75
        ? 'low'
        : factorCompletenessPct >= 45
          ? 'moderate'
          : 'high';
    if (selectionBiasRisk === 'high' && built.totalCandidateEvents > 0) {
      selectionBiasNotes.push('Low predictor capture (< 45%) creates potential non-random logging bias.');
    }

    // 5. Practical Significance, Eligibility Classification & Confidence
    const primaryR = withinR ?? 0;
    const absR = Math.abs(primaryR);
    const groupDeltaAbs = Math.abs(grouped?.meanDifferenceExtremeBuckets ?? 0);
    const practicallyMeaningful = Boolean(
      !built.blockedReason &&
        !zeroVariance &&
        built.pairs.length >= hyp.minimumDataRequirements.minPairedObservations &&
        (absR >= hyp.practicalSignificanceCriteria.minAbsEffectR ||
          groupDeltaAbs >= hyp.practicalSignificanceCriteria.minDescriptiveGroupDelta)
    );

    let eligibilityStatus: RelationshipEligibilityStatus;
    let hypStatus: RelationshipHypothesisStatus;
    let evidenceConfidence: 'high' | 'moderate' | 'low' | 'insufficient';

    const methodsAgreeDirection =
      pearson && spearman
        ? (pearson.r >= 0 && spearman.r >= 0) || (pearson.r <= 0 && spearman.r <= 0)
        : true;
    const fdrVal = adj.fdrAdjusted ?? rawP;

    if (built.blockedReason || zeroVariance || built.totalCandidateEvents === 0) {
      eligibilityStatus = 'NOT_EVALUABLE';
      hypStatus = 'blocked_insufficient_data';
      evidenceConfidence = 'insufficient';
    } else if (built.pairs.length < hyp.minimumDataRequirements.minPairedObservations) {
      eligibilityStatus = 'INSUFFICIENT_EVIDENCE';
      hypStatus = 'blocked_insufficient_data';
      evidenceConfidence = 'insufficient';
    } else if (
      built.pairs.length >= 12 &&
      practicallyMeaningful &&
      absR >= 0.35 &&
      fdrVal !== null &&
      fdrVal <= 0.1 &&
      methodsAgreeDirection &&
      robustnessResults.classification === 'robust' &&
      !directionReversedOrCollapsedWhenStratified &&
      stabilityResults.stabilityStatus === 'consistent' &&
      hyp.analysisFamily !== 'exploratory_lag' &&
      selectionBiasRisk !== 'high'
    ) {
      eligibilityStatus = 'ROBUST_HISTORICAL_ASSOCIATION';
      hypStatus = 'eligible_for_athlete_facing';
      evidenceConfidence = 'high';
    } else if (
      built.pairs.length >= 8 &&
      practicallyMeaningful &&
      (fdrVal === null || fdrVal <= 0.25) &&
      robustnessResults.classification !== 'outlier_driven' &&
      !directionReversedOrCollapsedWhenStratified &&
      hyp.analysisFamily !== 'exploratory_lag'
    ) {
      eligibilityStatus = 'SUPPORTED_HISTORICAL_ASSOCIATION';
      hypStatus = 'eligible_for_athlete_facing';
      evidenceConfidence = built.pairs.length >= 12 && robustnessResults.classification === 'robust' ? 'moderate' : 'low';
    } else {
      eligibilityStatus = 'EXPLORATORY_PATTERN';
      hypStatus = 'experimental';
      evidenceConfidence = 'low';
    }

    // 6. Priority & Goal Alignment Scoring (Never by raw |r| alone!)
    const catKeyWords = `${hyp.categoryLabel} ${hyp.predictorMetricId} ${hyp.outcomeMetricId}`.toLowerCase();
    const priorityAligned = priorityStrings.some(
      (p) =>
        (p.includes('bat') && catKeyWords.includes('bat')) ||
        (p.includes('bowl') && catKeyWords.includes('bowl')) ||
        ((p.includes('sleep') || p.includes('recovery')) && (catKeyWords.includes('sleep') || catKeyWords.includes('recovery'))) ||
        ((p.includes('speed') || p.includes('fitness') || p.includes('physical') || p.includes('conditioning')) &&
          (catKeyWords.includes('physical') || catKeyWords.includes('running')))
    );
    const goalAligned = activeGoalCategories.some(
      (g) =>
        (g.includes('bat') && catKeyWords.includes('bat')) ||
        (g.includes('bowl') && catKeyWords.includes('bowl')) ||
        (g.includes('sleep') && catKeyWords.includes('sleep')) ||
        ((g.includes('run') || g.includes('speed') || g.includes('load') || g.includes('fitness')) &&
          (catKeyWords.includes('physical') || catKeyWords.includes('running') || catKeyWords.includes('load')))
    );

    const tierWeights: Record<RelationshipEligibilityStatus, number> = {
      ROBUST_HISTORICAL_ASSOCIATION: 60,
      SUPPORTED_HISTORICAL_ASSOCIATION: 45,
      EXPLORATORY_PATTERN: 24,
      INSUFFICIENT_EVIDENCE: 10,
      NOT_EVALUABLE: 4,
    };
    const rankScore = roundTo(
      tierWeights[eligibilityStatus] +
        (priorityAligned ? 14 : 0) +
        (goalAligned ? 12 : 0) +
        (robustnessResults.classification === 'robust' ? 6 : 0) +
        (stabilityResults.stabilityStatus === 'consistent' ? 6 : 0) -
        (directionReversedOrCollapsedWhenStratified ? 25 : 0) -
        (selectionBiasRisk === 'high' ? 8 : 0),
      1
    );

    const prioritizationRationale = [
      `Tier: ${eligibilityStatus.replaceAll('_', ' ')}`,
      priorityAligned ? 'matches athlete priority' : null,
      goalAligned ? 'linked to active goal' : null,
      robustnessResults.classification === 'robust' ? 'LOO-robust' : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const effectiveNote =
      hyp.predictorWindow.includes('14 days') || hyp.predictorWindow.includes('7 days')
        ? `Rolling ${hyp.predictorWindow} windows may overlap across closely scheduled matches, reducing effective independent observations below raw n = ${built.pairs.length}.`
        : `${built.pairs.length} chronologically aligned observation pairs.`;

    const plainConclusion =
      eligibilityStatus === 'NOT_EVALUABLE'
        ? built.blockedReason ||
          (zeroVariance
            ? `Correlation undefined across n = ${built.pairs.length} records due to zero variance in predictor or outcome.`
            : 'Required aligned records are not yet available in this scope.')
        : eligibilityStatus === 'INSUFFICIENT_EVIDENCE'
          ? `Insufficient matched observations (n = ${built.pairs.length}; minimum ${hyp.minimumDataRequirements.minPairedObservations} required) — no relationship claim made.`
          : `Observed a ${pearson?.strength ?? spearman?.strength ?? 'descriptive'} ${
              pearson?.direction ?? spearman?.direction ?? 'neutral'
            } observational association inside ${built.contextLabel} (n = ${built.pairs.length}, Pearson r = ${
              pearson?.r ?? '—'
            }, Spearman rho = ${spearman?.r ?? '—'}, Kendall tau-b = ${kendall?.tauB ?? '—'}, FDR q = ${
              adj.fdrAdjusted ?? '—'
            }). ${eligibilityStatus === 'EXPLORATORY_PATTERN' ? 'Exploratory finding only.' : 'Association only — does not establish causation.'}`;

    const monitoringSuggestion =
      eligibilityStatus === 'NOT_EVALUABLE' || eligibilityStatus === 'INSUFFICIENT_EVIDENCE'
        ? `Continue logging ${predDef?.label ?? hyp.predictorMetricId} paired with ${outDef?.label ?? hyp.outcomeMetricId} within ${built.contextLabel} before interpreting trends.`
        : `Continue tracking ${predDef?.label ?? hyp.predictorMetricId} alongside ${outDef?.label ?? hyp.outcomeMetricId} under comparable ${built.contextLabel} conditions.`;

    const additionalDataGuidance =
      built.pairs.length < 12
        ? `Log ${12 - built.pairs.length} more matched ${outDef?.label ?? 'outcome'} and ${predDef?.label ?? 'predictor'} entries inside ${built.contextLabel} to support stability splits and multivariable adjustment.`
        : selectionBiasRisk !== 'low'
          ? `Reduce missing predictor logs (currently ${factorCompletenessPct}% paired coverage) around match dates to minimize logging bias.`
          : 'Maintain consistent pre-event logging to monitor relationship stability over future matches.';

    evaluations.push({
      id: `${hyp.id}@${built.contextSignature}`,
      hypothesisId: hyp.id,
      name: hyp.name,
      categoryCode: hyp.categoryCode,
      categoryLabel: hyp.categoryLabel,
      athleteQuestion: hyp.athleteQuestion,
      predictorMetricId: hyp.predictorMetricId,
      predictorLabel: predDef?.label ?? hyp.predictorMetricId,
      predictorUnit: predDef?.unit ?? '',
      outcomeMetricId: hyp.outcomeMetricId,
      outcomeLabel: outDef?.label ?? hyp.outcomeMetricId,
      outcomeUnit: outDef?.unit ?? '',
      predictorWindow: hyp.predictorWindow,
      outcomeWindow: hyp.outcomeWindow,
      temporalLagDays: hyp.temporalLagDays,
      analysisFamily: hyp.analysisFamily,
      contextSignature: built.contextSignature,
      contextLabel: built.contextLabel,
      contextMatchTier: 'EXACT_CONTEXT',
      analysisMethodsUsed: [
        grouped ? 'Descriptive quantile groups' : null,
        pearson ? 'Pearson r' : null,
        spearman ? 'Spearman rho' : null,
        kendall ? 'Kendall tau-b' : null,
        reg ? 'Simple OLS' : null,
        robustnessResults.evaluated ? 'LOO sensitivity' : null,
        stabilityResults.evaluated ? 'Chronological half-split stability' : null,
      ].filter((m): m is string => Boolean(m)),
      observationCount: built.pairs.length,
      minRequiredSampleSize: hyp.minimumDataRequirements.minPairedObservations,
      effectiveSampleSizeNote: effectiveNote,
      historicalPeriod: {
        startDate: built.pairs[0]?.date ?? null,
        endDate: built.pairs[built.pairs.length - 1]?.date ?? null,
      },
      relationshipEstimate: {
        pearson,
        spearman,
        kendall,
        linearRegression: reg,
        groupedComparison: grouped,
        rawPValue: rawP,
        holmAdjustedPValue: adj.holmAdjusted,
        fdrAdjustedPValue: adj.fdrAdjusted,
        multipleComparisonFamily: hyp.analysisFamily,
        familyHypothesisCount: famSize,
      },
      practicalSignificance: {
        practicallyMeaningful,
        criteriaNote: hyp.practicalSignificanceCriteria.note,
        effectDescription:
          grouped?.meanDifferenceExtremeBuckets != null
            ? `Extreme quantile mean contrast: ${grouped.meanDifferenceExtremeBuckets > 0 ? '+' : ''}${
                grouped.meanDifferenceExtremeBuckets
              } ${outDef?.unit ?? ''}`
            : 'Insufficient spread contrast for grouped range summary.',
      },
      missingDataSummary: {
        totalCandidateEvents: built.totalCandidateEvents,
        pairedObservationsCount: built.pairs.length,
        excludedCount: Math.max(0, built.totalCandidateEvents - built.pairs.length),
        excludedMissingFactorCount: built.excludedMissingFactorCount,
        excludedUnratedLoadCount: built.excludedUnratedLoadCount,
        excludedSameDayAmbiguousCount: built.excludedSameDayAmbiguousCount,
        excludedIncompatibleContextCount: built.excludedIncompatibleContextCount,
        factorCompletenessPct,
        selectionBiasRisk,
        selectionBiasNotes,
      },
      potentialConfounders: confoundingNotes,
      confoundingAudit,
      robustnessResults,
      stabilityResults,
      lagSensitivitySeries: lagSeries,
      comparableMatchPeers: comparablePeersUsed.slice(0, 5).map((p) => ({
        matchId: p.matchId,
        date: p.date,
        opponent: p.opponent,
        similarityPct: p.featureSimilarityPct,
        outcome: p.outcome,
        contextLabel: p.context.contextLabel,
      })),
      pairedObservations: built.pairs.slice(-24),
      eligibilityStatus,
      hypothesisStatus: hypStatus,
      evidenceConfidence,
      prioritizationRankScore: rankScore,
      prioritizationRationale,
      priorityAligned,
      goalAligned,
      monitoringSuggestion,
      additionalDataGuidance,
      sourceRecordReferences: Array.from(
        new Set(built.pairs.flatMap((p) => [p.sourceOutcomeId, ...p.sourceFactorIds]))
      ),
      calculationVersion: RELATIONSHIP_CALCULATION_VERSION,
      generatedAt: new Date().toISOString(),
      limitations: [
        ...(built.blockedReason ? [built.blockedReason] : []),
        ...hyp.limitations,
        'Observational evidence only — statistical association never establishes causation.',
        ...(directionReversedOrCollapsedWhenStratified ? [confoundingSummary] : []),
      ],
      plainLanguageConclusion: plainConclusion,
    });
  }

  // Constrained Multivariable Analysis (Prompt 43 Phase 11)
  const multivariableModels: MultivariableAnalysisResult[] = [];
  if (options?.includeMultivariable !== false && dominantContext) {
    const batRows: Array<{ sleep: number; cricketLoad: number; physLoad: number; sr: number }> = [];
    const bowlRows: Array<{ sleep: number; cricketLoad: number; physLoad: number; econ: number }> = [];
    for (const m of sortChronologicalAsc(dominantContext.matches)) {
      const sl = getPreEventSleep(sleepByDate, m.date);
      const cl = computePreMatchWindowMetric({
        entries: trainingTimeline,
        outcomeDate: m.date,
        windowDays: 7,
        domain: 'CRICKET',
        mode: 'load',
      });
      const pl = computePreMatchWindowMetric({
        entries: trainingTimeline,
        outcomeDate: m.date,
        windowDays: 7,
        domain: 'PHYSICAL',
        mode: 'load',
      });
      if (!sl || sl.durationHours <= 0 || cl.value === null || pl.value === null) continue;

      const bat = batByMatch.get(m.id);
      if (isValidBatting(bat)) {
        batRows.push({
          sleep: sl.durationHours,
          cricketLoad: cl.value,
          physLoad: pl.value,
          sr: roundTo((bat.runs / bat.balls) * 100, 2),
        });
      }
      const bw = bowlByMatch.get(m.id);
      const balls = bw ? oversToBalls(bw.overs) : 0;
      if (bw && balls >= 6) {
        bowlRows.push({
          sleep: sl.durationHours,
          cricketLoad: cl.value,
          physLoad: pl.value,
          econ: roundTo(bw.runsConceded / (balls / 6), 2),
        });
      }
    }

    multivariableModels.push(
      solveMultivariableRegression({
        targetMetricId: 'batting_strike_rate',
        targetLabel: 'Batting Strike Rate',
        contextLabel: dominantContext.label,
        yValues: batRows.map((r) => r.sr),
        predictors: [
          { variableId: 'previous_night_sleep_hours', label: 'Previous Night Sleep (h)', values: batRows.map((r) => r.sleep) },
          { variableId: 'rolling_7d_cricket_load_au', label: '7d Cricket Load (AU)', values: batRows.map((r) => r.cricketLoad) },
          { variableId: 'rolling_7d_physical_load_au', label: '7d Physical Load (AU)', values: batRows.map((r) => r.physLoad) },
        ],
      }),
      solveMultivariableRegression({
        targetMetricId: 'bowling_economy',
        targetLabel: 'Bowling Economy (runs/over)',
        contextLabel: dominantContext.label,
        yValues: bowlRows.map((r) => r.econ),
        predictors: [
          { variableId: 'previous_night_sleep_hours', label: 'Previous Night Sleep (h)', values: bowlRows.map((r) => r.sleep) },
          { variableId: 'rolling_7d_cricket_load_au', label: '7d Cricket Load (AU)', values: bowlRows.map((r) => r.cricketLoad) },
          { variableId: 'rolling_7d_physical_load_au', label: '7d Physical Load (AU)', values: bowlRows.map((r) => r.physLoad) },
        ],
      })
    );
  }

  const prioritizedFindings = [...evaluations].sort(
    (a, b) => b.prioritizationRankScore - a.prioritizationRankScore || b.observationCount - a.observationCount
  );

  // Prompt 44 Decision Support Input Foundation
  const prompt44Inputs: Prompt44RecommendationInputBrief[] = prioritizedFindings
    .filter(
      (ev) =>
        ev.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION' ||
        ev.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION' ||
        ev.eligibilityStatus === 'EXPLORATORY_PATTERN'
    )
    .slice(0, 6)
    .map((ev) => {
      const matchedGoal = scoped.goals.find(
        (g) =>
          g.goalStatus === 'active' &&
          (`${g.category} ${g.title}`.toLowerCase().includes(ev.outcomeMetricId.split('_')[0]) ||
            `${g.category} ${g.title}`.toLowerCase().includes(ev.predictorMetricId.split('_')[0]))
      );
      return {
        hypothesisId: ev.hypothesisId,
        evidenceId: ev.id,
        eligibilityStatus: ev.eligibilityStatus,
        evidenceConfidence: ev.evidenceConfidence,
        contextLabel: ev.contextLabel,
        observationSummary: ev.plainLanguageConclusion,
        alignedGoalId: matchedGoal?.id ?? null,
        alignedPriority: roleEvolution.declared.developmentPriorities[0] ?? null,
        monitoringMetricId: ev.predictorMetricId,
        nonCausationRequiredNote:
          'Candidate decision-support evidence strictly reflects observational co-variation inside matched context; Prompt 44 recommendations must never state causal guarantees or medical/workload prescriptions.',
        limitations: ev.limitations,
      };
    });

  const robustCount = evaluations.filter((e) => e.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION').length;
  const supportedCount = evaluations.filter((e) => e.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION').length;
  const exploratoryCount = evaluations.filter((e) => e.eligibilityStatus === 'EXPLORATORY_PATTERN').length;
  const insufficientCount = evaluations.filter((e) => e.eligibilityStatus === 'INSUFFICIENT_EVIDENCE').length;
  const notEvaluableCount = evaluations.filter((e) => e.eligibilityStatus === 'NOT_EVALUABLE').length;

  const runSum = scoped.batting.reduce((s, b) => s + b.runs, 0);
  const sleepHoursSum = scoped.sleep.reduce((s, sl) => s + sl.durationHours, 0);
  const durationSum = trainingTimeline.reduce((s, t) => s + t.durationMinutes, 0);
  const proteinSum = scoped.nutrition.reduce((s, n) => s + (n.proteinG ?? 0), 0);
  const watermark = computeRelWatermark({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    matchesCount: scoped.matches.length,
    sessionsCount: trainingTimeline.length,
    sleepCount: scoped.sleep.length,
    recoveryCount: scoped.recovery.length,
    nutCount: scoped.nutrition.length,
    latestMatchDate: chronMatches[chronMatches.length - 1]?.date ?? null,
    latestSessionDate: trainingTimeline[trainingTimeline.length - 1]?.date ?? null,
    runSum,
    sleepHoursSum,
    durationSum,
    proteinSum,
  });

  const limitations: string[] = [
    'Statistical associations never prove causation; opponent quality, match pressure, pitch wear, and selection context are unrecorded confounders.',
    'Incompatible cricket contexts (e.g., Leather vs Tennis, Ground vs Box/Turf) and bowling styles are analyzed separately rather than collapsed.',
    'Unrated training sessions (missing RPE) are excluded from AU load relationships, and missing sleep or nutrition logs are never treated as zeros.',
  ];
  if (roleEvolution.incompatibleContextWarnings.length > 0) {
    limitations.push(...roleEvolution.incompatibleContextWarnings);
  }

  return {
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    calculationVersion: RELATIONSHIP_CALCULATION_VERSION,
    datasetWatermark: watermark,
    generatedAt: new Date().toISOString(),
    filterApplied: options?.cricketFilter ?? {},
    summaryCounts: {
      hypothesesRegistered: RELATIONSHIP_HYPOTHESIS_REGISTRY.length,
      evaluated: evaluations.length,
      robustCount,
      supportedCount,
      exploratoryCount,
      insufficientCount,
      notEvaluableCount,
    },
    hypothesesCatalog: RELATIONSHIP_HYPOTHESIS_REGISTRY,
    variableDictionary: Object.values(RELATIONSHIP_VARIABLE_DICTIONARY),
    evaluations,
    prioritizedFindings,
    multivariableModels,
    contextStratifications: {
      battingByContext,
      bowlingByContext,
    },
    prompt44Inputs,
    comparablePeersUsed,
    limitations,
    epistemicGuardrail:
      'All relationships describe historical associative patterns evaluated strictly within compatible contexts and causal pre-outcome timelines. Exploratory findings are never promoted to causal effects or prescriptions.',
    history: [],
  };
}
