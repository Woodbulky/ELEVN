import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { AthleteGoal } from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import {
  BusinessValidationError,
  ConflictAppError,
  DatabaseAppError,
  NotFoundAppError,
  ValidationAppError,
} from '@/lib/errors/categories';
import {
  validateGoalInput,
  validateGoalLinkInput,
  validateGoalProgressEntryInput,
  validateGoalUpdateInput,
} from '@/lib/validation/schemas';
import { oversToBalls } from '@/engines/cricket-metrics';
import { calculateSessionLoad } from '@/engines/training-load';
import {
  createScopedDatasetCache,
  roundTo,
  todayIsoDate,
  type AnalyticsDb,
  type ScopedDatasetCache,
} from '@/services/analytics';
import { buildCricketContextIdentity } from '@/services/analytics/cricket-performance';
import {
  GOAL_CATEGORY_DEFINITIONS,
  GOAL_PROGRESS_STATUS_LABELS,
  type DataClass,
  type GoalCategory,
  type GoalPriority,
  type GoalProgressStatus,
  type GoalStatus,
  type ImprovementDirection,
} from '@/types';

// ─── DTOs & Backward-Compatible Goal Input Type ─────────────────────────────

export type GoalLikeInput = Omit<
  AthleteGoal,
  | 'priority'
  | 'improvementDirection'
  | 'isNumeric'
  | 'dateRangeStart'
  | 'dateRangeEnd'
  | 'dataSourceLabel'
  | 'notes'
  | 'lastProgressAt'
> &
  Partial<
    Pick<
      AthleteGoal,
      | 'priority'
      | 'improvementDirection'
      | 'isNumeric'
      | 'dateRangeStart'
      | 'dateRangeEnd'
      | 'dataSourceLabel'
      | 'notes'
      | 'lastProgressAt'
    >
  >;

export interface GoalProgressPoint {
  date: string;
  value: number;
  label: string;
  recordId: string;
}

export interface GoalProgressHistoryItemDTO {
  id: string;
  recordedDate: string;
  entryType: 'manual' | 'telemetry' | 'milestone' | 'status_note';
  value: number | null;
  unit: string | null;
  progressPercent: number | null;
  dataSourceLabel: string;
  note: string | null;
  createdAt: string | null;
}

export interface GoalDiagnosticDTO {
  code:
    | 'improving'
    | 'stagnant'
    | 'approaching_deadline'
    | 'insufficient_data'
    | 'moving_away'
    | 'needs_adjustment';
  label: string;
  summary: string;
  severity: 'positive' | 'info' | 'warning';
}

export interface GoalRelatedMatchDTO {
  id: string;
  date: string;
  opponent: string | null;
  format: string | null;
  result: string | null;
  explicitlyLinked: boolean;
}

export interface GoalEvaluationDTO {
  id: string;
  title: string;
  category: GoalCategory;
  categoryLabel: string;
  groupLabel: string;
  description: string | null;
  targetMetric: string | null;
  unit: string | null;
  relevantMetrics: string[];
  startDate: string;
  targetDate: string | null;
  goalStatus: GoalStatus;
  progressStatus: GoalProgressStatus;
  baselineValue: number | null;
  targetValue: number | null;
  currentValue: number | null;
  verifiedSampleCount: number;
  // Progress percentage strictly NULL when measurable basis does not exist
  progressPercent: number | null;
  measurableBasis: boolean;
  progressBasisReason: string;
  cricketContext: {
    ballType: string | null;
    pitchType: string | null;
    matchEnvironment: string | null;
    format: string | null;
    targetOvers: number | null;
  };
  trainingCompleted: {
    sessionsCount: number;
    explicitlyLinkedCount: number;
    totalMinutes: number;
    totalLoadAU: number | null;
    unratedSessionsCount: number;
    recentSessions: Array<{
      id: string;
      date: string;
      activityType: string;
      durationMinutes: number;
      rpe: number | null;
      explicitlyLinked: boolean;
    }>;
  };
  performanceChanges: {
    deltaFromBaseline: number | null;
    deltaFromTarget: number | null;
    percentChangeFromBaseline: number | null;
    directionLabel: 'improving' | 'declining' | 'stable' | 'insufficient_data';
  };
  progressOverTime: GoalProgressPoint[];
  consistency: {
    weeksElapsed: number;
    activeWeeksCount: number;
    weeklyConsistencyPct: number | null;
    targetAdherenceHits: number;
    targetAdherenceTotal: number;
  };
  relevantEvidence: {
    linkedInsightsCount: number;
    linkedRecommendationsCount: number;
    highlights: string[];
    limitations: string[];
  };
  achievementCheck: {
    eligible: boolean;
    reason: string;
    verifiedAtValue: number | null;
    verifiedSampleCount: number;
  };
  suggestedAdjustment: string;
  priority?: GoalPriority;
  improvementDirection?: ImprovementDirection;
  isNumeric?: boolean;
  dateRangeStart?: string | null;
  dateRangeEnd?: string | null;
  notes?: string | null;
  dataSourceLabel?: string;
  lastProgressAt?: string | null;
  remainingDifference?: number | null;
  progressStatusLabel?: string;
  progressHistory?: GoalProgressHistoryItemDTO[];
  relatedMatches?: {
    totalCount: number;
    explicitlyLinkedCount: number;
    recentMatches: GoalRelatedMatchDTO[];
  };
  intelligenceDiagnostics?: GoalDiagnosticDTO[];
  achievedAt?: string | null;
  updatedAt?: string | null;
}

export interface SelectableGoalSessionOption {
  id: string;
  date: string;
  activityType: string;
  durationMinutes: number;
  trainingDomain: string;
  linked: boolean;
}

export interface SelectableGoalMatchOption {
  id: string;
  date: string;
  opponent: string | null;
  format: string | null;
  result: string | null;
  linked: boolean;
}

