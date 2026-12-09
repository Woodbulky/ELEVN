'use server';

/**
 * ELEVN Intelligence Action
 * 
 * Architecture:
 * DATABASE → ANALYTICS ENGINE → EVIDENCE ENGINE → CONFIDENCE ENGINE → GROQ → EXPLANATION
 * 
 * The LLM receives ONLY validated, deterministic evidence.
 * It must NEVER independently calculate statistics.
 * It converts structured evidence into natural language and interactive discussion.
 */

import { and, asc, eq, desc } from 'drizzle-orm';
import { z } from 'zod';
import { getDefaultAIProvider } from '@/lib/ai-provider';
import { getDb, schema } from '@/lib/db';
import { RateLimitAppError, ValidationAppError } from '@/lib/errors/categories';
import { recommendationFeedbackSchema } from '@/lib/validation/schemas';
import { logger } from '@/lib/errors/logger';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getAthlete } from './profile';
import { revalidateAppPaths } from '@/lib/navigation/revalidate';
import { parseJsonStringArray } from '@/services/onboarding/onboarding-service';
import { getActiveScope } from '@/lib/environment';
import {
  consumePersistentRateLimit,
  INTELLIGENCE_RATE_LIMITS,
} from '@/lib/security/rate-limit';
import { calculateTrainingLoad } from '@/engines/training-load';
import { computeBaseline, computeDeviation } from '@/engines/personal-baseline';
import { getContextGroupStats, buildContextLabel, extractMatchContext } from '@/engines/contextual-baseline';
import { calculateAggregatedBatting, calculateAggregatedBowling, oversToBalls } from '@/engines/cricket-metrics';
import {
  buildTopicKey,
  enforceRecommendationNonCausation,
  evaluateAndPersistDecisionBundle,
  generateDailyRecommendation,
  generateImmediateRecommendation,
  generateWeeklyRecommendation,
  listStructuredRecommendations,
  matchRelevantAthleteGoal,
  persistValidatedRecommendation,
  updateRecommendationStatusAndFeedback,
  type RecommendationGenerationOutcome,
  type StructuredRecommendationDTO,
} from '@/services/intelligence/recommendation-engine';
import {
  evaluateDecisionSupportBundle,
  type DecisionSupportBundle,
  type RecommendationFeedbackCategory,
} from '@/services/decisions';
import { createScopedDatasetCache } from '@/services/analytics';
import {
  listConversationSessions,
  listStructuredInsights,
  loadConversationMessages,
  type ConversationMessageView,
  type ConversationSessionView,
  type StructuredInsightView,
} from '@/services/intelligence/question-evidence';
import {
  executeIntelligenceChatTurn,
  validateChatTurnInput,
  type ChatTurnOptions,
  type ChatTurnResponse,
  type IntelligenceContext,
} from '@/services/intelligence/chat-service';
import {
  evaluateAllGoalsProgress,
  type GoalEvaluationDTO,
} from '@/services/goals';
import {
  type ActionResult,
  type RecommendationStatus,
  type RecommendationType,
} from '@/types';

const groqStructuredRecSchema = z.object({
  headline: z.string().trim().min(1).max(200),
  observation: z.string().trim().max(1500).optional(),
  summary: z.string().trim().min(1).max(2500),
  evidence: z.array(z.string().trim().min(1).max(500)).min(1).max(12),
  recommendation: z.string().trim().min(1).max(2000),
  monitor: z.string().trim().min(1).max(400),
});

