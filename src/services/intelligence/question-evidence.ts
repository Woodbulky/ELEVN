import { labelForCode } from '@/lib/display-labels';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, getSqlite, schema } from '@/lib/db';
import { auditDataQuality } from '@/lib/data-quality/service';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { oversToBalls } from '@/engines/cricket-metrics';
import {
  createScopedDatasetCache,
  getAthleticDevelopmentAnalytics,
  getCricketPerformanceAnalytics,
  getPerformanceRelationships,
  getPersonalBaselines,
  getSharedWellnessAnalytics,
  generateMatchFindingEvidence,
  roundTo,
  todayIsoDate,
  type AnalyticsDb,
  type ScopedDatasetCache,
} from '@/services/analytics';
import {
  enforceRecommendationNonCausation,
  listStructuredRecommendations,
  type StructuredRecommendationDTO,
} from './recommendation-engine';
import {
  evaluateAllGoalsProgress,
  type GoalEvaluationDTO,
} from '@/services/goals';
import {
  getAthleteMLFoundationBundle,
  type MLFoundationBundle,
} from '@/services/ml';
import { computeLongitudinalAthleteState } from '@/services/longitudinal';
import { getContextualRelationshipBundle } from '@/services/relationships';
import {
  buildAthleteDecisionContext,
  evaluateDecisionSupportBundle,
  validateRecommendationSafetyAndScope,
} from '@/services/decisions';
import { getOutcomeIntelligenceBundle } from '@/services/outcomes';
import {
  buildUnifiedAthleteIntelligenceProfile,
  retrieveRelevantPersonalizationSlice,
  type RetrievalContextSlice,
} from '@/services/personalization';
import type { DataClass } from '@/types';

// ─── Types ──────────────────────────────────────────────────────────────────

export type QuestionIntent =
  | 'performance_change'
  | 'best_matches'
  | 'bowling_comparison'
  | 'athletic_development'
  | 'workload_relationships'
  | 'weekly_priorities'
  | 'historical_evidence'
  | 'goals_progress'
  | 'longitudinal_development'
  | 'decision_priorities'
  | 'decision_alternatives'
  | 'decision_monitoring'
  | 'decision_data_gaps'
  | 'outcome_review'
  | 'outcome_implementation'
  | 'outcome_learning'
  | 'personalization_context'
  | 'memory_review'
  | 'focused_item';

export interface StructuredInsightView {
  id: string;
  date: string;
  category: string;
  title: string;
  explanation: string | null;
  confidence: string;
  matchId: string | null;
  goalId: string | null;
  sessionId: string | null;
  evidenceSummary: Record<string, unknown> | null;
  source: string;
}

export interface ConversationMessageView {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  content: string;
  sequenceNumber: number;
  date: string;
  insightId: string | null;
  recommendationId: string | null;
  matchId: string | null;
  modelUsed: string | null;
  source: string;
  createdAt: string | null;
  evidenceBundle: FreshQuestionEvidenceBundle | null;
}

export interface ConversationSessionView {
  id: string;
  title: string;
  date: string;
  matchId: string | null;
  goalId: string | null;
  modelUsed: string | null;
  updatedAt: string | null;
  messageCount: number;
}

export interface EvidenceMetricPoint {
  label: string;
  value: string;
  baseline?: string;
  delta?: string;
  sampleSize?: string;
}

export interface EvidenceComparisonRow {
  label: string;
  context: string;
  metrics: string;
  summary: string;
}

export interface EvidenceRelationshipRow {
  id: string;
  title: string;
  sampleSize: number;
  adequateSample: boolean;
  r: number | null;
  pValue: number | null;
  conclusion: string;
}

export interface FreshQuestionEvidenceBundle {
  retrievedAt: string;
  question: string;
  detectedIntents: QuestionIntent[];
  referenceDate: string;
  focusedItem: {
    type: 'recommendation' | 'insight' | 'match' | 'goal';
    id: string;
    title: string;
    summary: string;
    monitoringMetric?: string | null;
    confidence?: string | null;
  } | null;
  headline: string;
  keyMetrics: EvidenceMetricPoint[];
  comparisons: EvidenceComparisonRow[];
  relationships: EvidenceRelationshipRow[];
  activeRecommendationsSummary: Array<{
    id: string;
    type: string;
    title: string;
    status: string;
    confidence: string;
    action: string;
    metric: string | null;
  }>;
  activeGoals: Array<{
    id: string;
    title: string;
    domain: string;
    target: string;
  }>;
  goalEvaluations: GoalEvaluationDTO[];
  dataQualitySummary: {
    overallCompletenessPct: number;
    gaps: string[];
  };
  mlFoundationSummary?: {
    datasetWatermark: string;
    targets: Array<{
      targetId: string;
      label: string;
      eligibility: string;
      sampleSize: number;
      baselineMae: number | null;
      selectedModelMae: number | null;
      estimatedValue: number | null;
      estimatedRange: string | null;
      note: string;
    }>;
    anomalies: Array<{
      metricLabel: string;
      date: string;
      observedValue: number;
      historicalMedian: number;
      unit: string;
      note: string;
    }>;
  };
  longitudinalSummary?: {
    effectiveAt: string;
    declaredRole: string | null;
    inferredParticipation: string;
    dominantContext: string | null;
    recent90dMatches: number;
    recent90dSessions: number;
    strengths: Array<{ title: string; observation: string; sampleSize: number }>;
    opportunities: Array<{ title: string; observation: string; sampleSize: number }>;
    personalBests: Array<{ label: string; value: string; date: string; context: string }>;
    baselineEvolutions: Array<{ label: string; summary: string; meaningfulShift: boolean }>;
    goalAlignments: Array<{ title: string; status: string; observation: string }>;
    roleTransitionNote: string | null;
    trainingAllocationNote: string;
  };
  contextualRelationshipsSummary: {
    calculationVersion: string;
    datasetWatermark: string;
    epistemicGuardrail: string;
    robustCount: number;
    supportedCount: number;
    exploratoryCount: number;
    insufficientCount: number;
    prioritizedEvaluations: Array<{
      hypothesisId: string;
      name: string;
      categoryCode: string;
      eligibilityStatus: string;
      sampleSize: number;
      pearsonR: number | null;
      spearmanR: number | null;
      kendallTauB: number | null;
      fdrQ: number | null;
      confoundedWarning: boolean;
      outlierDriven: boolean;
      conclusion: string;
    }>;
    multivariableSummaries: Array<{
      targetMetricId: string;
      method: string;
      sampleSize: number;
      maxVif: number | null;
      summary: string;
    }>;
  };
  decisionSupportSummary: {
    datasetWatermark: string;
    constraintsActive: string[];
    topPriorities: Array<{
      title: string;
      categoryCode: string;
      eligibilityStatus: string;
      priorityTier: string;
      score: number;
      action: string;
      alternatives: Array<{ label: string; tradeOffs: string }>;
      monitoringMetrics: string[];
      reviewDate: string;
      goalRelevance: string;
      limitations: string[];
    }>;
    dataCollectionOpportunities: Array<{
      title: string;
      observation: string;
      action: string;
    }>;
    conflicts: Array<{
      titleSummary: string;
      explanation: string;
      resolutionStrategy: string;
    }>;
    freshnessAlerts: Array<{
      headline: string;
      validityStatus: string;
      reason: string;
    }>;
    withheldExperimentalCount: number;
  };
  outcomeIntelligenceSummary?: {
    datasetWatermark: string;
    totalTracked: number;
    acceptedCount: number;
    implementedCount: number;
    favourableObservedCount: number;
    evaluations: Array<{
      recommendationId: string;
      title: string;
      recommendationStatus: string;
      implementationStatus: string;
      outcomeClassification: string;
      eligibilityStatus: string;
      perceivedUsefulness: string;
      suggestedReviewDecision: string;
      attributionCaveat: string;
      primaryComparison: string | null;
    }>;
    recurringBarriers: string[];
    safeguards: string[];
  };
  personalizationSummary?: RetrievalContextSlice;
  limitations: string[];
  deterministicFallbackAnswer: string;
}

function resolveDbPair(opts?: { sqlite?: Database.Database; db?: AnalyticsDb }) {
  return {
    sqlite: opts?.sqlite ?? getSqlite(),
    db: opts?.db ?? getDb(),
  };
}

// ─── Structured Insights & Conversation History Loaders ─────────────────────

