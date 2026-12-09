'use server';

import { getDb, schema } from '@/lib/db';
import { asc, eq, desc, and, gte, inArray, lte, sql } from 'drizzle-orm';
import { NotFoundAppError } from '@/lib/errors/categories';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getAthlete } from './profile';
import { getActiveScope } from '@/lib/environment';
import { toAthleteProfileView, type AthleteProfileView } from '@/services/onboarding/onboarding-service';
import { analyzeMatchPerformance, type PerformanceAnalysis } from '@/engines/performance-analysis';
import { calculateTrainingLoad, type TrainingLoadResult } from '@/engines/training-load';
import { calculateAggregatedBatting, calculateAggregatedBowling, calculateAggregatedFielding, oversToBalls } from '@/engines/cricket-metrics';
import { buildContextLabel, extractMatchContext } from '@/engines/contextual-baseline';
import { computeBaseline, type BaselineResult } from '@/engines/personal-baseline';
import { listStructuredRecommendations } from '@/services/intelligence/recommendation-engine';
import {
  parseStoredPersonalizationState,
  type DashboardEmphasisPreference,
  type ExplanationDetailPreference,
  type ReportRangePreference,
} from '@/services/personalization';
import type { ActionResult } from '@/types';

function computeRecoveryScoreFromRecord(rec: {
  energy: number | null;
  fatigue: number | null;
  soreness: number | null;
  stress: number | null;
}): number | null {
  const parts: number[] = [];
  if (rec.energy != null) parts.push(rec.energy * 10);
  if (rec.fatigue != null) parts.push((10 - rec.fatigue) * 10);
  if (rec.soreness != null) parts.push((10 - rec.soreness) * 10);
  if (rec.stress != null) parts.push((10 - rec.stress) * 10);
  return parts.length > 0
    ? Number((parts.reduce((a, b) => a + b, 0) / parts.length).toFixed(1))
    : null;
}

export async function getMatchAnalysis(matchId: string): Promise<ActionResult<PerformanceAnalysis>> {
  try {
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) {
      throw new NotFoundAppError('No athlete profile found.');
    }
    const analysis = await analyzeMatchPerformance(matchId, athlete.id, scope.dataClass);
    return { success: true, data: analysis };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getMatchAnalysis',
      fallbackMessage: 'Failed to analyze match performance.',
    });
  }
}

export async function getTrainingLoadData(): Promise<ActionResult<TrainingLoadResult>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: calculateTrainingLoad([]) };
    const sessions = db.select().from(schema.activitySessions)
      .where(and(
        eq(schema.activitySessions.athleteId, athlete.id),
        eq(schema.activitySessions.dataClass, scope.dataClass),
        eq(schema.activitySessions.recordStatus, 'active')
      ))
      .all();
    const result = calculateTrainingLoad(sessions);
    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getTrainingLoadData',
      fallbackMessage: 'Failed to calculate training load.',
    });
  }
}

export interface DashboardData {
  // Athlete context & onboarding state
  athleteProfile: AthleteProfileView | null;
  isDemoMode: boolean;
  // Cricket performance
  battingStats: ReturnType<typeof calculateAggregatedBatting>;
  bowlingStats: ReturnType<typeof calculateAggregatedBowling>;
  fieldingStats: ReturnType<typeof calculateAggregatedFielding>;
  // Training load
  trainingLoad: TrainingLoadResult;
  // Recent wellness
  latestSleep: { durationHours: number; quality: number | null; date: string } | null;
  latestRecovery: { energy: number | null; fatigue: number | null; soreness: number | null; stress: number | null; score: number | null; date: string } | null;
  // Sleep baseline
  sleepBaseline: BaselineResult | null;
  sleepDeviation: { current: number; percentDeviation: number } | null;
  // Recent insights
  recentInsights: typeof schema.insights.$inferSelect[];
  // Counts
  matchCount: number;
  sessionCount: number;
  sleepCount: number;
  recoveryCount: number;
  nutritionCount: number;
  insightCount: number;
  goalCount: number;
  // Sparkline series (chronological, oldest→newest)
  sparklineBattingSR: { date: string; sr: number }[];
  sparklineBowlingEcon: { date: string; econ: number }[];
  sparklineLoad7d: { date: string; load: number }[];
  distinctCricketContexts?: Array<{ label: string; count: number }>;
  hasMixedCricketContexts?: boolean;
  topPriorityRecommendation?: {
    id: string;
    title: string;
    priorityTier: string;
    eligibilityStatus: string;
    suggestedAction: string;
    goalTitle: string | null;
    monitoringMetric: string | null;
  } | null;
  activeRecommendationsCount?: number;
  personalizationSummary?: {
    emphasis: DashboardEmphasisPreference;
    detail: ExplanationDetailPreference;
    targetRole: string | null;
    preferredReportRange: ReportRangePreference;
    preferredMatchFormat: string;
    facilityAccessNote: string | null;
  } | null;
}

