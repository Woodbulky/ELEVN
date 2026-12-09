import { calculateAggregatedBatting, calculateAggregatedBowling, oversToBalls } from '@/engines/cricket-metrics';
import { calculateACWR, calculateSessionLoad } from '@/engines/training-load';
import type { ActivitySession, BattingPerformance, BowlingPerformance, SleepRecord } from '@/lib/db/schema';
import type { ImprovementDirection } from '@/types';

export type MetricDomain =
  | 'cricket_batting'
  | 'cricket_bowling'
  | 'cricket_fielding'
  | 'cricket_training'
  | 'physical_training'
  | 'strength'
  | 'speed'
  | 'endurance'
  | 'recovery'
  | 'nutrition'
  | 'goal_progression';

export interface MetricDefinition<TInput = unknown, TValue = number | null> {
  id: string;
  domain: MetricDomain;
  displayName: string;
  description: string;
  unit: string;
  requiredInputs: readonly string[];
  calculationMethod: string;
  aggregationMethod: string;
  contextRequirements: readonly string[];
  missingDataBehaviour: string;
  zeroValueBehaviour: string;
  improvementDirection: ImprovementDirection;
  comparisonEligibility: string;
  minimumObservationRequirements: number;
  calculationVersion: string;
  limitations: readonly string[];
  calculate(input: TInput): TValue;
}

/**
 * Authoritative TypeScript registry mapping core metrics directly to ELEVN's deterministic calculation
 * functions so reports, analytics, baselines, and future extensions share one source of truth.
 */