function serializePromptContextCapped(payload: unknown, maxChars = 12_000): string {
  const raw = JSON.stringify(payload);
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars)}\n... [truncated]`;
}

// ─── Types ──────────────────────────────────────────────────────────────────

export type { IntelligenceContext, ChatTurnOptions, ChatTurnResponse };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

// ─── Build Intelligence Context ─────────────────────────────────────────────

export async function getIntelligenceContext(): Promise<ActionResult<IntelligenceContext>> {
  try {
    const db = getDb();
    const scope = await getActiveScope();
    const athlete = await getAthlete();

    // No athlete yet — return a context that signals zero data to the UI and AI
    if (!athlete) {
      return {
        success: true,
        data: {
          environment: { mode: scope.mode, dataClass: scope.dataClass },
          athlete: { name: '', role: null, battingStyle: null, bowlingStyle: null, level: null },
          currentState: {
            battingSR: null, battingBaseline: null, battingDeviation: null,
            bowlingEcon: null, bowlingBaseline: null, bowlingDeviation: null,
            load7d: 0, load28d: 0, acwr: null, acwrClass: 'No data', loadTrend: 'No data',
            latestSleep: null, sleepBaseline: null, sleepDeviation: null,
            latestRecoveryScore: null, recoveryBaseline: null,
            matchCount: 0, sessionCount: 0,
          },
          recentMatches: [],
          recentInsights: [],
          contextGroups: [],
        },
      };
    }

    // Batting & Bowling stats (strictly scoped by athleteId, dataClass, recordStatus='active', ordered chronologically)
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
    const batStats = calculateAggregatedBatting(allBatting);
    const bowlStats = calculateAggregatedBowling(allBowling);

    // Batting baseline
    const battingSRs = allBatting
      .filter(b => b.balls > 0 && b.dismissal !== 'Did Not Bat')
      .map(b => (b.runs / b.balls) * 100);
    const battingBaseline = battingSRs.length >= 3 ? computeBaseline(battingSRs, 'batting_sr', '28d') : null;
    const lastBattingSR = battingSRs.length > 0 ? battingSRs[battingSRs.length - 1] : null;
    const battingDev = lastBattingSR !== null && battingBaseline && battingBaseline.sampleCount > 0
      ? computeDeviation(lastBattingSR, battingBaseline)
      : null;

    // Bowling baseline (base-6 Cricket overs -> balls conversion)
    const bowlingEcons = allBowling
      .filter(b => oversToBalls(b.overs) > 0)
      .map(b => b.runsConceded / (oversToBalls(b.overs) / 6));
    const bowlingBaseline = bowlingEcons.length >= 3 ? computeBaseline(bowlingEcons, 'bowling_econ', '28d') : null;
    const lastBowlingEcon = bowlingEcons.length > 0 ? bowlingEcons[bowlingEcons.length - 1] : null;
    const bowlingDev = lastBowlingEcon !== null && bowlingBaseline && bowlingBaseline.sampleCount > 0
      ? computeDeviation(lastBowlingEcon, bowlingBaseline)
      : null;

    // Training load
    const allSessions = db.select().from(schema.activitySessions)
      .where(and(
        eq(schema.activitySessions.athleteId, athlete.id),
        eq(schema.activitySessions.dataClass, scope.dataClass),
        eq(schema.activitySessions.recordStatus, 'active')
      )).all();
    const trainingLoad = calculateTrainingLoad(allSessions);

    // Sleep
    const sleepRecs = db.select().from(schema.sleepRecords)
      .where(and(
        eq(schema.sleepRecords.athleteId, athlete.id),
        eq(schema.sleepRecords.dataClass, scope.dataClass),
        eq(schema.sleepRecords.recordStatus, 'active')
      ))
      .orderBy(desc(schema.sleepRecords.date)).all();
    const latestSleep = sleepRecs.length > 0 ? sleepRecs[0].durationHours : null;
    const sleepDurations = sleepRecs.map(s => s.durationHours);
    const sleepBaseline = sleepDurations.length >= 3 ? computeBaseline(sleepDurations, 'sleep_duration', '28d') : null;
    const sleepDev = latestSleep !== null && sleepBaseline && sleepBaseline.sampleCount > 0
      ? computeDeviation(latestSleep, sleepBaseline)
      : null;

    // Recovery (only average recorded dimensions; never synthesize missing dimensions with 5)
    const recoveryRecs = db.select().from(schema.recoveryRecords)
      .where(and(
        eq(schema.recoveryRecords.athleteId, athlete.id),
        eq(schema.recoveryRecords.dataClass, scope.dataClass),
        eq(schema.recoveryRecords.recordStatus, 'active')
      ))
      .orderBy(desc(schema.recoveryRecords.date)).all();
    const scoreOfRecovery = (r: typeof recoveryRecs[number]): number | null => {
      const parts: number[] = [];
      if (r.energy != null) parts.push(r.energy * 10);
      if (r.fatigue != null) parts.push((10 - r.fatigue) * 10);
      if (r.soreness != null) parts.push((10 - r.soreness) * 10);
      if (r.stress != null) parts.push((10 - r.stress) * 10);
      return parts.length > 0 ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
    };
    const latestRecovery = recoveryRecs.length > 0 ? scoreOfRecovery(recoveryRecs[0]) : null;
    const recoveryScores = recoveryRecs
      .map(scoreOfRecovery)
      .filter((v): v is number => v != null);
    const recoveryBaseline = recoveryScores.length >= 3 ? computeBaseline(recoveryScores, 'recovery_score', '28d') : null;

    // Recent matches (last 5) — reuse already-loaded batting/bowling arrays to eliminate 10 N+1 queries
    const battingByMatchId = new Map(allBatting.map(b => [b.matchId, b]));
    const bowlingByMatchId = new Map(allBowling.map(b => [b.matchId, b]));
    const recentMatchRows = [...activeMatchesAsc].reverse().slice(0, 5);
    const recentMatches = recentMatchRows.map(m => {
      const bat = battingByMatchId.get(m.id);
      const bowl = bowlingByMatchId.get(m.id);
      const bowlBalls = bowl ? oversToBalls(bowl.overs) : 0;
      const ctx = extractMatchContext(m);
      return {
        date: m.date,
        opponent: m.opponent || 'Unknown',
        format: m.format,
        contextLabel: buildContextLabel(ctx),
        result: m.result,
        battingRuns: bat ? bat.runs : null,
        battingBalls: bat ? bat.balls : null,
        battingSR: bat && bat.balls > 0 ? Number(((bat.runs / bat.balls) * 100).toFixed(1)) : null,
        bowlingWickets: bowl ? (bowl.wickets || 0) : null,
        bowlingEcon: bowl && bowlBalls > 0 ? Number((bowl.runsConceded / (bowlBalls / 6)).toFixed(2)) : null,
      };
    });

    // Recent insights
    const recentInsightRows = db.select().from(schema.insights)
      .where(and(
        eq(schema.insights.athleteId, athlete.id),
        eq(schema.insights.dataClass, scope.dataClass),
        eq(schema.insights.recordStatus, 'active')
      ))
      .orderBy(desc(schema.insights.date)).limit(5).all();

    const matchCount = activeMatchesAsc.length;

    return {
      success: true,
      data: {
        environment: { mode: scope.mode, dataClass: scope.dataClass },
        athlete: {
          name: athlete.name,
          role: athlete.playingRole,
          battingStyle: athlete.battingStyle,
          bowlingStyle: athlete.bowlingStyle,
          level: athlete.experienceLevel,
          primaryFormats: parseJsonStringArray(athlete.primaryFormatsJson),
          developmentPriorities: parseJsonStringArray(athlete.developmentPrioritiesJson),
          primaryGoalTitle: athlete.primaryGoalTitle ?? null,
          trainingEnvironment: athlete.trainingEnvironment ?? null,
          trainingAvailability: athlete.trainingAvailability ?? null,
        },
        currentState: {
          battingSR: batStats.overallStrikeRate,
          battingBaseline: battingBaseline?.mean ?? null,
          battingDeviation: battingDev?.percentDeviation ?? null,
          bowlingEcon: bowlStats.overallEconomy,
          bowlingBaseline: bowlingBaseline?.mean ?? null,
          bowlingDeviation: bowlingDev?.percentDeviation ?? null,
          load7d: trainingLoad.load7d,
          load28d: trainingLoad.load28d,
          acwr: trainingLoad.acwr,
          acwrClass: trainingLoad.acwrClassification,
          loadTrend: trainingLoad.loadTrend,
          latestSleep: latestSleep,
          sleepBaseline: sleepBaseline?.mean ?? null,
          sleepDeviation: sleepDev?.percentDeviation ?? null,
          latestRecoveryScore: latestRecovery,
          recoveryBaseline: recoveryBaseline?.mean ?? null,
          matchCount,
          sessionCount: allSessions.length,
        },
        recentMatches,
        recentInsights: recentInsightRows.map(i => ({
          date: i.date,
          category: i.category,
          title: i.title,
          confidence: i.confidence,
          explanation: i.explanation,
        })),
        contextGroups: getContextGroupStats(athlete.id, scope.dataClass),
      },
    };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getIntelligenceContext',
      fallbackMessage: 'Failed to build intelligence context.',
    });
  }
}

// ─── Generate Structured Recommendation ─────────────────────────────────────

export async function generateStructuredRecommendation(
  analysisData: {
    matchId?: string | null;
    date?: string;
    overallAssessment?: string;
    confidence?: { level?: string | null } | null;
    battingAnalysis?: unknown;
    bowlingAnalysis?: unknown;
    factors?: unknown;
  } | null | undefined,
  insightData: {
    id?: string | null;
    confidence?: string | null;
    category?: string;
    title?: string;
    explanation?: string;
  } | null | undefined
): Promise<
  ActionResult<{
    headline: string;
    observation: string;
    summary: string;
    evidence: string[];
    recommendation: string;
    monitor: string;
    confidence: string;
    status: RecommendationStatus;
    creationDate: string;
    relevantGoalTitle?: string | null;
    recommendationDto?: StructuredRecommendationDTO | null;
  }>
> {
  try {
    const scope = await getActiveScope();
    const athlete = await getAthlete();
    const db = getDb();

    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:generate',
      key: `${athlete?.id ?? scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        `Rate limit exceeded. Please wait ${rl.retryAfterSeconds}s before requesting another recommendation.`
      );
    }

    const confidenceRaw =
      typeof analysisData?.confidence?.level === 'string'
        ? analysisData.confidence.level.toLowerCase()
        : typeof insightData?.confidence === 'string'
          ? insightData.confidence.toLowerCase()
          : 'moderate';

    if (confidenceRaw === 'insufficient') {
      return {
        success: false,
        error:
          'Cannot generate recommendation: evidence is currently insufficient. Log more comparable sessions to build a baseline first.',
      };
    }

    const rawMatchId =
      typeof analysisData?.matchId === 'string' && analysisData.matchId.trim()
        ? analysisData.matchId.trim()
        : null;
    const rawInsightId =
      typeof insightData?.id === 'string' && insightData.id.trim()
        ? insightData.id.trim()
        : null;

    let matchId: string | null = null;
    if (rawMatchId) {
      if (!athlete) {
        return {
          success: false,
          error: 'Referenced match does not belong to the active athlete scope.',
        };
      }
      const ownedMatch = db
        .select({ id: schema.matches.id })
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.id, rawMatchId),
            eq(schema.matches.athleteId, athlete.id),
            eq(schema.matches.dataClass, scope.dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .get();
      if (!ownedMatch) {
        return {
          success: false,
          error: 'Referenced match does not belong to the active athlete scope.',
        };
      }
      matchId = ownedMatch.id;
    }

    let insightId: string | null = null;
    if (rawInsightId) {
      if (!athlete) {
        return {
          success: false,
          error: 'Referenced insight does not belong to the active athlete scope.',
        };
      }
      const ownedInsight = db
        .select({ id: schema.insights.id })
        .from(schema.insights)
        .where(
          and(
            eq(schema.insights.id, rawInsightId),
            eq(schema.insights.athleteId, athlete.id),
            eq(schema.insights.dataClass, scope.dataClass),
            eq(schema.insights.recordStatus, 'active')
          )
        )
        .get();
      if (!ownedInsight) {
        return {
          success: false,
          error: 'Referenced insight does not belong to the active athlete scope.',
        };
      }
      insightId = ownedInsight.id;
    }

    const nowIso = new Date().toISOString();
    const todayDate = nowIso.split('T')[0];
    const recDate = typeof analysisData?.date === 'string' ? analysisData.date : todayDate;

    const aiProvider = getDefaultAIProvider();

    // If Groq is unconfigured but we have a persisted match/athlete, fall back cleanly to deterministic engine
    if (!aiProvider.isConfigured()) {
      if (athlete && matchId) {
        const outcome = await generateImmediateRecommendation({
          athleteId: athlete.id,
          dataClass: scope.dataClass,
          target: 'match',
          entityId: matchId,
          date: recDate,
          insightId,
          db,
        });
        if (!outcome.generated && !outcome.recommendation) {
          return {
            success: false,
            error:
              outcome.suppressedReason === 'dismissed_cooldown'
                ? 'Skipped: a similar recommendation was recently dismissed.'
                : 'Cannot generate recommendation: evidence is currently insufficient.',
          };
        }
        const dto = outcome.recommendation!;
        return {
          success: true,
          data: {
            headline: dto.title,
            observation: dto.observation,
            summary: dto.reasoning,
            evidence: dto.supportingEvidence,
            recommendation: dto.suggestedAction,
            monitor: dto.monitoringMetric || 'performance_metric',
            confidence: dto.confidence,
            status: dto.status,
            creationDate: dto.creationDate,
            relevantGoalTitle: dto.relevantGoal?.title ?? null,
            recommendationDto: dto,
          },
        };
      }
      return { success: false, error: 'GROQ_API_KEY is not configured.' };
    }

    const prompt = `
You are ELEVN, a premium sports performance intelligence system.
Analyze the following match analysis data and existing insights to generate a structured recommendation.
Never claim causation from observational data. Focus strictly on the provided validated evidence.

Data:
${serializePromptContextCapped({ analysis: analysisData, insight: insightData })}

You must return a raw JSON object with exactly these fields:
{
  "headline": "A short, punchy 3-6 word title (e.g. 'Prioritize pre-match sleep recovery')",
  "observation": "Exact concise statement of what was observed in the metric/context.",
  "summary": "Clear non-causal reasoning tying baseline deviation to surrounding factors.",
  "evidence": ["Bullet point 1", "Bullet point 2"],
  "recommendation": "The concrete suggested action to test next.",
  "monitor": "Exact metric to watch next."
}
No markdown formatting, just the raw JSON object.`;

    let parsed: z.infer<typeof groqStructuredRecSchema> | null = null;
    try {
      const completion = await aiProvider.generateCompletion({
        operation: 'intelligence.structuredRec',
        messages: [{ role: 'system', content: prompt }],
        temperature: 0.1,
        responseFormat: 'json_object',
      });

      const rawReply = completion.content;
      if (!rawReply) {
        throw new Error('Groq returned an empty structured recommendation.');
      }
      const rawJson = JSON.parse(rawReply);
      const checked = groqStructuredRecSchema.safeParse(rawJson);
      if (!checked.success) {
        throw new Error('Groq structured recommendation failed schema validation.');
      }
      parsed = checked.data;
    } catch (groqErr) {
      const classified = aiProvider.classifyError(groqErr);
      logger.warn(
        'actions.generateStructuredRecommendation.groq',
        groqErr instanceof Error ? groqErr.message : 'Groq recommendation failed',
        { category: classified.category, context: { kind: classified.kind, hasMatchId: Boolean(matchId) } }
      );

      // Graceful deterministic fallback whenever persisted match evidence exists
      if (athlete && matchId) {
        const outcome = await generateImmediateRecommendation({
          athleteId: athlete.id,
          dataClass: scope.dataClass,
          target: 'match',
          entityId: matchId,
          date: recDate,
          insightId,
          db,
        });
        if (!outcome.generated && !outcome.recommendation) {
          return {
            success: false,
            error:
              outcome.suppressedReason === 'dismissed_cooldown'
                ? 'Skipped: a similar recommendation was recently dismissed.'
                : 'Cannot generate recommendation: evidence is currently insufficient.',
          };
        }
        const dto = outcome.recommendation!;
        return {
          success: true,
          data: {
            headline: dto.title,
            observation: dto.observation,
            summary: dto.reasoning,
            evidence: dto.supportingEvidence,
            recommendation: dto.suggestedAction,
            monitor: dto.monitoringMetric || 'performance_metric',
            confidence: dto.confidence,
            status: dto.status,
            creationDate: dto.creationDate,
            relevantGoalTitle: dto.relevantGoal?.title ?? null,
            recommendationDto: dto,
          },
        };
      }

      return {
        success: false,
        category: classified.category,
        error: classified.safeUserMessage,
      };
    }

    const cleanCategory =
      typeof insightData?.category === 'string' && insightData.category.trim()
        ? insightData.category.trim()
        : 'performance';
    const validConfidence =
      confidenceRaw === 'high' || confidenceRaw === 'moderate' || confidenceRaw === 'low'
        ? confidenceRaw
        : 'moderate';

    const cleanHeadline = parsed.headline || 'Performance Recommendation';
    const cleanObservation = enforceRecommendationNonCausation(
      parsed.observation || parsed.summary || cleanHeadline
    );
    const cleanReasoning = enforceRecommendationNonCausation(parsed.summary || cleanObservation);
    const cleanEvidence = (Array.isArray(parsed.evidence) ? parsed.evidence : []).map(
      enforceRecommendationNonCausation
    );
    const cleanAction = enforceRecommendationNonCausation(parsed.recommendation || '');
    const monitorMetric = parsed.monitor || 'performance_metric';

    let recommendationDto: StructuredRecommendationDTO | null = null;
    if (athlete) {
      const matchedGoal = matchRelevantAthleteGoal(db, athlete.id, scope.dataClass, cleanCategory, monitorMetric);
      const topicKey = buildTopicKey(cleanCategory, monitorMetric, matchId ? 'match' : 'general');
      const dedupeKey = `rec|GROQ|${athlete.id}|${scope.dataClass}|${matchId ?? 'none'}|${insightId ?? 'none'}|${cleanCategory}|${recDate}`;

      const outcome = persistValidatedRecommendation(
        {
          recommendationType: 'immediate',
          category: cleanCategory,
          topicKey,
          title: cleanHeadline,
          observation: cleanObservation,
          reasoning: cleanReasoning,
          supportingEvidence: cleanEvidence,
          confidence: validConfidence,
          confidenceScore: null,
          suggestedAction: cleanAction,
          monitoringMetric: monitorMetric,
          goalId: matchedGoal?.id ?? null,
          matchId,
          insightId,
          dedupeKey,
          source: 'groq',
          modelUsed: 'openai/gpt-oss-120b',
        },
        {
          athleteId: athlete.id,
          dataClass: scope.dataClass,
          date: recDate,
          db,
        }
      );

      if (!outcome.generated && !outcome.recommendation) {
        return {
          success: false,
          error:
            outcome.suppressedReason === 'dismissed_cooldown'
              ? 'Recommendation skipped because this topic was recently dismissed.'
              : 'Recommendation suppressed due to duplicate active item or cooldown.',
        };
      }
      recommendationDto = outcome.recommendation;
    }

    return {
      success: true,
      data: {
        headline: cleanHeadline,
        observation: cleanObservation,
        summary: cleanReasoning,
        evidence: cleanEvidence,
        recommendation: cleanAction,
        monitor: monitorMetric,
        confidence: recommendationDto?.confidence ?? validConfidence,
        status: recommendationDto?.status ?? 'new',
        creationDate: recommendationDto?.creationDate ?? recDate,
        relevantGoalTitle: recommendationDto?.relevantGoal?.title ?? null,
        recommendationDto,
      },
    };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.generateStructuredRecommendation',
      fallbackMessage: 'Failed to generate recommendation.',
    });
  }
}