export async function getDashboardData(): Promise<ActionResult<DashboardData>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    const isDemoMode = scope.dataClass === 'DEMO';

    // No athlete yet — return all-empty dashboard
    if (!athlete) {
      return {
        success: true,
        data: {
          athleteProfile: null,
          isDemoMode,
          battingStats: calculateAggregatedBatting([]),
          bowlingStats: calculateAggregatedBowling([]),
          fieldingStats: calculateAggregatedFielding([]),
          trainingLoad: calculateTrainingLoad([]),
          latestSleep: null,
          latestRecovery: null,
          sleepBaseline: null,
          sleepDeviation: null,
          recentInsights: [],
          matchCount: 0,
          sessionCount: 0,
          sleepCount: 0,
          recoveryCount: 0,
          nutritionCount: 0,
          insightCount: 0,
          goalCount: 0,
          sparklineBattingSR: [],
          sparklineBowlingEcon: [],
          sparklineLoad7d: [],
          distinctCricketContexts: [],
          hasMixedCricketContexts: false,
          topPriorityRecommendation: null,
          activeRecommendationsCount: 0,
          personalizationSummary: {
            emphasis: 'auto',
            detail: 'practical',
            targetRole: null as string | null,
            preferredReportRange: '30',
            preferredMatchFormat: '',
            facilityAccessNote: null as string | null,
          },
        },
      };
    }

    const athleteProfile = toAthleteProfileView(athlete);
    const storedPersonalization = parseStoredPersonalizationState(athlete);

    // Cricket stats (strictly filtered by active dataClass and sorted chronologically by match date)
    const activeMatchesAsc = db.select().from(schema.matches)
      .where(and(
        eq(schema.matches.athleteId, athlete.id),
        eq(schema.matches.dataClass, scope.dataClass),
        eq(schema.matches.recordStatus, 'active')
      ))
      .orderBy(asc(schema.matches.date), asc(schema.matches.recordedAt))
      .all();
    const matchOrder = new Map(activeMatchesAsc.map((m, idx) => [m.id, idx]));

    const allBatting = db.select().from(schema.battingPerformances)
      .where(and(
        eq(schema.battingPerformances.athleteId, athlete.id),
        eq(schema.battingPerformances.dataClass, scope.dataClass),
        eq(schema.battingPerformances.recordStatus, 'active')
      ))
      .all()
      .filter(b => matchOrder.has(b.matchId))
      .sort((a, b) => (matchOrder.get(a.matchId) ?? 0) - (matchOrder.get(b.matchId) ?? 0));
    const allBowling = db.select().from(schema.bowlingPerformances)
      .where(and(
        eq(schema.bowlingPerformances.athleteId, athlete.id),
        eq(schema.bowlingPerformances.dataClass, scope.dataClass),
        eq(schema.bowlingPerformances.recordStatus, 'active')
      ))
      .all()
      .filter(b => matchOrder.has(b.matchId))
      .sort((a, b) => (matchOrder.get(a.matchId) ?? 0) - (matchOrder.get(b.matchId) ?? 0));
    const allFielding = db.select().from(schema.fieldingPerformances)
      .where(and(
        eq(schema.fieldingPerformances.athleteId, athlete.id),
        eq(schema.fieldingPerformances.dataClass, scope.dataClass),
        eq(schema.fieldingPerformances.recordStatus, 'active')
      ))
      .all()
      .filter(f => matchOrder.has(f.matchId));
    const allSessions = db.select().from(schema.activitySessions)
      .where(and(
        eq(schema.activitySessions.athleteId, athlete.id),
        eq(schema.activitySessions.dataClass, scope.dataClass),
        eq(schema.activitySessions.recordStatus, 'active')
      )).all();

    const battingStats = calculateAggregatedBatting(allBatting);
    const bowlingStats = calculateAggregatedBowling(allBowling);
    const fieldingStats = calculateAggregatedFielding(allFielding);
    const trainingLoad = calculateTrainingLoad(allSessions);

    // Recent sleep
    const sleepRecs = db.select().from(schema.sleepRecords)
      .where(and(
        eq(schema.sleepRecords.athleteId, athlete.id),
        eq(schema.sleepRecords.dataClass, scope.dataClass),
        eq(schema.sleepRecords.recordStatus, 'active')
      ))
      .orderBy(desc(schema.sleepRecords.date))
      .all();
    const latestSleep = sleepRecs.length > 0
      ? { durationHours: sleepRecs[0].durationHours, quality: sleepRecs[0].quality, date: sleepRecs[0].date }
      : null;

    // Sleep baseline
    const sleepDurations = sleepRecs.map(s => s.durationHours);
    const sleepBaseline = sleepDurations.length >= 3 ? computeBaseline(sleepDurations, 'sleep_duration', '28d') : null;
    const sleepDeviation = latestSleep && sleepBaseline && sleepBaseline.sampleCount > 0
      ? { current: latestSleep.durationHours, percentDeviation: Number((((latestSleep.durationHours - sleepBaseline.mean) / sleepBaseline.mean) * 100).toFixed(1)) }
      : null;

    // Recent recovery
    const recoveryRecs = db.select().from(schema.recoveryRecords)
      .where(and(
        eq(schema.recoveryRecords.athleteId, athlete.id),
        eq(schema.recoveryRecords.dataClass, scope.dataClass),
        eq(schema.recoveryRecords.recordStatus, 'active')
      ))
      .orderBy(desc(schema.recoveryRecords.date))
      .all();
    const latestRecovery = recoveryRecs.length > 0
      ? {
          energy: recoveryRecs[0].energy,
          fatigue: recoveryRecs[0].fatigue,
          soreness: recoveryRecs[0].soreness,
          stress: recoveryRecs[0].stress,
          score: computeRecoveryScoreFromRecord(recoveryRecs[0]),
          date: recoveryRecs[0].date,
        }
      : null;

    // Recent insights
    const recentInsights = db.select().from(schema.insights)
      .where(and(
        eq(schema.insights.athleteId, athlete.id),
        eq(schema.insights.dataClass, scope.dataClass),
        eq(schema.insights.recordStatus, 'active')
      ))
      .orderBy(desc(schema.insights.date))
      .limit(3)
      .all();

    // Counts
    const matchCount = activeMatchesAsc.length;
    const sleepCount = sleepRecs.length;
    const recoveryCount = recoveryRecs.length;
    const nutritionCount = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(schema.nutritionRecords)
        .where(
          and(
            eq(schema.nutritionRecords.athleteId, athlete.id),
            eq(schema.nutritionRecords.dataClass, scope.dataClass),
            eq(schema.nutritionRecords.recordStatus, 'active')
          )
        )
        .get()?.c ?? 0
    );
    const insightCount = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(schema.insights)
        .where(
          and(
            eq(schema.insights.athleteId, athlete.id),
            eq(schema.insights.dataClass, scope.dataClass),
            eq(schema.insights.recordStatus, 'active')
          )
        )
        .get()?.c ?? 0
    );
    const goalCount = Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(schema.athleteGoals)
        .where(
          and(
            eq(schema.athleteGoals.athleteId, athlete.id),
            eq(schema.athleteGoals.dataClass, scope.dataClass),
            eq(schema.athleteGoals.recordStatus, 'active')
          )
        )
        .get()?.c ?? 0
    );

    // Sparklines — batting SR & bowling Econ per match (last 7, chronological), reusing fetched maps (zero N+1 queries)
    const battingByMatchId = new Map(allBatting.map(b => [b.matchId, b]));
    const bowlingByMatchId = new Map(allBowling.map(b => [b.matchId, b]));
    const matchesForSparkline = [...activeMatchesAsc].reverse().slice(0, 7);
    const sparklineBattingSR: { date: string; sr: number }[] = [];
    const sparklineBowlingEcon: { date: string; econ: number }[] = [];
    for (const m of [...matchesForSparkline].reverse()) {
      const bat = battingByMatchId.get(m.id);
      if (bat && bat.balls > 0 && bat.dismissal !== 'Did Not Bat') {
        sparklineBattingSR.push({ date: m.date, sr: Number(((bat.runs / bat.balls) * 100).toFixed(1)) });
      }
      const bowl = bowlingByMatchId.get(m.id);
      const bowlBalls = bowl ? oversToBalls(bowl.overs) : 0;
      if (bowl && bowlBalls > 0) {
        sparklineBowlingEcon.push({ date: m.date, econ: Number((bowl.runsConceded / (bowlBalls / 6)).toFixed(2)) });
      }
    }

    // Sparklines — 7d training load over last 6 data points
    const sparklineLoad7d: { date: string; load: number }[] = [];
    const todayNow = new Date();
    for (let i = 5; i >= 0; i--) {
      const refDate = new Date(Date.UTC(todayNow.getUTCFullYear(), todayNow.getUTCMonth(), todayNow.getUTCDate() - i * 7));
      const refStr = refDate.toISOString().split('T')[0];
      const snapshot = calculateTrainingLoad(allSessions, refStr);
      sparklineLoad7d.push({ date: refStr, load: snapshot.load7d });
    }

    const latestRecs = listStructuredRecommendations({
      athleteId: athlete.id,
      dataClass: scope.dataClass,
      limit: 8,
    }).filter(r => r.status !== 'dismissed' && r.status !== 'completed');
    const topRec = latestRecs[0] ?? null;

    const contextCountMap = new Map<string, number>();
    for (const m of activeMatchesAsc) {
      const label = buildContextLabel(extractMatchContext(m));
      contextCountMap.set(label, (contextCountMap.get(label) ?? 0) + 1);
    }
    const distinctCricketContexts = [...contextCountMap.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([label, count]) => ({ label, count }));
    const hasMixedCricketContexts = distinctCricketContexts.length > 1;

    return {
      success: true,
      data: {
        athleteProfile,
        isDemoMode,
        battingStats,
        bowlingStats,
        fieldingStats,
        trainingLoad,
        latestSleep,
        latestRecovery,
        sleepBaseline,
        sleepDeviation,
        recentInsights,
        matchCount,
        sessionCount: allSessions.length,
        sleepCount,
        recoveryCount,
        nutritionCount,
        insightCount,
        goalCount,
        sparklineBattingSR,
        sparklineBowlingEcon,
        sparklineLoad7d,
        distinctCricketContexts,
        hasMixedCricketContexts,
        topPriorityRecommendation: topRec
          ? {
              id: topRec.id,
              title: topRec.title,
              priorityTier: topRec.decisionSupport?.priorityTier ?? 'medium',
              eligibilityStatus: topRec.decisionSupport?.eligibilityStatus ?? 'ELIGIBLE_WITH_LIMITATIONS',
              suggestedAction: topRec.suggestedAction,
              goalTitle: topRec.relevantGoal?.title ?? null,
              monitoringMetric: topRec.monitoringMetric,
            }
          : null,
        activeRecommendationsCount: latestRecs.length,
        personalizationSummary: {
          emphasis: storedPersonalization.explicitPreferences.product.preferredDashboardEmphasis,
          detail: storedPersonalization.explicitPreferences.intelligence.explanationDetail,
          targetRole: storedPersonalization.explicitPreferences.development.targetRole,
          preferredReportRange: storedPersonalization.explicitPreferences.product.preferredReportRange,
          preferredMatchFormat: storedPersonalization.explicitPreferences.product.preferredMatchFormat,
          facilityAccessNote: storedPersonalization.explicitPreferences.development.facilityAccessNote,
        },
      },
    };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getDashboardData',
      fallbackMessage: 'Failed to load dashboard data.',
    });
  }
}

