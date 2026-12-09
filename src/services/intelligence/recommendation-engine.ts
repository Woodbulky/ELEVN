import { labelForUnit } from '@/lib/display-labels';
import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { AthleteGoal, Recommendation } from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { ConflictAppError, NotFoundAppError } from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import {
  sanitizeAssociativeLanguage,
  type DeterministicFindingPackage,
} from '@/services/analytics/confidence-rubric';
import {
  generateAthleticFindingEvidence,
  generateMatchFindingEvidence,
  generateRecoveryFindingEvidence,
  type AthleticEvidenceMetric,
} from '@/services/analytics/evidence-confidence-engine';
import { getPerformanceRelationships } from '@/services/analytics/performance-relationships';
import { getCricketPerformanceAnalytics } from '@/services/analytics/cricket-performance';
import { createScopedDatasetCache, roundTo, subtractDaysIso, todayIsoDate, type AnalyticsDb, type ScopedDatasetCache } from '@/services/analytics';
import {
  buildFallbackEnrichedMetadataForRow,
  evaluateDecisionSupportBundle,
  parseStoredRecommendationDecisionMetadata,
  type DecisionSupportBundle,
  type EnrichedRecommendationMetadata,
  type RecommendationFeedbackCategory,
} from '@/services/decisions';
import { createOrPreserveEvaluationPlan } from '@/services/outcomes/evaluation-plans';
import { parseStoredOutcomeTracking } from '@/services/outcomes/engine';
import { getOutcomeIntelligenceBundle } from '@/services/outcomes/service';
import {
  applyPersonalizationHierarchyToDecisions,
  buildUnifiedAthleteIntelligenceProfile,
} from '@/services/personalization';
import type {
  ConfidenceLevel,
  DataClass,
  GoalDomain,
  RecommendationStatus,
  RecommendationType,
} from '@/types';

// ─── Public DTOs ────────────────────────────────────────────────────────────

export interface RecommendationStatusHistoryEntry {
  fromStatus: string | null;
  toStatus: RecommendationStatus;
  note: string | null;
  changedAt: string;
}

export interface LinkedGoalSummary {
  id: string;
  title: string;
  domain: GoalDomain;
  targetMetric: string | null;
  baselineValue: number | null;
  currentValue: number | null;
  targetValue: number | null;
}

export interface StructuredRecommendationDTO {
  id: string;
  recommendationType: RecommendationType;
  category: string;
  topicKey: string | null;
  title: string;
  observation: string;
  reasoning: string;
  supportingEvidence: string[];
  confidence: Exclude<ConfidenceLevel, 'insufficient'>;
  confidenceScore: number | null;
  suggestedAction: string;
  monitoringMetric: string | null;
  relevantGoal: LinkedGoalSummary | null;
  creationDate: string;
  createdAt: string | null;
  updatedAt?: string | null;
  status: RecommendationStatus;
  userFeedbackNote: string | null;
  feedbackUpdatedAt: string | null;
  statusHistory: RecommendationStatusHistoryEntry[];
  outcomeNote: string | null;
  matchId: string | null;
  sessionId: string | null;
  insightId: string | null;
  modelUsed: string | null;
  source: string;
  decisionSupport?: EnrichedRecommendationMetadata;
}

export interface RecommendationCandidateSpec {
  recommendationType: RecommendationType;
  category: string;
  topicKey: string;
  title: string;
  observation: string;
  reasoning: string;
  supportingEvidence: string[];
  confidence: Exclude<ConfidenceLevel, 'insufficient'>;
  confidenceScore: number | null;
  suggestedAction: string;
  monitoringMetric: string;
  goalId: string | null;
  matchId?: string | null;
  sessionId?: string | null;
  insightId?: string | null;
  dedupeKey: string;
  source?: 'system' | 'groq';
  modelUsed?: string;
  decisionSupport?: EnrichedRecommendationMetadata;
}

export interface RecommendationGenerationOutcome {
  generated: boolean;
  suppressedReason:
    | 'insufficient_evidence'
    | 'dismissed_cooldown'
    | 'duplicate_active'
    | null;
  recommendationId: string | null;
  recommendation: StructuredRecommendationDTO | null;
  feedbackContextApplied: string[];
}

// ─── Helpers: Normalization, Non-Causation & Date Math ──────────────────────

export function normalizeRecommendationStatus(
  raw?: string | null,
  sourceMetadata?: string | null
): RecommendationStatus {
  const stored = parseStoredRecommendationDecisionMetadata(sourceMetadata);
  if (stored?.effectiveStatus === 'deferred') return 'deferred';
  const clean = (raw || 'new').trim().toLowerCase();
  if (clean === 'pending' || clean === 'new') return 'new';
  if (clean === 'accepted') return 'accepted';
  if (clean === 'dismissed') return 'dismissed';
  if (clean === 'in_progress' || clean === 'in progress') return 'in_progress';
  if (clean === 'completed') return 'completed';
  if (clean === 'deferred') return 'deferred';
  return 'new';
}

export function enforceRecommendationNonCausation(text: string): string {
  let clean = sanitizeAssociativeLanguage(text);
  clean = clean.replace(
    /\b(accepting|completing|following)\s+(this|the|your|a)?\s*(recommendation|advice|action)\s+(caused|improved|boosted|led to|resulted in)\b/gi,
    'preceded observational changes following this recommendation (without causal proof)'
  );
  clean = clean.replace(
    /\bproves\s+the\s+(recommendation|action)\s+worked\b/gi,
    'coincided with post-recommendation tracking'
  );
  return clean;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
}

export function buildTopicKey(
  category: string,
  metricName: string,
  contextSignature?: string
): string {
  return [category, metricName, contextSignature || 'general']
    .map(slugify)
    .filter(Boolean)
    .join(':');
}

