import { createHash } from 'node:crypto';
import type {
  ActivitySession,
  BattingPerformance,
  BowlingPerformance,
  Match,
  NutritionRecord,
  RecoveryRecord,
  SleepRecord,
} from '@/lib/db/schema';
import { oversToBalls } from '@/engines/cricket-metrics';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import { roundTo, subtractDaysIso, todayIsoDate, type AnalyticsDb } from '@/services/analytics/utils';
import { createScopedDatasetCache, type ScopedDatasetCache } from '@/services/analytics/shared-dataset';
import type {
  MLDataReadinessSummary,
  MLDatasetRow,
  MLFeatureDefinition,
  MLTargetDefinition,
  MLTargetId,
  MLTargetReadinessReport,
} from './types';

export const ML_FEATURE_SET_VERSION = 'ml-features-v1.0.0';
export const ML_MODEL_CODE_VERSION = 'elevn-ml-v1.0.0';

// ─── Centralized Feature Dictionary (Phase 5) ────────────────────────────────

export const ML_FEATURE_DICTIONARY: Readonly<Record<string, MLFeatureDefinition>> = {
  pre_match_recent3_runs_mean: {
    id: 'pre_match_recent3_runs_mean',
    group: 'recent_performance',
    label: 'Prior 3-innings mean runs',
    definition: 'Arithmetic mean of runs scored across up to 3 strictly earlier comparable active innings.',
    formula: 'mean(runs[i-3 .. i-1]) strictly with match.date < targetDate',
    dataSource: 'batting_performances + matches',
    unit: 'runs',
    window: 'Last 3 active prior innings',
    requiredFields: ['batting_performances.runs', 'batting_performances.balls', 'matches.date'],
    missingBehavior: 'Null if 0 prior comparable active innings exist; never zero-imputed.',
    limitations: 'Sensitive to small early-career samples and excludes same-day uncertainty.',
  },
  pre_match_recent3_sr_mean: {
    id: 'pre_match_recent3_sr_mean',
    group: 'recent_performance',
    label: 'Prior 3-innings pooled strike rate',
    definition: 'Pooled strike rate (sum runs / sum balls * 100) across up to 3 strictly earlier comparable active innings.',
    formula: '(sum(runs[i-3 .. i-1]) / sum(balls[i-3 .. i-1])) * 100 for date < targetDate',
    dataSource: 'batting_performances + matches',
    unit: 'runs_per_100_balls',
    window: 'Last 3 active prior innings',
    requiredFields: ['batting_performances.runs', 'batting_performances.balls'],
    missingBehavior: 'Null if prior balls sum to 0.',
    limitations: 'Innings with few deliveries faced can raise variance.',
  },
  pre_match_hist_runs_ewma: {
    id: 'pre_match_hist_runs_ewma',
    group: 'personal_baseline',
    label: 'Expanding EWMA runs (alpha=0.3)',
    definition: 'Exponentially weighted moving average over strictly prior comparable active innings runs.',
    formula: 'EWMA_{t} = 0.3 * y_{t-1} + 0.7 * EWMA_{t-1} computed strictly over j < i',
    dataSource: 'batting_performances',
    unit: 'runs',
    window: 'Expanding history strictly prior to T',
    requiredFields: ['batting_performances.runs'],
    missingBehavior: 'Null when 0 prior active innings exist.',
    limitations: 'Adapts gradually; assumes chronologically comparable match conditions.',
  },
  pre_match_hist_sr_ewma: {
    id: 'pre_match_hist_sr_ewma',
    group: 'personal_baseline',
    label: 'Expanding EWMA strike rate (alpha=0.3)',
    definition: 'Exponentially weighted moving average over strictly prior comparable innings strike rates.',
    formula: 'EWMA_{t} = 0.3 * SR_{t-1} + 0.7 * EWMA_{t-1} strictly over j < i',
    dataSource: 'batting_performances',
    unit: 'runs_per_100_balls',
    window: 'Expanding history strictly prior to T',
    requiredFields: ['batting_performances.runs', 'batting_performances.balls'],
    missingBehavior: 'Null when 0 prior active innings with balls > 0 exist.',
    limitations: 'Short innings introduce noise.',
  },
  pre_match_recent3_econ: {
    id: 'pre_match_recent3_econ',
    group: 'recent_performance',
    label: 'Prior 3-spell pooled economy',
    definition: 'Pooled economy across up to 3 strictly earlier comparable active bowling spells.',
    formula: 'sum(runs_conceded) / (sum(oversToBalls(overs)) / 6) strictly for date < targetDate',
    dataSource: 'bowling_performances',
    unit: 'runs_per_over',
    window: 'Last 3 prior active spells',
    requiredFields: ['bowling_performances.overs', 'bowling_performances.runs_conceded'],
    missingBehavior: 'Null when prior legal deliveries equal 0.',
    limitations: 'Uses base-6 delivery conversion; excludes fielding/weather confounders.',
  },
  pre_match_hist_econ_ewma: {
    id: 'pre_match_hist_econ_ewma',
    group: 'personal_baseline',
    label: 'Expanding EWMA economy (alpha=0.3)',
    definition: 'Exponentially weighted moving average of spell economy strictly before target date.',
    formula: 'EWMA_{t} = 0.3 * econ_{t-1} + 0.7 * EWMA_{t-1} strictly for date < T',
    dataSource: 'bowling_performances',
    unit: 'runs_per_over',
    window: 'Expanding history strictly prior to T',
    requiredFields: ['bowling_performances.overs', 'bowling_performances.runs_conceded'],
    missingBehavior: 'Null when 0 prior spells exist.',
    limitations: 'Sensitive to short 1-over spells.',
  },
  pre_match_load_7d: {
    id: 'pre_match_load_7d',
    group: 'training',
    label: 'Prior 7-day rated training load',
    definition: 'Sum of Duration * RPE across active sessions strictly dated in [T-7 .. T-1].',
    formula: 'sum(duration_minutes * rpe) for date in [T-7, T-1]',
    dataSource: 'activity_sessions',
    unit: 'AU',
    window: '7 days strictly before match date',
    requiredFields: ['activity_sessions.duration_minutes', 'activity_sessions.rpe'],
    missingBehavior: 'Null if no training or rated sessions exist AND unrated ratio dominates; explicit 0 if athlete logged active sessions without extra days? Wait: null when no training history logged across 28d so missing logging != 0 workload.',
    limitations: 'Unrated sessions (rpe = null) are excluded from AU sum cleanly.',
  },
  pre_match_cricket_freq_14d: {
    id: 'pre_match_cricket_freq_14d',
    group: 'training',
    label: 'Prior 14-day cricket training frequency',
    definition: 'Count of CRICKET_SKILL sessions dated strictly in [T-14 .. T-1].',
    formula: 'count(sessions where training_domain=CRICKET_SKILL and date in [T-14, T-1])',
    dataSource: 'activity_sessions',
    unit: 'sessions',
    window: '14 days strictly before match date',
    requiredFields: ['activity_sessions.training_domain', 'activity_sessions.date'],
    missingBehavior: 'Null if athlete has 0 recorded training sessions in dataset history; otherwise integer >= 0.',
    limitations: 'Frequency counts sessions regardless of ball volume.',
  },
  pre_match_sleep_prev_night: {
    id: 'pre_match_sleep_prev_night',
    group: 'recovery',
    label: 'Prior night sleep duration',
    definition: 'Recorded sleep duration on T-1 calendar date prior to match day T.',
    formula: 'sleep_records.duration_hours at date = T-1',
    dataSource: 'sleep_records',
    unit: 'hours',
    window: 'Previous night (T-1)',
    requiredFields: ['sleep_records.duration_hours', 'sleep_records.date'],
    missingBehavior: 'Null when sleep on T-1 is unrecorded; never substituted with 0.',
    limitations: 'Single-night self-report can omit daytime nap/travel noise.',
  },
  pre_match_sleep_7d_mean: {
    id: 'pre_match_sleep_7d_mean',
    group: 'recovery',
    label: 'Prior 7-day average sleep duration',
    definition: 'Mean recorded sleep hours across [T-7 .. T-1].',
    formula: 'mean(duration_hours) for sleep_records.date in [T-7, T-1]',
    dataSource: 'sleep_records',
    unit: 'hours',
    window: '7 days strictly before target date',
    requiredFields: ['sleep_records.duration_hours'],
    missingBehavior: 'Null when zero sleep records exist in [T-7 .. T-1].',
    limitations: 'Missing nights omitted from denominator.',
  },
  pre_match_days_since_last: {
    id: 'pre_match_days_since_last',
    group: 'temporal',
    label: 'Days since prior match',
    definition: 'Calendar days elapsed between previous recorded match (< T) and target match date T.',
    formula: '(T - max(match_date < T)) in days',
    dataSource: 'matches',
    unit: 'days',
    window: 'Strictly prior matches',
    requiredFields: ['matches.date'],
    missingBehavior: 'Null for athlete first chronological match.',
    limitations: 'Assumes calendar date ordering cleanly.',
  },
  pre_week_load_au: {
    id: 'pre_week_load_au',
    group: 'training',
    label: 'Prior 7-day training load',
    definition: 'Sum of Duration * RPE over the immediately preceding 7-day block [W-13 .. W-7].',
    formula: 'sum(duration_minutes * rpe) in [endDate-13 .. endDate-7]',
    dataSource: 'activity_sessions',
    unit: 'AU',
    window: 'Prior 7d week',
    requiredFields: ['activity_sessions.duration_minutes', 'activity_sessions.rpe'],
    missingBehavior: 'Null when zero rated sessions occurred inside the prior 7d window.',
    limitations: 'Unrated sessions (rpe = null) excluded from AU.',
  },
  pre_week_session_count: {
    id: 'pre_week_session_count',
    group: 'training',
    label: 'Prior 7-day active session count',
    definition: 'Count of active training sessions logged in [endDate-13 .. endDate-7].',
    formula: 'count(activity_sessions in [endDate-13 .. endDate-7])',
    dataSource: 'activity_sessions',
    unit: 'sessions',
    window: 'Prior 7d week',
    requiredFields: ['activity_sessions.date'],
    missingBehavior: 'Null before athlete first active session week; integer >= 0 inside active tracking history.',
    limitations: 'Zero if no sessions occurred inside active tracking window.',
  },
  pre_week_sleep_mean: {
    id: 'pre_week_sleep_mean',
    group: 'recovery',
    label: 'Prior 7-day mean sleep',
    definition: 'Mean recorded sleep duration across [endDate-13 .. endDate-7].',
    formula: 'mean(duration_hours) for sleep date in [endDate-13 .. endDate-7]',
    dataSource: 'sleep_records',
    unit: 'hours',
    window: 'Prior 7d week',
    requiredFields: ['sleep_records.duration_hours'],
    missingBehavior: 'Null if no sleep entries exist in window.',
    limitations: 'Self-reported duration.',
  },
};