// ─── Timeline ───────────────────────────────────────────────────────────────

export interface TimelineEntry {
  type: 'match' | 'training' | 'sleep' | 'recovery' | 'nutrition' | 'insight';
  date: string;
  time?: string;
  data: Record<string, unknown>;
}

export async function getTimelineData(): Promise<ActionResult<TimelineEntry[]>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: [] };
    const entries: TimelineEntry[] = [];

    // Matches (batched child lookups + pruned column projections to prevent 2N queries and metadata bloat)
    const matchList = db
      .select({
        id: schema.matches.id,
        date: schema.matches.date,
        opponent: schema.matches.opponent,
        ownTeamName: schema.matches.ownTeamName,
        format: schema.matches.format,
      })
      .from(schema.matches)
      .where(and(
        eq(schema.matches.athleteId, athlete.id),
        eq(schema.matches.dataClass, scope.dataClass),
        eq(schema.matches.recordStatus, 'active')
      )).all();
    if (matchList.length > 0) {
      const allBatting = db
        .select({
          matchId: schema.battingPerformances.matchId,
          runs: schema.battingPerformances.runs,
          balls: schema.battingPerformances.balls,
          dismissal: schema.battingPerformances.dismissal,
        })
        .from(schema.battingPerformances)
        .where(and(
          eq(schema.battingPerformances.athleteId, athlete.id),
          eq(schema.battingPerformances.dataClass, scope.dataClass),
          eq(schema.battingPerformances.recordStatus, 'active')
        )).all();
      const battingByMatchId = new Map(allBatting.map(b => [b.matchId, b]));

      for (const match of matchList) {
        entries.push({
          type: 'match',
          date: match.date,
          data: {
            match,
            batting: battingByMatchId.get(match.id),
          },
        });
      }
    }

    // Training (projected columns)
    const sessions = db
      .select({
        id: schema.activitySessions.id,
        date: schema.activitySessions.date,
        startTime: schema.activitySessions.startTime,
        activityType: schema.activitySessions.activityType,
        durationMinutes: schema.activitySessions.durationMinutes,
        rpe: schema.activitySessions.rpe,
      })
      .from(schema.activitySessions)
      .where(and(
        eq(schema.activitySessions.athleteId, athlete.id),
        eq(schema.activitySessions.dataClass, scope.dataClass),
        eq(schema.activitySessions.recordStatus, 'active')
      )).all();
    for (const session of sessions) {
      entries.push({
        type: 'training',
        date: session.date,
        time: session.startTime || undefined,
        data: { session, sessionLoad: session.rpe != null ? session.durationMinutes * session.rpe : null },
      });
    }

    // Sleep (projected columns)
    const sleepRecs = db
      .select({
        id: schema.sleepRecords.id,
        date: schema.sleepRecords.date,
        wakeTime: schema.sleepRecords.wakeTime,
        durationHours: schema.sleepRecords.durationHours,
        quality: schema.sleepRecords.quality,
      })
      .from(schema.sleepRecords)
      .where(and(
        eq(schema.sleepRecords.athleteId, athlete.id),
        eq(schema.sleepRecords.dataClass, scope.dataClass),
        eq(schema.sleepRecords.recordStatus, 'active')
      )).all();
    for (const rec of sleepRecs) {
      entries.push({
        type: 'sleep',
        date: rec.date,
        time: rec.wakeTime || undefined,
        data: { sleep: rec },
      });
    }

    // Recovery (projected columns)
    const recoveryRecs = db
      .select({
        id: schema.recoveryRecords.id,
        date: schema.recoveryRecords.date,
        energy: schema.recoveryRecords.energy,
        fatigue: schema.recoveryRecords.fatigue,
        soreness: schema.recoveryRecords.soreness,
        stress: schema.recoveryRecords.stress,
      })
      .from(schema.recoveryRecords)
      .where(and(
        eq(schema.recoveryRecords.athleteId, athlete.id),
        eq(schema.recoveryRecords.dataClass, scope.dataClass),
        eq(schema.recoveryRecords.recordStatus, 'active')
      )).all();
    for (const rec of recoveryRecs) {
      entries.push({
        type: 'recovery',
        date: rec.date,
        data: { recovery: rec, score: computeRecoveryScoreFromRecord(rec) },
      });
    }

    // Sort by date descending
    entries.sort((a, b) => b.date.localeCompare(a.date));

    return { success: true, data: entries };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getTimelineData',
      fallbackMessage: 'Failed to load timeline.',
    });
  }
}