// ─── Recommendation Feed, Status Workflow & Multi-Horizon Triggers ──────────

export async function getRecommendationsFeedAction(filters?: {
  type?: RecommendationType;
  status?: RecommendationStatus;
  limit?: number;
}): Promise<ActionResult<StructuredRecommendationDTO[]>> {
  try {
    const scope = await getActiveScope();
    const list = listStructuredRecommendations({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      recommendationType: filters?.type,
      status: filters?.status,
      limit: filters?.limit ?? 40,
    });
    return { success: true, data: list };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getRecommendationsFeed',
      fallbackMessage: 'Failed to load recommendations.',
    });
  }
}

export async function updateRecommendationStatusAction(
  recommendationId: string,
  status: RecommendationStatus,
  userFeedbackNote?: string,
  expectedUpdatedAt?: string,
  decisionMeta?: {
    feedbackCategory?: RecommendationFeedbackCategory | null;
    selectedAlternativeId?: string | null;
    deferredUntil?: string | null;
  }
): Promise<ActionResult<StructuredRecommendationDTO>> {
  try {
    const parsed = recommendationFeedbackSchema.safeParse({
      recommendationId,
      status,
      userFeedbackNote,
      expectedUpdatedAt,
      feedbackCategory: decisionMeta?.feedbackCategory,
      selectedAlternativeId: decisionMeta?.selectedAlternativeId,
      deferredUntil: decisionMeta?.deferredUntil,
    });
    if (!parsed.success) {
      throw new ValidationAppError(parsed.error.issues[0]?.message || 'Invalid recommendation feedback payload.');
    }
    const scope = await getActiveScope();
    const updated = updateRecommendationStatusAndFeedback({
      recommendationId: parsed.data.recommendationId,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      status: parsed.data.status,
      userFeedbackNote: parsed.data.userFeedbackNote ?? undefined,
      expectedUpdatedAt: parsed.data.expectedUpdatedAt,
      feedbackCategory: parsed.data.feedbackCategory as RecommendationFeedbackCategory | null | undefined,
      selectedAlternativeId: parsed.data.selectedAlternativeId,
      deferredUntil: parsed.data.deferredUntil,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/report']);
    return { success: true, data: updated };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.updateRecommendationStatus',
      fallbackMessage: 'Failed to update recommendation status.',
    });
  }
}