// ─── Model Targets Registry (Phase 10 & 12) ─────────────────────────────────

export const ML_TARGET_DEFINITIONS: Readonly<Record<MLTargetId, MLTargetDefinition>> = {
  batting_runs_next_innings: {
    id: 'batting_runs_next_innings',
    label: 'Runs Scored (Comparable Next Innings)',
    unit: 'runs',
    horizon: 'Next single innings inside matched context cohort',
    validObservationRule: 'Active batting record within dominant context cohort where athlete batted (not Did Not Bat / Retired Hurt zero-ball)',
    exclusionRules: ['Did Not Bat records', 'Cross-context mixing (Leather vs Tennis separated)', 'DEMO/TEST/UNKNOWN records excluded from REAL'],
    featureKeys: [
      'pre_match_recent3_runs_mean',
      'pre_match_recent3_sr_mean',
      'pre_match_hist_runs_ewma',
      'pre_match_load_7d',
      'pre_match_sleep_7d_mean',
      'pre_match_days_since_last',
    ],
    primaryBaseline: 'contextual_baseline',
    minBaselineSamples: 6,
    minExperimentalSamples: 12,
    minValidatedSamples: 18,
    minEvaluatedSteps: 8,
    requiredMaeImprovementRatio: 0.05,
    limitations: 'Cricket batting outcomes carry inherently high match-situation variance (pitch bounce, opposition attack, batting entry over).',
  },
  batting_sr_next_innings: {
    id: 'batting_sr_next_innings',
    label: 'Batting Strike Rate (Comparable Next Innings)',
    unit: 'runs_per_100_balls',
    horizon: 'Next single innings inside matched context cohort',
    validObservationRule: 'Active batting record with balls >= 5 inside dominant context cohort',
    exclusionRules: ['Innings with < 5 balls faced', 'Did Not Bat rows', 'Incompatible formats/ball types'],
    featureKeys: [
      'pre_match_recent3_sr_mean',
      'pre_match_hist_sr_ewma',
      'pre_match_load_7d',
      'pre_match_cricket_freq_14d',
      'pre_match_sleep_7d_mean',
      'pre_match_days_since_last',
    ],
    primaryBaseline: 'contextual_baseline',
    minBaselineSamples: 6,
    minExperimentalSamples: 12,
    minEvaluatedSteps: 8,
    minValidatedSamples: 18,
    requiredMaeImprovementRatio: 0.05,
    limitations: 'Excludes unrecorded game situation (powerplay vs chase pressure).',
  },
  bowling_economy_next_match: {
    id: 'bowling_economy_next_match',
    label: 'Bowling Economy (Comparable Next Spell)',
    unit: 'runs_per_over',
    horizon: 'Next bowling spell inside matched context cohort',
    validObservationRule: 'Active bowling spell with >= 6 legal deliveries (1.0 over) in dominant context cohort',
    exclusionRules: ['Spells under 1.0 over', 'Base-10 decimal assumptions (always base-6 balls)', 'Incompatible ball/pitch cohorts'],
    featureKeys: [
      'pre_match_recent3_econ',
      'pre_match_hist_econ_ewma',
      'pre_match_load_7d',
      'pre_match_cricket_freq_14d',
      'pre_match_sleep_7d_mean',
      'pre_match_days_since_last',
    ],
    primaryBaseline: 'contextual_baseline',
    minBaselineSamples: 6,
    minExperimentalSamples: 12,
    minValidatedSamples: 18,
    minEvaluatedSteps: 8,
    requiredMaeImprovementRatio: 0.05,
    limitations: 'Cannot observe fielding drop catches or match dew directly.',
  },
  training_weekly_load_au: {
    id: 'training_weekly_load_au',
    label: 'Weekly Training Workload Consistency',
    unit: 'AU',
    horizon: '7-day rated session workload window',
    validObservationRule: 'Non-overlapping 7-day blocks containing >= 1 rated training session',
    exclusionRules: ['Unrated sessions (rpe = null) excluded from AU sum', 'Zero-activity sparse gaps omitted from AU blocks'],
    featureKeys: ['pre_week_load_au', 'pre_week_session_count', 'pre_week_sleep_mean'],
    primaryBaseline: 'ewma_0_3',
    minBaselineSamples: 6,
    minExperimentalSamples: 12,
    minValidatedSamples: 18,
    minEvaluatedSteps: 8,
    requiredMaeImprovementRatio: 0.05,
    limitations: 'Descriptive workload consistency estimate, never an injury risk metric.',
  },
};