// ─── Insights ───────────────────────────────────────────────────────────────

export interface InsightWithMatch {
  insight: typeof schema.insights.$inferSelect;
  matchOpponent?: string | null;
  matchDate?: string | null;
  matchFormat?: string | null;
}

export async function getAllInsights(): Promise<ActionResult<InsightWithMatch[]>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: [] };

    const allInsights = db.select().from(schema.insights)
      .where(and(
        eq(schema.insights.athleteId, athlete.id),
        eq(schema.insights.dataClass, scope.dataClass),
        eq(schema.insights.recordStatus, 'active')
      ))
      .orderBy(desc(schema.insights.date))
      .all();

    const matchIds = Array.from(
      new Set(allInsights.map(i => i.matchId).filter((id): id is string => Boolean(id)))
    );
    const matchMap = new Map<string, { opponent: string | null; date: string; format: string }>();
    if (matchIds.length > 0) {
      const linkedMatches = db
        .select({
          id: schema.matches.id,
          opponent: schema.matches.opponent,
          date: schema.matches.date,
          format: schema.matches.format,
        })
        .from(schema.matches)
        .where(
          and(
            inArray(schema.matches.id, matchIds),
            eq(schema.matches.athleteId, athlete.id),
            eq(schema.matches.dataClass, scope.dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .all();
      for (const m of linkedMatches) {
        matchMap.set(m.id, { opponent: m.opponent ?? null, date: m.date, format: m.format });
      }
    }

    const result: InsightWithMatch[] = allInsights.map(insight => {
      const linked = insight.matchId ? matchMap.get(insight.matchId) : undefined;
      return {
        insight,
        matchOpponent: linked?.opponent ?? null,
        matchDate: linked?.date ?? null,
        matchFormat: linked?.format ?? null,
      };
    });

    return { success: true, data: result };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getAllInsights',
      fallbackMessage: 'Failed to load insights.',
    });
  }
}