export async function getDecisionSupportBundleAction(): Promise<ActionResult<DecisionSupportBundle>> {
  try {
    const scope = await getActiveScope();
    const bundle = evaluateDecisionSupportBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return { success: true, data: bundle };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.getDecisionSupportBundle',
      fallbackMessage: 'Failed to evaluate decision-support priorities.',
    });
  }
}

export async function runDecisionAuditAction(persistTopN = 2): Promise<
  ActionResult<{ bundle: DecisionSupportBundle; persistedRecommendations: StructuredRecommendationDTO[] }>
> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:generate',
      key: `${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        `Rate limit exceeded. Please wait ${rl.retryAfterSeconds}s before running decision audit.`
      );
    }
    const out = evaluateAndPersistDecisionBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      persistTopN,
    });
    revalidateAppPaths(['/', '/insights', '/goals', '/report']);
    return { success: true, data: out };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.runDecisionAudit',
      fallbackMessage: 'Failed to run decision-support audit.',
    });
  }
}

export async function generateRecommendationsByTypeAction(
  type: RecommendationType
): Promise<ActionResult<RecommendationGenerationOutcome>> {
  try {
    const scope = await getActiveScope();
    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:generate',
      key: `${scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.recommendation,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        `Rate limit exceeded. Please wait ${rl.retryAfterSeconds}s before generating recommendations.`
      );
    }
    const db = getDb();

    if (type === 'daily') {
      const res = await generateDailyRecommendation({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        db,
      });
      revalidateAppPaths(['/', '/insights', '/report']);
      return { success: true, data: res };
    }

    if (type === 'weekly') {
      const res = await generateWeeklyRecommendation({
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        db,
      });
      revalidateAppPaths(['/', '/insights', '/report']);
      return { success: true, data: res };
    }

    // Immediate: compare latest active match vs latest active training session and pick most recent
    const latestMatch = db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.athleteId, scope.athleteId),
          eq(schema.matches.dataClass, scope.dataClass),
          eq(schema.matches.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.matches.date), desc(schema.matches.createdAt))
      .get();

    const latestSess = db
      .select()
      .from(schema.activitySessions)
      .where(
        and(
          eq(schema.activitySessions.athleteId, scope.athleteId),
          eq(schema.activitySessions.dataClass, scope.dataClass),
          eq(schema.activitySessions.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.activitySessions.date), desc(schema.activitySessions.createdAt))
      .get();

    if (!latestMatch && !latestSess) {
      return {
        success: true,
        data: {
          generated: false,
          suppressedReason: 'insufficient_evidence',
          recommendationId: null,
          recommendation: null,
          feedbackContextApplied: ['No matches or training sessions logged yet for immediate analysis.'],
        },
      };
    }

    const useMatch =
      latestMatch && (!latestSess || latestMatch.date >= latestSess.date);

    const res = await generateImmediateRecommendation({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      target: useMatch ? 'match' : 'training',
      entityId: useMatch ? latestMatch!.id : latestSess!.id,
      date: useMatch ? latestMatch!.date : latestSess!.date,
      activityHint: useMatch ? latestMatch!.format : latestSess!.activityType,
      db,
    });
    revalidateAppPaths(['/', '/insights', '/report']);
    return { success: true, data: res };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.generateRecommendationsByType',
      fallbackMessage: 'Failed to generate recommendation.',
    });
  }
}