function daysBetweenIso(earlierIso: string, laterIso: string): number {
  const a = Date.parse(`${earlierIso.slice(0, 10)}T00:00:00.000Z`);
  const b = Date.parse(`${laterIso.slice(0, 10)}T00:00:00.000Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 999;
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

function resolveDbPair(opts?: { sqlite?: Database.Database; db?: AnalyticsDb }) {
  const db = opts?.db ?? getDb();
  return {
    sqlite: resolveSqliteClient(db, opts?.sqlite),
    db,
  };
}

// ─── Goal Alignment (Domain 11) ───────────────────────────────────────────────

const CATEGORY_TO_GOAL_DOMAINS: Record<string, GoalDomain[]> = {
  batting: ['batting', 'match_performance', 'cricket_skill', 'playing_level_progression', 'competition_preparation', 'overall'],
  bowling: ['bowling', 'match_performance', 'cricket_skill', 'playing_level_progression', 'competition_preparation', 'overall'],
  fielding: ['fielding', 'match_performance', 'cricket_skill', 'playing_level_progression', 'overall'],
  match_performance: ['match_performance', 'batting', 'bowling', 'fielding', 'competition_preparation', 'overall'],
  cricket_skill: ['cricket_skill', 'batting', 'bowling', 'fielding', 'match_performance', 'overall'],
  training: ['conditioning', 'strength', 'speed', 'endurance', 'overall_fitness', 'physical', 'cricket_skill', 'overall'],
  physical: ['conditioning', 'strength', 'speed', 'endurance', 'mobility', 'overall_fitness', 'physical', 'overall'],
  strength: ['strength', 'conditioning', 'overall_fitness', 'physical', 'overall'],
  speed: ['speed', 'endurance', 'conditioning', 'overall_fitness', 'physical', 'overall'],
  endurance: ['endurance', 'speed', 'conditioning', 'overall_fitness', 'physical', 'overall'],
  conditioning: ['conditioning', 'strength', 'endurance', 'overall_fitness', 'physical', 'overall'],
  mobility: ['mobility', 'recovery_habits', 'overall_fitness', 'physical', 'overall'],
  overall_fitness: ['overall_fitness', 'conditioning', 'strength', 'endurance', 'physical', 'long_term_development', 'overall'],
  sleep: ['sleep_consistency', 'sleep', 'recovery_habits', 'recovery', 'overall'],
  sleep_consistency: ['sleep_consistency', 'sleep', 'recovery_habits', 'recovery', 'overall'],
  recovery: ['recovery_habits', 'recovery', 'sleep_consistency', 'sleep', 'mobility', 'overall'],
  recovery_habits: ['recovery_habits', 'recovery', 'sleep_consistency', 'sleep', 'mobility', 'overall'],
  nutrition: ['nutrition_targets', 'hydration_habits', 'nutrition', 'recovery_habits', 'recovery', 'overall'],
  nutrition_targets: ['nutrition_targets', 'hydration_habits', 'nutrition', 'recovery_habits', 'recovery', 'overall'],
  hydration_habits: ['hydration_habits', 'nutrition_targets', 'nutrition', 'recovery_habits', 'overall'],
  playing_level_progression: ['playing_level_progression', 'competition_preparation', 'long_term_development', 'match_performance', 'batting', 'bowling', 'overall'],
  competition_preparation: ['competition_preparation', 'playing_level_progression', 'match_performance', 'conditioning', 'overall'],
  long_term_development: ['long_term_development', 'playing_level_progression', 'overall_fitness', 'overall'],
  general: ['overall', 'long_term_development', 'conditioning', 'physical', 'recovery_habits', 'sleep_consistency', 'batting', 'bowling', 'nutrition_targets'],
};

export function matchRelevantAthleteGoal(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  category: string,
  metricName?: string | null,
  contextLabel?: string | null
): AthleteGoal | null {
  const activeGoals = db
    .select()
    .from(schema.athleteGoals)
    .where(
      and(
        eq(schema.athleteGoals.athleteId, athleteId),
        eq(schema.athleteGoals.dataClass, dataClass),
        eq(schema.athleteGoals.goalStatus, 'active'),
        eq(schema.athleteGoals.recordStatus, 'active')
      )
    )
    .orderBy(desc(schema.athleteGoals.date))
    .all();

  if (activeGoals.length === 0) return null;

  const preferredDomains = CATEGORY_TO_GOAL_DOMAINS[category.toLowerCase()] ?? ['overall'];
  const metricTokens = (metricName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 3);
  const ctxLower = (contextLabel || '').toLowerCase();

  let bestGoal: AthleteGoal | null = null;
  let bestScore = -1;

  for (const goal of activeGoals) {
    const domainIdx = preferredDomains.indexOf(goal.domain);
    if (domainIdx === -1) continue;

    // Higher score for primary domain match
    let score = 20 - domainIdx * 4;

    const targetMetricLower = (goal.targetMetric || '').toLowerCase();
    const titleLower = goal.title.toLowerCase();
    for (const tok of metricTokens) {
      if (targetMetricLower.includes(tok) || titleLower.includes(tok)) {
        score += 10;
      }
    }

    if (goal.format && ctxLower.includes(goal.format.toLowerCase())) score += 5;
    if (goal.ballType && ctxLower.includes(goal.ballType.toLowerCase())) score += 5;
    if (goal.priority === 'high') score += 3;
    else if (goal.priority === 'medium') score += 1;

    if (score > bestScore) {
      bestScore = score;
      bestGoal = goal;
    }
  }

  return bestGoal;
}

function toGoalSummary(goal: AthleteGoal | null | undefined): LinkedGoalSummary | null {
  if (!goal) return null;
  return {
    id: goal.id,
    title: goal.title,
    domain: goal.domain,
    targetMetric: goal.targetMetric,
    baselineValue: goal.baselineValue,
    currentValue: goal.currentValue,
    targetValue: goal.targetValue,
  };
}

// ─── DTO Mapping ──────────────────────────────────────────────────────────────

export function mapRecommendationRowToDTO(
  row: Recommendation,
  goalMap?: Map<string, AthleteGoal>
): StructuredRecommendationDTO {
  let evidence: string[] = [];
  try {
    const parsed = JSON.parse(row.evidencePoints || '[]');
    if (Array.isArray(parsed)) {
      evidence = parsed.map(x => String(x));
    }
  } catch {
    evidence = [];
  }

  let statusHistory: RecommendationStatusHistoryEntry[] = [];
  try {
    const parsedHist = JSON.parse(row.statusHistoryJson || '[]');
    if (Array.isArray(parsedHist)) {
      statusHistory = parsedHist as RecommendationStatusHistoryEntry[];
    }
  } catch {
    statusHistory = [];
  }

  const normalizedConfidence =
    row.confidence === 'high' || row.confidence === 'moderate' || row.confidence === 'low'
      ? row.confidence
      : 'low';

  const recType: RecommendationType =
    row.recommendationType === 'daily' || row.recommendationType === 'weekly'
      ? row.recommendationType
      : 'immediate';

  const goalObj = row.goalId && goalMap ? goalMap.get(row.goalId) ?? null : null;

  return {
    id: row.id,
    recommendationType: recType,
    category: row.category,
    topicKey: row.topicKey,
    title: row.headline,
    observation: row.observation && row.observation.trim() ? row.observation : row.summary,
    reasoning: row.summary,
    supportingEvidence: evidence,
    confidence: normalizedConfidence,
    confidenceScore: row.confidenceScore,
    suggestedAction: row.actionText,
    monitoringMetric: row.monitorMetric,
    relevantGoal: toGoalSummary(goalObj),
    creationDate: row.date,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt ?? null,
    status: normalizeRecommendationStatus(row.feedbackStatus, row.sourceMetadata),
    userFeedbackNote: row.userFeedbackNote,
    feedbackUpdatedAt: row.feedbackUpdatedAt,
    statusHistory,
    outcomeNote: row.outcomeNote,
    matchId: row.matchId,
    sessionId: row.sessionId,
    insightId: row.insightId,
    modelUsed: row.modelUsed,
    source: row.source,
    decisionSupport: buildFallbackEnrichedMetadataForRow(row),
  };
}

// ─── Feedback & Duplicate History Evaluation ────────────────────────────────

const DISMISSED_COOLDOWN_DAYS: Record<RecommendationType, number> = {
  immediate: 7,
  daily: 14,
  weekly: 14,
};

const ACTIVE_DEDUPE_WINDOW_DAYS: Record<RecommendationType, number> = {
  immediate: 2,
  daily: 1,
  weekly: 6,
};

interface PriorFeedbackCheck {
  suppressedReason: 'dismissed_cooldown' | 'duplicate_active' | null;
  reusableRow: Recommendation | null;
  continuityNotes: string[];
  feedbackContextApplied: string[];
}

export function evaluatePriorRecommendationsAndFeedback(
  db: AnalyticsDb,
  params: {
    athleteId: string;
    dataClass: 'REAL' | 'DEMO';
    recommendationType: RecommendationType;
    topicKey: string;
    dedupeKey: string;
    referenceDate: string;
    matchId?: string | null;
    sessionId?: string | null;
  }
): PriorFeedbackCheck {
  const allPrior = db
    .select()
    .from(schema.recommendations)
    .where(
      and(
        eq(schema.recommendations.athleteId, params.athleteId),
        eq(schema.recommendations.dataClass, params.dataClass),
        eq(schema.recommendations.recordStatus, 'active')
      )
    )
    .orderBy(desc(schema.recommendations.date), desc(schema.recommendations.updatedAt))
    .all();

  const feedbackContextApplied: string[] = [];
  const continuityNotes: string[] = [];

  // 1. Exact dedupe_key match -> preserve closed ('dismissed' / 'completed') status cleanly or reuse open item
  const exactDedupe = allPrior.find(r => r.dedupeKey === params.dedupeKey);
  if (exactDedupe) {
    const exactStatus = normalizeRecommendationStatus(exactDedupe.feedbackStatus, exactDedupe.sourceMetadata);
    if (exactStatus === 'deferred') {
      const meta = parseStoredRecommendationDecisionMetadata(exactDedupe.sourceMetadata);
      if (meta?.deferredUntil && params.referenceDate < meta.deferredUntil) {
        feedbackContextApplied.push(
          `Deferred recommendation '${exactDedupe.headline}' held until ${meta.deferredUntil}.`
        );
        return {
          suppressedReason: 'duplicate_active',
          reusableRow: exactDedupe,
          continuityNotes,
          feedbackContextApplied,
        };
      }
    }
    if (exactStatus === 'dismissed') {
      feedbackContextApplied.push(`Exact dedupe key matched dismissed recommendation '${exactDedupe.headline}'; preserved dismissed decision.`);
      return {
        suppressedReason: 'dismissed_cooldown',
        reusableRow: exactDedupe,
        continuityNotes,
        feedbackContextApplied,
      };
    }
    if (exactStatus === 'completed') {
      feedbackContextApplied.push(`Exact dedupe key matched completed recommendation '${exactDedupe.headline}'; preserved completed history.`);
      return {
        suppressedReason: 'duplicate_active',
        reusableRow: exactDedupe,
        continuityNotes,
        feedbackContextApplied,
      };
    }
    feedbackContextApplied.push(`Exact dedupe key matched existing recommendation '${exactDedupe.headline}'.`);
    return {
      suppressedReason: null,
      reusableRow: exactDedupe,
      continuityNotes,
      feedbackContextApplied,
    };
  }

  // Filter prior records on same normalized topicKey
  const sameTopic = allPrior.filter(r => r.topicKey && r.topicKey === params.topicKey);

  const todayDate = new Date().toISOString().slice(0, 10);

  for (const prev of sameTopic) {
    const status = normalizeRecommendationStatus(prev.feedbackStatus, prev.sourceMetadata);
    const meta = parseStoredRecommendationDecisionMetadata(prev.sourceMetadata);
    const feedbackDate = prev.feedbackUpdatedAt?.slice(0, 10) || prev.date;
    const daysSinceRecord = Math.abs(daysBetweenIso(prev.date, params.referenceDate));
    const daysSinceFeedbackWall = Math.abs(daysBetweenIso(feedbackDate, todayDate));
    const ageDays =
      feedbackDate > params.referenceDate
        ? Math.min(daysSinceRecord, daysSinceFeedbackWall)
        : Math.min(daysSinceRecord, Math.abs(daysBetweenIso(feedbackDate, params.referenceDate)));
    const prevDate = feedbackDate > params.referenceDate ? prev.date : feedbackDate;

    // 2. Respect dismissed feedback within cooldown window
    if (status === 'dismissed') {
      const baseCooldown = DISMISSED_COOLDOWN_DAYS[params.recommendationType];
      const longerCategory =
        meta?.feedbackCategory === 'not_practical' ||
        meta?.feedbackCategory === 'conflicts_coach' ||
        Boolean(prev.userFeedbackNote);
      const effectiveCooldown = longerCategory ? baseCooldown + 7 : baseCooldown;
      if (ageDays <= effectiveCooldown) {
        const noteSuffix = prev.userFeedbackNote ? ` (feedback note: "${prev.userFeedbackNote}")` : '';
        feedbackContextApplied.push(
          `Suppressed due to dismissed prior recommendation '${prev.headline}' from ${prevDate} (${ageDays}d ago <= ${effectiveCooldown}d cooldown)${noteSuffix}.`
        );
        return {
          suppressedReason: 'dismissed_cooldown',
          reusableRow: null,
          continuityNotes,
          feedbackContextApplied,
        };
      }
    }

    if (
      status === 'deferred' &&
      meta?.deferredUntil &&
      params.referenceDate < meta.deferredUntil
    ) {
      feedbackContextApplied.push(
        `Suppressed topic '${params.topicKey}' while deferred until ${meta.deferredUntil}.`
      );
      return {
        suppressedReason: 'duplicate_active',
        reusableRow: prev,
        continuityNotes,
        feedbackContextApplied,
      };
    }

    // 3. Avoid duplicate open recommendations (new / accepted / in_progress) for the same topic & cadence window
    if (status === 'new' || status === 'accepted' || status === 'in_progress') {
      const sameSourceEntity =
        prev.recommendationType === params.recommendationType &&
        ((params.matchId && prev.matchId === params.matchId) ||
          (params.sessionId && prev.sessionId === params.sessionId));

      if (sameSourceEntity) {
        feedbackContextApplied.push(`Updating open recommendation '${prev.headline}' for the same entity.`);
        return {
          suppressedReason: null,
          reusableRow: prev,
          continuityNotes,
          feedbackContextApplied,
        };
      }

      if (
        prev.recommendationType === params.recommendationType &&
        ageDays <= ACTIVE_DEDUPE_WINDOW_DAYS[params.recommendationType]
      ) {
        feedbackContextApplied.push(
          `Suppressed duplicate ${params.recommendationType} recommendation while '${prev.headline}' (${status}, logged ${prev.date}) remains active.`
        );
        return {
          suppressedReason: 'duplicate_active',
          reusableRow: prev,
          continuityNotes,
          feedbackContextApplied,
        };
      }
    }

    // 4. Carry non-causal continuity from accepted, in_progress, or completed recommendations
    if ((status === 'accepted' || status === 'in_progress' || status === 'completed') && ageDays <= 45) {
      const feedbackNoteClause = prev.userFeedbackNote
        ? ` Your note recorded: "${prev.userFeedbackNote}".`
        : '';
      continuityNotes.push(
        enforceRecommendationNonCausation(
          `Continuity with prior ${status.replace('_', ' ')} recommendation ('${prev.headline}', ${prev.date}): subsequent observations reflect historical variation without assuming that ${status.replace('_', ' ')} status proves a performance change (observational continuity without causal proof).${feedbackNoteClause}`
        )
      );
      feedbackContextApplied.push(
        `Incorporated prior ${status} recommendation ('${prev.headline}'${feedbackNoteClause ? ` with note` : ''}).`
      );
      break;
    }
  }

  return {
    suppressedReason: null,
    reusableRow: null,
    continuityNotes,
    feedbackContextApplied,
  };
}

// ─── Persist Validated Candidate Spec ───────────────────────────────────────

export function persistValidatedRecommendation(
  spec: RecommendationCandidateSpec,
  options: {
    athleteId: string;
    dataClass: DataClass;
    date: string;
    sqlite?: Database.Database;
    db?: AnalyticsDb;
  }
): RecommendationGenerationOutcome {
  assertAnalyticsDataClass(options.dataClass);
  const dataClass: 'REAL' | 'DEMO' = options.dataClass;
  const { db, sqlite } = resolveDbPair(options);
  const nowIso = new Date().toISOString();

  return runWriteTransaction(sqlite, () => {
    const priorCheck = evaluatePriorRecommendationsAndFeedback(db, {
      athleteId: options.athleteId,
      dataClass,
      recommendationType: spec.recommendationType,
      topicKey: spec.topicKey,
      dedupeKey: spec.dedupeKey,
      referenceDate: options.date,
      matchId: spec.matchId,
      sessionId: spec.sessionId,
    });

    if (priorCheck.suppressedReason === 'dismissed_cooldown') {
      logger.info('intelligence.recommendation.suppressed', 'Recommendation skipped during dismissal cooldown', {
        event: 'intelligence.recommendation.suppressed',
        context: {
          athleteId: options.athleteId,
          dataClass,
          recommendationType: spec.recommendationType,
          category: spec.category,
          suppressedReason: 'dismissed_cooldown',
        },
      });
      return {
        generated: false,
        suppressedReason: 'dismissed_cooldown' as const,
        recommendationId: null,
        recommendation: null,
        feedbackContextApplied: priorCheck.feedbackContextApplied,
      };
    }

    const goalMap = new Map<string, AthleteGoal>();
    if (spec.goalId) {
      const g = db
        .select()
        .from(schema.athleteGoals)
        .where(
          and(
            eq(schema.athleteGoals.id, spec.goalId),
            eq(schema.athleteGoals.athleteId, options.athleteId),
            eq(schema.athleteGoals.dataClass, dataClass),
            eq(schema.athleteGoals.recordStatus, 'active')
          )
        )
        .get();
      if (g) goalMap.set(g.id, g);
    }

    if (priorCheck.suppressedReason === 'duplicate_active' && priorCheck.reusableRow) {
      logger.debug('intelligence.recommendation.reused', 'Reused existing active recommendation', {
        event: 'intelligence.recommendation.reused',
        context: {
          athleteId: options.athleteId,
          dataClass,
          recommendationId: priorCheck.reusableRow.id,
          recommendationType: spec.recommendationType,
        },
      });
      return {
        generated: false,
        suppressedReason: 'duplicate_active' as const,
        recommendationId: priorCheck.reusableRow.id,
        recommendation: mapRecommendationRowToDTO(priorCheck.reusableRow, goalMap),
        feedbackContextApplied: priorCheck.feedbackContextApplied,
      };
    }

    const cleanObservation = enforceRecommendationNonCausation(spec.observation);
    const reasoningParts = [spec.reasoning, ...priorCheck.continuityNotes].filter(Boolean);
    const cleanReasoning = enforceRecommendationNonCausation(reasoningParts.join(' '));
    const cleanEvidence = [
      ...spec.supportingEvidence.map(enforceRecommendationNonCausation),
      ...priorCheck.continuityNotes,
    ].slice(0, 6);
    const cleanAction = enforceRecommendationNonCausation(spec.suggestedAction);

    if (priorCheck.reusableRow) {
      const existing = priorCheck.reusableRow;
      db.update(schema.recommendations)
        .set({
          date: options.date,
          recommendationType: spec.recommendationType,
          category: spec.category,
          topicKey: spec.topicKey,
          insightId: spec.insightId ?? existing.insightId,
          goalId: spec.goalId ?? existing.goalId,
          matchId: spec.matchId ?? existing.matchId,
          sessionId: spec.sessionId ?? existing.sessionId,
          headline: spec.title,
          observation: cleanObservation,
          summary: cleanReasoning,
          evidencePoints: JSON.stringify(cleanEvidence),
          actionText: cleanAction,
          monitorMetric: spec.monitoringMetric,
          confidence: spec.confidence,
          confidenceScore: spec.confidenceScore,
          sourceMetadata: spec.decisionSupport
            ? JSON.stringify({ decisionSupport: spec.decisionSupport })
            : existing.sourceMetadata,
          updatedAt: nowIso,
        })
        .where(eq(schema.recommendations.id, existing.id))
        .run();

      const updatedRow = db
        .select()
        .from(schema.recommendations)
        .where(eq(schema.recommendations.id, existing.id))
        .get()!;

      logger.info('intelligence.recommendation.updated', 'Updated existing recommendation', {
        event: 'intelligence.recommendation.updated',
        context: {
          athleteId: options.athleteId,
          dataClass,
          recommendationId: updatedRow.id,
          recommendationType: spec.recommendationType,
          category: spec.category,
          confidence: spec.confidence,
        },
      });

      return {
        generated: true,
        suppressedReason: null,
        recommendationId: updatedRow.id,
        recommendation: mapRecommendationRowToDTO(updatedRow, goalMap),
        feedbackContextApplied: priorCheck.feedbackContextApplied,
      };
    }

    const newId = crypto.randomUUID();
    const initialHistory: RecommendationStatusHistoryEntry[] = [
      { fromStatus: null, toStatus: 'new', note: 'Generated by ELEVN Recommendation Engine', changedAt: nowIso },
    ];

    db.insert(schema.recommendations)
      .values({
        id: newId,
        athleteId: options.athleteId,
        dataClass,
        matchId: spec.matchId ?? null,
        sessionId: spec.sessionId ?? null,
        insightId: spec.insightId ?? null,
        goalId: spec.goalId ?? null,
        date: options.date,
        recommendationType: spec.recommendationType,
        category: spec.category,
        topicKey: spec.topicKey,
        headline: spec.title,
        observation: cleanObservation,
        summary: cleanReasoning,
        evidencePoints: JSON.stringify(cleanEvidence),
        actionText: cleanAction,
        monitorMetric: spec.monitoringMetric,
        confidence: spec.confidence,
        confidenceScore: spec.confidenceScore,
        modelUsed: spec.modelUsed ?? 'deterministic-rec-engine-v1',
        feedbackStatus: 'new',
        statusHistoryJson: JSON.stringify(initialHistory),
        dedupeKey: spec.dedupeKey,
        source: spec.source ?? 'system',
        sourceMetadata: spec.decisionSupport
          ? JSON.stringify({ decisionSupport: spec.decisionSupport })
          : null,
        recordStatus: 'active',
        recordedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const inserted = db
      .select()
      .from(schema.recommendations)
      .where(eq(schema.recommendations.id, newId))
      .get()!;

    logger.info('intelligence.recommendation.created', 'Generated new recommendation', {
      event: 'intelligence.recommendation.created',
      context: {
        athleteId: options.athleteId,
        dataClass,
        recommendationId: inserted.id,
        recommendationType: spec.recommendationType,
        category: spec.category,
        confidence: spec.confidence,
      },
    });

    return {
      generated: true,
      suppressedReason: null,
      recommendationId: inserted.id,
      recommendation: mapRecommendationRowToDTO(inserted, goalMap),
      feedbackContextApplied: priorCheck.feedbackContextApplied,
    };
  });
}

// ─── Finding -> Candidate Builder (Suppresses Insufficient Evidence) ─────────

export function buildCandidateFromFinding(params: {
  finding: DeterministicFindingPackage;
  recommendationType: RecommendationType;
  category: string;
  db: AnalyticsDb;
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  matchId?: string | null;
  sessionId?: string | null;
  insightId?: string | null;
  dedupePrefix: string;
  extraEvidence?: string[];
  extraReasoning?: string;
}): { spec: RecommendationCandidateSpec | null; suppressedReason: 'insufficient_evidence' | null } {
  const { evidence, confidence, communication } = params.finding;

  // HARD GUARD: Do not generate recommendations when evidence is insufficient.
  if (
    confidence.level === 'insufficient' ||
    (evidence.currentMetric.value === null && evidence.sampleSize.baselineSampleSize < 2)
  ) {
    return { spec: null, suppressedReason: 'insufficient_evidence' };
  }

  const devPct = evidence.deviation.percentDeviation ?? 0;
  const pol = evidence.currentMetric.polarity;
  const isUnfavorable =
    (pol === 'higher_is_better' && devPct < -8) ||
    (pol === 'lower_is_better' && devPct > 8);
  const isFavorable =
    (pol === 'higher_is_better' && devPct > 8) ||
    (pol === 'lower_is_better' && devPct < -8);

  const matchedGoal = matchRelevantAthleteGoal(
    params.db,
    params.athleteId,
    params.dataClass,
    params.category,
    evidence.currentMetric.name,
    evidence.observation.contextLabel
  );

  const scopePrefix =
    params.recommendationType === 'weekly'
      ? 'Weekly Trend: '
      : params.recommendationType === 'daily'
        ? 'Daily Focus: '
        : '';

  const title = isUnfavorable
    ? `${scopePrefix}Address ${evidence.currentMetric.label} Shift`
    : isFavorable
      ? `${scopePrefix}Sustain ${evidence.currentMetric.label} Pattern`
      : `${scopePrefix}Consolidate ${evidence.currentMetric.label}`;

  const topFactors = evidence.candidateContributingFactors
    .slice(0, 2)
    .map((f: { label: string }) => f.label)
    .join(' & ');

  const goalAlignmentClause = matchedGoal
    ? ` Directly aligns with your active goal "${matchedGoal.title}"${
        matchedGoal.targetValue != null ? ` (target: ${matchedGoal.targetValue})` : ''
      }.`
    : '';

  const suggestedAction = isUnfavorable
    ? `Adjust workload and recovery priorities around ${
        topFactors || evidence.observation.contextLabel
      } before your next ${params.category.replace('_', ' ')} block, then re-evaluate ${
        evidence.currentMetric.label
      }.${goalAlignmentClause}`
    : `Maintain current ${evidence.observation.domain} structure and track ${
        topFactors || 'sleep and session RPE'
      } consistently against ${evidence.currentMetric.label}.${goalAlignmentClause}`;

  const topicKey = buildTopicKey(
    params.category,
    evidence.currentMetric.name,
    evidence.observation.contextSignature || evidence.observation.domain
  );

  const reasoning = [
    communication.whatChanged,
    communication.supportingEvidence,
    params.extraReasoning,
    matchedGoal ? `Evaluated in context of goal "${matchedGoal.title}".` : null,
    communication.whatRemainsUnknown,
  ]
    .filter(Boolean)
    .join(' ');

  const supportingEvidence = [
    communication.whatHappened,
    `Baseline (${evidence.personalBaseline.window}, n=${evidence.sampleSize.baselineSampleSize}): ${
      evidence.personalBaseline.mean ?? '—'
    } ${labelForUnit(evidence.currentMetric.unit)} (${evidence.deviation.directionLabel}).`,
    `Data completeness: ${evidence.dataCompleteness.completenessPercent}% (${evidence.historicalComparisons.compatibleContextLabel}).`,
    ...(params.extraEvidence ?? []),
    communication.confidenceAssessment,
  ];

  return {
    suppressedReason: null,
    spec: {
      recommendationType: params.recommendationType,
      category: params.category,
      topicKey,
      title,
      observation: communication.whatHappened,
      reasoning,
      supportingEvidence,
      confidence: confidence.level,
      confidenceScore: confidence.score,
      suggestedAction,
      monitoringMetric: `${evidence.observation.domain}:${evidence.currentMetric.name}`,
      goalId: matchedGoal?.id ?? null,
      matchId: params.matchId ?? null,
      sessionId: params.sessionId ?? null,
      insightId: params.insightId ?? null,
      dedupeKey: `${params.dedupePrefix}|${slugify(topicKey)}|${slugify(title)}`,
      source: 'system',
      modelUsed: 'deterministic-rec-engine-v1',
    },
  };
}

// ─── Three Recommendation Entrypoints (Immediate, Daily, Weekly) ────────────

export async function generateImmediateRecommendation(input: {
  athleteId: string;
  dataClass: DataClass;
  target: 'match' | 'training';
  entityId: string;
  date: string;
  activityHint?: string | null;
  insightId?: string | null;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): Promise<RecommendationGenerationOutcome> {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);

  if (input.target === 'match') {
    const { finding } = await generateMatchFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      matchId: input.entityId,
      db,
      sqlite,
    });
    const category = finding.evidence.currentMetric.name.includes('bowling')
      ? 'bowling'
      : 'batting';

    const built = buildCandidateFromFinding({
      finding,
      recommendationType: 'immediate',
      category,
      db,
      athleteId: input.athleteId,
      dataClass,
      matchId: input.entityId,
      insightId: input.insightId,
      dedupePrefix: `rec|immediate|${input.athleteId}|${dataClass}|match|${input.entityId}`,
    });
    if (!built.spec) {
      return {
        generated: false,
        suppressedReason: 'insufficient_evidence',
        recommendationId: null,
        recommendation: null,
        feedbackContextApplied: [
          `Immediate recommendation suppressed: insufficient evidence (${finding.evidence.sampleSize.baselineSampleSize} historical records in context).`,
        ],
      };
    }
    return persistValidatedRecommendation(built.spec, {
      athleteId: input.athleteId,
      dataClass,
      date: input.date,
      sqlite,
      db,
    });
  }

  // Training session target
  const sess = db
    .select()
    .from(schema.activitySessions)
    .where(
      and(
        eq(schema.activitySessions.id, input.entityId),
        eq(schema.activitySessions.athleteId, input.athleteId),
        eq(schema.activitySessions.dataClass, dataClass)
      )
    )
    .get();

  const hint = ((input.activityHint || sess?.activityType || '') + ' ' + (sess?.trainingDomain || '')).toLowerCase();

  // Cricket skill training: require sufficient cricket skill history (>=3 sessions in 60d)
  if (sess?.trainingDomain === 'CRICKET_SKILL' || /cricket|batting|bowling|fielding|net|keeping/.test(hint)) {
    const cricketReport = await getCricketPerformanceAnalytics({
      athleteId: input.athleteId,
      dataClass,
      referenceDate: input.date,
      windowDays: 60,
      db,
    });
    const totalSkillSessions =
      cricketReport.report.unscopedSkillTraining.sessionCount +
      cricketReport.report.cohorts.reduce((s, c) => s + c.skillTraining.sessionCount, 0);

    if (totalSkillSessions < 3) {
      return {
        generated: false,
        suppressedReason: 'insufficient_evidence',
        recommendationId: null,
        recommendation: null,
        feedbackContextApplied: [
          `Immediate cricket-skill recommendation suppressed: only ${totalSkillSessions} skill session(s) in 60d window (< 3 minimum).`,
        ],
      };
    }

    const totalSkillMinutes =
      cricketReport.report.unscopedSkillTraining.totalDurationMinutes +
      cricketReport.report.cohorts.reduce((s, c) => s + c.skillTraining.totalDurationMinutes, 0);
    const avgSkillMinutes = Math.round(totalSkillMinutes / totalSkillSessions);
    const currentDur = sess?.durationMinutes ?? avgSkillMinutes;
    const matchedGoal = matchRelevantAthleteGoal(db, input.athleteId, dataClass, 'cricket_skill', 'skill_duration');
    const topicKey = buildTopicKey('cricket_skill', 'skill_session_workload', 'cricket_skill');
    const skillCat = hint.includes('bowl') ? 'bowling' : hint.includes('field') ? 'fielding' : 'cricket_skill';

    return persistValidatedRecommendation(
      {
        recommendationType: 'immediate',
        category: skillCat,
        topicKey,
        title:
          currentDur > avgSkillMinutes * 1.25
            ? 'Immediate Recovery Around Elevated Skill Volume'
            : 'Immediate Skill Block Progression & Load Check',
        observation: `Logged ${sess?.activityType || 'Cricket Skill'} session (${currentDur} min${sess?.rpe != null ? `, RPE ${sess.rpe}/10` : ''}) against your ${totalSkillSessions}-session 60d skill average of ${avgSkillMinutes} min.`,
        reasoning: `Within your recent 60-day cricket skill block (${totalSkillSessions} sessions), this session duration is ${currentDur > avgSkillMinutes ? 'above' : 'aligned with'} your typical skill load.${
          matchedGoal ? ` Aligned with goal "${matchedGoal.title}".` : ''
        }`,
        supportingEvidence: [
          `Session duration: ${currentDur} min vs 60d average ${avgSkillMinutes} min (n=${totalSkillSessions} sessions).`,
          `Session RPE: ${sess?.rpe != null ? `${sess.rpe}/10` : 'Unrecorded'}.`,
          `Confidence evaluated as ${totalSkillSessions >= 6 ? 'moderate' : 'low'} based on skill sample size and single-session scope.`,
        ],
        confidence: totalSkillSessions >= 6 ? 'moderate' : 'low',
        confidenceScore: totalSkillSessions >= 6 ? 62 : 45,
        suggestedAction:
          currentDur > avgSkillMinutes * 1.25
            ? 'Follow this extended skill volume with light mobility and log morning fatigue/soreness tomorrow before consecutive net work.'
            : 'Pair your next cricket skill session with specific technical quality ratings and post-session recovery tracking.',
        monitoringMetric: 'cricket_skill:duration_minutes',
        goalId: matchedGoal?.id ?? null,
        sessionId: input.entityId,
        insightId: input.insightId ?? null,
        dedupeKey: `rec|immediate|${input.athleteId}|${dataClass}|session|${input.entityId}`,
        source: 'system',
        modelUsed: 'deterministic-rec-engine-v1',
      },
      { athleteId: input.athleteId, dataClass, date: input.date, sqlite, db }
    );
  }

  // Physical / Recovery training session
  const metric: AthleticEvidenceMetric =
    hint.includes('gym') || hint.includes('strength')
      ? 'strength_volume_kg'
      : hint.includes('run') || hint.includes('sprint')
        ? 'running_pace_min_per_km'
        : hint.includes('cond')
          ? 'conditioning_duration_minutes'
          : hint.includes('mob')
            ? 'mobility_duration_minutes'
            : 'physical_daily_load';

  let { finding } = await generateAthleticFindingEvidence({
    athleteId: input.athleteId,
    dataClass,
    metric,
    referenceDate: input.date,
    db,
    sqlite,
  });

  // If modality-specific metric lacks history, check athlete-wide physical_daily_load before suppressing
  if (finding.confidence.level === 'insufficient' && metric !== 'physical_daily_load') {
    const fallback = await generateAthleticFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'physical_daily_load',
      referenceDate: input.date,
      db,
      sqlite,
    });
    if (fallback.finding.confidence.level !== 'insufficient') {
      finding = fallback.finding;
    }
  }

  const built = buildCandidateFromFinding({
    finding,
    recommendationType: 'immediate',
    category: 'training',
    db,
    athleteId: input.athleteId,
    dataClass,
    sessionId: input.entityId,
    insightId: input.insightId,
    dedupePrefix: `rec|immediate|${input.athleteId}|${dataClass}|session|${input.entityId}`,
  });

  if (!built.spec) {
    return {
      generated: false,
      suppressedReason: 'insufficient_evidence',
      recommendationId: null,
      recommendation: null,
      feedbackContextApplied: [
        `Immediate training recommendation suppressed: insufficient baseline evidence (${finding.evidence.sampleSize.baselineSampleSize} records).`,
      ],
    };
  }

  return persistValidatedRecommendation(built.spec, {
    athleteId: input.athleteId,
    dataClass,
    date: input.date,
    sqlite,
    db,
  });
}

export async function generateDailyRecommendation(input: {
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  insightId?: string | null;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): Promise<RecommendationGenerationOutcome> {
  const timer = startDurationTimer();
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);

  const [sleepRes, fatigueRes, energyRes, loadRes] = await Promise.all([
    generateRecoveryFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'sleep_duration_hours',
      referenceDate,
      db,
      sqlite,
    }),
    generateRecoveryFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'fatigue',
      referenceDate,
      db,
      sqlite,
    }),
    generateRecoveryFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'energy',
      referenceDate,
      db,
      sqlite,
    }),
    generateAthleticFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'physical_daily_load',
      referenceDate,
      db,
      sqlite,
    }),
  ]);

  const candidates: Array<{
    finding: DeterministicFindingPackage;
    category: string;
    score: number;
  }> = [
    { finding: sleepRes.finding, category: 'sleep', score: 0 },
    { finding: fatigueRes.finding, category: 'recovery', score: 0 },
    { finding: energyRes.finding, category: 'recovery', score: 0 },
    { finding: loadRes.finding, category: 'physical', score: 0 },
  ];

  // Rank actionable sufficient candidates by confidence, unfavorable deviation magnitude, and goal link
  const viable: Array<{
    spec: RecommendationCandidateSpec;
    priorityScore: number;
  }> = [];

  let anyDismissedCooldown = false;
  let anyDuplicateActive = false;

  for (const c of candidates) {
    const built = buildCandidateFromFinding({
      finding: c.finding,
      recommendationType: 'daily',
      category: c.category,
      db,
      athleteId: input.athleteId,
      dataClass,
      insightId: input.insightId,
      dedupePrefix: `rec|daily|${input.athleteId}|${dataClass}|${referenceDate}`,
    });
    if (!built.spec) continue;

    const priorCheck = evaluatePriorRecommendationsAndFeedback(db, {
      athleteId: input.athleteId,
      dataClass,
      recommendationType: 'daily',
      topicKey: built.spec.topicKey,
      dedupeKey: built.spec.dedupeKey,
      referenceDate,
    });

    if (priorCheck.suppressedReason === 'dismissed_cooldown') {
      anyDismissedCooldown = true;
      continue;
    }
    if (priorCheck.suppressedReason === 'duplicate_active' && !priorCheck.reusableRow) {
      anyDuplicateActive = true;
      continue;
    }

    const devAbs = Math.abs(c.finding.evidence.deviation.percentDeviation ?? 0);
    const confBoost = c.finding.confidence.level === 'high' ? 30 : c.finding.confidence.level === 'moderate' ? 20 : 10;
    const goalBoost = built.spec.goalId ? 10 : 0;
    viable.push({
      spec: built.spec,
      priorityScore: confBoost + goalBoost + Math.min(30, devAbs),
    });
  }

  if (viable.length === 0) {
    return {
      generated: false,
      suppressedReason: anyDismissedCooldown
        ? 'dismissed_cooldown'
        : anyDuplicateActive
          ? 'duplicate_active'
          : 'insufficient_evidence',
      recommendationId: null,
      recommendation: null,
      feedbackContextApplied: [
        anyDismissedCooldown
          ? 'Daily recommendation skipped: candidate topics are within prior dismissal cooldown.'
          : 'Daily recommendation suppressed: insufficient baseline/recovery evidence across daily domains.',
      ],
    };
  }

  viable.sort((a, b) => b.priorityScore - a.priorityScore);
  const outcome = persistValidatedRecommendation(viable[0].spec, {
    athleteId: input.athleteId,
    dataClass,
    date: referenceDate,
    sqlite,
    db,
  });
  logger.perf('intelligence.recommendation.daily', timer(), {
    athleteId: input.athleteId,
    dataClass,
    generated: outcome.generated,
  });
  return outcome;
}

export async function generateWeeklyRecommendation(input: {
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  weekKey?: string;
  insightId?: string | null;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): Promise<RecommendationGenerationOutcome> {
  const timer = startDurationTimer();
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolveDbPair(input);
  const referenceDate = todayIsoDate(input.referenceDate);
  const weekStart = subtractDaysIso(referenceDate, 6);
  const periodTag = input.weekKey || referenceDate;

  const latestRecentMatch = db
    .select()
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.athleteId, input.athleteId),
        eq(schema.matches.dataClass, dataClass),
        eq(schema.matches.recordStatus, 'active')
      )
    )
    .orderBy(desc(schema.matches.date))
    .all()
    .find(m => m.date >= weekStart && m.date <= referenceDate);

  const [loadRes, strengthRes, runningRes, sleepRes, relRes] = await Promise.all([
    generateAthleticFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'physical_daily_load',
      referenceDate,
      window: '28d',
      db,
      sqlite,
    }),
    generateAthleticFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'strength_volume_kg',
      referenceDate,
      window: '28d',
      db,
      sqlite,
    }),
    generateAthleticFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'running_pace_min_per_km',
      referenceDate,
      window: '28d',
      db,
      sqlite,
    }),
    generateRecoveryFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      metric: 'sleep_duration_hours',
      referenceDate,
      window: '28d',
      db,
      sqlite,
    }),
    getPerformanceRelationships({
      athleteId: input.athleteId,
      dataClass,
      referenceDate,
      db,
    }),
  ]);

  const rawFindings: Array<{ finding: DeterministicFindingPackage; category: string; matchId?: string | null }> = [
    { finding: loadRes.finding, category: 'physical' },
    { finding: strengthRes.finding, category: 'physical' },
    { finding: runningRes.finding, category: 'physical' },
    { finding: sleepRes.finding, category: 'sleep' },
  ];

  if (latestRecentMatch) {
    const matchFinding = await generateMatchFindingEvidence({
      athleteId: input.athleteId,
      dataClass,
      matchId: latestRecentMatch.id,
      db,
      sqlite,
    });
    const cat = matchFinding.finding.evidence.currentMetric.name.includes('bowling')
      ? 'bowling'
      : 'batting';
    rawFindings.unshift({ finding: matchFinding.finding, category: cat, matchId: latestRecentMatch.id });
  }

  const adequateRels = relRes.report.relationships.filter(
    r => r.adequateSample && r.statistics?.pearson
  );
  const relEvidenceStrings = adequateRels
    .slice(0, 2)
    .map(
      r =>
        `Historical correlation (${r.title}, n=${r.numberOfRecords}): r=${roundTo(r.statistics!.pearson!.r, 2)}, p=${
          r.statistics!.pearson!.pValue != null ? roundTo(r.statistics!.pearson!.pValue, 3) : '—'
        } (associational, not causal).`
    );

  const viable: Array<{ spec: RecommendationCandidateSpec; score: number }> = [];
  let anyDismissedCooldown = false;

  for (const item of rawFindings) {
    const built = buildCandidateFromFinding({
      finding: item.finding,
      recommendationType: 'weekly',
      category: item.category,
      db,
      athleteId: input.athleteId,
      dataClass,
      matchId: item.matchId ?? null,
      insightId: input.insightId,
      dedupePrefix: `rec|weekly|${input.athleteId}|${dataClass}|${periodTag}`,
      extraEvidence: relEvidenceStrings,
      extraReasoning:
        adequateRels.length > 0
          ? `Broader 28-day pattern analysis evaluated ${adequateRels.length} adequate cross-domain statistical relationship(s).`
          : undefined,
    });
    if (!built.spec) continue;

    const priorCheck = evaluatePriorRecommendationsAndFeedback(db, {
      athleteId: input.athleteId,
      dataClass,
      recommendationType: 'weekly',
      topicKey: built.spec.topicKey,
      dedupeKey: built.spec.dedupeKey,
      referenceDate,
    });

    if (priorCheck.suppressedReason === 'dismissed_cooldown') {
      anyDismissedCooldown = true;
      continue;
    }

    const confScore = built.spec.confidenceScore ?? 40;
    const goalBonus = built.spec.goalId ? 15 : 0;
    const cricketBonus = item.category === 'batting' || item.category === 'bowling' ? 8 : 0;
    viable.push({
      spec: built.spec,
      score: confScore + goalBonus + cricketBonus,
    });
  }

  if (viable.length === 0) {
    return {
      generated: false,
      suppressedReason: anyDismissedCooldown ? 'dismissed_cooldown' : 'insufficient_evidence',
      recommendationId: null,
      recommendation: null,
      feedbackContextApplied: [
        anyDismissedCooldown
          ? 'Weekly recommendation skipped: candidate topics are within dismissal cooldown.'
          : 'Weekly recommendation suppressed: insufficient multi-session evidence across cricket, athletic, and wellness trends.',
      ],
    };
  }

  viable.sort((a, b) => b.score - a.score);
  const outcome = persistValidatedRecommendation(viable[0].spec, {
    athleteId: input.athleteId,
    dataClass,
    date: referenceDate,
    sqlite,
    db,
  });
  logger.perf('intelligence.recommendation.weekly', timer(), {
    athleteId: input.athleteId,
    dataClass,
    generated: outcome.generated,
  });
  return outcome;
}

// ─── Non-Causal Post-Status Monitoring & Workflow Status Transitions ────────

function computeNonCausalOutcomeNote(
  db: AnalyticsDb,
  rec: Recommendation,
  nextStatus: RecommendationStatus,
  nowDate: string
): string {
  const metric = (rec.monitorMetric || '').toLowerCase();
  let observedNote = '';

  if (metric.includes('sleep')) {
    const postSleep = db
      .select()
      .from(schema.sleepRecords)
      .where(
        and(
          eq(schema.sleepRecords.athleteId, rec.athleteId),
          eq(schema.sleepRecords.dataClass, rec.dataClass as DataClass),
          eq(schema.sleepRecords.recordStatus, 'active')
        )
      )
      .all()
      .filter(r => r.date > rec.date);
    if (postSleep.length > 0) {
      const avg = roundTo(postSleep.reduce((s, r) => s + r.durationHours, 0) / postSleep.length, 2);
      observedNote = `Observed ${postSleep.length} subsequent sleep record(s) averaging ${avg}h after ${rec.date}. `;
    }
  } else if (metric.includes('batting')) {
    const postBat = db
      .select()
      .from(schema.battingPerformances)
      .where(
        and(
          eq(schema.battingPerformances.athleteId, rec.athleteId),
          eq(schema.battingPerformances.dataClass, rec.dataClass as DataClass),
          eq(schema.battingPerformances.recordStatus, 'active')
        )
      )
      .all()
      .filter(b => b.date && b.date > rec.date && b.balls > 0);
    if (postBat.length > 0) {
      const totalR = postBat.reduce((s, b) => s + b.runs, 0);
      const totalB = postBat.reduce((s, b) => s + b.balls, 0);
      const sr = totalB > 0 ? roundTo((totalR / totalB) * 100, 1) : null;
      observedNote = `Observed ${postBat.length} subsequent innings (combined SR ${sr ?? '—'}) after ${rec.date}. `;
    }
  } else if (metric.includes('physical') || metric.includes('load')) {
    const postSess = db
      .select()
      .from(schema.activitySessions)
      .where(
        and(
          eq(schema.activitySessions.athleteId, rec.athleteId),
          eq(schema.activitySessions.dataClass, rec.dataClass as DataClass),
          eq(schema.activitySessions.recordStatus, 'active')
        )
      )
      .all()
      .filter(s => s.date > rec.date);
    if (postSess.length > 0) {
      observedNote = `Observed ${postSess.length} subsequent training session(s) logged after ${rec.date}. `;
    }
  }

  return `${observedNote}Status updated to "${nextStatus}" on ${nowDate}. Observational tracking only: any subsequent metric changes reflect concurrent data rather than causal proof that this recommendation improved performance.`;
}

export function updateRecommendationStatusAndFeedback(input: {
  recommendationId: string;
  athleteId: string;
  dataClass: DataClass;
  status: RecommendationStatus;
  userFeedbackNote?: string | null;
  expectedUpdatedAt?: string;
  feedbackCategory?: RecommendationFeedbackCategory | null;
  selectedAlternativeId?: string | null;
  deferredUntil?: string | null;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}): StructuredRecommendationDTO {
  assertAnalyticsDataClass(input.dataClass);
  const { db, sqlite } = resolveDbPair(input);

  return runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.recommendations)
      .where(
        and(
          eq(schema.recommendations.id, input.recommendationId),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, input.dataClass),
          eq(schema.recommendations.recordStatus, 'active')
        )
      )
      .get();

    if (!existing) {
      throw new NotFoundAppError(`Recommendation '${input.recommendationId}' not found in active environment.`);
    }

    if (input.expectedUpdatedAt && existing.updatedAt !== input.expectedUpdatedAt) {
      throw new ConflictAppError(
        'Recommendation was updated concurrently since you opened it. Refresh and retry.'
      );
    }

    const nowIso = new Date().toISOString();
    const nowDate = nowIso.slice(0, 10);
    const prevStatus = normalizeRecommendationStatus(existing.feedbackStatus, existing.sourceMetadata);

    let history: RecommendationStatusHistoryEntry[] = [];
    try {
      const parsed = JSON.parse(existing.statusHistoryJson || '[]');
      if (Array.isArray(parsed)) history = parsed as RecommendationStatusHistoryEntry[];
    } catch {
      history = [];
    }

    const cleanNote = input.userFeedbackNote?.trim() ? input.userFeedbackNote.trim() : null;
    history.push({
      fromStatus: prevStatus,
      toStatus: input.status,
      note: cleanNote,
      changedAt: nowIso,
    });

    const outcomeNote =
      input.status === 'in_progress' || input.status === 'completed' || input.status === 'accepted'
        ? computeNonCausalOutcomeNote(db, existing, input.status, nowDate)
        : existing.outcomeNote;

    const whereCond = input.expectedUpdatedAt
      ? and(
          eq(schema.recommendations.id, existing.id),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, input.dataClass),
          eq(schema.recommendations.updatedAt, input.expectedUpdatedAt)
        )
      : and(
          eq(schema.recommendations.id, existing.id),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, input.dataClass)
        );

    const existingMeta = buildFallbackEnrichedMetadataForRow(existing);
    const defaultDeferDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const nextDeferredUntil =
      input.status === 'deferred'
        ? input.deferredUntil ?? existingMeta.deferredUntil ?? defaultDeferDate
        : input.deferredUntil ?? existingMeta.deferredUntil;
    const nextFeedbackCategory =
      input.feedbackCategory !== undefined ? input.feedbackCategory : existingMeta.feedbackCategory;
    const nextSelectedAlternativeId =
      input.selectedAlternativeId !== undefined
        ? input.selectedAlternativeId
        : existingMeta.selectedAlternativeId;

    const updatedMeta: EnrichedRecommendationMetadata = {
      ...existingMeta,
      effectiveStatus: input.status,
      feedbackCategory: nextFeedbackCategory,
      selectedAlternativeId: nextSelectedAlternativeId,
      deferredUntil: nextDeferredUntil,
    };

    const sqlFeedbackStatus: Exclude<RecommendationStatus, 'deferred'> =
      input.status === 'deferred'
        ? existing.feedbackStatus === 'dismissed'
          ? 'new'
          : (existing.feedbackStatus as Exclude<RecommendationStatus, 'deferred'>)
        : input.status;

    const nextFeedbackNote =
      input.userFeedbackNote !== undefined ? cleanNote : existing.userFeedbackNote;

    let existingRootMeta: Record<string, unknown> = {};
    if (existing.sourceMetadata) {
      try {
        const parsed = JSON.parse(existing.sourceMetadata);
        if (parsed && typeof parsed === 'object') existingRootMeta = parsed as Record<string, unknown>;
      } catch {
        existingRootMeta = {};
      }
    }
    const existingOutcomeTracking = parseStoredOutcomeTracking(existing.sourceMetadata);
    let nextOutcomeTracking = existingOutcomeTracking;
    if (
      (input.status === 'accepted' || input.status === 'in_progress') &&
      !existingOutcomeTracking?.evaluationPlan
    ) {
      const ds = createScopedDatasetCache(db, input.athleteId, input.dataClass as 'REAL' | 'DEMO');
      const athleteRow =
        db
          .select()
          .from(schema.athletes)
          .where(eq(schema.athletes.id, input.athleteId))
          .get() ?? null;
      const frozenPlan = createOrPreserveEvaluationPlan({
        recommendation: { ...existing, feedbackStatus: sqlFeedbackStatus, feedbackUpdatedAt: nowIso },
        athleteId: input.athleteId,
        playingRole: athleteRow?.playingRole ?? null,
        ds,
        existingPlan: null,
        actionStartDate: existingOutcomeTracking?.implementation?.actionStartDate ?? null,
      });
      nextOutcomeTracking = {
        ...existingOutcomeTracking,
        evaluationPlan: frozenPlan,
        lastEvaluatedAt: nowIso,
      };
    }

    const mergedSourceMetadata = JSON.stringify({
      ...existingRootMeta,
      decisionSupport: updatedMeta,
      ...(nextOutcomeTracking ? { outcomeTracking: nextOutcomeTracking } : {}),
    });

    const upd = db
      .update(schema.recommendations)
      .set({
        feedbackStatus: sqlFeedbackStatus,
        userFeedbackNote: nextFeedbackNote,
        feedbackUpdatedAt: nowIso,
        statusHistoryJson: JSON.stringify(history),
        outcomeNote,
        sourceMetadata: mergedSourceMetadata,
        updatedAt: nowIso,
      })
      .where(whereCond)
      .run();
    if (upd.changes !== 1) {
      throw new ConflictAppError('Recommendation update conflicted with a concurrent modification.');
    }

    const updated = db
      .select()
      .from(schema.recommendations)
      .where(eq(schema.recommendations.id, existing.id))
      .get()!;

    const goalMap = new Map<string, AthleteGoal>();
    if (updated.goalId) {
      const g = db
        .select()
        .from(schema.athleteGoals)
        .where(eq(schema.athleteGoals.id, updated.goalId))
        .get();
      if (g) goalMap.set(g.id, g);
    }

    logger.info('intelligence.recommendation.status_updated', 'Recommendation status updated', {
      event: 'intelligence.recommendation.status_updated',
      context: {
        athleteId: input.athleteId,
        dataClass: input.dataClass,
        recommendationId: existing.id,
        fromStatus: prevStatus,
        toStatus: input.status,
        hasNote: Boolean(cleanNote),
      },
    });

    return mapRecommendationRowToDTO(updated, goalMap);
  });
}

// ─── Listing / Query Helper ──────────────────────────────────────────────────

export function listStructuredRecommendations(input: {
  athleteId: string;
  dataClass: DataClass;
  recommendationType?: RecommendationType;
  status?: RecommendationStatus;
  limit?: number;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  datasetCache?: ScopedDatasetCache;
}): StructuredRecommendationDTO[] {
  assertAnalyticsDataClass(input.dataClass);
  const { db } = resolveDbPair(input);
  const limit = Math.min(100, Math.max(1, input.limit ?? 30));

  const goals = input.datasetCache
    ? input.datasetCache.goals()
    : db
        .select()
        .from(schema.athleteGoals)
        .where(
          and(
            eq(schema.athleteGoals.athleteId, input.athleteId),
            eq(schema.athleteGoals.dataClass, input.dataClass)
          )
        )
        .all();
  const goalMap = new Map<string, AthleteGoal>(goals.map(g => [g.id, g]));

  const recSource = input.datasetCache
    ? [...input.datasetCache.recommendations()].sort((a, b) => {
        if (b.date !== a.date) return b.date < a.date ? -1 : 1;
        const ca = a.createdAt ?? '';
        const cb = b.createdAt ?? '';
        return cb < ca ? -1 : cb > ca ? 1 : 0;
      })
    : db
        .select()
        .from(schema.recommendations)
        .where(
          and(
            eq(schema.recommendations.athleteId, input.athleteId),
            eq(schema.recommendations.dataClass, input.dataClass),
            eq(schema.recommendations.recordStatus, 'active')
          )
        )
        .orderBy(desc(schema.recommendations.date), desc(schema.recommendations.createdAt))
        .all();

  const rows = recSource
    .filter(r => {
      if (input.recommendationType && r.recommendationType !== input.recommendationType) return false;
      if (input.status && normalizeRecommendationStatus(r.feedbackStatus, r.sourceMetadata) !== input.status) return false;
      return true;
    })
    .slice(0, limit);

  return rows.map(r => mapRecommendationRowToDTO(r, goalMap));
}

export function evaluateAndPersistDecisionBundle(input: {
  athleteId: string;
  dataClass: DataClass;
  referenceDate?: string;
  persistTopN?: number;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
  datasetCache?: ScopedDatasetCache;
}): {
  bundle: DecisionSupportBundle;
  persistedRecommendations: StructuredRecommendationDTO[];
} {
  assertAnalyticsDataClass(input.dataClass);
  const { db, sqlite } = resolveDbPair(input);
  const effectiveAt = todayIsoDate(input.referenceDate);
  const outcomeBundle = getOutcomeIntelligenceBundle({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    effectiveAt,
    db,
    sqlite,
    datasetCache: input.datasetCache,
  });
  const outcomeLearningProfile = outcomeBundle.learningProfile;
  const bundle = evaluateDecisionSupportBundle({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    effectiveAt,
    db,
    sqlite,
    datasetCache: input.datasetCache,
    learningProfile: outcomeLearningProfile,
  });

  const personalizationProfile = buildUnifiedAthleteIntelligenceProfile({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    effectiveAt,
    db,
    sqlite,
    datasetCache: input.datasetCache,
    decisionBundle: bundle,
    outcomeBundle,
    skipJobHistoryLookup: true,
  });
  const { orderedDecisions, explainableDecisions } = applyPersonalizationHierarchyToDecisions({
    profile: personalizationProfile,
    decisions: bundle.prioritizedDecisions,
  });
  const explainMap = new Map(explainableDecisions.map(e => [e.recommendationId, e]));

  const maxToPersist = Math.max(0, Math.min(4, input.persistTopN ?? 2));
  const candidates = [...orderedDecisions, ...bundle.dataCollectionDecisions].slice(0, maxToPersist);
  const persistedRecommendations: StructuredRecommendationDTO[] = [];

  for (const decision of candidates) {
    const opp = decision.opportunity;
    const explain = explainMap.get(opp.id);
    const enrichedDecisionMeta = explain
      ? {
          ...decision.metadata,
          roleFitNote: `${decision.metadata.roleFitNote} | ${explain.personallyRelevantReason} [${explain.hierarchyTierApplied}]`,
        }
      : decision.metadata;
    const outcome = persistValidatedRecommendation(
      {
        recommendationType: 'weekly',
        category: decision.legacyCategory,
        topicKey: opp.topicKey,
        title: opp.title,
        observation: opp.observation,
        reasoning: opp.interpretation,
        supportingEvidence: opp.evidenceItems.map(e => `${e.summary} (${e.timeWindow})`),
        confidence: opp.confidence,
        confidenceScore: opp.confidenceScore,
        suggestedAction: opp.suggestedAction,
        monitoringMetric: opp.monitoringPlan.primaryMetric,
        goalId: opp.relatedGoalId,
        matchId: opp.matchId ?? null,
        sessionId: opp.sessionId ?? null,
        dedupeKey: `rec|decision|${input.athleteId}|${input.dataClass}|${opp.definitionId}|${opp.topicKey}`,
        source: 'system',
        modelUsed: 'elevn-decision-engine-v2',
        decisionSupport: enrichedDecisionMeta,
      },
      {
        athleteId: input.athleteId,
        dataClass: input.dataClass,
        date: effectiveAt,
        sqlite,
        db,
      }
    );
    if (outcome.recommendation) {
      persistedRecommendations.push(outcome.recommendation);
    }
  }

  return { bundle, persistedRecommendations };
}