export async function getInsightForMatch(matchId: string): Promise<ActionResult<typeof schema.insights.$inferSelect | null>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    if (!athlete) return { success: true, data: null };

    const insight = db.select().from(schema.insights)
      .where(and(
        eq(schema.insights.matchId, matchId),
        eq(schema.insights.athleteId, athlete.id),
        eq(schema.insights.dataClass, scope.dataClass),
        eq(schema.insights.recordStatus, 'active')
      ))
      .orderBy(desc(schema.insights.createdAt))
      .get();

    return { success: true, data: insight ?? null };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getInsightForMatch',
      fallbackMessage: 'Failed to load insight.',
    });
  }
}

// ─── Weekly Report ───────────────────────────────────────────────────────────

export interface WeekWindow {
  label: string;
  startDate: string;
  endDate: string;
  matches: number;
  trainingSessions: number;
  avgSleep: number | null;
  avgRecoveryScore: number | null;
  avgEnergy: number | null;
  avgBattingSR: number | null;
  avgBowlingEcon: number | null;
  trainingLoad: number | null;
}

export interface WeeklyReportData {
  thisWeek: WeekWindow;
  lastWeek: WeekWindow;
  currentLoad: TrainingLoadResult;
  insights: typeof schema.insights.$inferSelect[];
}