// ─── Chat with ELEVN ────────────────────────────────────────────────────────

export async function chatWithElevn(
  messages: { role: 'user' | 'assistant'; content: string }[],
  sessionOrOptions?: string | ChatTurnOptions
): Promise<ActionResult<ChatTurnResponse>> {
  try {
    const rawOpts =
      typeof sessionOrOptions === 'string'
        ? { sessionId: sessionOrOptions }
        : sessionOrOptions;
    const validated = validateChatTurnInput(messages, rawOpts);
    if (!validated.ok) {
      throw new ValidationAppError(validated.error);
    }

    const scope = await getActiveScope();
    const athlete = await getAthlete();

    const rl = consumePersistentRateLimit({
      bucket: 'intelligence:chat',
      key: `${athlete?.id ?? scope.athleteId}:${scope.dataClass}`,
      ...INTELLIGENCE_RATE_LIMITS.chat,
    });
    if (!rl.allowed) {
      throw new RateLimitAppError(
        rl.retryAfterSeconds,
        `Rate limit exceeded. Please wait ${rl.retryAfterSeconds}s before sending another message.`
      );
    }

    const contextResult = await getIntelligenceContext();
    if (!contextResult.success) {
      return {
        success: false,
        error: contextResult.error,
        category: contextResult.category,
        correlationId: contextResult.correlationId,
      };
    }

    const res = await executeIntelligenceChatTurn({
      athleteId: athlete?.id ?? scope.athleteId,
      dataClass: scope.dataClass,
      messages: validated.messages,
      contextData: contextResult.data,
      persistAthleteExists: Boolean(athlete),
      sessionId: validated.options.sessionId,
      focusRecommendationId: validated.options.focusRecommendationId,
      focusInsightId: validated.options.focusInsightId,
      focusMatchId: validated.options.focusMatchId,
      focusGoalId: validated.options.focusGoalId,
    });

    return { success: true, data: res };
  } catch (error: unknown) {
    return actionErrorResult(error, {
      operation: 'actions.chatWithElevn',
      fallbackMessage: 'Failed to communicate with ELEVN.',
    });
  }
}