export function listStructuredInsights(options: {
  athleteId: string;
  dataClass: DataClass;
  limit?: number;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  datasetCache?: ScopedDatasetCache;
}): StructuredInsightView[] {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolveDbPair(options);
  const limit = Math.min(50, Math.max(1, options.limit ?? 15));

  const rows = options.datasetCache
    ? [...options.datasetCache.insights()]
        .sort((a, b) => {
          if (b.date !== a.date) return b.date < a.date ? -1 : 1;
          const ca = a.createdAt ?? '';
          const cb = b.createdAt ?? '';
          return cb < ca ? -1 : cb > ca ? 1 : 0;
        })
        .slice(0, limit)
    : db
        .select()
        .from(schema.insights)
        .where(
          and(
            eq(schema.insights.athleteId, options.athleteId),
            eq(schema.insights.dataClass, options.dataClass),
            eq(schema.insights.recordStatus, 'active')
          )
        )
        .orderBy(desc(schema.insights.date), desc(schema.insights.createdAt))
        .limit(limit)
        .all();

  return rows.map(r => {
    let evidenceSummary: Record<string, unknown> | null = null;
    if (r.evidence) {
      try {
        evidenceSummary = JSON.parse(r.evidence) as Record<string, unknown>;
      } catch {
        evidenceSummary = null;
      }
    }
    return {
      id: r.id,
      date: r.date,
      category: r.category,
      title: r.title,
      explanation: r.explanation,
      confidence: r.confidence,
      matchId: r.matchId,
      goalId: r.goalId,
      sessionId: r.sessionId,
      evidenceSummary,
      source: r.source,
    };
  });
}