function getWeekDates(weeksAgo: number): { startDate: string; endDate: string } {
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - weeksAgo * 7));
  const start = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate() - 6));
  return {
    startDate: start.toISOString().split('T')[0],
    endDate: end.toISOString().split('T')[0],
  };
}

function avgOrNull(values: number[]): number | null {
  if (values.length === 0) return null;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(1));
}

function computeWindowSummary(params: {
  label: string;
  startDate: string;
  endDate: string;
  matches: (typeof schema.matches.$inferSelect)[];
  sessions: (typeof schema.activitySessions.$inferSelect)[];
  sleepRecs: (typeof schema.sleepRecords.$inferSelect)[];
  recoveryRecs: (typeof schema.recoveryRecords.$inferSelect)[];
  battingByMatchId: Map<string, typeof schema.battingPerformances.$inferSelect>;
  bowlingByMatchId: Map<string, typeof schema.bowlingPerformances.$inferSelect>;
}): WeekWindow {
  const { startDate, endDate, label } = params;
  const matchList = params.matches.filter(m => m.date >= startDate && m.date <= endDate);
  const sessions = params.sessions.filter(s => s.date >= startDate && s.date <= endDate);
  const sleepRecs = params.sleepRecs.filter(s => s.date >= startDate && s.date <= endDate);
  const recoveryRecs = params.recoveryRecs.filter(r => r.date >= startDate && r.date <= endDate);

  const ratedSessions = sessions.filter(s => s.rpe != null);
  const trainingLoad =
    sessions.length === 0
      ? 0
      : ratedSessions.length === 0
        ? null
        : ratedSessions.reduce((sum, s) => sum + s.durationMinutes * s.rpe!, 0);

  const recScores = recoveryRecs
    .map(computeRecoveryScoreFromRecord)
    .filter((s): s is number => s != null);

  const batting = matchList.flatMap(m => params.battingByMatchId.get(m.id) ?? []);
  const bowling = matchList.flatMap(m => params.bowlingByMatchId.get(m.id) ?? []);

  return {
    label,
    startDate,
    endDate,
    matches: matchList.length,
    trainingSessions: sessions.length,
    avgSleep: avgOrNull(sleepRecs.map(s => s.durationHours)),
    avgRecoveryScore: avgOrNull(recScores),
    avgEnergy: avgOrNull(recoveryRecs.flatMap(r => r.energy == null ? [] : [r.energy])),
    avgBattingSR: calculateAggregatedBatting(batting).overallStrikeRate,
    avgBowlingEcon: calculateAggregatedBowling(bowling).overallEconomy,
    trainingLoad,
  };
}