// ─── Strict Temporal Helpers (Phase 6: Zero Future Leakage) ─────────────────

function isValidBattingInnings(b: BattingPerformance): boolean {
  const dis = (b.dismissal || '').trim().toLowerCase();
  if (dis === 'did not bat' || dis === 'dnb' || dis === 'did_not_bat') return false;
  return b.balls > 0 || b.runs > 0;
}

function diffDaysIso(laterIso: string, earlierIso: string): number {
  const ms = new Date(`${laterIso}T00:00:00Z`).getTime() - new Date(`${earlierIso}T00:00:00Z`).getTime();
  return Math.max(0, Math.round(ms / 86400000));
}

function computeExpandingEwma(values: number[], alpha = 0.3): number | null {
  if (values.length === 0) return null;
  let ewma = values[0];
  for (let i = 1; i < values.length; i++) {
    ewma = alpha * values[i] + (1 - alpha) * ewma;
  }
  return roundTo(ewma, 3);
}

function computePreDateWindowLoad(
  sessions: ActivitySession[],
  targetDate: string,
  lookbackDays: number
): { ratedLoad: number | null; cricketCount: number | null; hasAnyPriorHistory: boolean } {
  // Strictly calendar date < targetDate to prevent any same-day post-match leakage
  const priorStart = subtractDaysIso(targetDate, lookbackDays);
  const priorEnd = subtractDaysIso(targetDate, 1);

  const anyPriorSessions = sessions.filter((s) => s.date < targetDate);
  if (anyPriorSessions.length === 0) {
    return { ratedLoad: null, cricketCount: null, hasAnyPriorHistory: false };
  }

  const inLoadWindow = sessions.filter((s) => s.date >= priorStart && s.date <= priorEnd);
  const rated = inLoadWindow.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
  const ratedLoad =
    rated.length > 0
      ? rated.reduce((sum, s) => sum + s.durationMinutes * (s.rpe as number), 0)
      : null;

  const start14 = subtractDaysIso(targetDate, 14);
  const cricketCount = sessions.filter(
    (s) => s.date >= start14 && s.date <= priorEnd && s.trainingDomain === 'CRICKET_SKILL'
  ).length;

  return { ratedLoad, cricketCount, hasAnyPriorHistory: true };
}