export function listConversationSessions(options: {
  athleteId: string;
  dataClass: DataClass;
  limit?: number;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): ConversationSessionView[] {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolveDbPair(options);
  const limit = Math.min(30, Math.max(1, options.limit ?? 15));

  const sessions = db
    .select()
    .from(schema.conversationSessions)
    .where(
      and(
        eq(schema.conversationSessions.athleteId, options.athleteId),
        eq(schema.conversationSessions.dataClass, options.dataClass),
        eq(schema.conversationSessions.recordStatus, 'active')
      )
    )
    .orderBy(desc(schema.conversationSessions.updatedAt), desc(schema.conversationSessions.createdAt))
    .limit(limit)
    .all();

  if (sessions.length === 0) return [];

  const sessionIds = sessions.map(s => s.id);
  const countRows = db
    .select({
      sessionId: schema.conversationMessages.sessionId,
      cnt: sql<number>`count(*)`,
    })
    .from(schema.conversationMessages)
    .where(
      and(
        inArray(schema.conversationMessages.sessionId, sessionIds),
        eq(schema.conversationMessages.athleteId, options.athleteId),
        eq(schema.conversationMessages.dataClass, options.dataClass)
      )
    )
    .groupBy(schema.conversationMessages.sessionId)
    .all();

  const countBySessionId = new Map(countRows.map(r => [r.sessionId, Number(r.cnt)]));

  return sessions.map(s => ({
    id: s.id,
    title: s.title || 'Performance Discussion',
    date: s.date,
    matchId: s.matchId,
    goalId: s.goalId,
    modelUsed: s.modelUsed,
    updatedAt: s.updatedAt,
    messageCount: countBySessionId.get(s.id) ?? 0,
  }));
}

export function loadConversationMessages(options: {
  sessionId: string;
  athleteId: string;
  dataClass: DataClass;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): ConversationMessageView[] {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolveDbPair(options);

  const session = db
    .select()
    .from(schema.conversationSessions)
    .where(
      and(
        eq(schema.conversationSessions.id, options.sessionId),
        eq(schema.conversationSessions.athleteId, options.athleteId),
        eq(schema.conversationSessions.dataClass, options.dataClass)
      )
    )
    .get();

  if (!session) return [];

  const rows = db
    .select()
    .from(schema.conversationMessages)
    .where(
      and(
        eq(schema.conversationMessages.sessionId, options.sessionId),
        eq(schema.conversationMessages.athleteId, options.athleteId),
        eq(schema.conversationMessages.dataClass, options.dataClass),
        eq(schema.conversationMessages.recordStatus, 'active')
      )
    )
    .all()
    .sort((a, b) => a.sequenceNumber - b.sequenceNumber);

  return rows
    .filter(r => r.role === 'user' || r.role === 'assistant')
    .map(r => {
      let evidenceBundle: FreshQuestionEvidenceBundle | null = null;
      if (r.evidenceJson) {
        try {
          evidenceBundle = JSON.parse(r.evidenceJson) as FreshQuestionEvidenceBundle;
        } catch {
          evidenceBundle = null;
        }
      }
      return {
        id: r.id,
        sessionId: r.sessionId,
        role: r.role as 'user' | 'assistant',
        content: r.content,
        sequenceNumber: r.sequenceNumber,
        date: r.date,
        insightId: r.insightId,
        recommendationId: r.recommendationId,
        matchId: r.matchId,
        modelUsed: r.modelUsed,
        source: r.source,
        createdAt: r.createdAt,
        evidenceBundle,
      };
    });
}

// ─── Intent Detection ───────────────────────────────────────────────────────

export function detectQuestionIntents(
  question: string,
  hasFocusedItem = false
): QuestionIntent[] {
  const q = question.toLowerCase();
  const intents: QuestionIntent[] = [];

  if (hasFocusedItem) intents.push('focused_item');

  if (/\b(bowl|bowling|spell|economy|wicket|overs|conceded)\b/.test(q)) {
    intents.push('bowling_comparison');
  }
  if (/\b(best|worst|top|peak|different before|before my)\b/.test(q)) {
    intents.push('best_matches');
  }
  if (/\b(athletic|gym|strength|run|running|pace|conditioning|mobility|volume)\b/.test(q)) {
    intents.push('athletic_development');
  }
  if (
    /\b(relationship|relate|correlat|workload|rpe|load|sleep|recovery|fatigue|coincid|format|confound|stable|stability|outlier|reliable|assoc)\b/.test(
      q
    )
  ) {
    intents.push('workload_relationships');
  }
  if (/\b(priorit|focus|week|should i|recommend|plan|next)\b/.test(q)) {
    intents.push('weekly_priorities');
    intents.push('decision_priorities');
  }
  if (/\b(conflicts?|conflicting|suppress|suppressed|defer|deferred|valid|outdated|invalidated|role change)\b/.test(q)) {
    intents.push('decision_priorities');
  }
  if (/\b(alternatives?|options?|trade[- ]?offs?|instead|why this|feasible|constraints?|limitations?|injury|schedules?)\b/.test(q)) {
    intents.push('decision_alternatives');
  }
  if (/\b(monitor|monitoring|watch|re-?evaluate|review date|process metrics?|outcome metrics?|track afterward)\b/.test(q)) {
    intents.push('decision_monitoring');
  }
  if (/\b(extra data|additional data|missing data|unrated rpe|log more|improve analysis|what data)\b/.test(q)) {
    intents.push('decision_data_gaps');
  }
  if (
    /\b(worked|effective|outcome|follow[- ]?up|changed afterward|did that recommendation|recommendation work|after accepting|since accepting|helped)\b/.test(
      q
    )
  ) {
    intents.push('outcome_review');
  }
  if (/\b(implement|did i do|completed action|action progress|in progress|start date|modified action)\b/.test(q)) {
    intents.push('outcome_implementation');
  }
  if (/\b(learned|preference|feedback pattern|useful recommendations|reset learning|not practical)\b/.test(q)) {
    intents.push('outcome_learning');
  }
  if (
    /\b(what do you know|my role|my profile|personaliz|ambition|target role|outdated|detail preference|change my priority)\b/.test(
      q
    )
  ) {
    intents.push('personalization_context');
  }
  if (/\b(memory|remember|confirm change|i scored|discrepancy|preference)\b/.test(q)) {
    intents.push('memory_review');
  }
  if (/\b(goal|target|milestone|adjust|progress|consisten)\w*/.test(q)) {
    intents.push('goals_progress');
  }
  if (/\b(why|change|drop|dip|improve|declin|form|shift|compare|explain)\b/.test(q)) {
    intents.push('performance_change');
  }
  if (
    /\b(develop|trajectory|strength|opportunit|consisten|role|evolve|evolution|personal best|stagnat|period|timeline|phase|3 months|6 months|last year|longitudinal|priorit)\b/.test(
      q
    )
  ) {
    intents.push('longitudinal_development');
  }
  if (/\b(historical|history|evidence|baseline|sample|trend|data|proof|predict|forecast|model|expected|anomal|unusual|readiness|ml)\b/.test(q) || intents.length === 0) {
    intents.push('historical_evidence');
  }

  return Array.from(new Set(intents));
}

// ─── Fresh Question-Aware DB Evidence Retrieval ─────────────────────────────

export async function retrieveFreshQuestionEvidence(input: {
  question: string;
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  focusRecommendationId?: string | null;
  focusInsightId?: string | null;
  focusMatchId?: string | null;
  focusGoalId?: string | null;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): Promise<FreshQuestionEvidenceBundle> {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);
  const datasetCache = createScopedDatasetCache(db, input.athleteId, dataClass);

  // Resolve focused recommendation / insight / match if supplied
  let focusedRec: StructuredRecommendationDTO | null = null;
  if (input.focusRecommendationId) {
    const allRecs = listStructuredRecommendations({
      athleteId: input.athleteId,
      dataClass,
      limit: 50,
      sqlite,
      db,
      datasetCache,
    });
    focusedRec = allRecs.find(r => r.id === input.focusRecommendationId) ?? null;
  }

  let focusedInsight: StructuredInsightView | null = null;
  if (input.focusInsightId || focusedRec?.insightId) {
    const targetInsId = input.focusInsightId ?? focusedRec?.insightId;
    if (targetInsId) {
      const insightsList = listStructuredInsights({
        athleteId: input.athleteId,
        dataClass,
        limit: 50,
        sqlite,
        db,
        datasetCache,
      });
      focusedInsight = insightsList.find(i => i.id === targetInsId) ?? null;
    }
  }

  const effectiveMatchId = input.focusMatchId ?? focusedRec?.matchId ?? focusedInsight?.matchId ?? null;
  const effectiveGoalId = input.focusGoalId ?? focusedRec?.relevantGoal?.id ?? focusedInsight?.goalId ?? null;
  const hasFocus = Boolean(focusedRec || focusedInsight || effectiveMatchId || effectiveGoalId);
  const detectedIntents = detectQuestionIntents(input.question, hasFocus);

  // Execute fresh deterministic DB analytics calls sharing the request-scoped table cache
  const [cricketRes, athleticRes, wellnessRes, baselinesRes, relRes] = await Promise.all([
    getCricketPerformanceAnalytics({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      db,
      datasetCache,
    }),
    getAthleticDevelopmentAnalytics({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      db,
      datasetCache,
    }),
    getSharedWellnessAnalytics({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      windowDays: 28,
      db,
      datasetCache,
    }),
    getPersonalBaselines({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      db,
      datasetCache,
    }),
    getPerformanceRelationships({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      db,
      datasetCache,
    }),
  ]);

  const quality = auditDataQuality(sqlite, input.athleteId, dataClass, datasetCache);
  const recs = listStructuredRecommendations({
    athleteId: input.athleteId,
    dataClass,
    limit: 10,
    sqlite,
    db,
    datasetCache,
  });
  const goalEvaluations = evaluateAllGoalsProgress({
    athleteId: input.athleteId,
    dataClass,
    referenceDate,
    sqlite,
    db,
    datasetCache,
  });
  const focusedGoalEval = effectiveGoalId
    ? goalEvaluations.find(g => g.id === effectiveGoalId) ?? null
    : null;

  const activeGoalsRows = datasetCache
    .goals()
    .filter(g => g.goalStatus === 'active')
    .sort((a, b) => (b.date < a.date ? -1 : b.date > a.date ? 1 : 0));

  const matches = [...datasetCache.matches()].sort((a, b) =>
    b.date < a.date ? -1 : b.date > a.date ? 1 : 0
  );

  const batting = datasetCache.battingPerformances();

  const bowling = datasetCache.bowlingPerformances();

  const sleep = datasetCache.sleepRecords();

  const recovery = datasetCache.recoveryRecords();

  const keyMetrics: EvidenceMetricPoint[] = [];
  const comparisons: EvidenceComparisonRow[] = [];
  const limitations: string[] = [
    'All findings are observational and context-isolated; statistical associations never imply causation.',
    'Different cricket formats, ball types, and ground vs. box/turf environments are never combined into one raw average.',
  ];

  // 1. Focused Recommendation / Insight / Goal / Match
  let focusedItem: FreshQuestionEvidenceBundle['focusedItem'] = null;
  if (focusedGoalEval) {
    focusedItem = {
      type: 'goal',
      id: focusedGoalEval.id,
      title: focusedGoalEval.title,
      summary: `Goal "${focusedGoalEval.title}" (${focusedGoalEval.categoryLabel}, status: ${labelForCode(focusedGoalEval.progressStatus).toLowerCase()}). Current: ${focusedGoalEval.currentValue ?? '—'} vs target ${focusedGoalEval.targetValue ?? '—'} ${focusedGoalEval.unit || ''}. ${focusedGoalEval.suggestedAdjustment}`,
      monitoringMetric: focusedGoalEval.targetMetric,
      confidence: focusedGoalEval.verifiedSampleCount >= 3 ? 'moderate' : 'low',
    };
  } else if (focusedRec) {
    focusedItem = {
      type: 'recommendation',
      id: focusedRec.id,
      title: focusedRec.title,
      summary: `${focusedRec.observation} ${focusedRec.reasoning}`,
      monitoringMetric: focusedRec.monitoringMetric,
      confidence: focusedRec.confidence,
    };
  } else if (focusedInsight) {
    focusedItem = {
      type: 'insight',
      id: focusedInsight.id,
      title: focusedInsight.title,
      summary: focusedInsight.explanation || focusedInsight.title,
      confidence: focusedInsight.confidence,
    };
  }

  if (detectedIntents.includes('goals_progress') || focusedGoalEval) {
    for (const g of goalEvaluations.slice(0, 4)) {
      keyMetrics.push({
        label: `Goal (${g.categoryLabel}): ${g.title}`,
        value: g.currentValue != null ? `${g.currentValue} ${g.unit || ''}` : 'No post-start data',
        baseline: g.baselineValue != null ? `Base ${g.baselineValue} -> Target ${g.targetValue ?? '—'}` : `Target ${g.targetValue ?? '—'}`,
        delta: g.progressPercent != null ? `${g.progressPercent}%` : g.progressStatus,
        sampleSize: `${g.trainingCompleted.sessionsCount} sess · ${g.verifiedSampleCount} obs`,
      });
    }
  }

  if (effectiveMatchId) {
    const matchFinding = await generateMatchFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      matchId: effectiveMatchId,
      db,
      sqlite,
    });
    const f = matchFinding.finding;
    if (!focusedItem) {
      focusedItem = {
        type: 'match',
        id: effectiveMatchId,
        title: f.evidence.observation.summary,
        summary: `${f.communication.whatChanged} ${f.communication.supportingEvidence}`,
        monitoringMetric: f.evidence.currentMetric.name,
        confidence: f.confidence.level,
      };
    }
    keyMetrics.push({
      label: `Focused Match: ${f.evidence.currentMetric.label}`,
      value: f.evidence.currentMetric.value != null ? String(f.evidence.currentMetric.value) : '—',
      baseline: f.evidence.personalBaseline.mean != null ? `${f.evidence.personalBaseline.mean} (${f.evidence.personalBaseline.window})` : 'Need >=2 baseline matches',
      delta: f.evidence.deviation.percentDeviation != null ? `${f.evidence.deviation.percentDeviation >= 0 ? '+' : ''}${f.evidence.deviation.percentDeviation}%` : undefined,
      sampleSize: `n=${f.evidence.sampleSize.baselineSampleSize}`,
    });
    for (const n of f.evidence.historicalComparisons.neighborsPreview.slice(0, 3)) {
      comparisons.push({
        label: n.label,
        context: f.evidence.observation.contextLabel,
        metrics: `Outcome ${n.outcomeValue ?? '—'} · Similarity ${n.similarityPct ?? '—'}%`,
        summary: `Historical comparable match on ${n.date}`,
      });
    }
  }

  // 2. Context-separated Cricket Performance Cohorts
  for (const cohort of cricketRes.report.cohorts.slice(0, 3)) {
    comparisons.push({
      label: `${cohort.context.contextLabel}`,
      context: `${cohort.matchCount} match(es)`,
      metrics: [
        cohort.batting.strikeRate != null ? `Bat SR ${cohort.batting.strikeRate} (Avg ${cohort.batting.battingAverage ?? '—'})` : null,
        cohort.bowling.economy != null ? `Bowl Econ ${cohort.bowling.economy} (${cohort.bowling.totalWickets} wkts, SR ${cohort.bowling.bowlingStrikeRate ?? '—'})` : null,
      ]
        .filter(Boolean)
        .join(' | ') || 'No bat/bowl innings logged',
      summary: `Isolated cricket context cohort (${cohort.matchCount} match${cohort.matchCount === 1 ? '' : 'es'})`,
    });
  }

  // 3. Bowling Comparisons (when bowling intent OR general performance check)
  if (detectedIntents.includes('bowling_comparison')) {
    const matchMap = new Map(matches.map(m => [m.id, m]));
    const recentSpells = bowling
      .map(b => ({ b, m: matchMap.get(b.matchId) }))
      .filter((x): x is { b: typeof bowling[number]; m: typeof matches[number] } => Boolean(x.m))
      .sort((a, b) => b.m.date.localeCompare(a.m.date))
      .slice(0, 6);

    for (const sp of recentSpells) {
      const balls = oversToBalls(sp.b.overs);
      const econ = balls > 0 ? roundTo(sp.b.runsConceded / (balls / 6), 2) : null;
      comparisons.push({
        label: `${sp.m.date} vs ${sp.m.opponent || 'Unknown'}`,
        context: `${labelForCode(sp.m.ballType) || 'Unspecified'} · ${labelForCode(sp.m.matchEnvironment) || 'Unspecified'} · ${labelForCode(sp.m.format)}`,
        metrics: `${sp.b.wickets ?? 0}/${sp.b.runsConceded} (${sp.b.overs} ov, Econ ${econ ?? '—'})`,
        summary: `Bowling spell recorded under ${sp.m.pitchType || 'unspecified'} pitch context`,
      });
    }

    for (const ctxBase of baselinesRes.report.cricket.byContext) {
      const econMetric = ctxBase.bowling.find(m => m.metric === 'bowling_economy');
      const econWin = econMetric?.windows['28d'];
      if (econWin && econWin.mean != null) {
        keyMetrics.push({
          label: `Bowling Econ (${ctxBase.context.contextLabel})`,
          value: `${econWin.currentValue ?? '—'}`,
          baseline: `${econWin.mean} (28d)`,
          delta:
            econWin.percentDeviation != null
              ? `${econWin.percentDeviation >= 0 ? '+' : ''}${econWin.percentDeviation}%`
              : undefined,
          sampleSize: `n=${econWin.sampleSize}`,
        });
      }
    }
  }

  // 4. Best Matches vs. Preceding Context Comparison
  if (detectedIntents.includes('best_matches') || detectedIntents.includes('performance_change')) {
    const matchMap = new Map(matches.map(m => [m.id, m]));
    const sleepByDate = new Map(sleep.map(s => [s.date, s.durationHours]));
    const recByDate = new Map(recovery.map(r => [r.date, r]));

    const rankedBat = batting
      .filter(b => b.balls > 0)
      .map(b => ({
        b,
        m: matchMap.get(b.matchId),
        sr: roundTo((b.runs / b.balls) * 100, 1),
      }))
      .filter((x): x is { b: typeof batting[number]; m: typeof matches[number]; sr: number } => Boolean(x.m))
      .sort((a, b) => b.b.runs - a.b.runs || b.sr - a.sr);

    const bestTop = rankedBat.slice(0, 3);
    const otherBottom = rankedBat.slice(-3).filter(o => !bestTop.some(t => t.m.id === o.m.id));

    if (bestTop.length > 0) {
      const avgSleepBest = bestTop
        .map(x => sleepByDate.get(x.m.date))
        .filter((v): v is number => v != null);
      const bestSleepStr =
        avgSleepBest.length > 0
          ? `${roundTo(avgSleepBest.reduce((s, v) => s + v, 0) / avgSleepBest.length, 2)}h sleep (n=${avgSleepBest.length})`
          : 'sleep unrecorded';

      comparisons.push({
        label: `Best Batting Innings (Top ${bestTop.length})`,
        context: bestTop.map(x => `${x.m.date} ${x.m.format}`).join(', '),
        metrics: `Avg ${roundTo(bestTop.reduce((s, x) => s + x.b.runs, 0) / bestTop.length, 1)} runs · SR ${roundTo(bestTop.reduce((s, x) => s + x.sr, 0) / bestTop.length, 1)}`,
        summary: `Pre-match context across top innings: ${bestSleepStr}.`,
      });
    }

    if (otherBottom.length > 0) {
      const avgSleepLow = otherBottom
        .map(x => sleepByDate.get(x.m.date))
        .filter((v): v is number => v != null);
      const lowSleepStr =
        avgSleepLow.length > 0
          ? `${roundTo(avgSleepLow.reduce((s, v) => s + v, 0) / avgSleepLow.length, 2)}h sleep (n=${avgSleepLow.length})`
          : 'sleep unrecorded';

      const avgEnergyLow = otherBottom
        .map(x => recByDate.get(x.m.date)?.energy)
        .filter((v): v is number => v != null);
      const energyStr =
        avgEnergyLow.length > 0
          ? `energy ${roundTo(avgEnergyLow.reduce((s, v) => s + v, 0) / avgEnergyLow.length, 1)}/10`
          : 'energy unrecorded';

      comparisons.push({
        label: `Lower-Output Innings (Bottom ${otherBottom.length})`,
        context: otherBottom.map(x => `${x.m.date} ${x.m.format}`).join(', '),
        metrics: `Avg ${roundTo(otherBottom.reduce((s, x) => s + x.b.runs, 0) / otherBottom.length, 1)} runs · SR ${roundTo(otherBottom.reduce((s, x) => s + x.sr, 0) / otherBottom.length, 1)}`,
        summary: `Preceding state: ${lowSleepStr}, ${energyStr}. (Context comparison across formats requires caution if formats differ.)`,
      });
    }
  }

  // 5. Athletic Development Metrics
  const ath = athleticRes.report;
  if (
    detectedIntents.includes('athletic_development') ||
    detectedIntents.includes('weekly_priorities') ||
    detectedIntents.includes('historical_evidence')
  ) {
    keyMetrics.push({
      label: 'Physical Training Load (7d / 28d)',
      value: `${ath.loadAndDuration.trainingLoad.load7d} AU (7d)`,
      baseline: ath.loadAndDuration.trainingLoad.acwr != null ? `ACWR ${ath.loadAndDuration.trainingLoad.acwr} (${ath.loadAndDuration.trainingLoad.acwrClassification})` : `28d ${ath.loadAndDuration.trainingLoad.load28d} AU`,
      sampleSize: `${ath.loadAndDuration.totalSessions} session(s)`,
    });
    if (ath.gym.sessionCount > 0) {
      keyMetrics.push({
        label: 'Strength / Gym Volume',
        value: `${ath.gym.totalVolumeKg ?? '—'} kg across ${ath.gym.sessionCount} session(s)`,
        baseline: `Avg ${ath.gym.avgDurationMinutes ?? '—'} min/session`,
      });
    }
    if (ath.running.sessionCount > 0) {
      keyMetrics.push({
        label: 'Running Endurance',
        value: `${ath.running.totalDistanceKm} km (${ath.running.sessionCount} runs)`,
        baseline: ath.running.avgPaceFormatted ? `Avg pace ${ath.running.avgPaceFormatted}` : undefined,
      });
    }
  }

  // 6. Wellness & Personal Baselines
  const w = wellnessRes.report;
  keyMetrics.push({
    label: 'Sleep Mean (28d)',
    value: w.sleep.durationHours.mean != null ? `${w.sleep.durationHours.mean}h` : 'Unrecorded',
    baseline: baselinesRes.report.recovery.sleep[0]?.windows['7d']?.mean != null
      ? `7d avg ${baselinesRes.report.recovery.sleep[0].windows['7d']!.mean}h`
      : undefined,
    sampleSize: `n=${w.sleep.durationHours.count}`,
  });
  if (w.recovery.fatigue.mean != null || w.recovery.energy.mean != null) {
    keyMetrics.push({
      label: 'Recovery State (28d Mean)',
      value: `Energy ${w.recovery.energy.mean ?? '—'}/10 · Fatigue ${w.recovery.fatigue.mean ?? '—'}/10`,
      baseline: `Soreness ${w.recovery.soreness.mean ?? '—'} · Stress ${w.recovery.stress.mean ?? '—'}`,
      sampleSize: `n=${w.recovery.recordCount}`,
    });
  }

  // 7. Workload & Performance Relationships
  const relationships: EvidenceRelationshipRow[] = relRes.report.relationships.map(r => ({
    id: r.id,
    title: r.title,
    sampleSize: r.numberOfRecords,
    adequateSample: r.adequateSample,
    r: r.statistics?.pearson?.r ?? null,
    pValue: r.statistics?.pearson?.pValue ?? null,
    conclusion: enforceRecommendationNonCausation(r.conclusion),
  }));

  if (relRes.report.adequateRelationshipsCount === 0) {
    limitations.push(
      'Statistical relationship sample sizes are still below minimum adequacy threshold (fewer than minimum paired observations in one context); patterns remain preliminary.'
    );
  }

  // Missing-data transparency from Data Quality Audit
  const lowCompletenessDomains = quality.domainCompleteness
    .filter(d => d.completenessPercent < 70 && d.recordCount > 0)
    .map(d => `${d.domain}: ${d.completenessPercent}% complete`);
  if (lowCompletenessDomains.length > 0) {
    limitations.push(
      `Incomplete fields detected (${lowCompletenessDomains.map((d) => labelForCode(d).toLowerCase()).join(', ')}); missing measurements are excluded rather than replaced with zero.`
    );
  }

  const headline = focusedItem
    ? `Fresh Evidence for "${focusedItem.title}"`
    : detectedIntents.includes('bowling_comparison')
      ? 'Fresh Bowling Context & Spell Comparison'
      : detectedIntents.includes('best_matches')
        ? 'Fresh Best vs. Lower-Output Match Evidence'
        : detectedIntents.includes('athletic_development')
          ? 'Fresh Athletic Development & Workload Evidence'
          : detectedIntents.includes('workload_relationships')
            ? 'Fresh Workload, Wellness & Performance Relationships'
            : detectedIntents.includes('weekly_priorities')
              ? 'Fresh Priorities, Active Recommendations & Goals'
              : 'Fresh Validated Multi-Domain Evidence';

  // Deterministic non-causal summary explanation when Groq is unavailable or errors out
  const metricLines = keyMetrics
    .slice(0, 5)
    .map(m => `- **${m.label}**: ${m.value}${m.baseline ? ` (${m.baseline})` : ''}${m.delta ? ` [${m.delta}]` : ''}${m.sampleSize ? ` · ${m.sampleSize}` : ''}`);
  const comparisonLines = comparisons
    .slice(0, 4)
    .map(c => `- **${c.label}** [${c.context}]: ${c.metrics} — ${c.summary}`);
  const relLines = relationships
    .filter(r => r.adequateSample)
    .slice(0, 3)
    .map(r => `- **${r.title}** (n=${r.sampleSize}, r=${r.r ?? '—'}, p=${r.pValue ?? '—'}): ${r.conclusion}`);

  const recLines = recs
    .filter(r => r.status !== 'dismissed')
    .slice(0, 3)
    .map(r => `- **[${r.recommendationType.toUpperCase()} · ${r.confidence}] ${r.title}**: ${r.suggestedAction} (Monitor: ${labelForCode(r.monitoringMetric).toLowerCase() || '—'})`);

  const goalLines = goalEvaluations
    .slice(0, 5)
    .map(g => {
      const diagList = g.intelligenceDiagnostics ?? [];
      const diagSummary =
        diagList.length > 0
          ? ` Diagnostics: ${diagList.map(d => d.label).join(', ')}.`
          : '';
      const isNum = g.isNumeric ?? true;
      const targetStr = isNum
        ? `Current ${g.currentValue ?? '—'} vs Target ${g.targetValue ?? '—'} ${g.unit || ''} (${
            g.progressPercent != null ? `${g.progressPercent}% progress` : g.progressBasisReason
          })`
        : `Qualitative milestones logged: ${(g.progressHistory ?? []).length} check-in(s)`;
      return `- **${g.title}** [${g.categoryLabel} · Priority: ${g.priority ?? 'medium'} · ${g.progressStatusLabel ?? labelForCode(g.progressStatus)}]: ${targetStr}. Source: ${g.dataSourceLabel || 'Athlete performance logs'}. Training completed: ${g.trainingCompleted.sessionsCount} session(s) (${g.trainingCompleted.totalMinutes} min); Related matches: ${g.relatedMatches?.totalCount ?? 0}.${diagSummary} Suggested adjustment: ${g.suggestedAdjustment}`;
    });

  const deterministicParts: string[] = [
    `Based on your live ${dataClass} dataset through ${referenceDate} (${matches.length} matches, ${ath.loadAndDuration.totalSessions} training sessions, ${w.sleep.durationHours.count} sleep logs):`,
  ];
  if (focusedItem) {
    deterministicParts.push(`Focused context — **${focusedItem.title}**: ${enforceRecommendationNonCausation(focusedItem.summary)}`);
  }
  if (metricLines.length > 0) {
    deterministicParts.push(`**Validated Metrics:**\n${metricLines.join('\n')}`);
  }
  if (comparisonLines.length > 0) {
    deterministicParts.push(`**Context-Isolated Comparisons:**\n${comparisonLines.join('\n')}`);
  }
  if (relLines.length > 0) {
    deterministicParts.push(`**Statistical Associations:**\n${relLines.join('\n')}`);
  }
  if (goalLines.length > 0 && (detectedIntents.includes('goals_progress') || Boolean(focusedGoalEval))) {
    deterministicParts.push(`**Development Goals & Verified Progress:**\n${goalLines.join('\n')}`);
  }
  if (recLines.length > 0) {
    deterministicParts.push(`**Current Active Recommendations:**\n${recLines.join('\n')}`);
  }
  const mlBundle: MLFoundationBundle = getAthleteMLFoundationBundle({
    athleteId: input.athleteId,
    dataClass,
    referenceDate,
    db,
    sqlite,
    datasetCache,
  });

  const mlTargetLines = mlBundle.registryEntries.map((e) => {
    const p = mlBundle.predictions.find((pr) => pr.targetId === e.targetId);
    const est =
      p && !p.suppressed && p.estimatedValue != null
        ? p.estimatedRangeLow != null && p.estimatedRangeHigh != null
          ? `Validated estimate: ${p.estimatedRangeLow}–${p.estimatedRangeHigh} ${e.unit}`
          : `Validated estimate: ${p.estimatedValue} ${e.unit}`
        : `Forecast suppressed (${e.eligibilityStatus}); historical baseline ${p?.baselineReferenceValue ?? '—'} ${e.unit}`;
    return `- **${e.targetLabel}** [${e.eligibilityStatus}, n=${e.sampleSize}]: ${est}`;
  });
  if (mlTargetLines.length > 0 && detectedIntents.includes('historical_evidence')) {
    deterministicParts.push(`**Layer 3 ML Readiness & Baselines:**\n${mlTargetLines.join('\n')}`);
  }
  if (mlBundle.anomalies.length > 0) {
    deterministicParts.push(
      `**Unusual Historical Observations (MAD/IQR Context Only):**\n${mlBundle.anomalies
        .slice(0, 3)
        .map(
          (a) =>
            `- ${a.metricLabel} on ${a.date}: ${a.observedValue} ${a.unit} vs prior median ${a.historicalMedian} ${a.unit} (n=${a.comparisonSampleSize})`
        )
        .join('\n')}`
    );
  }

  const athleteRow = detectedIntents.includes('longitudinal_development')
    ? db
        .select()
        .from(schema.athletes)
        .where(
          and(
            eq(schema.athletes.id, input.athleteId),
            eq(schema.athletes.dataClass, dataClass),
            eq(schema.athletes.recordStatus, 'active')
          )
        )
        .get() ?? null
    : null;

  const longitudinalState = computeLongitudinalAthleteState({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    athlete: athleteRow,
    matches: datasetCache.matches(),
    battingPerformances: datasetCache.battingPerformances(),
    bowlingPerformances: datasetCache.bowlingPerformances(),
    fieldingPerformances: datasetCache.fieldingPerformances(),
    activitySessions: datasetCache.activitySessions(),
    cricketSkillTraining: datasetCache.cricketSkillTraining(),
    physicalTraining: datasetCache.physicalTraining(),
    sleepRecords: datasetCache.sleepRecords(),
    recoveryRecords: datasetCache.recoveryRecords(),
    nutritionRecords: datasetCache.nutritionRecords(),
    goals: datasetCache.goals(),
    goalEvaluations,
    insights: datasetCache.insights(),
    recommendations: datasetCache.recommendations(),
    mlBundle,
  });

  if (
    detectedIntents.includes('longitudinal_development') ||
    detectedIntents.includes('goals_progress') ||
    detectedIntents.includes('weekly_priorities')
  ) {
    const longLines: string[] = [
      `- **Role & Participation:** Declared '${longitudinalState.roleEvolution.declared.playingRole ?? 'Not set'}'; ${longitudinalState.identity.inferredParticipationContext}`,
      `- **Training & Priority Alignment:** ${longitudinalState.skillAndTrainingProfile.priorityEvolutionNote}`,
    ];
    if (longitudinalState.strengths.length > 0) {
      longLines.push(
        `- **Demonstrated Strengths:** ${longitudinalState.strengths
          .slice(0, 2)
          .map((s) => `${s.title} (${s.observation})`)
          .join('; ')}`
      );
    }
    if (longitudinalState.developmentOpportunities.length > 0) {
      longLines.push(
        `- **Development Opportunities:** ${longitudinalState.developmentOpportunities
          .slice(0, 2)
          .map((o) => `${o.title} (${o.observation})`)
          .join('; ')}`
      );
    }
    if (longitudinalState.personalBests.length > 0) {
      longLines.push(
        `- **Personal Bests:** ${longitudinalState.personalBests
          .slice(0, 3)
          .map((p) => `${p.label}: ${p.formattedValue} (${p.date})`)
          .join(' | ')}`
      );
    }
    deterministicParts.push(`**Longitudinal Development & Trajectory:**\n${longLines.join('\n')}`);
  }

  const contextualRelationshipsBundle = getContextualRelationshipBundle({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    includeExploratoryLags: false,
    includeMultivariable: true,
    includeHistory: false,
    db,
    sqlite,
    datasetCache,
  });

  // Evaluate Prompt 44 Decision Support cleanly using already-computed objects (0 extra SQLite queries!)
  const decisionContext = buildAthleteDecisionContext({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    db,
    sqlite,
    datasetCache,
    athleteRow,
    longitudinalState,
    relationshipBundle: contextualRelationshipsBundle,
    mlBundle,
    goalEvaluations,
    dataQuality: quality,
  });
  const decisionBundle = evaluateDecisionSupportBundle({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    datasetCache,
    context: decisionContext,
  });

  if (
    detectedIntents.includes('decision_priorities') ||
    detectedIntents.includes('decision_alternatives') ||
    detectedIntents.includes('decision_monitoring') ||
    detectedIntents.includes('decision_data_gaps') ||
    detectedIntents.includes('weekly_priorities')
  ) {
    const decisionLines: string[] = [];
    for (const dec of decisionBundle.prioritizedDecisions.slice(0, 3)) {
      const altStr = dec.metadata.alternativeActions
        .slice(0, 2)
        .map(a => `${a.label} (${a.tradeOffs})`)
        .join(' | ');
      decisionLines.push(
        `- **[${dec.metadata.categoryCode} · ${dec.metadata.priorityTier.toUpperCase()} · ${labelForCode(dec.metadata.eligibilityStatus)} · score ${dec.metadata.priorityBreakdown.totalScore}/100] ${dec.opportunity.title}**: ${dec.opportunity.suggestedAction}${
          altStr ? ` Alternatives: ${altStr}.` : ''
        } Monitoring: ${dec.metadata.monitoringPlan.processMetrics.join(', ')} -> ${dec.metadata.monitoringPlan.outcomeMetrics.join(', ')} (review by ${dec.metadata.monitoringPlan.targetReviewDate}). Goal relevance: ${dec.metadata.goalRelevance}.`
      );
    }
    for (const gap of decisionBundle.dataCollectionDecisions.slice(0, 2)) {
      decisionLines.push(
        `- **[H · DATA_COLLECTION_REQUIRED] ${gap.opportunity.title}**: ${gap.opportunity.observation} Action: ${gap.opportunity.suggestedAction}`
      );
    }
    for (const conflict of decisionBundle.conflicts) {
      decisionLines.push(
        `- **Conflict Resolution (${conflict.titleSummary})**: ${conflict.explanation}`
      );
    }
    if (decisionLines.length > 0) {
      deterministicParts.push(
        `**Personalized Decision Support, Alternatives & Monitoring Plan:**\n${decisionLines.join('\n')}`
      );
    }
  }

  if (
    detectedIntents.includes('workload_relationships') ||
    detectedIntents.includes('historical_evidence')
  ) {
    const activeFindings = contextualRelationshipsBundle.prioritizedFindings
      .filter((f) => f.eligibilityStatus !== 'NOT_EVALUABLE')
      .slice(0, 4);
    if (activeFindings.length > 0) {
      const ctxLines = activeFindings.map(
        (f) =>
          `- **${f.name}** [${labelForCode(f.eligibilityStatus)} · n=${f.observationCount}]: ${f.plainLanguageConclusion}${
            f.confoundingAudit.directionReversedOrCollapsedWhenStratified
              ? ' (Confounder alert: pooled trend reversed/collapsed across match contexts.)'
              : ''
          }${
            f.robustnessResults.classification === 'outlier_driven'
              ? ' (Outlier sensitivity: LOO removed-point sensitivity is high.)'
              : ''
          }`
      );
      deterministicParts.push(`**Contextual & Confounding Relationship Audit:**\n${ctxLines.join('\n')}`);
    }
  }

  const wantsOutcome = detectedIntents.some(i => i.startsWith('outcome_'));
  const wantsPersonalization =
    detectedIntents.includes('personalization_context') || detectedIntents.includes('memory_review');

  const outcomeBundle = getOutcomeIntelligenceBundle({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    db,
    sqlite,
    datasetCache,
    athleteRow: wantsOutcome || wantsPersonalization ? athleteRow ?? undefined : athleteRow,
    skipJobHistoryLookup: true,
  });

  const personalizationProfile = buildUnifiedAthleteIntelligenceProfile({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: referenceDate,
    db,
    sqlite,
    datasetCache,
    athleteRow: wantsPersonalization ? athleteRow ?? undefined : athleteRow,
    longitudinalState,
    outcomeBundle,
    recentConversationalClaimText: input.question,
    skipJobHistoryLookup: true,
  });
  const personalizationSlice = retrieveRelevantPersonalizationSlice({
    profile: personalizationProfile,
    questionOrWorkflow: input.question,
  });

  if (wantsPersonalization) {
    const pLines: string[] = [
      `- **Identity & Maturity Level ${personalizationSlice.maturityLevel}:** Role=${personalizationSlice.relevantIdentity.currentRole ?? 'Unset'}${personalizationSlice.relevantIdentity.targetRole ? `, Target Role=${personalizationSlice.relevantIdentity.targetRole}` : ''}; Explanation Preference=${personalizationSlice.explanationDetail}.`,
    ];
    if (personalizationSlice.relevantConstraints.length > 0) {
      pLines.push(`- **Practical Constraints:** ${personalizationSlice.relevantConstraints.join('; ')}`);
    }
    if (personalizationSlice.confirmedMemories.length > 0) {
      pLines.push(
        `- **Confirmed Memories:** ${personalizationSlice.confirmedMemories.map(m => `[${m.category}] ${m.statement}`).join(' | ')}`
      );
    }
    if (personalizationSlice.pendingConflicts.length > 0) {
      pLines.push(
        `- **Detected Knowledge Conflicts (Authoritative Records Kept):** ${personalizationSlice.pendingConflicts.map(c => c.explanation).join(' | ')}`
      );
    }
    if (personalizationProfile.unknownDimensions.length > 0) {
      pLines.push(`- **Unknown / Incomplete Dimensions:** ${personalizationProfile.unknownDimensions.join('; ')}`);
    }
    deterministicParts.push(`**Unified Athlete Personalization Context:**\n${pLines.join('\n')}`);
  }

  if (
    detectedIntents.includes('outcome_review') ||
    detectedIntents.includes('outcome_implementation') ||
    detectedIntents.includes('outcome_learning')
  ) {
    const outLines: string[] = [];
    for (const ev of outcomeBundle.activeEvaluations.slice(0, 4)) {
      const p0 = ev.outcomeMetricResults[0] ?? ev.processMetricResults[0];
      const deltaTxt = p0
        ? `${p0.label}: ${p0.baselineValue ?? '—'} (n=${p0.baselineSampleSize}) -> ${p0.followUpValue ?? '—'} (n=${p0.followUpSampleSize}) ${p0.unit}`
        : 'Follow-up comparison pending sufficient observations';
      outLines.push(
        `- **${ev.recommendationTitle}** [Impl: ${ev.implementation.status} | Outcome: ${ev.outcomeClassification} | Review: ${ev.suggestedReviewDecision}]: ${deltaTxt}. (${ev.confounders.attributionCaveat})`
      );
    }
    if (outcomeBundle.learningProfile.recurringPracticalBarriers.length > 0) {
      outLines.push(
        `- **Recorded Practical Barriers:** ${outcomeBundle.learningProfile.recurringPracticalBarriers.join('; ')}`
      );
    }
    if (outLines.length > 0) {
      deterministicParts.push(
        `**Recommendation Action & Outcome Audit (Observational / Non-Causal):**\n${outLines.join('\n')}`
      );
    } else {
      deterministicParts.push(
        `**Recommendation Action & Outcome Audit:** No accepted or actively tracked recommendations are logged yet under this athlete scope.`
      );
    }
  }

  deterministicParts.push(
    `*Note: These numbers reflect observational history strictly isolated to compatible cricket contexts without implying causation.*`
  );

  return {
    retrievedAt: new Date().toISOString(),
    question: input.question,
    detectedIntents,
    referenceDate,
    focusedItem,
    headline,
    keyMetrics,
    comparisons,
    relationships,
    activeRecommendationsSummary: recs.slice(0, 5).map(r => ({
      id: r.id,
      type: r.recommendationType,
      title: r.title,
      status: r.status,
      confidence: r.confidence,
      action: r.suggestedAction,
      metric: r.monitoringMetric,
    })),
    activeGoals: activeGoalsRows.map(g => ({
      id: g.id,
      title: g.title,
      domain: g.domain,
      target: g.targetValue != null ? `${g.targetMetric || 'target'} -> ${g.targetValue}` : g.targetMetric || 'qualitative',
    })),
    goalEvaluations,
    contextualRelationshipsSummary: {
      calculationVersion: contextualRelationshipsBundle.calculationVersion,
      datasetWatermark: contextualRelationshipsBundle.datasetWatermark,
      epistemicGuardrail: contextualRelationshipsBundle.epistemicGuardrail,
      robustCount: contextualRelationshipsBundle.summaryCounts.robustCount,
      supportedCount: contextualRelationshipsBundle.summaryCounts.supportedCount,
      exploratoryCount: contextualRelationshipsBundle.summaryCounts.exploratoryCount,
      insufficientCount: contextualRelationshipsBundle.summaryCounts.insufficientCount,
      prioritizedEvaluations: contextualRelationshipsBundle.prioritizedFindings.slice(0, 6).map((f) => ({
        hypothesisId: f.hypothesisId,
        name: f.name,
        categoryCode: f.categoryCode,
        eligibilityStatus: f.eligibilityStatus,
        sampleSize: f.observationCount,
        pearsonR: f.relationshipEstimate.pearson?.r ?? null,
        spearmanR: f.relationshipEstimate.spearman?.r ?? null,
        kendallTauB: f.relationshipEstimate.kendall?.tauB ?? null,
        fdrQ: f.relationshipEstimate.fdrAdjustedPValue,
        confoundedWarning: f.confoundingAudit.directionReversedOrCollapsedWhenStratified,
        outlierDriven: f.robustnessResults.classification === 'outlier_driven',
        conclusion: f.plainLanguageConclusion,
      })),
      multivariableSummaries: contextualRelationshipsBundle.multivariableModels.slice(0, 3).map((mv) => ({
        targetMetricId: mv.targetMetricId,
        method: mv.method,
        sampleSize: mv.sampleSize,
        maxVif: mv.maxVif,
        summary: mv.summary,
      })),
    },
    dataQualitySummary: {
      overallCompletenessPct: quality.overallCompletenessPercent,
      gaps: lowCompletenessDomains,
    },
    mlFoundationSummary: {
      datasetWatermark: mlBundle.datasetWatermark,
      targets: mlBundle.registryEntries.map((e) => {
        const p = mlBundle.predictions.find((pr) => pr.targetId === e.targetId);
        return {
          targetId: e.targetId,
          label: e.targetLabel,
          eligibility: e.eligibilityStatus,
          sampleSize: e.sampleSize,
          baselineMae: e.bestBaselineMae,
          selectedModelMae: e.selectedModelMae,
          estimatedValue: p && !p.suppressed ? p.estimatedValue : null,
          estimatedRange:
            p && !p.suppressed && p.estimatedRangeLow != null && p.estimatedRangeHigh != null
              ? `${p.estimatedRangeLow}–${p.estimatedRangeHigh}`
              : null,
          note: p?.explainabilitySummary ?? e.explainabilityNotes[0] ?? '',
        };
      }),
      anomalies: mlBundle.anomalies.slice(0, 4).map((a) => ({
        metricLabel: a.metricLabel,
        date: a.date,
        observedValue: a.observedValue,
        historicalMedian: a.historicalMedian,
        unit: a.unit,
        note: a.interpretationNote,
      })),
    },
    longitudinalSummary: {
      effectiveAt: longitudinalState.effectiveAt,
      declaredRole: longitudinalState.roleEvolution.declared.playingRole,
      inferredParticipation: longitudinalState.identity.inferredParticipationContext,
      dominantContext: longitudinalState.identity.dominantCricketContextLabel,
      recent90dMatches: longitudinalState.timescales['90d'].contributingMatches,
      recent90dSessions: longitudinalState.timescales['90d'].contributingTrainingSessions,
      strengths: longitudinalState.strengths.slice(0, 3).map((s) => ({
        title: s.title,
        observation: s.observation,
        sampleSize: s.sampleSize,
      })),
      opportunities: longitudinalState.developmentOpportunities.slice(0, 3).map((o) => ({
        title: o.title,
        observation: o.observation,
        sampleSize: o.sampleSize,
      })),
      personalBests: longitudinalState.personalBests.slice(0, 4).map((p) => ({
        label: p.label,
        value: p.formattedValue,
        date: p.date,
        context: p.contextLabel,
      })),
      baselineEvolutions: longitudinalState.baselineEvolution.slice(0, 3).map((b) => ({
        label: b.label,
        summary: b.shiftSummary,
        meaningfulShift: b.meaningfulShift,
      })),
      goalAlignments: longitudinalState.goalsSummary.alignment.slice(0, 4).map((g) => ({
        title: g.title,
        status: g.alignmentStatus,
        observation: g.alignmentObservation,
      })),
      roleTransitionNote: longitudinalState.roleEvolution.roleTransitionNote,
      trainingAllocationNote: longitudinalState.skillAndTrainingProfile.priorityEvolutionNote,
    },
    decisionSupportSummary: {
      datasetWatermark: decisionBundle.datasetWatermark,
      constraintsActive: decisionBundle.context.explicitConstraints.constraintFlags,
      topPriorities: decisionBundle.prioritizedDecisions.slice(0, 4).map(d => ({
        title: d.opportunity.title,
        categoryCode: d.metadata.categoryCode,
        eligibilityStatus: d.metadata.eligibilityStatus,
        priorityTier: d.metadata.priorityTier,
        score: d.metadata.priorityBreakdown.totalScore,
        action: d.opportunity.suggestedAction,
        alternatives: d.metadata.alternativeActions.slice(0, 3).map(a => ({
          label: a.label,
          tradeOffs: a.tradeOffs,
        })),
        monitoringMetrics: [
          ...d.metadata.monitoringPlan.processMetrics,
          ...d.metadata.monitoringPlan.outcomeMetrics,
        ],
        reviewDate: d.metadata.monitoringPlan.targetReviewDate,
        goalRelevance: d.metadata.goalRelevance,
        limitations: d.metadata.limitations,
      })),
      dataCollectionOpportunities: decisionBundle.dataCollectionDecisions.slice(0, 3).map(d => ({
        title: d.opportunity.title,
        observation: d.opportunity.observation,
        action: d.opportunity.suggestedAction,
      })),
      conflicts: decisionBundle.conflicts.map(c => ({
        titleSummary: c.titleSummary,
        explanation: c.explanation,
        resolutionStrategy: c.resolutionStrategy,
      })),
      freshnessAlerts: decisionBundle.freshnessAudits
        .filter(f => f.validityStatus !== 'current')
        .slice(0, 4)
        .map(f => ({
          headline: f.headline,
          validityStatus: f.validityStatus,
          reason: f.reasons[0] ?? 'Requires refresh review.',
        })),
      withheldExperimentalCount: decisionBundle.qualitySummary.blockedExperimentalModelsCount,
    },
    outcomeIntelligenceSummary: {
      datasetWatermark: outcomeBundle.datasetWatermark,
      totalTracked: outcomeBundle.summaryCounts.totalTracked,
      acceptedCount: outcomeBundle.summaryCounts.acceptedCount,
      implementedCount: outcomeBundle.summaryCounts.implementedCount,
      favourableObservedCount: outcomeBundle.summaryCounts.favourableObservedCount,
      evaluations: outcomeBundle.activeEvaluations.slice(0, 6).map(e => {
        const firstMetric = e.outcomeMetricResults[0] ?? e.processMetricResults[0];
        return {
          recommendationId: e.recommendationId,
          title: e.recommendationTitle,
          recommendationStatus: e.recommendationStatus,
          implementationStatus: e.implementation.status,
          outcomeClassification: e.outcomeClassification,
          eligibilityStatus: e.eligibilityStatus,
          perceivedUsefulness: e.independentDimensions.dimensionF_perceivedUsefulness,
          suggestedReviewDecision: e.suggestedReviewDecision,
          attributionCaveat: e.confounders.attributionCaveat,
          primaryComparison: firstMetric
            ? `${firstMetric.label}: ${firstMetric.baselineValue ?? '—'} -> ${firstMetric.followUpValue ?? '—'} ${firstMetric.unit}`
            : null,
        };
      }),
      recurringBarriers: outcomeBundle.learningProfile.recurringPracticalBarriers,
      safeguards: outcomeBundle.learningProfile.safeguardsApplied,
    },
    personalizationSummary: personalizationSlice,
    limitations,
    deterministicFallbackAnswer: enforceRecommendationNonCausation(deterministicParts.join('\n\n')),
  };
}