export async function loadConversationSessionAction(
  sessionId: string
): Promise<ActionResult<ConversationMessageView[]>> {
  try {
    if (!sessionId || !sessionId.trim()) {
      throw new ValidationAppError('Session ID is required.');
    }
    const scope = await getActiveScope();
    const messages = loadConversationMessages({
      sessionId,
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return { success: true, data: messages };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.loadConversationSession',
      fallbackMessage: 'Failed to load conversation history.',
    });
  }
}

export async function getIntelligenceWorkspaceDataAction(options?: {
  sessionId?: string | null;
}): Promise<
  ActionResult<{
    insights: StructuredInsightView[];
    recommendations: StructuredRecommendationDTO[];
    goals: GoalEvaluationDTO[];
    sessions: ConversationSessionView[];
    activeSessionId: string | null;
    activeMessages: ConversationMessageView[];
    decisionSupportBundle: DecisionSupportBundle;
  }>
> {
  try {
    const scope = await getActiveScope();
    const db = getDb();
    const datasetCache = createScopedDatasetCache(db, scope.athleteId, scope.dataClass);
    const insights = listStructuredInsights({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 15,
    });
    const recommendations = listStructuredRecommendations({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 40,
      datasetCache,
    });
    const goals = evaluateAllGoalsProgress({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      datasetCache,
    });
    const decisionSupportBundle = evaluateDecisionSupportBundle({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      db,
      datasetCache,
    });
    const sessions = listConversationSessions({
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
      limit: 15,
    });
    const requestedSessionId = options?.sessionId?.trim() || null;
    const matchedSession = requestedSessionId
      ? sessions.find(s => s.id === requestedSessionId)
      : undefined;
    const activeSessionId = matchedSession?.id ?? sessions[0]?.id ?? null;
    const activeMessages = activeSessionId
      ? loadConversationMessages({
          sessionId: activeSessionId,
          athleteId: scope.athleteId,
          dataClass: scope.dataClass,
        })
      : [];

    return {
      success: true,
      data: {
        insights,
        recommendations,
        goals,
        sessions,
        activeSessionId,
        activeMessages,
        decisionSupportBundle,
      },
    };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getIntelligenceWorkspaceData',
      fallbackMessage: 'Failed to load intelligence workspace data.',
    });
  }
}