function computePreDateSleepFeatures(
  sleep: SleepRecord[],
  targetDate: string
): { prevNight: number | null; mean7d: number | null } {
  const prevDate = subtractDaysIso(targetDate, 1);
  const start7 = subtractDaysIso(targetDate, 7);

  const prevRows = sleep.filter((s) => s.date === prevDate && Number.isFinite(s.durationHours));
  const prevNight =
    prevRows.length > 0 ? roundTo(prevRows[prevRows.length - 1].durationHours, 2) : null;

  const winRows = sleep.filter(
    (s) => s.date >= start7 && s.date <= prevDate && Number.isFinite(s.durationHours)
  );
  const mean7d =
    winRows.length > 0
      ? roundTo(winRows.reduce((sum, s) => sum + s.durationHours, 0) / winRows.length, 2)
      : null;

  return { prevNight, mean7d };
}

export interface MLSourceBundleInput {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  matches: Match[];
  battingPerformances: BattingPerformance[];
  bowlingPerformances: BowlingPerformance[];
  activitySessions: ActivitySession[];
  sleepRecords: SleepRecord[];
  recoveryRecords: RecoveryRecord[];
  nutritionRecords: NutritionRecord[];
  referenceDate?: string;
}

export function buildTemporalTargetDataset(
  targetId: MLTargetId,
  source: MLSourceBundleInput
): {
  rows: MLDatasetRow[];
  dominantContextSignature: string | null;
  dominantContextLabel: string | null;
  totalDomainRecords: number;
  watermark: string;
} {
  assertAnalyticsDataClass(source.dataClass);
  const refDate = todayIsoDate(source.referenceDate);

  // Enforce strict ownership + classification + chronological ordering + referenceDate cutoff
  const validMatches = source.matches
    .filter(
      (m) =>
        m.athleteId === source.athleteId &&
        m.dataClass === source.dataClass &&
        m.recordStatus === 'active' &&
        m.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const validSessions = source.activitySessions
    .filter(
      (s) =>
        s.athleteId === source.athleteId &&
        s.dataClass === source.dataClass &&
        s.recordStatus === 'active' &&
        s.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const validSleep = source.sleepRecords
    .filter(
      (s) =>
        s.athleteId === source.athleteId &&
        s.dataClass === source.dataClass &&
        s.recordStatus === 'active' &&
        s.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const validBatsAll = source.battingPerformances
    .filter(
      (b) =>
        b.athleteId === source.athleteId &&
        b.dataClass === source.dataClass &&
        b.recordStatus === 'active' &&
        (b.date ?? '') <= refDate
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const validBowlsAll = source.bowlingPerformances
    .filter(
      (bw) =>
        bw.athleteId === source.athleteId &&
        bw.dataClass === source.dataClass &&
        bw.recordStatus === 'active' &&
        (bw.date ?? '') <= refDate
    )
    .sort((a, b) => a.id.localeCompare(b.id));

  const watermarkSeed = [
    validMatches.map((m) => `${m.id}:${m.updatedAt ?? m.date}`).join(','),
    validBatsAll.map((b) => `${b.id}:${b.runs}:${b.balls}:${b.dismissal ?? ''}`).join(','),
    validBowlsAll.map((bw) => `${bw.id}:${bw.overs}:${bw.runsConceded}:${bw.wickets}`).join(','),
    validSessions.map((s) => `${s.id}:${s.updatedAt ?? s.date}`).join(','),
    validSleep.map((s) => `${s.id}:${s.updatedAt ?? s.date}`).join(','),
  ].join('|');
  const watermark = createHash('sha256').update(watermarkSeed).digest('hex').slice(0, 16);

  if (targetId === 'training_weekly_load_au') {
    if (validSessions.length === 0) {
      return {
        rows: [],
        dominantContextSignature: 'training_7d_blocks',
        dominantContextLabel: '7-day rated training blocks',
        totalDomainRecords: 0,
        watermark,
      };
    }

    const earliest = validSessions[0].date;
    const latest = validSessions[validSessions.length - 1].date;
    const blocks: Array<{ start: string; end: string; sessions: ActivitySession[]; ratedLoad: number }> = [];
    let cursor = earliest;
    while (cursor <= latest) {
      const end = subtractDaysIso(cursor, -6); // cursor + 6 days inclusive
      const winSessions = validSessions.filter((s) => s.date >= cursor && s.date <= end);
      const rated = winSessions.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
      if (rated.length > 0) {
        const ratedLoad = rated.reduce((sum, s) => sum + s.durationMinutes * (s.rpe as number), 0);
        blocks.push({ start: cursor, end, sessions: winSessions, ratedLoad });
      }
      cursor = subtractDaysIso(end, -1);
    }

    const rows: MLDatasetRow[] = blocks.map((blk) => {
      const preStart = subtractDaysIso(blk.start, 7);
      const preEnd = subtractDaysIso(blk.start, 1);
      const hasPriorSessions = validSessions.some((s) => s.date < blk.start);
      const priorWindowSessions = validSessions.filter((s) => s.date >= preStart && s.date <= preEnd);
      const priorWindowRated = priorWindowSessions.filter(
        (s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe)
      );
      const preWeekLoad =
        priorWindowRated.length > 0
          ? priorWindowRated.reduce((sum, s) => sum + s.durationMinutes * (s.rpe as number), 0)
          : null;

      const sleepRows = validSleep.filter(
        (s) => s.date >= preStart && s.date <= preEnd && Number.isFinite(s.durationHours)
      );
      const preSleep =
        sleepRows.length > 0
          ? roundTo(sleepRows.reduce((s, r) => s + r.durationHours, 0) / sleepRows.length, 2)
          : null;

      const features: Record<string, number | null> = {
        pre_week_load_au: preWeekLoad,
        pre_week_session_count: hasPriorSessions ? priorWindowSessions.length : null,
        pre_week_sleep_mean: preSleep,
      };
      const missingIndicators: Record<string, 0 | 1> = {
        pre_week_load_au: features.pre_week_load_au === null ? 1 : 0,
        pre_week_session_count: features.pre_week_session_count === null ? 1 : 0,
        pre_week_sleep_mean: features.pre_week_sleep_mean === null ? 1 : 0,
      };

      return {
        rowId: `week_${blk.start}_${blk.end}`,
        sourceRecordId: blk.sessions[blk.sessions.length - 1].id,
        sourceTable: 'activity_sessions',
        date: blk.end,
        athleteId: source.athleteId,
        dataClass: source.dataClass,
        contextSignature: 'training_7d_blocks',
        contextLabel: 'Weekly Training Workload (AU)',
        features,
        missingIndicators,
        targetValue: blk.ratedLoad,
        provenanceNote: `7-day block ${blk.start}..${blk.end} (${blk.sessions.length} session(s))`,
      };
    });

    return {
      rows,
      dominantContextSignature: 'training_7d_blocks',
      dominantContextLabel: 'Weekly Training Workload (AU)',
      totalDomainRecords: validSessions.length,
      watermark,
    };
  }

  // Cricket Match Targets: select dominant homogeneous context cohort cleanly (never collapse Leather vs Tennis)
  const matchById = new Map(validMatches.map((m) => [m.id, m]));
  const contextCounts = new Map<string, { sig: string; label: string; count: number }>();

  for (const m of validMatches) {
    const ctx = buildCricketContextIdentity(m);
    const cur = contextCounts.get(ctx.contextSignature);
    if (cur) cur.count++;
    else contextCounts.set(ctx.contextSignature, { sig: ctx.contextSignature, label: ctx.contextLabel, count: 1 });
  }

  const dominant = Array.from(contextCounts.values()).sort(
    (a, b) => b.count - a.count || a.sig.localeCompare(b.sig)
  )[0] ?? null;

  if (!dominant) {
    return {
      rows: [],
      dominantContextSignature: null,
      dominantContextLabel: null,
      totalDomainRecords: validMatches.length,
      watermark,
    };
  }

  if (targetId === 'batting_runs_next_innings' || targetId === 'batting_sr_next_innings') {
    const validBats = source.battingPerformances
      .filter((b) => {
        if (b.athleteId !== source.athleteId || b.dataClass !== source.dataClass || b.recordStatus !== 'active') {
          return false;
        }
        const m = matchById.get(b.matchId);
        if (!m) return false;
        const ctx = buildCricketContextIdentity(m);
        if (ctx.contextSignature !== dominant.sig) return false;
        if (!isValidBattingInnings(b)) return false;
        if (targetId === 'batting_sr_next_innings' && b.balls < 5) return false;
        return true;
      })
      .sort((a, b) => {
        const da = matchById.get(a.matchId)?.date ?? a.date ?? '';
        const db = matchById.get(b.matchId)?.date ?? b.date ?? '';
        return da.localeCompare(db) || a.id.localeCompare(b.id);
      });

    const rows: MLDatasetRow[] = [];
    for (let i = 0; i < validBats.length; i++) {
      const cur = validBats[i];
      const curMatch = matchById.get(cur.matchId)!;
      const targetDate = curMatch.date;

      // STRICT TEMPORAL FILTER: only strictly earlier calendar dates (date < targetDate)
      const strictlyPrior = validBats.slice(0, i).filter((p) => {
        const pm = matchById.get(p.matchId)!;
        return pm.date < targetDate;
      });
      const priorRecent3 = strictlyPrior.slice(-3);

      const recent3Runs =
        priorRecent3.length > 0
          ? roundTo(priorRecent3.reduce((s, p) => s + p.runs, 0) / priorRecent3.length, 2)
          : null;
      const recent3BallsSum = priorRecent3.reduce((s, p) => s + p.balls, 0);
      const recent3Sr =
        recent3BallsSum > 0
          ? roundTo((priorRecent3.reduce((s, p) => s + p.runs, 0) / recent3BallsSum) * 100, 2)
          : null;
      const histRunsEwma = computeExpandingEwma(strictlyPrior.map((p) => p.runs), 0.3);
      const histSrSeries = strictlyPrior
        .filter((p) => p.balls > 0)
        .map((p) => (p.runs / p.balls) * 100);
      const histSrEwma = computeExpandingEwma(histSrSeries, 0.3);

      const loadFeat = computePreDateWindowLoad(validSessions, targetDate, 7);
      const sleepFeat = computePreDateSleepFeatures(validSleep, targetDate);

      const priorMatchesAny = validMatches.filter((m) => m.date < targetDate);
      const daysSinceLast =
        priorMatchesAny.length > 0
          ? diffDaysIso(targetDate, priorMatchesAny[priorMatchesAny.length - 1].date)
          : null;

      const targetVal =
        targetId === 'batting_runs_next_innings'
          ? cur.runs
          : roundTo((cur.runs / cur.balls) * 100, 2);

      const features: Record<string, number | null> =
        targetId === 'batting_runs_next_innings'
          ? {
              pre_match_recent3_runs_mean: recent3Runs,
              pre_match_recent3_sr_mean: recent3Sr,
              pre_match_hist_runs_ewma: histRunsEwma,
              pre_match_load_7d: loadFeat.ratedLoad,
              pre_match_sleep_7d_mean: sleepFeat.mean7d,
              pre_match_days_since_last: daysSinceLast,
            }
          : {
              pre_match_recent3_sr_mean: recent3Sr,
              pre_match_hist_sr_ewma: histSrEwma,
              pre_match_load_7d: loadFeat.ratedLoad,
              pre_match_cricket_freq_14d: loadFeat.cricketCount,
              pre_match_sleep_7d_mean: sleepFeat.mean7d,
              pre_match_days_since_last: daysSinceLast,
            };

      const missingIndicators: Record<string, 0 | 1> = {};
      for (const k of Object.keys(features)) {
        missingIndicators[k] = features[k] === null ? 1 : 0;
      }

      rows.push({
        rowId: `bat_${cur.id}`,
        sourceRecordId: cur.matchId,
        sourceTable: 'batting_performances',
        date: targetDate,
        athleteId: source.athleteId,
        dataClass: source.dataClass,
        contextSignature: dominant.sig,
        contextLabel: dominant.label,
        features,
        missingIndicators,
        targetValue: targetVal,
        provenanceNote: `${curMatch.opponent || 'Match'} (${targetDate})`,
      });
    }

    return {
      rows,
      dominantContextSignature: dominant.sig,
      dominantContextLabel: dominant.label,
      totalDomainRecords: validBats.length,
      watermark,
    };
  }

  // bowling_economy_next_match
  const validSpells = source.bowlingPerformances
    .filter((b) => {
      if (b.athleteId !== source.athleteId || b.dataClass !== source.dataClass || b.recordStatus !== 'active') {
        return false;
      }
      const m = matchById.get(b.matchId);
      if (!m) return false;
      const ctx = buildCricketContextIdentity(m);
      if (ctx.contextSignature !== dominant.sig) return false;
      return oversToBalls(b.overs) >= 6;
    })
    .sort((a, b) => {
      const da = matchById.get(a.matchId)?.date ?? a.date ?? '';
      const db = matchById.get(b.matchId)?.date ?? b.date ?? '';
      return da.localeCompare(db) || a.id.localeCompare(b.id);
    });

  const rows: MLDatasetRow[] = [];
  for (let i = 0; i < validSpells.length; i++) {
    const cur = validSpells[i];
    const curMatch = matchById.get(cur.matchId)!;
    const targetDate = curMatch.date;

    const strictlyPrior = validSpells.slice(0, i).filter((p) => {
      const pm = matchById.get(p.matchId)!;
      return pm.date < targetDate;
    });
    const prior3 = strictlyPrior.slice(-3);
    const prior3Balls = prior3.reduce((s, p) => s + oversToBalls(p.overs), 0);
    const recent3Econ =
      prior3Balls > 0
        ? roundTo(prior3.reduce((s, p) => s + p.runsConceded, 0) / (prior3Balls / 6), 2)
        : null;

    const histEconSeries = strictlyPrior.map((p) => {
      const balls = oversToBalls(p.overs);
      return p.runsConceded / (balls / 6);
    });
    const histEconEwma = computeExpandingEwma(histEconSeries, 0.3);

    const loadFeat = computePreDateWindowLoad(validSessions, targetDate, 7);
    const sleepFeat = computePreDateSleepFeatures(validSleep, targetDate);
    const priorMatchesAny = validMatches.filter((m) => m.date < targetDate);
    const daysSinceLast =
      priorMatchesAny.length > 0
        ? diffDaysIso(targetDate, priorMatchesAny[priorMatchesAny.length - 1].date)
        : null;

    const curBalls = oversToBalls(cur.overs);
    const targetEcon = roundTo(cur.runsConceded / (curBalls / 6), 2);

    const features: Record<string, number | null> = {
      pre_match_recent3_econ: recent3Econ,
      pre_match_hist_econ_ewma: histEconEwma,
      pre_match_load_7d: loadFeat.ratedLoad,
      pre_match_cricket_freq_14d: loadFeat.cricketCount,
      pre_match_sleep_7d_mean: sleepFeat.mean7d,
      pre_match_days_since_last: daysSinceLast,
    };
    const missingIndicators: Record<string, 0 | 1> = {};
    for (const k of Object.keys(features)) {
      missingIndicators[k] = features[k] === null ? 1 : 0;
    }

    rows.push({
      rowId: `bowl_${cur.id}`,
      sourceRecordId: cur.matchId,
      sourceTable: 'bowling_performances',
      date: targetDate,
      athleteId: source.athleteId,
      dataClass: source.dataClass,
      contextSignature: dominant.sig,
      contextLabel: dominant.label,
      features,
      missingIndicators,
      targetValue: targetEcon,
      provenanceNote: `${curMatch.opponent || 'Match'} (${targetDate})`,
    });
  }

  return {
    rows,
    dominantContextSignature: dominant.sig,
    dominantContextLabel: dominant.label,
    totalDomainRecords: validSpells.length,
    watermark,
  };
}

/**
 * Builds a strictly causal next-horizon query row using ALL completed records <= referenceDate
 * (avoiding trivial self-matching against rows[n - 1] and incorporating post-match sleep/load).
 */
export function buildNextHorizonQueryRow(
  targetId: MLTargetId,
  source: MLSourceBundleInput,
  dominantContextSignature: string | null,
  dominantContextLabel: string | null
): MLDatasetRow | null {
  assertAnalyticsDataClass(source.dataClass);
  const refDate = todayIsoDate(source.referenceDate);

  const validMatches = source.matches
    .filter(
      (m) =>
        m.athleteId === source.athleteId &&
        m.dataClass === source.dataClass &&
        m.recordStatus === 'active' &&
        m.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const validSessions = source.activitySessions
    .filter(
      (s) =>
        s.athleteId === source.athleteId &&
        s.dataClass === source.dataClass &&
        s.recordStatus === 'active' &&
        s.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  const validSleep = source.sleepRecords
    .filter(
      (s) =>
        s.athleteId === source.athleteId &&
        s.dataClass === source.dataClass &&
        s.recordStatus === 'active' &&
        s.date <= refDate
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));

  if (targetId === 'training_weekly_load_au') {
    if (validSessions.length === 0) return null;
    const preStart = subtractDaysIso(refDate, 6);
    const preEnd = refDate;
    const recentSessions = validSessions.filter((s) => s.date >= preStart && s.date <= preEnd);
    const recentRated = recentSessions.filter((s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe));
    const preWeekLoad =
      recentRated.length > 0
        ? recentRated.reduce((sum, s) => sum + s.durationMinutes * (s.rpe as number), 0)
        : null;
    const sleepRows = validSleep.filter(
      (s) => s.date >= preStart && s.date <= preEnd && Number.isFinite(s.durationHours)
    );
    const preSleep =
      sleepRows.length > 0
        ? roundTo(sleepRows.reduce((s, r) => s + r.durationHours, 0) / sleepRows.length, 2)
        : null;

    const features: Record<string, number | null> = {
      pre_week_load_au: preWeekLoad,
      pre_week_session_count: recentSessions.length,
      pre_week_sleep_mean: preSleep,
    };
    const missingIndicators: Record<string, 0 | 1> = {
      pre_week_load_au: features.pre_week_load_au === null ? 1 : 0,
      pre_week_session_count: 0,
      pre_week_sleep_mean: features.pre_week_sleep_mean === null ? 1 : 0,
    };
    return {
      rowId: 'next_horizon_week_query',
      sourceRecordId: 'next_horizon',
      sourceTable: 'activity_sessions',
      date: subtractDaysIso(refDate, -7),
      athleteId: source.athleteId,
      dataClass: source.dataClass,
      contextSignature: 'training_7d_blocks',
      contextLabel: 'Weekly Training Workload (AU)',
      features,
      missingIndicators,
      targetValue: 0,
      provenanceNote: `Upcoming 7d horizon after ${refDate}`,
    };
  }

  if (!dominantContextSignature) return null;
  const matchById = new Map(validMatches.map((m) => [m.id, m]));
  const nextQueryDate = subtractDaysIso(refDate, -1); // strictly after all records <= refDate
  const loadFeat = computePreDateWindowLoad(validSessions, nextQueryDate, 7);
  const sleepFeat = computePreDateSleepFeatures(validSleep, nextQueryDate);
  const daysSinceLast =
    validMatches.length > 0
      ? diffDaysIso(nextQueryDate, validMatches[validMatches.length - 1].date)
      : null;

  if (targetId === 'batting_runs_next_innings' || targetId === 'batting_sr_next_innings') {
    const validBats = source.battingPerformances
      .filter((b) => {
        if (b.athleteId !== source.athleteId || b.dataClass !== source.dataClass || b.recordStatus !== 'active') {
          return false;
        }
        const m = matchById.get(b.matchId);
        if (!m) return false;
        if (buildCricketContextIdentity(m).contextSignature !== dominantContextSignature) return false;
        if (!isValidBattingInnings(b)) return false;
        if (targetId === 'batting_sr_next_innings' && b.balls < 5) return false;
        return true;
      })
      .sort((a, b) => {
        const da = matchById.get(a.matchId)?.date ?? a.date ?? '';
        const db = matchById.get(b.matchId)?.date ?? b.date ?? '';
        return da.localeCompare(db) || a.id.localeCompare(b.id);
      });

    if (validBats.length === 0) return null;
    const recent3 = validBats.slice(-3);
    const recent3Runs = roundTo(recent3.reduce((s, p) => s + p.runs, 0) / recent3.length, 2);
    const recent3BallsSum = recent3.reduce((s, p) => s + p.balls, 0);
    const recent3Sr =
      recent3BallsSum > 0
        ? roundTo((recent3.reduce((s, p) => s + p.runs, 0) / recent3BallsSum) * 100, 2)
        : null;
    const histRunsEwma = computeExpandingEwma(validBats.map((p) => p.runs), 0.3);
    const histSrEwma = computeExpandingEwma(
      validBats.filter((p) => p.balls > 0).map((p) => (p.runs / p.balls) * 100),
      0.3
    );

    const features: Record<string, number | null> =
      targetId === 'batting_runs_next_innings'
        ? {
            pre_match_recent3_runs_mean: recent3Runs,
            pre_match_recent3_sr_mean: recent3Sr,
            pre_match_hist_runs_ewma: histRunsEwma,
            pre_match_load_7d: loadFeat.ratedLoad,
            pre_match_sleep_7d_mean: sleepFeat.mean7d,
            pre_match_days_since_last: daysSinceLast,
          }
        : {
            pre_match_recent3_sr_mean: recent3Sr,
            pre_match_hist_sr_ewma: histSrEwma,
            pre_match_load_7d: loadFeat.ratedLoad,
            pre_match_cricket_freq_14d: loadFeat.cricketCount,
            pre_match_sleep_7d_mean: sleepFeat.mean7d,
            pre_match_days_since_last: daysSinceLast,
          };

    const missingIndicators: Record<string, 0 | 1> = {};
    for (const k of Object.keys(features)) {
      missingIndicators[k] = features[k] === null ? 1 : 0;
    }

    return {
      rowId: `next_horizon_${targetId}`,
      sourceRecordId: 'next_horizon',
      sourceTable: 'batting_performances',
      date: nextQueryDate,
      athleteId: source.athleteId,
      dataClass: source.dataClass,
      contextSignature: dominantContextSignature,
      contextLabel: dominantContextLabel ?? 'Primary comparable cohort',
      features,
      missingIndicators,
      targetValue: 0,
      provenanceNote: `Upcoming innings query as of ${refDate}`,
    };
  }

  const validSpells = source.bowlingPerformances
    .filter((b) => {
      if (b.athleteId !== source.athleteId || b.dataClass !== source.dataClass || b.recordStatus !== 'active') {
        return false;
      }
      const m = matchById.get(b.matchId);
      if (!m) return false;
      if (buildCricketContextIdentity(m).contextSignature !== dominantContextSignature) return false;
      return oversToBalls(b.overs) >= 6;
    })
    .sort((a, b) => {
      const da = matchById.get(a.matchId)?.date ?? a.date ?? '';
      const db = matchById.get(b.matchId)?.date ?? b.date ?? '';
      return da.localeCompare(db) || a.id.localeCompare(b.id);
    });

  if (validSpells.length === 0) return null;
  const prior3 = validSpells.slice(-3);
  const prior3Balls = prior3.reduce((s, p) => s + oversToBalls(p.overs), 0);
  const recent3Econ =
    prior3Balls > 0
      ? roundTo(prior3.reduce((s, p) => s + p.runsConceded, 0) / (prior3Balls / 6), 2)
      : null;
  const histEconEwma = computeExpandingEwma(
    validSpells.map((p) => p.runsConceded / (oversToBalls(p.overs) / 6)),
    0.3
  );

  const features: Record<string, number | null> = {
    pre_match_recent3_econ: recent3Econ,
    pre_match_hist_econ_ewma: histEconEwma,
    pre_match_load_7d: loadFeat.ratedLoad,
    pre_match_cricket_freq_14d: loadFeat.cricketCount,
    pre_match_sleep_7d_mean: sleepFeat.mean7d,
    pre_match_days_since_last: daysSinceLast,
  };
  const missingIndicators: Record<string, 0 | 1> = {};
  for (const k of Object.keys(features)) {
    missingIndicators[k] = features[k] === null ? 1 : 0;
  }

  return {
    rowId: 'next_horizon_bowling_economy_next_match',
    sourceRecordId: 'next_horizon',
    sourceTable: 'bowling_performances',
    date: nextQueryDate,
    athleteId: source.athleteId,
    dataClass: source.dataClass,
    contextSignature: dominantContextSignature,
    contextLabel: dominantContextLabel ?? 'Primary comparable cohort',
    features,
    missingIndicators,
    targetValue: 0,
    provenanceNote: `Upcoming spell query as of ${refDate}`,
  };
}

// ─── Data Readiness Assessment (Phase 3) ────────────────────────────────────

export function assessAthleteDataReadiness(
  source: MLSourceBundleInput,
  options?: { isSyntheticExperiment?: boolean }
): MLDataReadinessSummary {
  assertAnalyticsDataClass(source.dataClass);
  const targets: MLTargetId[] = [
    'batting_runs_next_innings',
    'batting_sr_next_innings',
    'bowling_economy_next_match',
    'training_weekly_load_au',
  ];

  let latestWatermark = '';
  const targetReports: MLTargetReadinessReport[] = targets.map((tId) => {
    const def = ML_TARGET_DEFINITIONS[tId];
    const built = buildTemporalTargetDataset(tId, source);
    latestWatermark = built.watermark;

    const completeness: Record<string, number> = {};
    for (const fk of def.featureKeys) {
      if (built.rows.length === 0) {
        completeness[fk] = 0;
      } else {
        const present = built.rows.filter((r) => r.features[fk] !== null).length;
        completeness[fk] = roundTo((present / built.rows.length) * 100, 1);
      }
    }

    const n = built.rows.length;
    let state: MLTargetReadinessReport['readinessState'];
    let explanation: string;
    if (n < def.minBaselineSamples) {
      state = 'INSUFFICIENT_DATA';
      explanation = `${n} usable observation(s) in ${built.dominantContextLabel ?? 'primary context'}; need at least ${def.minBaselineSamples} comparable records for historical baseline estimates.`;
    } else if (n < def.minExperimentalSamples) {
      state = 'BASELINE_ONLY';
      explanation = `${n} usable observation(s) in ${built.dominantContextLabel ?? 'primary context'}; sufficient for historical baselines, below ${def.minExperimentalSamples} needed to evaluate supervised ML without overfitting.`;
    } else if (n < def.minValidatedSamples) {
      state = 'EXPERIMENTAL_MODEL';
      explanation = `${n} usable observation(s) available for experimental chronological walk-forward testing (need >= ${def.minValidatedSamples} and clear baseline outperformance for limited athlete use).`;
    } else {
      state = 'VALIDATED_FOR_LIMITED_USE';
      explanation = `${n} comparable observations meet minimum volume eligibility pending chronological walk-forward validation against simpler baselines.`;
    }

    const usefulNextRecords =
      n < def.minExperimentalSamples
        ? `Record ${def.minExperimentalSamples - n} more comparable ${built.dominantContextLabel ?? ''} observation(s) plus consistent pre-match sleep & session RPE logs.`
        : 'Continue logging matched context performance and prior-day training/sleep entries to track calibration.';

    return {
      targetId: tId,
      targetLabel: def.label,
      unit: def.unit,
      dataClass: source.dataClass,
      totalRecordsInDomain: built.totalDomainRecords,
      usableObservations: n,
      dominantContextSignature: built.dominantContextSignature,
      dominantContextLabel: built.dominantContextLabel,
      dominantContextCount: n,
      completenessByFeaturePct: completeness,
      readinessState: state,
      explanation,
      usefulNextRecords,
    };
  });

  return {
    athleteId: source.athleteId,
    dataClass: source.dataClass,
    assessedAt: new Date().toISOString(),
    watermark: latestWatermark,
    isSyntheticExperiment: options?.isSyntheticExperiment,
    targets: targetReports,
  };
}

export function loadSourceBundleFromCache(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  referenceDate?: string,
  existingCache?: ScopedDatasetCache
): MLSourceBundleInput {
  assertAnalyticsDataClass(dataClass);
  const ds = existingCache ?? createScopedDatasetCache(db, athleteId, dataClass);
  return {
    athleteId,
    dataClass,
    matches: ds.matches(),
    battingPerformances: ds.battingPerformances(),
    bowlingPerformances: ds.bowlingPerformances(),
    activitySessions: ds.activitySessions(),
    sleepRecords: ds.sleepRecords(),
    recoveryRecords: ds.recoveryRecords(),
    nutritionRecords: ds.nutritionRecords(),
    referenceDate,
  };
}