// ─── Groq LLM Grounding & Hallucination Safeguard ───────────────────────────

export interface GroqReplyValidationResult {
  reply: string;
  hallucinationGuarded: boolean;
  causationSanitized: boolean;
  fallbackTriggered: boolean;
  reasons: string[];
  ungroundedNumbers: string[];
}

function collectGroundedNumbers(text: string): Set<number> {
  const nums = new Set<number>([0, 100, 180, 365]);
  for (let i = 1; i <= 31; i++) nums.add(i);
  for (let y = 2000; y <= 2099; y++) nums.add(y);

  const matches = text.match(/-?\d+(?:\.\d+)?/g) ?? [];
  for (const raw of matches) {
    const val = Number(raw);
    if (!Number.isFinite(val)) continue;
    nums.add(val);
    nums.add(Math.abs(val));
    nums.add(Math.round(val));
    nums.add(Math.round(Math.abs(val)));
    nums.add(roundTo(val, 1));
    nums.add(roundTo(Math.abs(val), 1));
    nums.add(roundTo(val, 2));
    nums.add(roundTo(Math.abs(val), 2));
  }
  return nums;
}

function isGroundedNumericToken(val: number, grounded: Set<number>): boolean {
  if (!Number.isFinite(val)) return true;
  if (grounded.has(val) || grounded.has(Math.abs(val))) return true;
  // Allow +/- 0.15 rounding variance against exact decimal numbers already present in grounded evidence
  for (const g of grounded) {
    if (g > 31 && Math.abs(g - Math.abs(val)) <= 0.15) return true;
  }
  return false;
}