export interface GoalDetailBundleDTO {
  goal: GoalEvaluationDTO;
  availableSessions: SelectableGoalSessionOption[];
  availableMatches: SelectableGoalMatchOption[];
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function resolveDbPair(opts?: { sqlite?: Database.Database; db?: AnalyticsDb }) {
  const db = opts?.db ?? getDb();
  return {
    sqlite: resolveSqliteClient(db, opts?.sqlite),
    db,
  };
}

export function normalizeGoalCategory(raw: string): GoalCategory {
  const clean = raw.trim().toLowerCase();
  if (clean === 'physical') return 'conditioning';
  if (clean === 'sleep') return 'sleep_consistency';
  if (clean === 'recovery') return 'recovery_habits';
  if (clean === 'nutrition') return 'nutrition_targets';
  if (clean === 'cricket_skill') return 'batting';
  const match = GOAL_CATEGORY_DEFINITIONS.find(d => d.value === clean);
  return match ? match.value : (clean as GoalCategory);
}

export function getGoalCategoryDefinition(category: string) {
  const norm = normalizeGoalCategory(category);
  return (
    GOAL_CATEGORY_DEFINITIONS.find(d => d.value === norm) ??
    GOAL_CATEGORY_DEFINITIONS[0]
  );
}

function getMetricPolarity(
  category: GoalCategory,
  metricName?: string | null,
  explicitDirection?: ImprovementDirection | null
): 'higher_is_better' | 'lower_is_better' {
  if (explicitDirection === 'lower_is_better') return 'lower_is_better';
  if (explicitDirection === 'higher_is_better') return 'higher_is_better';
  const m = (metricName || '').toLowerCase();
  if (
    m.includes('economy') ||
    m.includes('bowling_strike_rate') ||
    m.includes('error') ||
    m.includes('pace') ||
    m.includes('running_time') ||
    m.includes('fatigue') ||
    m.includes('soreness') ||
    m.includes('stress') ||
    m.includes('acwr')
  ) {
    return 'lower_is_better';
  }
  const def = getGoalCategoryDefinition(category);
  const preset = def.metricPresets.find(p => p.metric === m);
  return preset?.polarity ?? (def.defaultPolarity === 'lower_is_better' ? 'lower_is_better' : 'higher_is_better');
}

function meetsTarget(
  current: number,
  target: number,
  polarity: 'higher_is_better' | 'lower_is_better'
): boolean {
  return polarity === 'lower_is_better' ? current <= target : current >= target;
}

function computeIsoWeekKey(dateStr: string): string {
  const dt = new Date(`${dateStr}T00:00:00.000Z`);
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function daysBetween(startIso: string, endIso: string): number {
  const a = Date.parse(`${startIso.slice(0, 10)}T00:00:00.000Z`);
  const b = Date.parse(`${endIso.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86400000));
}

function parseGoalRelevantMetrics(goal: GoalLikeInput, category: GoalCategory): string[] {
  try {
    const parsed = JSON.parse(goal.relevantMetricsJson || '[]');
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.map(x => String(x));
    }
  } catch {
    // ignore parse error
  }
  const def = getGoalCategoryDefinition(category);
  const set = new Set<string>(def.defaultRelevantMetrics);
  if (goal.targetMetric) set.add(goal.targetMetric);
  return Array.from(set);
}

// ─── Metric Extractor Over Date Range ───────────────────────────────────────

interface ExtractedMetricSeries {
  aggregateValue: number | null;
  points: GoalProgressPoint[];
  limitations: string[];
}

function matchGoalCricketContext(
  m: typeof schema.matches.$inferSelect,
  goal: GoalLikeInput
): boolean {
  const ctx = buildCricketContextIdentity(m);
  if (goal.ballType && ctx.ballType !== goal.ballType) return false;
  if (goal.matchEnvironment && ctx.matchEnvironment !== goal.matchEnvironment) return false;
  if (goal.format && ctx.format !== goal.format) return false;
  if (goal.pitchType && ctx.pitchType !== goal.pitchType) return false;
  return true;
}

function resolveDefaultDataSourceLabel(category: GoalCategory, isNumeric: boolean): string {
  if (!isNumeric) return 'Qualitative milestones, notes & session adherence';
  if (category === 'batting') return 'Match scorecard & batting logs';
  if (category === 'bowling') return 'Match scorecard & bowling spells';
  if (category === 'fielding') return 'Match fielding & keeping logs';
  if (category === 'match_performance') return 'Match results & post-match ratings';
  if (category === 'strength' || category === 'speed' || category === 'endurance' || category === 'conditioning' || category === 'mobility' || category === 'overall_fitness') {
    return 'Activity & physical training logs';
  }
  if (category === 'sleep_consistency') return 'Sleep duration & quality check-ins';
  if (category === 'recovery_habits') return 'Daily recovery check-ins';
  if (category === 'nutrition_targets' || category === 'hydration_habits') {
    return 'Daily nutrition & hydration logs';
  }
  return 'Manual progress check-ins';
}

function extractGoalMetricSeries(params: {
  db: AnalyticsDb;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  category: GoalCategory;
  targetMetric: string;
  goal: GoalLikeInput;
  minDateInclusive?: string;
  maxDateInclusive: string;
  beforeDateExclusive?: string;
  datasetCache?: ScopedDatasetCache;
}): ExtractedMetricSeries {
  const { db, athleteId, dataClass, category, targetMetric, goal } = params;
  const ds = params.datasetCache ?? createScopedDatasetCache(db, athleteId, dataClass);
  const metric = (targetMetric || getGoalCategoryDefinition(category).defaultMetric).toLowerCase();

  const inRange = (d?: string | null): boolean => {
    if (!d) return false;
    if (params.beforeDateExclusive) return d < params.beforeDateExclusive;
    if (params.minDateInclusive && d < params.minDateInclusive) return false;
    return d <= params.maxDateInclusive;
  };

  // 1. Cricket Categories: Batting / Bowling / Fielding
  if (category === 'batting' || category === 'bowling' || category === 'fielding') {
    const allMatches = ds
      .matches()
      .filter(m => inRange(m.date) && matchGoalCricketContext(m, goal))
      .sort((a, b) => a.date.localeCompare(b.date));

    const matchIds = new Set(allMatches.map(m => m.id));
    const matchMap = new Map(allMatches.map(m => [m.id, m]));

    if (category === 'batting') {
      const bats = ds
        .battingPerformances()
        .filter(b => matchIds.has(b.matchId) && b.dismissal !== 'Did Not Bat' && b.balls > 0);

      if (bats.length === 0) {
        return { aggregateValue: null, points: [], limitations: ['No context-compatible batting innings found in range.'] };
      }

      const points: GoalProgressPoint[] = bats
        .map(b => {
          const m = matchMap.get(b.matchId)!;
          const val =
            metric.includes('boundary')
              ? roundTo((((b.fours ?? 0) + (b.sixes ?? 0)) / b.balls) * 100, 1)
              : metric.includes('average') || metric.includes('runs')
                ? b.runs
                : roundTo((b.runs / b.balls) * 100, 1);
          return {
            date: m.date,
            value: val,
            label: `${m.date} vs ${m.opponent || 'Opponent'}: ${b.runs}(${b.balls})`,
            recordId: b.id,
          };
        })
        .sort((a, b) => a.date.localeCompare(b.date));

      let agg: number | null = null;
      if (metric.includes('boundary')) {
        const bnd = bats.reduce((s, b) => s + (b.fours ?? 0) + (b.sixes ?? 0), 0);
        const bl = bats.reduce((s, b) => s + b.balls, 0);
        agg = bl > 0 ? roundTo((bnd / bl) * 100, 1) : null;
      } else if (metric.includes('average')) {
        const totalRuns = bats.reduce((s, b) => s + b.runs, 0);
        const dismissals = bats.filter(b => b.dismissal !== 'Not Out' && b.dismissal !== 'Retired').length;
        agg = dismissals > 0 ? roundTo(totalRuns / dismissals, 2) : null;
      } else if (metric.includes('runs')) {
        agg = roundTo(bats.reduce((s, b) => s + b.runs, 0) / bats.length, 1);
      } else {
        const tr = bats.reduce((s, b) => s + b.runs, 0);
        const tb = bats.reduce((s, b) => s + b.balls, 0);
        agg = tb > 0 ? roundTo((tr / tb) * 100, 1) : null;
      }

      return { aggregateValue: agg, points, limitations: [] };
    }

    if (category === 'bowling') {
      const bowls = ds
        .bowlingPerformances()
        .filter(b => matchIds.has(b.matchId) && oversToBalls(b.overs) > 0);

      if (bowls.length === 0) {
        return { aggregateValue: null, points: [], limitations: ['No context-compatible bowling spells found in range.'] };
      }

      const spellPool = metric.includes('strike_rate')
        ? bowls.filter(b => (b.wickets ?? 0) > 0)
        : bowls;

      const points: GoalProgressPoint[] = spellPool
        .map(b => {
          const m = matchMap.get(b.matchId)!;
          const balls = oversToBalls(b.overs);
          const econ = roundTo(b.runsConceded / (balls / 6), 2);
          const val = metric.includes('wicket')
            ? (b.wickets ?? 0)
            : metric.includes('strike_rate')
              ? roundTo(balls / (b.wickets ?? 1), 1)
              : econ;
          return {
            date: m.date,
            value: val,
            label: `${m.date} vs ${m.opponent || 'Opponent'}: ${b.wickets ?? 0}/${b.runsConceded} (${b.overs} ov)`,
            recordId: b.id,
          };
        })
        .sort((a, b) => a.date.localeCompare(b.date));

      const totalBalls = bowls.reduce((s, b) => s + oversToBalls(b.overs), 0);
      const totalRc = bowls.reduce((s, b) => s + b.runsConceded, 0);
      const totalWkts = bowls.reduce((s, b) => s + (b.wickets ?? 0), 0);
      const agg = metric.includes('wicket')
        ? roundTo(totalWkts / bowls.length, 2)
        : metric.includes('strike_rate')
          ? totalWkts > 0
            ? roundTo(totalBalls / totalWkts, 1)
            : null
          : totalBalls > 0
            ? roundTo(totalRc / (totalBalls / 6), 2)
            : null;

      return { aggregateValue: agg, points, limitations: [] };
    }

    // Fielding
    const flds = ds
      .fieldingPerformances()
      .filter(f => matchIds.has(f.matchId));

    if (flds.length === 0) {
      return { aggregateValue: null, points: [], limitations: ['No compatible fielding logs found in range.'] };
    }

    const points: GoalProgressPoint[] = flds
      .map(f => {
        const m = matchMap.get(f.matchId)!;
        const val = metric.includes('catch')
          ? (f.catches ?? 0)
          : metric.includes('error')
            ? (f.errors ?? 0)
            : (f.errors ?? 0) === 0
              ? 100
              : 0;
        return {
          date: m.date,
          value: val,
          label: `${m.date} vs ${m.opponent || 'Opponent'}: ${f.catches ?? 0} catches, ${f.errors ?? 0} errors`,
          recordId: f.id,
        };
      })
      .sort((a, b) => a.date.localeCompare(b.date));

    const agg = metric.includes('catch')
      ? roundTo(flds.reduce((s, f) => s + (f.catches ?? 0), 0) / flds.length, 2)
      : metric.includes('error')
        ? roundTo(flds.reduce((s, f) => s + (f.errors ?? 0), 0) / flds.length, 2)
        : roundTo((flds.filter(f => (f.errors ?? 0) === 0).length / flds.length) * 100, 1);

    return { aggregateValue: agg, points, limitations: [] };
  }

  // 1b. Cricket Match Performance Overview
  if (category === 'match_performance') {
    const allMatches = ds
      .matches()
      .filter(m => inRange(m.date) && matchGoalCricketContext(m, goal))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (allMatches.length === 0) {
      return { aggregateValue: null, points: [], limitations: ['No context-compatible matches logged in range.'] };
    }

    if (metric.includes('confidence') || metric.includes('intensity')) {
      const useConfidence = metric.includes('confidence');
      const rated = allMatches.filter(m =>
        useConfidence ? m.confidenceRating != null : m.matchIntensity != null
      );
      if (rated.length === 0) {
        return {
          aggregateValue: null,
          points: [],
          limitations: [`Matches exist in range without post-match ${useConfidence ? 'confidence' : 'intensity'} ratings.`],
        };
      }
      const points: GoalProgressPoint[] = rated.map(m => {
        const val = useConfidence ? m.confidenceRating! : m.matchIntensity!;
        return {
          date: m.date,
          value: val,
          label: `${m.date} vs ${m.opponent || 'Opponent'}: ${val}/10`,
          recordId: m.id,
        };
      });
      const agg = roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 2);
      return { aggregateValue: agg, points, limitations: [] };
    }

    const decided = allMatches.filter(m =>
      ['WON', 'LOST', 'TIED', 'DRAW'].includes((m.result || '').toUpperCase())
    );
    if (decided.length === 0) {
      return {
        aggregateValue: null,
        points: [],
        limitations: ['Matches in range do not yet have decided results (WON/LOST/TIED/DRAW).'],
      };
    }
    const points: GoalProgressPoint[] = decided.map(m => {
      const won = (m.result || '').toUpperCase() === 'WON' ? 100 : 0;
      return {
        date: m.date,
        value: won,
        label: `${m.date} vs ${m.opponent || 'Opponent'}: ${m.result}`,
        recordId: m.id,
      };
    });
    const winPct = roundTo((decided.filter(m => (m.result || '').toUpperCase() === 'WON').length / decided.length) * 100, 1);
    return { aggregateValue: winPct, points, limitations: [] };
  }

  // 2. Athletic Categories: Strength, Speed, Endurance, Conditioning, Mobility, Overall Fitness
  if (
    category === 'strength' ||
    category === 'speed' ||
    category === 'endurance' ||
    category === 'conditioning' ||
    category === 'mobility' ||
    category === 'overall_fitness'
  ) {
    const allSess = ds
      .activitySessions()
      .filter(s => inRange(s.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    const physRows = ds.physicalTraining();
    const physBySess = new Map(physRows.map(p => [p.sessionId, p]));

    const matchesCategory = (s: typeof allSess[number]): boolean => {
      if (category === 'overall_fitness') return true;
      const a = s.activityType.toLowerCase();
      const mod = physBySess.get(s.id)?.modality?.toLowerCase() || '';
      if (category === 'strength') return a.includes('gym') || a.includes('strength') || mod === 'gym';
      if (category === 'speed') return a.includes('run') || a.includes('sprint') || mod === 'running';
      if (category === 'endurance') return a.includes('run') || a.includes('cycl') || mod === 'running' || mod === 'cycling';
      if (category === 'mobility') return a.includes('mobil') || a.includes('recov') || mod === 'mobility';
      return s.trainingDomain === 'PHYSICAL';
    };

    const filtered = allSess.filter(matchesCategory);
    if (filtered.length === 0) {
      return { aggregateValue: null, points: [], limitations: [`No aligned ${category.replace('_', ' ')} sessions found in range.`] };
    }

    if (category === 'strength' && metric.includes('volume')) {
      const volPoints = filtered
        .map(s => {
          const vol = physBySess.get(s.id)?.totalVolumeKg;
          return vol != null && vol > 0
            ? { date: s.date, value: roundTo(vol, 1), label: `${s.date}: ${vol} kg`, recordId: s.id }
            : null;
        })
        .filter((x): x is GoalProgressPoint => x !== null);
      const agg =
        volPoints.length > 0
          ? roundTo(volPoints.reduce((s, p) => s + p.value, 0) / volPoints.length, 1)
          : null;
      return {
        aggregateValue: agg,
        points: volPoints,
        limitations: volPoints.length === 0 ? ['Strength sessions exist but volume (kg) was not recorded.'] : [],
      };
    }

    if (category === 'speed' && metric.includes('time')) {
      const timePoints = filtered
        .filter(s => s.durationMinutes > 0)
        .map(s => ({
          date: s.date,
          value: s.durationMinutes,
          label: `${s.date}: ${s.durationMinutes} min (${s.activityType})`,
          recordId: s.id,
        }));
      const agg =
        timePoints.length > 0
          ? roundTo(timePoints.reduce((s, p) => s + p.value, 0) / timePoints.length, 2)
          : null;
      return { aggregateValue: agg, points: timePoints, limitations: [] };
    }

    if ((category === 'speed' || metric.includes('pace')) && filtered.some(s => (physBySess.get(s.id)?.distanceMeters ?? 0) > 0)) {
      const pacePoints = filtered
        .map(s => {
          const distM = physBySess.get(s.id)?.distanceMeters;
          if (!distM || distM <= 0 || s.durationMinutes <= 0) return null;
          const pace = roundTo(s.durationMinutes / (distM / 1000), 2);
          return { date: s.date, value: pace, label: `${s.date}: ${pace} min/km`, recordId: s.id };
        })
        .filter((x): x is GoalProgressPoint => x !== null);
      const totalKm = filtered.reduce((s, x) => s + (physBySess.get(x.id)?.distanceMeters ?? 0) / 1000, 0);
      const totalMin = filtered
        .filter(x => (physBySess.get(x.id)?.distanceMeters ?? 0) > 0)
        .reduce((s, x) => s + x.durationMinutes, 0);
      const agg = totalKm > 0 ? roundTo(totalMin / totalKm, 2) : null;
      return { aggregateValue: agg, points: pacePoints, limitations: [] };
    }

    if (category === 'endurance' && metric.includes('distance')) {
      const distPoints = filtered
        .map(s => {
          const distM = physBySess.get(s.id)?.distanceMeters;
          if (!distM || distM <= 0) return null;
          const km = roundTo(distM / 1000, 2);
          return { date: s.date, value: km, label: `${s.date}: ${km} km`, recordId: s.id };
        })
        .filter((x): x is GoalProgressPoint => x !== null);
      if (metric.includes('weekly')) {
        const weeklyTotals = new Map<string, number>();
        for (const p of distPoints) {
          const wk = computeIsoWeekKey(p.date);
          weeklyTotals.set(wk, (weeklyTotals.get(wk) ?? 0) + p.value);
        }
        const vals = Array.from(weeklyTotals.values());
        const agg = vals.length > 0 ? roundTo(vals.reduce((a, b) => a + b, 0) / vals.length, 2) : null;
        return { aggregateValue: agg, points: distPoints, limitations: [] };
      }
      const sumKm = roundTo(distPoints.reduce((s, p) => s + p.value, 0), 2);
      return { aggregateValue: distPoints.length > 0 ? sumKm : null, points: distPoints, limitations: [] };
    }

    if (
      metric.includes('weekly_minutes') ||
      metric.includes('sessions_per_week') ||
      metric.includes('weekly_sessions')
    ) {
      const isWeeklySessionsCount =
        metric.includes('sessions_per_week') || metric.includes('weekly_sessions');
      const weekBuckets = new Map<string, { mins: number; count: number; date: string; id: string }>();
      for (const s of filtered) {
        const wk = computeIsoWeekKey(s.date);
        const cur = weekBuckets.get(wk) ?? { mins: 0, count: 0, date: s.date, id: s.id };
        cur.mins += s.durationMinutes;
        cur.count += 1;
        cur.date = s.date;
        weekBuckets.set(wk, cur);
      }
      const points: GoalProgressPoint[] = Array.from(weekBuckets.entries()).map(([wk, v]) => ({
        date: v.date,
        value: isWeeklySessionsCount ? v.count : v.mins,
        label: `${wk}: ${isWeeklySessionsCount ? `${v.count} sessions` : `${v.mins} min`}`,
        recordId: v.id,
      }));
      const agg =
        points.length > 0
          ? roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 1)
          : null;
      return { aggregateValue: agg, points, limitations: [] };
    }

    // Default athletic metric: session duration minutes or daily load
    const points = filtered.map(s => ({
      date: s.date,
      value: s.durationMinutes,
      label: `${s.date}: ${s.durationMinutes} min (${s.activityType})`,
      recordId: s.id,
    }));
    const agg = roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 1);
    return { aggregateValue: agg, points, limitations: [] };
  }

  // 3. Recovery & Lifestyle: Sleep consistency, Recovery habits, Nutrition targets
  if (category === 'sleep_consistency') {
    const rows = ds
      .sleepRecords()
      .filter(r => inRange(r.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (rows.length === 0) {
      return { aggregateValue: null, points: [], limitations: ['No sleep records logged in range.'] };
    }
    const isQuality = metric.includes('quality');
    const valid = rows.filter(r => (isQuality ? r.quality != null : r.durationHours > 0));
    const points: GoalProgressPoint[] = valid.map(r => ({
      date: r.date,
      value: isQuality ? r.quality! : r.durationHours,
      label: `${r.date}: ${isQuality ? `${r.quality}/5 quality` : `${r.durationHours}h sleep`}`,
      recordId: r.id,
    }));
    const agg =
      points.length > 0
        ? roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 2)
        : null;
    return { aggregateValue: agg, points, limitations: [] };
  }

  if (category === 'recovery_habits') {
    const rows = ds
      .recoveryRecords()
      .filter(r => inRange(r.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (rows.length === 0) {
      return { aggregateValue: null, points: [], limitations: ['No recovery check-ins logged in range.'] };
    }
    const field: 'energy' | 'fatigue' | 'soreness' | 'stress' = metric.includes('fatigue')
      ? 'fatigue'
      : metric.includes('soreness')
        ? 'soreness'
        : metric.includes('stress')
          ? 'stress'
          : 'energy';
    const valid = rows.filter(r => r[field] != null);
    const points: GoalProgressPoint[] = valid.map(r => ({
      date: r.date,
      value: r[field]!,
      label: `${r.date}: ${field} ${r[field]}/10`,
      recordId: r.id,
    }));
    const agg =
      points.length > 0
        ? roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 2)
        : null;
    return { aggregateValue: agg, points, limitations: [] };
  }

  if (category === 'nutrition_targets' || category === 'hydration_habits') {
    const rows = ds
      .nutritionRecords()
      .filter(r => inRange(r.date))
      .sort((a, b) => a.date.localeCompare(b.date));

    if (rows.length === 0) {
      return {
        aggregateValue: null,
        points: [],
        limitations: [
          category === 'hydration_habits'
            ? 'No hydration logs recorded in range.'
            : 'No nutrition logs recorded in range.',
        ],
      };
    }

    const field: 'proteinG' | 'calories' | 'waterMl' | 'carbohydratesG' | 'fatG' =
      category === 'hydration_habits' || metric.includes('water')
        ? 'waterMl'
        : metric.includes('calorie')
          ? 'calories'
          : metric.includes('carb')
            ? 'carbohydratesG'
            : metric.includes('fat')
              ? 'fatG'
              : 'proteinG';

    // Group by calendar date so multiple meals/drinks per day sum accurately without partial inflation
    const dailyTotals = new Map<string, { sum: number; id: string }>();
    for (const r of rows) {
      const val = r[field];
      if (val == null) continue;
      const cur = dailyTotals.get(r.date) ?? { sum: 0, id: r.id };
      cur.sum += val;
      dailyTotals.set(r.date, cur);
    }

    const points: GoalProgressPoint[] = Array.from(dailyTotals.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, info]) => ({
        date,
        value: roundTo(info.sum, 1),
        label: `${date}: ${roundTo(info.sum, 1)} ${field}`,
        recordId: info.id,
      }));
    const agg =
      points.length > 0
        ? roundTo(points.reduce((s, p) => s + p.value, 0) / points.length, 1)
        : null;
    return {
      aggregateValue: agg,
      points,
      limitations: points.length === 0 ? [`Records exist without ${field} values entered.`] : [],
    };
  }

  return {
    aggregateValue: null,
    points: [],
    limitations: ['Qualitative or milestone goal: evaluated from logged progress entries, sessions, and match records.'],
  };
}

// ─── Baseline Auto-Lookup (Pre-Start Records Only) ──────────────────────────

export function resolveBaselineBeforeStart(params: {
  athleteId: string;
  dataClass: DataClass;
  category: GoalCategory;
  targetMetric: string;
  startDate: string;
  goalStub: GoalLikeInput;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  datasetCache?: ScopedDatasetCache;
}): number | null {
  assertAnalyticsDataClass(params.dataClass);
  const { db } = resolveDbPair(params);

  const preStart = extractGoalMetricSeries({
    db,
    athleteId: params.athleteId,
    dataClass: params.dataClass,
    category: params.category,
    targetMetric: params.targetMetric,
    goal: params.goalStub,
    maxDateInclusive: params.startDate,
    beforeDateExclusive: params.startDate,
    datasetCache: params.datasetCache,
  });

  if (preStart.points.length < 2) {
    return null;
  }
  return preStart.aggregateValue;
}

// ─── Complete Goal Progress & Consistency Evaluator ─────────────────────────

function buildGoalDiagnostics(params: {
  goal: GoalLikeInput;
  isNumeric: boolean;
  polarity: 'higher_is_better' | 'lower_is_better';
  directionLabel: 'improving' | 'declining' | 'stable' | 'insufficient_data';
  progressStatus: GoalProgressStatus;
  verifiedSampleCount: number;
  points: GoalProgressPoint[];
  historyCount: number;
  weeklyConsistencyPct: number | null;
  referenceDate: string;
  targetDate: string | null;
  lastProgressDate: string | null;
}): GoalDiagnosticDTO[] {
  const diagnostics: GoalDiagnosticDTO[] = [];
  const {
    goal,
    isNumeric,
    polarity,
    directionLabel,
    progressStatus,
    verifiedSampleCount,
    points,
    historyCount,
    weeklyConsistencyPct,
    referenceDate,
    targetDate,
    lastProgressDate,
  } = params;

  if ((isNumeric && verifiedSampleCount < 2) || (!isNumeric && historyCount === 0)) {
    diagnostics.push({
      code: 'insufficient_data',
      label: 'Insufficient Data',
      summary: isNumeric
        ? 'Fewer than 2 verified post-start observations are available in this window to judge trend reliability.'
        : 'No qualitative milestone notes or check-ins recorded yet for this goal.',
      severity: 'info',
    });
  } else if (directionLabel === 'improving') {
    diagnostics.push({
      code: 'improving',
      label: 'Improving Trajectory',
      summary: `Verified observations show movement toward your target across ${verifiedSampleCount} sample(s).`,
      severity: 'positive',
    });
  } else if (directionLabel === 'declining') {
    diagnostics.push({
      code: 'moving_away',
      label: 'Moving Away from Target',
      summary: 'Recent measured performance sits behind baseline relative to your improvement direction.',
      severity: 'warning',
    });
  }

  // Detect stagnation: either >=3 flat samples or >=14 days without any update on an active goal
  const isStaleActive =
    goal.goalStatus === 'active' &&
    lastProgressDate != null &&
    daysBetween(lastProgressDate, referenceDate) >= 14;

  let isFlatRecent = false;
  if (points.length >= 3) {
    const tail = points.slice(-3);
    const minV = Math.min(...tail.map(p => p.value));
    const maxV = Math.max(...tail.map(p => p.value));
    const spread = maxV - minV;
    const baseScale = Math.max(1, Math.abs(tail[0].value));
    const orientedShift =
      polarity === 'lower_is_better' ? tail[0].value - tail[tail.length - 1].value : tail[tail.length - 1].value - tail[0].value;
    if (spread / baseScale < 0.025 && orientedShift <= 0.01) {
      isFlatRecent = true;
    }
  }

  if (isStaleActive || isFlatRecent) {
    diagnostics.push({
      code: 'stagnant',
      label: 'Stagnant Progress',
      summary: isStaleActive
        ? `No new progress observation has been logged since ${lastProgressDate} (${daysBetween(lastProgressDate!, referenceDate)} days ago).`
        : 'Recent consecutive measurements show flat change across the last 3 observations.',
      severity: 'warning',
    });
  }

  if (goal.goalStatus === 'active' && targetDate) {
    const remainingDays = Math.round(
      (Date.parse(`${targetDate.slice(0, 10)}T00:00:00.000Z`) -
        Date.parse(`${referenceDate.slice(0, 10)}T00:00:00.000Z`)) /
        86400000
    );
    if (remainingDays <= 14 && progressStatus !== 'achieved') {
      diagnostics.push({
        code: 'approaching_deadline',
        label: remainingDays < 0 ? 'Past Target Date' : 'Approaching Target Date',
        summary:
          remainingDays < 0
            ? `Target date (${targetDate}) passed ${Math.abs(remainingDays)} day(s) ago while goal remains active.`
            : `${remainingDays} day(s) remaining until target date (${targetDate}).`,
        severity: 'warning',
      });
    }
  }

  if (
    progressStatus === 'needs_attention' ||
    (weeklyConsistencyPct != null && weeklyConsistencyPct < 50 && goal.goalStatus === 'active')
  ) {
    diagnostics.push({
      code: 'needs_adjustment',
      label: 'Needs Adjustment',
      summary:
        weeklyConsistencyPct != null && weeklyConsistencyPct < 50
          ? `Weekly adherence is ${weeklyConsistencyPct}%. Consider adjusting session frequency or breaking this target into an intermediate step.`
          : 'Observed trend is behind target pace. Review recent workload, recovery logs, or target horizon.',
      severity: 'warning',
    });
  }

  return diagnostics;
}

export function evaluateGoalProgress(
  goal: GoalLikeInput,
  options: {
    referenceDate?: string;
    sqlite?: Database.Database;
    db?: AnalyticsDb;
    datasetCache?: ScopedDatasetCache;
  } = {}
): GoalEvaluationDTO {
  assertAnalyticsDataClass(goal.dataClass);
  const dataClass: 'REAL' | 'DEMO' = goal.dataClass;
  const { db } = resolveDbPair(options);
  const ds = options.datasetCache ?? createScopedDatasetCache(db, goal.athleteId, dataClass);
  const referenceDate = todayIsoDate(options.referenceDate);
  const category = normalizeGoalCategory(goal.category || goal.domain);
  const def = getGoalCategoryDefinition(category);
  const startDate = goal.startDate || goal.date;
  const effectiveWindowStart = goal.dateRangeStart || startDate;
  const effectiveWindowEnd = goal.dateRangeEnd && goal.dateRangeEnd < referenceDate ? goal.dateRangeEnd : referenceDate;
  const targetMetric = goal.targetMetric || def.defaultMetric;
  const explicitDirection = (goal.improvementDirection ?? def.defaultPolarity) as ImprovementDirection;
  const isNumericGoal =
    goal.isNumeric !== undefined && goal.isNumeric !== null
      ? Boolean(goal.isNumeric)
      : explicitDirection === 'qualitative'
        ? false
        : goal.targetValue != null || def.supportsNumericMetric;
  const polarity = getMetricPolarity(category, targetMetric, explicitDirection);
  const relevantMetrics = parseGoalRelevantMetrics(goal, category);
  const priority: GoalPriority =
    goal.priority === 'low' || goal.priority === 'high' || goal.priority === 'medium' ? goal.priority : 'medium';

  const supplements = ds.goalSupplements(goal.id);
  const persistedEntries = supplements.progressEntries;
  const extraLinkedSessionIds = supplements.sessionIds;
  const extraLinkedMatchIds = supplements.matchIds;

  // 1. Verified Performance Series on/after startDate (or custom evaluation range)
  const extracted = extractGoalMetricSeries({
    db,
    athleteId: goal.athleteId,
    dataClass,
    category,
    targetMetric,
    goal,
    minDateInclusive: effectiveWindowStart,
    maxDateInclusive: effectiveWindowEnd,
    datasetCache: ds,
  });

  const manualNumericPoints: GoalProgressPoint[] = persistedEntries
    .filter(
      e =>
        e.entryType === 'manual' &&
        e.value != null &&
        e.recordedDate >= effectiveWindowStart &&
        e.recordedDate <= effectiveWindowEnd
    )
    .sort((a, b) => a.recordedDate.localeCompare(b.recordedDate))
    .map(e => ({
      date: e.recordedDate,
      value: e.value!,
      label: `${e.recordedDate}: ${e.value} ${e.unit || goal.unit || def.defaultUnit}${e.note ? ` — ${e.note}` : ''}`,
      recordId: e.id,
    }));

  const usingManualNumericSeries = extracted.points.length === 0 && manualNumericPoints.length > 0 && isNumericGoal;
  const effectivePoints = usingManualNumericSeries ? manualNumericPoints : extracted.points;
  const effectiveAggregateValue = usingManualNumericSeries
    ? manualNumericPoints[manualNumericPoints.length - 1].value
    : extracted.aggregateValue;

  const dataSourceLabel =
    goal.dataSourceLabel?.trim() ||
    (usingManualNumericSeries
      ? 'Manual progress check-ins'
      : resolveDefaultDataSourceLabel(category, isNumericGoal));

  // Resolve baseline: explicit user baseline or pre-start verified baseline
  let baselineValue = isNumericGoal ? goal.baselineValue : null;
  if (isNumericGoal && baselineValue == null) {
    baselineValue = resolveBaselineBeforeStart({
      athleteId: goal.athleteId,
      dataClass,
      category,
      targetMetric,
      startDate: effectiveWindowStart,
      goalStub: goal,
      db,
      datasetCache: ds,
    });
  }

  const currentValue = isNumericGoal ? effectiveAggregateValue : null;
  const verifiedSampleCount = effectivePoints.length;

  // 2. Relevant Training Completed in [effectiveWindowStart, effectiveWindowEnd]
  const allSess = ds
    .activitySessions()
    .filter(s => s.date >= effectiveWindowStart && s.date <= effectiveWindowEnd)
    .sort((a, b) => b.date.localeCompare(a.date));

  const skillTaggedIds = new Set(
    ds
      .cricketSkillTraining()
      .filter(r => r.goalId === goal.id)
      .map(r => r.sessionId)
      .filter((id): id is string => Boolean(id))
  );

  const physTaggedIds = new Set(
    ds
      .physicalTraining()
      .filter(r => r.goalId === goal.id)
      .map(r => r.sessionId)
      .filter((id): id is string => Boolean(id))
  );

  const isTrainingAligned = (s: typeof allSess[number]): boolean => {
    if (skillTaggedIds.has(s.id) || physTaggedIds.has(s.id) || extraLinkedSessionIds.has(s.id)) return true;
    const a = s.activityType.toLowerCase();
    if (category === 'batting') return a.includes('bat') || a.includes('net') || s.trainingDomain === 'CRICKET_SKILL';
    if (category === 'bowling') return a.includes('bowl') || s.trainingDomain === 'CRICKET_SKILL';
    if (category === 'fielding') return a.includes('field') || a.includes('keep') || s.trainingDomain === 'CRICKET_SKILL';
    if (category === 'match_performance') return s.trainingDomain === 'CRICKET_SKILL';
    if (category === 'strength') return a.includes('gym') || a.includes('strength');
    if (category === 'speed' || category === 'endurance') return a.includes('run') || a.includes('cycl') || a.includes('sprint');
    if (category === 'conditioning') return a.includes('cond') || a.includes('gym') || a.includes('run');
    if (category === 'mobility') return a.includes('mobil') || a.includes('recov');
    if (
      category === 'overall_fitness' ||
      category === 'competition_preparation' ||
      category === 'playing_level_progression' ||
      category === 'long_term_development'
    ) {
      return false;
    }
    return a.includes('recov') || a.includes('mobil');
  };

  const alignedSessions = allSess.filter(isTrainingAligned);
  const explicitlyLinkedCount = alignedSessions.filter(
    s => skillTaggedIds.has(s.id) || physTaggedIds.has(s.id) || extraLinkedSessionIds.has(s.id)
  ).length;
  const totalMinutes = alignedSessions.reduce((s, x) => s + x.durationMinutes, 0);
  const ratedSessions = alignedSessions.filter(s => s.rpe != null);
  const totalLoadAU =
    ratedSessions.length > 0
      ? ratedSessions.reduce((s, x) => s + calculateSessionLoad(x.durationMinutes, x.rpe!), 0)
      : null;

  // 2b. Related Match Performances
  const isCricketGoal =
    category === 'batting' ||
    category === 'bowling' ||
    category === 'fielding' ||
    category === 'match_performance';
  const allScopedMatches = ds
    .matches()
    .filter(m => m.date >= effectiveWindowStart && m.date <= effectiveWindowEnd)
    .sort((a, b) => b.date.localeCompare(a.date));
  const alignedMatches = allScopedMatches.filter(
    m => extraLinkedMatchIds.has(m.id) || (isCricketGoal && matchGoalCricketContext(m, goal))
  );
  const explicitlyLinkedMatchesCount = alignedMatches.filter(m => extraLinkedMatchIds.has(m.id)).length;

  // 3. Strict No-Arbitrary-Percentage Gate
  let progressPercent: number | null = null;
  let measurableBasis = false;
  let progressBasisReason = '';

  if (!isNumericGoal || goal.targetValue == null) {
    progressBasisReason = !isNumericGoal
      ? 'Qualitative / milestone-based goal: percentage omitted rather than fabricated.'
      : 'No numeric target measurement set; percentage omitted.';
  } else if (baselineValue == null) {
    progressBasisReason =
      'No verified baseline measurement available before start date; cannot fabricate progress percentage.';
  } else if (currentValue == null || verifiedSampleCount === 0) {
    progressBasisReason =
      'No verified post-start measurements recorded yet; progress percentage cannot be computed.';
  } else if (goal.targetValue === baselineValue) {
    progressBasisReason =
      'Target measurement equals baseline measurement; maintenance goal tracked directly against target threshold.';
  } else if (
    (polarity === 'higher_is_better' && goal.targetValue < baselineValue) ||
    (polarity === 'lower_is_better' && goal.targetValue > baselineValue)
  ) {
    progressBasisReason =
      'Target moves opposite metric improvement polarity; track current value directly against target.';
  } else {
    const rawPct =
      polarity === 'higher_is_better'
        ? ((currentValue - baselineValue) / (goal.targetValue - baselineValue)) * 100
        : ((baselineValue - currentValue) / (baselineValue - goal.targetValue)) * 100;
    progressPercent = roundTo(rawPct, 1);
    measurableBasis = true;
    progressBasisReason = `Measured directly from baseline ${baselineValue} toward target ${goal.targetValue} across ${verifiedSampleCount} post-start observation(s).`;
  }

  // 4. Performance Changes
  const deltaFromBaseline =
    currentValue != null && baselineValue != null
      ? roundTo(currentValue - baselineValue, 2)
      : null;
  const deltaFromTarget =
    currentValue != null && goal.targetValue != null && isNumericGoal
      ? roundTo(goal.targetValue - currentValue, 2)
      : null;
  const percentChangeFromBaseline =
    deltaFromBaseline != null && baselineValue != null && baselineValue !== 0
      ? roundTo((deltaFromBaseline / Math.abs(baselineValue)) * 100, 1)
      : null;

  let directionLabel: 'improving' | 'declining' | 'stable' | 'insufficient_data' = 'insufficient_data';
  if (deltaFromBaseline != null) {
    const orientedDelta = polarity === 'lower_is_better' ? -deltaFromBaseline : deltaFromBaseline;
    if (orientedDelta > 0.01) directionLabel = 'improving';
    else if (orientedDelta < -0.01) directionLabel = 'declining';
    else directionLabel = 'stable';
  } else if (usingManualNumericSeries && effectivePoints.length >= 2) {
    const firstVal = effectivePoints[0].value;
    const latestVal = effectivePoints[effectivePoints.length - 1].value;
    const rawDiff = latestVal - firstVal;
    const orientedDiff = polarity === 'lower_is_better' ? -rawDiff : rawDiff;
    if (orientedDiff > 0.01) directionLabel = 'improving';
    else if (orientedDiff < -0.01) directionLabel = 'declining';
    else directionLabel = 'stable';
  }

  // 5. Consistency Tracking
  const totalDays = daysBetween(effectiveWindowStart, effectiveWindowEnd);
  const weeksElapsed = totalDays >= 7 ? Math.max(1, Math.floor(totalDays / 7) + 1) : 0;
  const activeWeekSet = new Set<string>();
  for (const s of alignedSessions) activeWeekSet.add(computeIsoWeekKey(s.date));
  for (const p of effectivePoints) activeWeekSet.add(computeIsoWeekKey(p.date));
  for (const e of persistedEntries) activeWeekSet.add(computeIsoWeekKey(e.recordedDate));
  const activeWeeksCount = activeWeekSet.size;
  const weeklyConsistencyPct =
    weeksElapsed >= 1 ? roundTo(Math.min(100, (activeWeeksCount / weeksElapsed) * 100), 1) : null;

  const targetAdherenceTotal = isNumericGoal && goal.targetValue != null ? effectivePoints.length : 0;
  const targetAdherenceHits =
    isNumericGoal && goal.targetValue != null
      ? effectivePoints.filter(p => meetsTarget(p.value, goal.targetValue!, polarity)).length
      : 0;

  // 6. Verified Achievement Gate (NEVER declare achieved without verified measurement or milestone evidence!)
  const verifiedTargetMet = isNumericGoal
    ? verifiedSampleCount >= 1 &&
      currentValue != null &&
      goal.targetValue != null &&
      meetsTarget(currentValue, goal.targetValue, polarity)
    : persistedEntries.some(e => e.entryType === 'milestone' || e.entryType === 'manual') ||
      alignedSessions.length > 0 ||
      alignedMatches.length > 0;

  let achievementReason = '';
  if (!isNumericGoal) {
    achievementReason = verifiedTargetMet
      ? 'Qualitative milestone / linked activity evidence recorded.'
      : 'Add at least one milestone check-in or link a supporting session/match before completing this goal.';
  } else if (verifiedSampleCount === 0 || currentValue == null) {
    achievementReason = 'Cannot declare goal achieved: zero verified post-start measurements recorded.';
  } else if (goal.targetValue == null) {
    achievementReason = 'Cannot verify quantitative achievement without a target measurement.';
  } else if (!verifiedTargetMet) {
    achievementReason = `Target not yet achieved: verified current value is ${currentValue} vs target ${goal.targetValue} ${goal.unit || def.defaultUnit}.`;
  } else {
    achievementReason = `Verified across ${verifiedSampleCount} post-start measurement(s): current value ${currentValue} meets target ${goal.targetValue} ${goal.unit || def.defaultUnit}.`;
  }

  // 7. Build Immutable Progress History Timeline (stored entries + non-duplicate telemetry snapshots)
  const storedKeySet = new Set(
    persistedEntries
      .filter(e => e.entryType === 'telemetry' && e.value != null)
      .map(e => `${e.recordedDate}:${e.value}`)
  );

  const historyItems: GoalProgressHistoryItemDTO[] = [
    ...persistedEntries.map(e => ({
      id: e.id,
      recordedDate: e.recordedDate,
      entryType: (['manual', 'telemetry', 'milestone', 'status_note'].includes(e.entryType)
        ? e.entryType
        : 'manual') as GoalProgressHistoryItemDTO['entryType'],
      value: e.value ?? null,
      unit: e.unit ?? goal.unit ?? def.defaultUnit,
      progressPercent: e.progressPercent ?? null,
      dataSourceLabel: e.dataSourceLabel || 'Manual check-in',
      note: e.note ?? null,
      createdAt: e.createdAt ?? null,
    })),
    ...(usingManualNumericSeries
      ? []
      : extracted.points
          .filter(p => !storedKeySet.has(`${p.date}:${p.value}`))
          .map(p => ({
            id: `tel-${p.recordId}-${p.date}`,
            recordedDate: p.date,
            entryType: 'telemetry' as const,
            value: p.value,
            unit: goal.unit || def.defaultUnit,
            progressPercent: null,
            dataSourceLabel,
            note: p.label,
            createdAt: null,
          }))),
  ].sort((a, b) => {
    if (b.recordedDate !== a.recordedDate) return b.recordedDate.localeCompare(a.recordedDate);
    return (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  });

  // 8. Derived Progress Status
  let progressStatus: GoalProgressStatus = 'not_started';
  if (goal.goalStatus === 'paused') progressStatus = 'paused';
  else if (goal.goalStatus === 'abandoned') progressStatus = 'abandoned';
  else if (goal.goalStatus === 'achieved' && verifiedTargetMet) progressStatus = 'achieved';
  else if (!isNumericGoal) {
    if (historyItems.length === 0 && alignedSessions.length === 0 && alignedMatches.length === 0) {
      progressStatus = 'not_started';
    } else if (historyItems.length >= 2) {
      progressStatus = 'on_track';
    } else {
      progressStatus = 'in_progress';
    }
  } else if (verifiedSampleCount === 0 && alignedSessions.length === 0 && historyItems.length === 0) {
    progressStatus = 'not_started';
  } else if (currentValue == null || verifiedSampleCount < 2) {
    progressStatus = 'insufficient_data';
  } else if (verifiedTargetMet || (progressPercent != null && progressPercent >= 65)) {
    progressStatus = 'on_track';
  } else if (directionLabel === 'declining' || (progressPercent != null && progressPercent < 0)) {
    progressStatus = 'needs_attention';
  } else {
    progressStatus = 'in_progress';
  }

  // 9. Linked Insights & Recommendations Evidence
  const linkedInsights = ds.insights().filter(ins => ins.goalId === goal.id);
  const linkedRecs = ds.recommendations().filter(rec => rec.goalId === goal.id);

  const highlights: string[] = [];
  if (isNumericGoal && verifiedSampleCount > 0 && currentValue != null) {
    highlights.push(
      `Current verified ${targetMetric}: ${currentValue} ${goal.unit || def.defaultUnit} (${verifiedSampleCount} post-start record(s)).`
    );
  } else if (!isNumericGoal && historyItems.length > 0) {
    highlights.push(`${historyItems.length} milestone / check-in entry recorded.`);
  }
  if (alignedSessions.length > 0) {
    highlights.push(
      `Aligned training completed since ${effectiveWindowStart}: ${alignedSessions.length} session(s), ${totalMinutes} min.`
    );
  }
  if (alignedMatches.length > 0) {
    highlights.push(`${alignedMatches.length} related match performance(s) connected in window.`);
  }
  for (const ins of linkedInsights.slice(0, 2)) {
    highlights.push(`Insight (${ins.date}): ${ins.title}`);
  }

  const limitations = [
    ...extracted.limitations.filter(l => !(usingManualNumericSeries && l.startsWith('No '))),
    ...(ratedSessions.length < alignedSessions.length
      ? [`${alignedSessions.length - ratedSessions.length} aligned training session(s) missing RPE (excluded from load total rather than defaulted).`]
      : []),
    'Goal tracking measures observational changes and session adherence without assuming causal proof from isolated actions.',
  ];

  // 10. Grounded Adjustment Guidance & Diagnostics
  let suggestedAdjustment = '';
  if (!isNumericGoal) {
    if (progressStatus === 'achieved') {
      suggestedAdjustment = 'Qualitative goal marked completed based on logged milestones/activities.';
    } else if (historyItems.length === 0) {
      suggestedAdjustment = 'Log a qualitative milestone note or link relevant training sessions and matches to establish trackable progress.';
    } else {
      suggestedAdjustment = `Recorded ${historyItems.length} progress note(s) and ${alignedSessions.length + alignedMatches.length} linked activity/match record(s). Continue logging checkpoints through ${goal.targetDate || 'your next milestone'}.`;
    }
  } else if (verifiedTargetMet) {
    suggestedAdjustment = `Verified measurements meet target (${currentValue} vs ${goal.targetValue} ${goal.unit || def.defaultUnit}). Verify consistency over consecutive sessions or set a new progression target.`;
  } else if (progressStatus === 'not_started' || progressStatus === 'insufficient_data') {
    suggestedAdjustment = `Continue logging ${def.label.toLowerCase()} records and aligned sessions after ${effectiveWindowStart} to establish measurable progress against ${targetMetric}.`;
  } else if (weeklyConsistencyPct != null && weeklyConsistencyPct < 55) {
    suggestedAdjustment = `Weekly consistency is ${weeklyConsistencyPct}% (${activeWeeksCount}/${weeksElapsed} weeks). Focus on recurring weekly sessions/logging cadence before adjusting your target value.`;
  } else if (progressStatus === 'needs_attention') {
    suggestedAdjustment = `Current trajectory (${deltaFromBaseline != null ? (deltaFromBaseline >= 0 ? '+' : '') + deltaFromBaseline : '—'}) is below baseline. Review recent workload, recovery logs, or stage an intermediate milestone.`;
  } else {
    suggestedAdjustment = `Trajectory is progressing (${progressPercent != null ? `${progressPercent}% toward target` : `current ${currentValue}`}). Maintain consistent weekly tracking through ${goal.targetDate || 'your next evaluation block'}.`;
  }

  const lastProgressDate =
    historyItems[0]?.recordedDate ??
    (effectivePoints.length > 0 ? effectivePoints[effectivePoints.length - 1].date : null);

  const intelligenceDiagnostics = buildGoalDiagnostics({
    goal,
    isNumeric: isNumericGoal,
    polarity,
    directionLabel,
    progressStatus,
    verifiedSampleCount,
    points: effectivePoints,
    historyCount: historyItems.length,
    weeklyConsistencyPct,
    referenceDate,
    targetDate: goal.targetDate,
    lastProgressDate,
  });

  return {
    id: goal.id,
    title: goal.title,
    category,
    categoryLabel: def.label,
    groupLabel: def.groupLabel,
    description: goal.description,
    targetMetric,
    unit: isNumericGoal ? goal.unit || def.defaultUnit : 'qualitative',
    relevantMetrics,
    startDate,
    targetDate: goal.targetDate,
    goalStatus: goal.goalStatus,
    progressStatus,
    progressStatusLabel: GOAL_PROGRESS_STATUS_LABELS[progressStatus],
    baselineValue,
    targetValue: isNumericGoal ? goal.targetValue : null,
    currentValue,
    verifiedSampleCount,
    progressPercent,
    measurableBasis,
    progressBasisReason,
    cricketContext: {
      ballType: goal.ballType,
      pitchType: goal.pitchType,
      matchEnvironment: goal.matchEnvironment,
      format: goal.format,
      targetOvers: goal.targetOvers,
    },
    trainingCompleted: {
      sessionsCount: alignedSessions.length,
      explicitlyLinkedCount,
      totalMinutes,
      totalLoadAU,
      unratedSessionsCount: alignedSessions.length - ratedSessions.length,
      recentSessions: alignedSessions.slice(0, 12).map(s => ({
        id: s.id,
        date: s.date,
        activityType: s.activityType,
        durationMinutes: s.durationMinutes,
        rpe: s.rpe,
        explicitlyLinked: skillTaggedIds.has(s.id) || physTaggedIds.has(s.id) || extraLinkedSessionIds.has(s.id),
      })),
    },
    relatedMatches: {
      totalCount: alignedMatches.length,
      explicitlyLinkedCount: explicitlyLinkedMatchesCount,
      recentMatches: alignedMatches.slice(0, 12).map(m => ({
        id: m.id,
        date: m.date,
        opponent: m.opponent,
        format: m.format,
        result: m.result,
        explicitlyLinked: extraLinkedMatchIds.has(m.id),
      })),
    },
    performanceChanges: {
      deltaFromBaseline,
      deltaFromTarget,
      percentChangeFromBaseline,
      directionLabel,
    },
    progressOverTime: effectivePoints,
    progressHistory: historyItems,
    consistency: {
      weeksElapsed,
      activeWeeksCount,
      weeklyConsistencyPct,
      targetAdherenceHits,
      targetAdherenceTotal,
    },
    relevantEvidence: {
      linkedInsightsCount: linkedInsights.length,
      linkedRecommendationsCount: linkedRecs.length,
      highlights,
      limitations,
    },
    achievementCheck: {
      eligible: verifiedTargetMet,
      reason: achievementReason,
      verifiedAtValue: currentValue,
      verifiedSampleCount,
    },
    suggestedAdjustment,
    priority,
    improvementDirection: explicitDirection,
    isNumeric: isNumericGoal,
    dateRangeStart: goal.dateRangeStart ?? null,
    dateRangeEnd: goal.dateRangeEnd ?? null,
    notes: goal.notes ?? null,
    dataSourceLabel,
    lastProgressAt: goal.lastProgressAt ?? lastProgressDate,
    remainingDifference: deltaFromTarget,
    intelligenceDiagnostics,
    achievedAt: goal.achievedAt ?? null,
    updatedAt: goal.updatedAt ?? null,
  };
}

export function evaluateAllGoalsProgress(options: {
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  category?: GoalCategory;
  status?: GoalStatus;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  datasetCache?: ScopedDatasetCache;
}): GoalEvaluationDTO[] {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolveDbPair(options);
  const ds = options.datasetCache ?? createScopedDatasetCache(db, options.athleteId, options.dataClass);

  const goals = [...ds.goals()]
    .sort((a, b) => {
      if (b.date !== a.date) return b.date < a.date ? -1 : 1;
      const ca = a.createdAt ?? '';
      const cb = b.createdAt ?? '';
      return cb < ca ? -1 : cb > ca ? 1 : 0;
    })
    .filter(g => {
      if (options.category && normalizeGoalCategory(g.category || g.domain) !== normalizeGoalCategory(options.category)) {
        return false;
      }
      if (options.status && g.goalStatus !== options.status) return false;
      return true;
    });

  return goals.map(g =>
    evaluateGoalProgress(g, {
      referenceDate: options.referenceDate,
      sqlite: options.sqlite,
      db,
      datasetCache: ds,
    })
  );
}

/**
 * Updates goal status with a strict verified-measurement gate whenever `goalStatus === 'achieved'`.
 * Never marks a goal achieved unless real post-start verified records satisfy the target.
 */
export function verifyAndUpdateGoalStatus(input: {
  goalId: string;
  athleteId: string;
  dataClass: DataClass;
  goalStatus: GoalStatus;
  expectedUpdatedAt?: string;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalEvaluationDTO {
  assertAnalyticsDataClass(input.dataClass);
  if (!['active', 'achieved', 'paused', 'abandoned'].includes(input.goalStatus)) {
    throw new ValidationAppError('Invalid goal status.');
  }
  const { db, sqlite } = resolveDbPair(input);

  const txUpdated = runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.id, input.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, input.dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .get();

    if (!existing) {
      throw new NotFoundAppError(`Goal '${input.goalId}' not found in active environment.`);
    }

    if (input.expectedUpdatedAt && existing.updatedAt !== input.expectedUpdatedAt) {
      throw new ConflictAppError(
        'Goal status was updated concurrently since you opened it. Refresh and retry.'
      );
    }

    const evaluation = evaluateGoalProgress(existing, {
      referenceDate: input.referenceDate,
      sqlite,
      db,
    });

    if (input.goalStatus === 'achieved' && !evaluation.achievementCheck.eligible) {
      throw new BusinessValidationError(evaluation.achievementCheck.reason);
    }

    const nowIso = new Date().toISOString();
    const whereCond = input.expectedUpdatedAt
      ? and(
          eq(schema.athleteGoals.id, existing.id),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, input.dataClass),
          eq(schema.athleteGoals.updatedAt, input.expectedUpdatedAt)
        )
      : and(
          eq(schema.athleteGoals.id, existing.id),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, input.dataClass)
        );

    const upd = db
      .update(schema.athleteGoals)
      .set({
        goalStatus: input.goalStatus,
        currentValue: evaluation.currentValue ?? existing.currentValue,
        progressStatus:
          input.goalStatus === 'achieved'
            ? 'achieved'
            : input.goalStatus === 'paused'
              ? 'paused'
              : input.goalStatus === 'abandoned'
                ? 'abandoned'
                : evaluation.progressStatus,
        achievedAt: input.goalStatus === 'achieved' ? nowIso : null,
        achievedEvidenceJson:
          input.goalStatus === 'achieved'
            ? JSON.stringify(evaluation.achievementCheck)
            : null,
        updatedAt: nowIso,
      })
      .where(whereCond)
      .run();

    if (upd.changes !== 1) {
      throw new ConflictAppError('Goal update conflicted with a concurrent modification.');
    }

    if (input.goalStatus !== existing.goalStatus) {
      db.insert(schema.goalProgressEntries)
        .values({
          id: crypto.randomUUID(),
          goalId: existing.id,
          athleteId: input.athleteId,
          recordedDate: todayIsoDate(input.referenceDate),
          entryType: 'status_note',
          value: evaluation.currentValue,
          unit: evaluation.unit,
          progressPercent: evaluation.progressPercent,
          dataSourceLabel: evaluation.dataSourceLabel,
          note:
            input.goalStatus === 'achieved'
              ? `Goal completed: ${evaluation.achievementCheck.reason}`
              : `Goal status changed to '${input.goalStatus}'.`,
          source: 'manual',
          dataClass: input.dataClass as 'REAL' | 'DEMO',
          measurementUnits: JSON.stringify({ metric_unit: evaluation.unit || 'domain_specific' }),
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }

    const updated = db
      .select()
      .from(schema.athleteGoals)
      .where(eq(schema.athleteGoals.id, existing.id))
      .get();
    if (!updated) {
      throw new DatabaseAppError('Failed to verify updated goal record.');
    }
    return updated;
  });

  return evaluateGoalProgress(txUpdated, {
    referenceDate: input.referenceDate,
    sqlite,
    db,
  });
}

// ─── Shared Goal Lifecycle, Progress History & Linking Services ─────────────

export function createGoalForScope(
  scope: { athleteId: string; dataClass: DataClass; defaultAthleteName?: string },
  rawInput: unknown,
  deps?: { sqlite?: Database.Database; db?: AnalyticsDb }
): { row: AthleteGoal; evaluation: GoalEvaluationDTO } {
  assertAnalyticsDataClass(scope.dataClass);
  const dataClass: 'REAL' | 'DEMO' = scope.dataClass;
  const validated = validateGoalInput(rawInput);
  if (!validated.success) {
    throw new ValidationAppError(validated.error, { fieldErrors: validated.fieldErrors });
  }
  const clean = validated.data;
  const { db, sqlite } = resolveDbPair(deps);
  const id = crypto.randomUUID();
  const nowIso = new Date().toISOString();
  const normalizedCat = normalizeGoalCategory(clean.resolvedCategory);
  const def = getGoalCategoryDefinition(normalizedCat);
  const isNumericGoal = clean.resolvedIsNumeric;
  const targetMetric = isNumericGoal ? clean.targetMetric || def.defaultMetric : clean.targetMetric || 'manual_milestone';
  const unit = isNumericGoal ? clean.unit || def.defaultUnit : 'qualitative';
  const improvementDirection: ImprovementDirection = !isNumericGoal
    ? 'qualitative'
    : clean.improvementDirection ?? def.defaultPolarity;
  const relevantMetrics =
    clean.relevantMetrics && clean.relevantMetrics.length > 0
      ? Array.from(new Set([targetMetric, ...clean.relevantMetrics]))
      : def.defaultRelevantMetrics;
  const customDataSourceLabel = clean.dataSourceLabel?.trim() || null;

  const goalStub: GoalLikeInput = {
    id,
    athleteId: scope.athleteId,
    date: clean.resolvedStartDate,
    startDate: clean.resolvedStartDate,
    title: clean.title,
    description: clean.description || null,
    domain: normalizedCat,
    category: normalizedCat,
    targetMetric,
    unit,
    baselineValue: isNumericGoal ? clean.baselineValue ?? null : null,
    targetValue: isNumericGoal ? clean.targetValue ?? null : null,
    currentValue: isNumericGoal ? clean.currentValue ?? null : null,
    targetDate: clean.targetDate || null,
    goalStatus: 'active',
    progressStatus: 'not_started',
    priority: clean.resolvedPriority,
    improvementDirection,
    isNumeric: isNumericGoal,
    dateRangeStart: clean.dateRangeStart || null,
    dateRangeEnd: clean.dateRangeEnd || null,
    dataSourceLabel: customDataSourceLabel,
    notes: clean.notes || null,
    lastProgressAt: null,
    relevantMetricsJson: JSON.stringify(relevantMetrics),
    achievedAt: null,
    achievedEvidenceJson: null,
    ballType: clean.ballType || null,
    pitchType: clean.pitchType || null,
    matchEnvironment: clean.matchEnvironment || null,
    format: clean.format || null,
    targetOvers: clean.targetOvers ?? null,
    source: 'manual',
    dataClass,
    measurementUnits: clean.measurementUnits || JSON.stringify({ metric_unit: unit }),
    recordStatus: 'active',
    externalId: null,
    sourceSyncedAt: null,
    sourceMetadata: null,
    recordedAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  return runWriteTransaction(sqlite, () => {
    const existingAthlete = db
      .select({ id: schema.athletes.id, dataClass: schema.athletes.dataClass })
      .from(schema.athletes)
      .where(eq(schema.athletes.id, scope.athleteId))
      .get();

    if (!existingAthlete) {
      db.insert(schema.athletes)
        .values({
          id: scope.athleteId,
          name: scope.defaultAthleteName || (dataClass === 'DEMO' ? 'Demo Athlete' : ''),
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    } else if (existingAthlete.dataClass !== dataClass) {
      throw new ConflictAppError(
        `Isolation error: athlete '${scope.athleteId}' belongs to '${existingAthlete.dataClass}'.`
      );
    }

    const duplicate = db
      .select({ id: schema.athleteGoals.id, title: schema.athleteGoals.title })
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.athleteId, scope.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.category, normalizedCat),
          eq(schema.athleteGoals.startDate, clean.resolvedStartDate),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .all()
      .find(g => g.title.trim().toLowerCase() === clean.title.trim().toLowerCase());

    if (duplicate) {
      throw new ConflictAppError(
        `An active '${normalizedCat}' goal titled '${clean.title}' starting ${clean.resolvedStartDate} already exists.`
      );
    }

    const resolvedBaseline = !isNumericGoal
      ? null
      : clean.baselineValue != null
        ? clean.baselineValue
        : resolveBaselineBeforeStart({
            athleteId: scope.athleteId,
            dataClass,
            category: normalizedCat,
            targetMetric,
            startDate: clean.dateRangeStart || clean.resolvedStartDate,
            goalStub,
            db,
          });

    db.insert(schema.athleteGoals)
      .values({
        id,
        athleteId: scope.athleteId,
        dataClass,
        date: clean.resolvedStartDate,
        startDate: clean.resolvedStartDate,
        title: clean.title,
        description: clean.description || null,
        domain: normalizedCat,
        category: normalizedCat,
        targetMetric,
        unit,
        baselineValue: resolvedBaseline,
        targetValue: isNumericGoal ? clean.targetValue ?? null : null,
        currentValue: isNumericGoal ? clean.currentValue ?? null : null,
        targetDate: clean.targetDate || null,
        goalStatus: 'active',
        progressStatus: 'not_started',
        priority: clean.resolvedPriority,
        improvementDirection,
        isNumeric: isNumericGoal,
        dateRangeStart: clean.dateRangeStart || null,
        dateRangeEnd: clean.dateRangeEnd || null,
        dataSourceLabel: customDataSourceLabel,
        notes: clean.notes || null,
        relevantMetricsJson: JSON.stringify(relevantMetrics),
        ballType: clean.ballType || null,
        pitchType: clean.pitchType || null,
        matchEnvironment: clean.matchEnvironment || null,
        format: clean.format || null,
        targetOvers: clean.targetOvers ?? null,
        measurementUnits: clean.measurementUnits || JSON.stringify({ metric_unit: unit }),
        source: 'manual',
        recordStatus: 'active',
        recordedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    if (isNumericGoal && clean.currentValue != null) {
      db.insert(schema.goalProgressEntries)
        .values({
          id: crypto.randomUUID(),
          goalId: id,
          athleteId: scope.athleteId,
          recordedDate: clean.resolvedStartDate,
          entryType: 'manual',
          value: clean.currentValue,
          unit,
          dataSourceLabel: 'Initial goal value',
          note: 'Initial value provided on goal creation.',
          dedupeKey: `init:${id}:${clean.resolvedStartDate}:${clean.currentValue}`,
          source: 'manual',
          dataClass,
          measurementUnits: JSON.stringify({ metric_unit: unit }),
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }

    const row = db
      .select()
      .from(schema.athleteGoals)
      .where(and(eq(schema.athleteGoals.id, id), eq(schema.athleteGoals.athleteId, scope.athleteId)))
      .get();
    if (!row) {
      throw new DatabaseAppError('Failed to verify newly created goal.');
    }

    const initialEval = evaluateGoalProgress(row, { db, sqlite });
    db.update(schema.athleteGoals)
      .set({
        progressStatus: initialEval.progressStatus,
        currentValue: initialEval.currentValue ?? row.currentValue,
        lastProgressAt: initialEval.lastProgressAt ?? row.lastProgressAt,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.athleteGoals.id, id))
      .run();

    const finalRow = db
      .select()
      .from(schema.athleteGoals)
      .where(and(eq(schema.athleteGoals.id, id), eq(schema.athleteGoals.athleteId, scope.athleteId)))
      .get()!;
    return {
      row: finalRow,
      evaluation: evaluateGoalProgress(finalRow, { db, sqlite }),
    };
  });
}

export function updateGoalDetailsForScope(input: {
  goalId: string;
  athleteId: string;
  dataClass: DataClass;
  patch: unknown;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalEvaluationDTO {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const validated = validateGoalUpdateInput(input.patch);
  if (!validated.success) {
    throw new ValidationAppError(validated.error, { fieldErrors: validated.fieldErrors });
  }
  const d = validated.data;
  const { db, sqlite } = resolveDbPair(input);

  const updatedRow = runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.id, input.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .get();
    if (!existing) {
      throw new NotFoundAppError(`Goal '${input.goalId}' not found in active environment.`);
    }

    const effectiveStart = d.startDate ?? existing.startDate ?? existing.date;
    const effectiveTargetDate = d.targetDate !== undefined ? d.targetDate : existing.targetDate;
    if (effectiveTargetDate && effectiveTargetDate < effectiveStart) {
      throw new ValidationAppError('Target date cannot be earlier than start date.', {
        fieldErrors: { targetDate: ['Target date must be on or after start date'] },
      });
    }

    const nextCategory = d.category ? normalizeGoalCategory(d.category) : normalizeGoalCategory(existing.category);
    const catDef = getGoalCategoryDefinition(nextCategory);
    const nextIsNumeric =
      d.isNumeric !== undefined ? d.isNumeric : Boolean(existing.isNumeric ?? true);
    const nextUnit = nextIsNumeric
      ? d.unit !== undefined
        ? d.unit || catDef.defaultUnit
        : existing.unit || catDef.defaultUnit
      : 'qualitative';
    const nextDirection = !nextIsNumeric
      ? 'qualitative'
      : d.improvementDirection ??
        existing.improvementDirection ??
        catDef.defaultPolarity;
    const nowIso = new Date().toISOString();

    db.update(schema.athleteGoals)
      .set({
        title: d.title ?? existing.title,
        description: d.description !== undefined ? d.description : existing.description,
        notes: d.notes !== undefined ? d.notes : existing.notes,
        domain: nextCategory,
        category: nextCategory,
        priority: d.priority ?? existing.priority ?? 'medium',
        improvementDirection: nextDirection,
        isNumeric: nextIsNumeric,
        targetMetric:
          d.targetMetric !== undefined
            ? d.targetMetric || catDef.defaultMetric
            : existing.targetMetric,
        unit: nextUnit,
        relevantMetricsJson: d.relevantMetrics
          ? JSON.stringify(d.relevantMetrics)
          : existing.relevantMetricsJson,
        baselineValue:
          d.baselineValue !== undefined ? d.baselineValue : existing.baselineValue,
        targetValue: nextIsNumeric
          ? d.targetValue !== undefined
            ? d.targetValue
            : existing.targetValue
          : null,
        date: effectiveStart,
        startDate: effectiveStart,
        targetDate: effectiveTargetDate,
        dateRangeStart:
          d.dateRangeStart !== undefined ? d.dateRangeStart : existing.dateRangeStart,
        dateRangeEnd: d.dateRangeEnd !== undefined ? d.dateRangeEnd : existing.dateRangeEnd,
        dataSourceLabel:
          d.dataSourceLabel !== undefined ? d.dataSourceLabel : existing.dataSourceLabel,
        ballType: d.ballType !== undefined ? d.ballType : existing.ballType,
        pitchType: d.pitchType !== undefined ? d.pitchType : existing.pitchType,
        matchEnvironment:
          d.matchEnvironment !== undefined ? d.matchEnvironment : existing.matchEnvironment,
        format: d.format !== undefined ? d.format : existing.format,
        targetOvers: d.targetOvers !== undefined ? d.targetOvers : existing.targetOvers,
        updatedAt: nowIso,
      })
      .where(eq(schema.athleteGoals.id, existing.id))
      .run();

    db.insert(schema.goalProgressEntries)
      .values({
        id: crypto.randomUUID(),
        goalId: existing.id,
        athleteId: input.athleteId,
        recordedDate: todayIsoDate(input.referenceDate),
        entryType: 'status_note',
        value: null,
        unit: nextUnit,
        dataSourceLabel: 'Goal definition updated',
        note: `Updated goal details (${d.title ?? existing.title}). Existing progress history preserved.`,
        source: 'manual',
        dataClass,
        measurementUnits: JSON.stringify({ metric_unit: nextUnit }),
        recordStatus: 'active',
        recordedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    return db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, existing.id)).get()!;
  });

  return evaluateGoalProgress(updatedRow, { referenceDate: input.referenceDate, db, sqlite });
}

export function logGoalProgressEntryForScope(input: {
  athleteId: string;
  dataClass: DataClass;
  payload: unknown;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalEvaluationDTO {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const validated = validateGoalProgressEntryInput(input.payload);
  if (!validated.success) {
    throw new ValidationAppError(validated.error, { fieldErrors: validated.fieldErrors });
  }
  const d = validated.data;
  const { db, sqlite } = resolveDbPair(input);

  const updatedRow = runWriteTransaction(sqlite, () => {
    const goal = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.id, d.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .get();
    if (!goal) {
      throw new NotFoundAppError(`Goal '${d.goalId}' not found in active environment.`);
    }

    const dedupeKey = `manual:${goal.id}:${d.recordedDate}:${d.entryType}:${d.value ?? 'null'}:${(d.note ?? '').trim().slice(0, 80)}`;
    const existingDuplicate = db
      .select({ id: schema.goalProgressEntries.id })
      .from(schema.goalProgressEntries)
      .where(
        and(
          eq(schema.goalProgressEntries.goalId, goal.id),
          eq(schema.goalProgressEntries.source, 'manual'),
          eq(schema.goalProgressEntries.dedupeKey, dedupeKey),
          eq(schema.goalProgressEntries.recordStatus, 'active')
        )
      )
      .get();
    if (existingDuplicate) {
      throw new ConflictAppError(
        `A matching progress entry for ${d.recordedDate} was already logged.`
      );
    }

    const nowIso = new Date().toISOString();
    const resolvedUnit = d.unit || goal.unit || 'domain_specific';
    const entryId = crypto.randomUUID();
    db.insert(schema.goalProgressEntries)
      .values({
        id: entryId,
        goalId: goal.id,
        athleteId: input.athleteId,
        recordedDate: d.recordedDate,
        entryType: d.entryType,
        value: d.value ?? null,
        unit: resolvedUnit,
        dataSourceLabel:
          d.dataSourceLabel?.trim() ||
          (d.value != null ? 'Manual progress check-in' : 'Qualitative milestone check-in'),
        note: d.note?.trim() || null,
        dedupeKey,
        source: 'manual',
        dataClass,
        measurementUnits: JSON.stringify({ metric_unit: resolvedUnit }),
        recordStatus: 'active',
        recordedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const evaluated = evaluateGoalProgress(goal, { referenceDate: input.referenceDate, db, sqlite });
    if (evaluated.progressPercent != null) {
      db.update(schema.goalProgressEntries)
        .set({ progressPercent: evaluated.progressPercent, updatedAt: nowIso })
        .where(eq(schema.goalProgressEntries.id, entryId))
        .run();
    }

    db.update(schema.athleteGoals)
      .set({
        currentValue: evaluated.currentValue ?? d.value ?? goal.currentValue,
        progressStatus: evaluated.progressStatus,
        lastProgressAt: d.recordedDate,
        updatedAt: nowIso,
      })
      .where(eq(schema.athleteGoals.id, goal.id))
      .run();

    return db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, goal.id)).get()!;
  });

  return evaluateGoalProgress(updatedRow, { referenceDate: input.referenceDate, db, sqlite });
}

export function refreshGoalProgressForScope(input: {
  goalId: string;
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalEvaluationDTO {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);

  const refreshedRow = runWriteTransaction(sqlite, () => {
    const goal = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.id, input.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .get();
    if (!goal) {
      throw new NotFoundAppError(`Goal '${input.goalId}' not found in active environment.`);
    }

    const evaluated = evaluateGoalProgress(goal, { referenceDate: input.referenceDate, db, sqlite });
    const nowIso = new Date().toISOString();
    const today = todayIsoDate(input.referenceDate);

    if (evaluated.currentValue != null && evaluated.verifiedSampleCount > 0) {
      const dedupeKey = `telemetry:${goal.id}:${today}:${evaluated.currentValue}`;
      const existingSnap = db
        .select({ id: schema.goalProgressEntries.id })
        .from(schema.goalProgressEntries)
        .where(
          and(
            eq(schema.goalProgressEntries.goalId, goal.id),
            eq(schema.goalProgressEntries.source, 'system'),
            eq(schema.goalProgressEntries.dedupeKey, dedupeKey),
            eq(schema.goalProgressEntries.recordStatus, 'active')
          )
        )
        .get();

      if (!existingSnap) {
        db.insert(schema.goalProgressEntries)
          .values({
            id: crypto.randomUUID(),
            goalId: goal.id,
            athleteId: input.athleteId,
            recordedDate: today,
            entryType: 'telemetry',
            value: evaluated.currentValue,
            unit: evaluated.unit,
            progressPercent: evaluated.progressPercent,
            dataSourceLabel: evaluated.dataSourceLabel,
            note: `Verified refresh across ${evaluated.verifiedSampleCount} record(s).`,
            dedupeKey,
            source: 'system',
            dataClass,
            measurementUnits: JSON.stringify({ metric_unit: evaluated.unit || 'domain_specific' }),
            recordStatus: 'active',
            recordedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }
    }

    db.update(schema.athleteGoals)
      .set({
        currentValue: evaluated.currentValue ?? goal.currentValue,
        progressStatus: evaluated.progressStatus,
        lastProgressAt: evaluated.lastProgressAt ?? today,
        updatedAt: nowIso,
      })
      .where(eq(schema.athleteGoals.id, goal.id))
      .run();

    return db.select().from(schema.athleteGoals).where(eq(schema.athleteGoals.id, goal.id)).get()!;
  });

  return evaluateGoalProgress(refreshedRow, { referenceDate: input.referenceDate, db, sqlite });
}

export function toggleGoalLinkForScope(input: {
  athleteId: string;
  dataClass: DataClass;
  payload: unknown;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalEvaluationDTO {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const validated = validateGoalLinkInput(input.payload);
  if (!validated.success) {
    throw new ValidationAppError(validated.error, { fieldErrors: validated.fieldErrors });
  }
  const d = validated.data;
  const { db, sqlite } = resolveDbPair(input);

  const updatedRow = runWriteTransaction(sqlite, () => {
    const goal = db
      .select()
      .from(schema.athleteGoals)
      .where(
        and(
          eq(schema.athleteGoals.id, d.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .get();
    if (!goal) {
      throw new NotFoundAppError(`Goal '${d.goalId}' not found in active environment.`);
    }

    const nowIso = new Date().toISOString();
    if (d.targetType === 'session') {
      const sess = db
        .select()
        .from(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.id, d.targetId),
            eq(schema.activitySessions.athleteId, input.athleteId),
            eq(schema.activitySessions.dataClass, dataClass),
            eq(schema.activitySessions.recordStatus, 'active')
          )
        )
        .get();
      if (!sess) {
        throw new NotFoundAppError(`Training session '${d.targetId}' not found for athlete scope.`);
      }

      if (d.action === 'unlink') {
        db.delete(schema.goalActivityLinks)
          .where(
            and(
              eq(schema.goalActivityLinks.goalId, goal.id),
              eq(schema.goalActivityLinks.sessionId, sess.id),
              eq(schema.goalActivityLinks.athleteId, input.athleteId)
            )
          )
          .run();
        db.update(schema.cricketSkillTraining)
          .set({ goalId: null, updatedAt: nowIso })
          .where(
            and(
              eq(schema.cricketSkillTraining.sessionId, sess.id),
              eq(schema.cricketSkillTraining.goalId, goal.id)
            )
          )
          .run();
        db.update(schema.physicalTraining)
          .set({ goalId: null, updatedAt: nowIso })
          .where(
            and(
              eq(schema.physicalTraining.sessionId, sess.id),
              eq(schema.physicalTraining.goalId, goal.id)
            )
          )
          .run();
      } else {
        const exists = db
          .select({ id: schema.goalActivityLinks.id })
          .from(schema.goalActivityLinks)
          .where(
            and(
              eq(schema.goalActivityLinks.goalId, goal.id),
              eq(schema.goalActivityLinks.sessionId, sess.id),
              eq(schema.goalActivityLinks.recordStatus, 'active')
            )
          )
          .get();
        if (!exists) {
          db.insert(schema.goalActivityLinks)
            .values({
              id: crypto.randomUUID(),
              goalId: goal.id,
              sessionId: sess.id,
              athleteId: input.athleteId,
              linkRole: 'manual',
              contributionNote: d.contributionNote ?? null,
              source: 'manual',
              dataClass,
              recordedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }
      }
    } else {
      const match = db
        .select()
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.id, d.targetId),
            eq(schema.matches.athleteId, input.athleteId),
            eq(schema.matches.dataClass, dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .get();
      if (!match) {
        throw new NotFoundAppError(`Match '${d.targetId}' not found for athlete scope.`);
      }

      if (d.action === 'unlink') {
        db.delete(schema.goalMatchLinks)
          .where(
            and(
              eq(schema.goalMatchLinks.goalId, goal.id),
              eq(schema.goalMatchLinks.matchId, match.id),
              eq(schema.goalMatchLinks.athleteId, input.athleteId)
            )
          )
          .run();
      } else {
        const exists = db
          .select({ id: schema.goalMatchLinks.id })
          .from(schema.goalMatchLinks)
          .where(
            and(
              eq(schema.goalMatchLinks.goalId, goal.id),
              eq(schema.goalMatchLinks.matchId, match.id),
              eq(schema.goalMatchLinks.recordStatus, 'active')
            )
          )
          .get();
        if (!exists) {
          db.insert(schema.goalMatchLinks)
            .values({
              id: crypto.randomUUID(),
              goalId: goal.id,
              matchId: match.id,
              athleteId: input.athleteId,
              linkRole: 'manual',
              contributionNote: d.contributionNote ?? null,
              source: 'manual',
              dataClass,
              recordedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }
      }
    }

    return goal;
  });

  return evaluateGoalProgress(updatedRow, { referenceDate: input.referenceDate, db, sqlite });
}

export function getGoalDetailForScope(input: {
  goalId: string;
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): GoalDetailBundleDTO | null {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const ds = createScopedDatasetCache(db, input.athleteId, dataClass);

  const row = ds.goals().find(g => g.id === input.goalId);
  if (!row) return null;

  const evaluated = evaluateGoalProgress(row, {
    referenceDate: input.referenceDate,
    sqlite,
    db,
    datasetCache: ds,
  });

  const detailSupplements = ds.goalSupplements(row.id);
  const extraSessionLinks = detailSupplements.sessionIds;
  const fkSessionLinks = new Set([
    ...ds.cricketSkillTraining().filter(r => r.goalId === row.id).map(r => r.sessionId).filter((x): x is string => Boolean(x)),
    ...ds.physicalTraining().filter(r => r.goalId === row.id).map(r => r.sessionId).filter((x): x is string => Boolean(x)),
  ]);

  const extraMatchLinks = detailSupplements.matchIds;

  const availableSessions: SelectableGoalSessionOption[] = [...ds.activitySessions()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30)
    .map(s => ({
      id: s.id,
      date: s.date,
      activityType: s.activityType,
      durationMinutes: s.durationMinutes,
      trainingDomain: s.trainingDomain,
      linked: extraSessionLinks.has(s.id) || fkSessionLinks.has(s.id),
    }));

  const availableMatches: SelectableGoalMatchOption[] = [...ds.matches()]
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 30)
    .map(m => ({
      id: m.id,
      date: m.date,
      opponent: m.opponent,
      format: m.format,
      result: m.result,
      linked: extraMatchLinks.has(m.id),
    }));

  return {
    goal: evaluated,
    availableSessions,
    availableMatches,
  };
}

export function archiveGoalForScope(input: {
  goalId: string;
  athleteId: string;
  dataClass: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): void {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  runWriteTransaction(sqlite, () => {
    const upd = db
      .update(schema.athleteGoals)
      .set({ recordStatus: 'archived', updatedAt: new Date().toISOString() })
      .where(
        and(
          eq(schema.athleteGoals.id, input.goalId),
          eq(schema.athleteGoals.athleteId, input.athleteId),
          eq(schema.athleteGoals.dataClass, dataClass),
          eq(schema.athleteGoals.recordStatus, 'active')
        )
      )
      .run();
    if (upd.changes !== 1) {
      throw new NotFoundAppError(`Goal '${input.goalId}' not found in active environment.`);
    }
  });
}