export async function getWeeklyReportData(): Promise<ActionResult<WeeklyReportData>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    const thisRange = getWeekDates(0);
    const lastRange = getWeekDates(1);
    if (!athlete) {
      const emptyWeek = (label: string, r: { startDate: string; endDate: string }): WeekWindow => ({
        label,
        startDate: r.startDate,
        endDate: r.endDate,
        matches: 0,
        trainingSessions: 0,
        avgSleep: null,
        avgRecoveryScore: null,
        avgEnergy: null,
        avgBattingSR: null,
        avgBowlingEcon: null,
        trainingLoad: 0,
      });
      return {
        success: true,
        data: {
          thisWeek: emptyWeek('This Week', thisRange),
          lastWeek: emptyWeek('Last Week', lastRange),
          currentLoad: calculateTrainingLoad([]),
          insights: [],
        },
      };
    }

    const windowMatches = db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.athleteId, athlete.id),
          eq(schema.matches.dataClass, scope.dataClass),
          eq(schema.matches.recordStatus, 'active'),
          gte(schema.matches.date, lastRange.startDate),
          lte(schema.matches.date, thisRange.endDate)
        )
      )
      .all();

    const windowMatchIds = windowMatches.map(m => m.id);
    const battingByMatchId = new Map<string, typeof schema.battingPerformances.$inferSelect>();
    const bowlingByMatchId = new Map<string, typeof schema.bowlingPerformances.$inferSelect>();
    if (windowMatchIds.length > 0) {
      const batRows = db
        .select()
        .from(schema.battingPerformances)
        .where(
          and(
            inArray(schema.battingPerformances.matchId, windowMatchIds),
            eq(schema.battingPerformances.athleteId, athlete.id),
            eq(schema.battingPerformances.dataClass, scope.dataClass),
            eq(schema.battingPerformances.recordStatus, 'active')
          )
        )
        .all();
      for (const b of batRows) battingByMatchId.set(b.matchId, b);

      const bowlRows = db
        .select()
        .from(schema.bowlingPerformances)
        .where(
          and(
            inArray(schema.bowlingPerformances.matchId, windowMatchIds),
            eq(schema.bowlingPerformances.athleteId, athlete.id),
            eq(schema.bowlingPerformances.dataClass, scope.dataClass),
            eq(schema.bowlingPerformances.recordStatus, 'active')
          )
        )
        .all();
      for (const b of bowlRows) bowlingByMatchId.set(b.matchId, b);
    }

    const allSessions = db
      .select()
      .from(schema.activitySessions)
      .where(
        and(
          eq(schema.activitySessions.athleteId, athlete.id),
          eq(schema.activitySessions.dataClass, scope.dataClass),
          eq(schema.activitySessions.recordStatus, 'active')
        )
      )
      .all();

    const sleepRecs = db
      .select()
      .from(schema.sleepRecords)
      .where(
        and(
          eq(schema.sleepRecords.athleteId, athlete.id),
          eq(schema.sleepRecords.dataClass, scope.dataClass),
          eq(schema.sleepRecords.recordStatus, 'active'),
          gte(schema.sleepRecords.date, lastRange.startDate),
          lte(schema.sleepRecords.date, thisRange.endDate)
        )
      )
      .all();

    const recoveryRecs = db
      .select()
      .from(schema.recoveryRecords)
      .where(
        and(
          eq(schema.recoveryRecords.athleteId, athlete.id),
          eq(schema.recoveryRecords.dataClass, scope.dataClass),
          eq(schema.recoveryRecords.recordStatus, 'active'),
          gte(schema.recoveryRecords.date, lastRange.startDate),
          lte(schema.recoveryRecords.date, thisRange.endDate)
        )
      )
      .all();

    const thisWeek = computeWindowSummary({
      label: 'This Week',
      startDate: thisRange.startDate,
      endDate: thisRange.endDate,
      matches: windowMatches,
      sessions: allSessions,
      sleepRecs,
      recoveryRecs,
      battingByMatchId,
      bowlingByMatchId,
    });
    const lastWeek = computeWindowSummary({
      label: 'Last Week',
      startDate: lastRange.startDate,
      endDate: lastRange.endDate,
      matches: windowMatches,
      sessions: allSessions,
      sleepRecs,
      recoveryRecs,
      battingByMatchId,
      bowlingByMatchId,
    });
    const currentLoad = calculateTrainingLoad(allSessions);

    const weekInsights = db.select().from(schema.insights)
      .where(and(
        eq(schema.insights.athleteId, athlete.id),
        eq(schema.insights.dataClass, scope.dataClass),
        eq(schema.insights.recordStatus, 'active'),
        gte(schema.insights.date, thisWeek.startDate)
      ))
      .orderBy(desc(schema.insights.date))
      .all();

    return {
      success: true,
      data: { thisWeek, lastWeek, currentLoad, insights: weekInsights },
    };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getWeeklyReportData',
      fallbackMessage: 'Failed to load weekly report.',
    });
  }
}