/**
 * Verifies an LLM explanation strictly against retrieved deterministic evidence:
 * 1. Rewrites any causal claim ("caused by", "proves", "led directly to") to associative wording.
 * 2. Detects invented/ungrounded statistics (correlations, decimals, percentages, numeric values > 31).
 * 3. Detects statistical certainty overreach when samples are inadequate or missing.
 * If invented numbers or overreach are found, falls back cleanly to deterministicFallbackAnswer.
 */
function stripUnsafeLinks(text: string): { text: string; stripped: boolean } {
  let stripped = false;
  let cleaned = text.replace(
    /\[([^\]]+)\]\(\s*(?:javascript|data|vbscript)\s*:[^)]*\)/gi,
    (_m, label) => {
      stripped = true;
      return String(label);
    }
  );
  cleaned = cleaned.replace(/\b(?:javascript|data|vbscript)\s*:[^\s)'"<>]+/gi, () => {
    stripped = true;
    return '[blocked-uri]';
  });
  return { text: cleaned, stripped };
}

export function validateAndSanitizeGroqReply(
  rawReply: string,
  evidenceBundle: FreshQuestionEvidenceBundle,
  groundedContextText = ''
): GroqReplyValidationResult {
  const linkCheck = stripUnsafeLinks(rawReply);
  const sanitized = enforceRecommendationNonCausation(linkCheck.text);
  const causationSanitized = sanitized !== linkCheck.text;
  const reasons: string[] = [];
  if (linkCheck.stripped) {
    reasons.push('Unsafe URI scheme removed from AI explanation.');
  }
  if (causationSanitized) {
    reasons.push('Causal language neutralized to non-causal associative wording.');
  }

  const corpus = `${JSON.stringify(evidenceBundle)} ${groundedContextText}`;
  const groundedNums = collectGroundedNumbers(corpus);
  const ungroundedNumbers: string[] = [];

  // 1. Check explicit correlation citations r = ...
  const corrRegex = /\br\s*(?:=|:|\bis\b)\s*(-?\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = corrRegex.exec(rawReply)) !== null) {
    const numStr = m[1];
    const numVal = Number(numStr);
    if (!groundedNums.has(numVal) && !groundedNums.has(Math.abs(numVal))) {
      ungroundedNumbers.push(`r=${numStr}`);
    }
  }

  // 2. Check percentage claims N%
  const pctRegex = /(-?\d+(?:\.\d+)?)\s*%/g;
  while ((m = pctRegex.exec(rawReply)) !== null) {
    const numStr = m[1];
    const numVal = Number(numStr);
    if (!isGroundedNumericToken(numVal, groundedNums)) {
      ungroundedNumbers.push(`${numStr}%`);
    }
  }

  // 3. Check decimal statistics & numbers > 31 (excluding calendar years)
  const statRegex = /(^|[^.\w/-])(-?\d+(?:\.\d+)?)(?![\w%/-])/g;
  while ((m = statRegex.exec(rawReply)) !== null) {
    const numStr = m[2];
    const numVal = Number(numStr);
    const hasDecimal = numStr.includes('.');
    if (!hasDecimal && Math.abs(numVal) <= 31) continue;
    if (!hasDecimal && numVal >= 2000 && numVal <= 2099) continue;
    if (!isGroundedNumericToken(numVal, groundedNums)) {
      ungroundedNumbers.push(numStr);
    }
  }

  const uniqueUngrounded = Array.from(new Set(ungroundedNumbers));
  if (uniqueUngrounded.length > 0) {
    reasons.push(
      `Ungrounded statistic(s) blocked (${uniqueUngrounded.slice(0, 5).join(', ')}); replaced with verified DB evidence.`
    );
  }

  // 4. Detect statistical certainty overreach or fabricated ML accuracy/validated forecast claims
  const hasAdequateRel = evidenceBundle.relationships.some(r => r.adequateSample);
  if (
    !hasAdequateRel &&
    /\b(statistically significant|strong statistical proof|conclusively proves|definitive correlation)\b/i.test(rawReply)
  ) {
    reasons.push('Asserted statistical certainty despite insufficient/preliminary sample size.');
  }
  const hasValidatedMl = Boolean(
    evidenceBundle.mlFoundationSummary?.targets.some(t => t.eligibility === 'VALIDATED_FOR_LIMITED_USE')
  );
  if (
    /\b(model accuracy|prediction accuracy|accuracy rate)\b/i.test(rawReply) ||
    (!hasValidatedMl && /\b(validated forecast|confirmed prediction|ml model predicts)\b/i.test(rawReply)) ||
    /\b(ability score|athlete rating|overall rating|skill rating)\s*(?:of|is|:)?\s*\d+/i.test(rawReply) ||
    /\b(?:batting|bowling|fielding|fitness)\s+(?:score|rating)?\s*\d+\s*\/\s*100\b/i.test(rawReply)
  ) {
    reasons.push('Asserted unvalidated ML forecast, fabricated accuracy, or arbitrary athlete ability rating.');
  }
  if (
    /\b(recommendation effectiveness|effectiveness rate|effectiveness score|worked \d+%|proved the recommendation)\b/i.test(
      rawReply
    ) ||
    /\b(recommendation (?:directly )?(?:caused|produced|drove|delivered) (?:your|the))\b/i.test(rawReply)
  ) {
    reasons.push('Asserted causal recommendation attribution or fabricated effectiveness percentage.');
  }
  if (
    /\b(mentally weak|naturally talented|undisciplined athlete|psychologically|personality flaw|silently updated your (?:goal|match|role))\b/i.test(
      rawReply
    )
  ) {
    reasons.push('Asserted prohibited psychological label or claimed silent authoritative record overwrite.');
  }

  // 5. Enforce Prompt 44 safety & scope rules (block medical diagnoses, injury/rehab prescriptions, extreme diets/supplements, or eligibility overrides)
  const decisionSafety = validateRecommendationSafetyAndScope(rawReply);
  if (!decisionSafety.safe) {
    for (const v of decisionSafety.violations) {
      reasons.push(`Safety boundary violation blocked: ${v}`);
    }
  }
  const hasAnyValidatedPriority =
    (evidenceBundle.decisionSupportSummary?.topPriorities.length ?? 0) > 0;
  if (
    !hasAnyValidatedPriority &&
    /\b(officially approved|cleared by clinical|high-confidence medical recommendation|validated high priority intervention)\b/i.test(
      rawReply
    )
  ) {
    reasons.push('Attempted to override recommendation eligibility or claim clinical clearance.');
  }

  const hardBlocked =
    uniqueUngrounded.length > 0 ||
    !decisionSafety.safe ||
    reasons.some(
      r =>
        r.includes('Asserted statistical certainty') ||
        r.includes('Asserted unvalidated ML forecast') ||
        r.includes('override recommendation eligibility') ||
        r.includes('causal recommendation attribution') ||
        r.includes('prohibited psychological label')
    );
  return {
    reply: hardBlocked ? evidenceBundle.deterministicFallbackAnswer : sanitized,
    hallucinationGuarded: causationSanitized || hardBlocked || linkCheck.stripped,
    causationSanitized,
    fallbackTriggered: hardBlocked,
    reasons,
    ungroundedNumbers: uniqueUngrounded,
  };
}