export const CORE_METRIC_DEFINITIONS = {
  batting_average: {
    id: 'cricket.batting_average',
    domain: 'cricket_batting',
    displayName: 'Batting Average',
    description: 'Pooled runs divided by known dismissals inside a comparable match context.',
    unit: 'runs/out',
    requiredInputs: ['batting_performances.runs', 'batting_performances.dismissal'],
    calculationMethod: 'sum(runs) / dismissals (delegated to calculateAggregatedBatting)',
    aggregationMethod: 'pooled_cohort_ratio',
    contextRequirements: ['ballType', 'matchEnvironment', 'format', 'pitchType'],
    missingDataBehaviour: 'Returns null when dismissal status is missing.',
    zeroValueBehaviour: 'Returns null when dismissals === 0 (never divides by zero).',
    improvementDirection: 'higher_is_better',
    comparisonEligibility: 'Matched context cohorts only',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.batting_avg.v1',
    limitations: ['Unbounded when all innings are Not Out or Retired.'],
    calculate(perfs: BattingPerformance[]): number | null {
      return calculateAggregatedBatting(perfs).battingAverage;
    },
  },
  batting_strike_rate: {
    id: 'cricket.strike_rate',
    domain: 'cricket_batting',
    displayName: 'Batting Strike Rate',
    description: 'Pooled runs scored per 100 legal balls faced inside a matched cricket context.',
    unit: 'runs/100 balls',
    requiredInputs: ['batting_performances.runs', 'batting_performances.balls'],
    calculationMethod: '(sum(runs) / sum(balls)) * 100 (delegated to calculateAggregatedBatting)',
    aggregationMethod: 'pooled_cohort_ratio',
    contextRequirements: ['ballType', 'matchEnvironment', 'format', 'pitchType'],
    missingDataBehaviour: 'Excludes Did Not Bat entries cleanly.',
    zeroValueBehaviour: 'Returns null when total balls === 0.',
    improvementDirection: 'higher_is_better',
    comparisonEligibility: 'Matched context cohorts only',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.batting_sr.v1',
    limitations: ['Dot-ball % unavailable from scorecard totals.'],
    calculate(perfs: BattingPerformance[]): number | null {
      return calculateAggregatedBatting(perfs).overallStrikeRate;
    },
  },
  bowling_economy: {
    id: 'cricket.economy',
    domain: 'cricket_bowling',
    displayName: 'Bowling Economy Rate',
    description: 'Runs conceded per 6 legal deliveries converted safely via base-6 overs arithmetic.',
    unit: 'runs/over',
    requiredInputs: ['bowling_performances.overs', 'bowling_performances.runs_conceded'],
    calculationMethod: 'sum(runsConceded) / (oversToBalls(overs) / 6)',
    aggregationMethod: 'pooled_legal_ball_ratio',
    contextRequirements: ['ballType', 'matchEnvironment', 'format', 'pitchType'],
    missingDataBehaviour: 'Omits spells without deliveries or runs.',
    zeroValueBehaviour: 'Returns null when total legal balls === 0; 0 runs conceded yields 0.00 economy.',
    improvementDirection: 'lower_is_better',
    comparisonEligibility: 'Matched format and ball type',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.bowling_econ.v1',
    limitations: ['Format-dependent (T20 vs ODI/Test).'],
    calculate(perfs: BowlingPerformance[]): number | null {
      return calculateAggregatedBowling(perfs).overallEconomy;
    },
  },
  bowling_legal_balls: {
    id: 'cricket.legal_balls',
    domain: 'cricket_bowling',
    displayName: 'Legal Deliveries Bowled',
    description: 'True count of legal deliveries bowled converting cricket base-6 notation (6.5 = 41).',
    unit: 'balls',
    requiredInputs: ['bowling_performances.overs'],
    calculationMethod: 'sum(oversToBalls(overs))',
    aggregationMethod: 'sum',
    contextRequirements: [],
    missingDataBehaviour: 'Omitted spells contribute 0 only if empty dataset.',
    zeroValueBehaviour: '0.0 overs equals 0 legal deliveries.',
    improvementDirection: 'qualitative',
    comparisonEligibility: 'All valid base-6 spells',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.bowling_balls.v1',
    limitations: ['Requires valid .0-.5 overs fractions.'],
    calculate(perfs: BowlingPerformance[]): number {
      return perfs.reduce((sum, p) => sum + oversToBalls(p.overs), 0);
    },
  },
  training_session_load: {
    id: 'training.session_load',
    domain: 'physical_training',
    displayName: 'Rated Training Session Load',
    description: 'Internal workload calculated as Duration (minutes) × Session RPE strictly over rated sessions.',
    unit: 'AU',
    requiredInputs: ['activity_sessions.duration_minutes', 'activity_sessions.rpe'],
    calculationMethod: 'sum(durationMinutes * rpe) where rpe != null',
    aggregationMethod: 'sum_rated_only',
    contextRequirements: ['trainingDomain'],
    missingDataBehaviour: 'Unrated sessions (rpe = null) are excluded strictly, never zero-filled.',
    zeroValueBehaviour: 'Zero rated sessions returns null to avoid false zero workload.',
    improvementDirection: 'qualitative',
    comparisonEligibility: 'Comparable training windows',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.training_load.v1',
    limitations: ['Unrated sessions do not contribute to AU load totals.'],
    calculate(sessions: ActivitySession[]): number | null {
      const rated = sessions.filter(s => s.rpe != null);
      if (rated.length === 0) return null;
      return rated.reduce((sum, s) => sum + calculateSessionLoad(s.durationMinutes, s.rpe!), 0);
    },
  },
  training_acwr: {
    id: 'training.acwr',
    domain: 'physical_training',
    displayName: 'Acute:Chronic Workload Ratio',
    description: 'Ratio of 7-day rolling load to weekly average 28-day chronic load.',
    unit: 'ratio',
    requiredInputs: ['load7d', 'load28d'],
    calculationMethod: 'load7d / (load28d / 4) (delegated to calculateACWR)',
    aggregationMethod: 'ratio',
    contextRequirements: ['RPE rated longitudinal window'],
    missingDataBehaviour: 'Requires rated rolling sessions.',
    zeroValueBehaviour: 'Returns null whenever 28-day chronic baseline equals zero.',
    improvementDirection: 'qualitative',
    comparisonEligibility: 'Observational workload heuristic only (not injury prediction)',
    minimumObservationRequirements: 4,
    calculationVersion: 'metric.acwr.v1',
    limitations: ['Product workload context metric only; never an injury diagnosis.'],
    calculate(input: { load7d: number; load28d: number }): number | null {
      return calculateACWR(input.load7d, input.load28d);
    },
  },
  recovery_sleep_mean: {
    id: 'recovery.sleep_mean',
    domain: 'recovery',
    displayName: 'Mean Sleep Duration',
    description: 'Arithmetic mean across logged sleep records; unlogged nights remain absent.',
    unit: 'hours',
    requiredInputs: ['sleep_records.duration_hours'],
    calculationMethod: 'mean(durationHours)',
    aggregationMethod: 'mean',
    contextRequirements: [],
    missingDataBehaviour: 'Missing nights omitted strictly cleanly; never zero-filled.',
    zeroValueBehaviour: 'Returns null when 0 valid sleep records exist.',
    improvementDirection: 'higher_is_better',
    comparisonEligibility: 'Self-comparison across equivalent recovery windows',
    minimumObservationRequirements: 1,
    calculationVersion: 'metric.sleep_mean.v1',
    limitations: ['Depends on self-reported or logged bedtime accuracy.'],
    calculate(records: SleepRecord[]): number | null {
      const valid = records.filter(r => r.durationHours != null && Number.isFinite(r.durationHours));
      if (valid.length === 0) return null;
      return Number(
        (valid.reduce((s, r) => s + r.durationHours, 0) / valid.length).toFixed(2)
      );
    },
  },
} as const satisfies Record<string, MetricDefinition<never, unknown>>;

export type CoreMetricKey = keyof typeof CORE_METRIC_DEFINITIONS;

export interface ScopedMetricRegistry {
  get(id: string): MetricDefinition<unknown, unknown> | undefined;
  list(): MetricDefinition<unknown, unknown>[];
  registerExtension<TInput, TValue>(definition: MetricDefinition<TInput, TValue>): void;
}

/**
 * Creates an isolated metric registry seeded with ELEVN's authoritative core definitions.
 * Allows isolated tests and future extension proofs without mutating global module state.
 */
export function createScopedMetricRegistry(): ScopedMetricRegistry {
  const entries = new Map<string, MetricDefinition<unknown, unknown>>();
  for (const def of Object.values(CORE_METRIC_DEFINITIONS)) {
    entries.set(def.id, def as unknown as MetricDefinition<unknown, unknown>);
  }
  return {
    get(id: string) {
      return entries.get(id);
    },
    list() {
      return [...entries.values()];
    },
    registerExtension<TInput, TValue>(definition: MetricDefinition<TInput, TValue>) {
      if (entries.has(definition.id)) {
        throw new Error(`Cannot overwrite existing authoritative metric definition: ${definition.id}`);
      }
      entries.set(definition.id, definition as unknown as MetricDefinition<unknown, unknown>);
    },
  };
}
