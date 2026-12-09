import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { Athlete, Recommendation } from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { AuthorizationAppError, NotFoundAppError } from '@/lib/errors/categories';
import type { AnalyticsDb, ScopedDatasetCache } from '@/services/analytics';
import { createScopedDatasetCache, todayIsoDate } from '@/services/analytics';
import { parseStoredRecommendationDecisionMetadata } from '@/services/decisions/context';
import type { DataClass, RecommendationStatus } from '@/types';
import { createOrPreserveEvaluationPlan } from './evaluation-plans';
import {
  evaluateRecommendationOutcome,
  mergeOutcomeTrackingIntoSourceMetadata,
  OUTCOME_CALCULATION_VERSION,
  parseStoredOutcomeTracking,
} from './engine';
import { computeAthleteLearningProfile, loadLearningPreferenceOverride } from './learning';
import type {
  ActionImplementationRecord,
  ActionImplementationStatus,
  OutcomeIntelligenceBundle,
  PerceivedUsefulnessCategory,
  PerceivedUsefulnessFeedback,
  RecommendationOutcomeEvidence,
  RecommendationReviewDecision,
} from './types';

function resolveDbAndSqlite(input?: {
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): { db: AnalyticsDb; sqlite: Database.Database } {
  const db = (input?.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input?.sqlite);
  return { db, sqlite };
}

function getScopedActiveRecommendation(input: {
  db: AnalyticsDb;
  recommendationId: string;
  athleteId: string;
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
}): Recommendation {
  const row = input.db
    .select()
    .from(schema.recommendations)
    .where(
      and(
        eq(schema.recommendations.id, input.recommendationId),
        eq(schema.recommendations.recordStatus, 'active')
      )
    )
    .get();

  if (!row) {
    throw new NotFoundAppError('Recommendation was not found.');
  }
  if (row.athleteId !== input.athleteId) {
    throw new AuthorizationAppError(
      'Cross-athlete recommendation outcome mutation or inspection is forbidden.'
    );
  }
  if (row.dataClass !== input.dataClass) {
    throw new AuthorizationAppError(
      'Recommendation environment scope mismatch (REAL/DEMO isolation enforced).'
    );
  }
  return row;
}

function loadActiveAthleteRow(db: AnalyticsDb, athleteId: string): Athlete | null {
  return (
    db
      .select()
      .from(schema.athletes)
      .where(and(eq(schema.athletes.id, athleteId), eq(schema.athletes.recordStatus, 'active')))
      .get() ?? null
  );
}

export interface HistoricalOutcomeSnapshotRecord {
  snapshotId: string;
  version: number;
  recommendationId: string;
  recommendationTitle: string;
  evaluatedAt: string;
  datasetWatermark: string;
  outcomeClassification: RecommendationOutcomeEvidence['outcomeClassification'];
  eligibilityStatus: RecommendationOutcomeEvidence['eligibilityStatus'];
  implementationStatus: ActionImplementationStatus;
  perceivedUsefulness: PerceivedUsefulnessCategory | null;
  suggestedReviewDecision: RecommendationReviewDecision;
  confirmedReviewDecision: RecommendationReviewDecision | null;
  evidence: RecommendationOutcomeEvidence;
}

export function listHistoricalOutcomeSnapshots(input: {
  athleteId: string;
  dataClass: DataClass;
  recommendationId?: string;
  limit?: number;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): HistoricalOutcomeSnapshotRecord[] {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const { db } = resolveDbAndSqlite(input);
  const limit = Math.max(1, Math.min(100, input.limit ?? 40));

  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'outcome_eval'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.createdAt))
    .limit(limit * 2)
    .all();

  const out: HistoricalOutcomeSnapshotRecord[] = [];
  for (const row of rows) {
    if (!row.resultSummaryJson) continue;
    try {
      const parsed = JSON.parse(row.resultSummaryJson) as {
        snapshotVersion?: number;
        evidence?: RecommendationOutcomeEvidence;
      };
      if (!parsed.evidence) continue;
      if (input.recommendationId && parsed.evidence.recommendationId !== input.recommendationId) {
        continue;
      }
      const ev: RecommendationOutcomeEvidence = {
        ...parsed.evidence,
        version: parsed.snapshotVersion ?? parsed.evidence.version ?? 1,
        isHistoricalVersion: true,
      };
      out.push({
        snapshotId: row.id,
        version: ev.version,
        recommendationId: ev.recommendationId,
        recommendationTitle: ev.recommendationTitle,
        evaluatedAt: ev.evaluatedAt,
        datasetWatermark: ev.datasetWatermark,
        outcomeClassification: ev.outcomeClassification,
        eligibilityStatus: ev.eligibilityStatus,
        implementationStatus: ev.implementation.status,
        perceivedUsefulness: ev.perceivedFeedback?.usefulness ?? null,
        suggestedReviewDecision: ev.suggestedReviewDecision,
        confirmedReviewDecision: ev.confirmedReviewDecision?.decision ?? null,
        evidence: ev,
      });
      if (out.length >= limit) break;
    } catch {
      // Ignore malformed legacy summary JSON defensively
    }
  }
  return out;
}

function shouldTrackRecommendationOutcome(row: Recommendation): boolean {
  const dec = parseStoredRecommendationDecisionMetadata(row.sourceMetadata);
  const out = parseStoredOutcomeTracking(row.sourceMetadata);
  const effectiveStatus = (dec?.effectiveStatus ?? row.feedbackStatus ?? 'new') as RecommendationStatus;
  if (
    effectiveStatus === 'accepted' ||
    effectiveStatus === 'in_progress' ||
    effectiveStatus === 'completed' ||
    effectiveStatus === 'deferred'
  ) {
    return true;
  }
  return Boolean(out?.evaluationPlan || out?.implementation || out?.perceivedFeedback || out?.confirmedReviewDecision);
}

export function getOutcomeIntelligenceBundle(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
  athleteRow?: Athlete | null;
  skipJobHistoryLookup?: boolean;
}): OutcomeIntelligenceBundle {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const { db } = resolveDbAndSqlite(input);
  const ds =
    input.datasetCache ??
    createScopedDatasetCache(db, input.athleteId, dataClass);
  const athlete =
    input.athleteRow !== undefined
      ? input.athleteRow
      : loadActiveAthleteRow(db, input.athleteId);

  const allRecommendations = ds.recommendations();
  const trackable = [...allRecommendations]
    .filter(shouldTrackRecommendationOutcome)
    .sort((a, b) =>
      (b.feedbackUpdatedAt ?? b.updatedAt ?? b.date).localeCompare(
        a.feedbackUpdatedAt ?? a.updatedAt ?? a.date
      )
    );

  const activeEvaluations = trackable.map(rec =>
    evaluateRecommendationOutcome({
      recommendation: rec,
      athlete,
      ds,
      allRecommendations,
      effectiveAt,
    })
  );

  const overrideState = input.skipJobHistoryLookup
    ? null
    : loadLearningPreferenceOverride(db, input.athleteId, dataClass);

  const historicalSnapshotsCount = input.skipJobHistoryLookup
    ? 0
    : db
        .select({ id: schema.intelligenceJobs.id })
        .from(schema.intelligenceJobs)
        .where(
          and(
            eq(schema.intelligenceJobs.athleteId, input.athleteId),
            eq(schema.intelligenceJobs.dataClass, dataClass),
            eq(schema.intelligenceJobs.targetDomain, 'outcome_eval'),
            eq(schema.intelligenceJobs.status, 'completed')
          )
        )
        .all().length;

  const learningProfile = computeAthleteLearningProfile({
    athleteId: input.athleteId,
    dataClass,
    evaluations: activeEvaluations,
    rawRecommendations: allRecommendations,
    overrideState,
  });

  const acceptedCount = activeEvaluations.filter(
    e =>
      e.recommendationStatus === 'accepted' ||
      e.recommendationStatus === 'in_progress' ||
      e.recommendationStatus === 'completed'
  ).length;
  const implementedCount = activeEvaluations.filter(
    e =>
      e.implementation.status === 'implemented' ||
      e.implementation.status === 'partially_implemented' ||
      e.implementation.status === 'modified'
  ).length;
  const monitoringActiveCount = activeEvaluations.filter(
    e =>
      e.outcomeClassification === 'NOT_YET_EVALUABLE' ||
      e.suggestedReviewDecision === 'continue_monitoring'
  ).length;
  const favourableObservedCount = activeEvaluations.filter(
    e => e.outcomeClassification === 'OBSERVED_FAVOURABLE_CHANGE'
  ).length;
  const inconclusiveOrPendingCount = activeEvaluations.filter(
    e =>
      e.outcomeClassification === 'NOT_YET_EVALUABLE' ||
      e.outcomeClassification === 'INSUFFICIENT_EVIDENCE' ||
      e.outcomeClassification === 'NO_CLEAR_CHANGE' ||
      e.outcomeClassification === 'NOT_IMPLEMENTED' ||
      e.outcomeClassification === 'MIXED_OUTCOME'
  ).length;
  const notComparableOrInvalidatedCount = activeEvaluations.filter(
    e =>
      e.outcomeClassification === 'NOT_COMPARABLE' ||
      e.outcomeClassification === 'INVALIDATED'
  ).length;

  const watermarkSeed = activeEvaluations[0]?.datasetWatermark ?? `EMPTY|${effectiveAt}`;
  return {
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    datasetWatermark: watermarkSeed,
    generatedAt: new Date().toISOString(),
    activeEvaluations,
    historicalSnapshotsCount,
    learningProfile,
    summaryCounts: {
      totalTracked: activeEvaluations.length,
      acceptedCount,
      implementedCount,
      monitoringActiveCount,
      favourableObservedCount,
      inconclusiveOrPendingCount,
      notComparableOrInvalidatedCount,
    },
    limitations: [
      'Outcome comparisons are strictly observational and cannot establish whether a recommendation caused subsequent changes.',
      'Action implementation tracking depends on athlete confirmation; accepted recommendations are never assumed implemented.',
      `Outcome engine ${OUTCOME_CALCULATION_VERSION}.`,
    ],
  };
}

export function recordActionImplementation(input: {
  recommendationId: string;
  athleteId: string;
  dataClass: DataClass;
  status: ActionImplementationStatus;
  actionStartDate?: string | null;
  actionCompletionDate?: string | null;
  athleteNotes?: string | null;
  modifications?: string | null;
  practicalConstraints?: string | null;
  incompleteReason?: string | null;
  linkedSessionIds?: string[];
  linkedMatchIds?: string[];
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): RecommendationOutcomeEvidence {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const { db, sqlite } = resolveDbAndSqlite(input);
  const existing = getScopedActiveRecommendation({
    db,
    recommendationId: input.recommendationId,
    athleteId: input.athleteId,
    dataClass,
  });

  const ds = createScopedDatasetCache(db, input.athleteId, dataClass);
  const athlete = loadActiveAthleteRow(db, input.athleteId);
  const storedOutcome = parseStoredOutcomeTracking(existing.sourceMetadata);
  const nowIso = new Date().toISOString();
  const effectiveToday = todayIsoDate(input.effectiveAt);

  const actionStartDate =
    input.actionStartDate !== undefined
      ? input.actionStartDate
      : storedOutcome?.implementation?.actionStartDate ??
        (input.status !== 'not_started' && input.status !== 'unknown'
          ? effectiveToday
          : null);

  const preservedPlan = createOrPreserveEvaluationPlan({
    recommendation: existing,
    athleteId: input.athleteId,
    playingRole: athlete?.playingRole ?? null,
    ds,
    existingPlan: storedOutcome?.evaluationPlan ?? null,
    actionStartDate,
  });

  const nextImplementation: ActionImplementationRecord = {
    status: input.status,
    actionStartDate,
    actionCompletionDate:
      input.actionCompletionDate !== undefined
        ? input.actionCompletionDate
        : input.status === 'implemented'
          ? effectiveToday
          : storedOutcome?.implementation?.actionCompletionDate ?? null,
    athleteNotes:
      input.athleteNotes !== undefined
        ? input.athleteNotes
        : storedOutcome?.implementation?.athleteNotes ?? null,
    modifications:
      input.modifications !== undefined
        ? input.modifications
        : storedOutcome?.implementation?.modifications ?? null,
    practicalConstraints:
      input.practicalConstraints !== undefined
        ? input.practicalConstraints
        : storedOutcome?.implementation?.practicalConstraints ?? null,
    incompleteReason:
      input.incompleteReason !== undefined
        ? input.incompleteReason
        : storedOutcome?.implementation?.incompleteReason ?? null,
    linkedSessionIds:
      input.linkedSessionIds ?? storedOutcome?.implementation?.linkedSessionIds ?? [],
    linkedMatchIds:
      input.linkedMatchIds ?? storedOutcome?.implementation?.linkedMatchIds ?? [],
    systemObservedActivityNote: storedOutcome?.implementation?.systemObservedActivityNote ?? null,
    updatedAt: nowIso,
  };

  const nextSourceMetadata = mergeOutcomeTrackingIntoSourceMetadata(existing.sourceMetadata, {
    evaluationPlan: preservedPlan,
    implementation: nextImplementation,
    lastEvaluatedAt: nowIso,
  });

  runWriteTransaction(sqlite, () => {
    db.update(schema.recommendations)
      .set({
        sourceMetadata: nextSourceMetadata,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(schema.recommendations.id, existing.id),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, dataClass)
        )
      )
      .run();
  });

  const refreshedDs = createScopedDatasetCache(db, input.athleteId, dataClass);
  const refreshedRow = getScopedActiveRecommendation({
    db,
    recommendationId: existing.id,
    athleteId: input.athleteId,
    dataClass,
  });

  return evaluateRecommendationOutcome({
    recommendation: refreshedRow,
    athlete,
    ds: refreshedDs,
    allRecommendations: refreshedDs.recommendations(),
    effectiveAt: input.effectiveAt,
  });
}

export function recordPerceivedUsefulnessFeedback(input: {
  recommendationId: string;
  athleteId: string;
  dataClass: DataClass;
  usefulness: PerceivedUsefulnessCategory | null;
  wasRelevant?: boolean | null;
  wasPractical?: boolean | null;
  didImplement?: boolean | null;
  didModify?: boolean | null;
  wouldConsiderAgain?: boolean | null;
  conflictedWithCoach?: boolean | null;
  neededMoreContext?: boolean | null;
  note?: string | null;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): RecommendationOutcomeEvidence {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const { db, sqlite } = resolveDbAndSqlite(input);
  const existing = getScopedActiveRecommendation({
    db,
    recommendationId: input.recommendationId,
    athleteId: input.athleteId,
    dataClass,
  });

  const ds = createScopedDatasetCache(db, input.athleteId, dataClass);
  const athlete = loadActiveAthleteRow(db, input.athleteId);
  const storedOutcome = parseStoredOutcomeTracking(existing.sourceMetadata);
  const nowIso = new Date().toISOString();

  const preservedPlan = createOrPreserveEvaluationPlan({
    recommendation: existing,
    athleteId: input.athleteId,
    playingRole: athlete?.playingRole ?? null,
    ds,
    existingPlan: storedOutcome?.evaluationPlan ?? null,
    actionStartDate: storedOutcome?.implementation?.actionStartDate ?? null,
  });

  const feedbackPayload: PerceivedUsefulnessFeedback = {
    usefulness: input.usefulness,
    wasRelevant: input.wasRelevant ?? null,
    wasPractical: input.wasPractical ?? null,
    didImplement: input.didImplement ?? null,
    didModify: input.didModify ?? null,
    wouldConsiderAgain: input.wouldConsiderAgain ?? null,
    conflictedWithCoach: input.conflictedWithCoach ?? null,
    neededMoreContext: input.neededMoreContext ?? null,
    note: input.note ?? null,
    recordedAt: nowIso,
  };

  const nextSourceMetadata = mergeOutcomeTrackingIntoSourceMetadata(existing.sourceMetadata, {
    evaluationPlan: preservedPlan,
    perceivedFeedback: feedbackPayload,
    lastEvaluatedAt: nowIso,
  });

  runWriteTransaction(sqlite, () => {
    db.update(schema.recommendations)
      .set({
        sourceMetadata: nextSourceMetadata,
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(schema.recommendations.id, existing.id),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, dataClass)
        )
      )
      .run();
  });

  const refreshedDs = createScopedDatasetCache(db, input.athleteId, dataClass);
  const refreshedRow = getScopedActiveRecommendation({
    db,
    recommendationId: existing.id,
    athleteId: input.athleteId,
    dataClass,
  });

  return evaluateRecommendationOutcome({
    recommendation: refreshedRow,
    athlete,
    ds: refreshedDs,
    allRecommendations: refreshedDs.recommendations(),
    effectiveAt: input.effectiveAt,
  });
}

export function confirmRecommendationReviewDecision(input: {
  recommendationId: string;
  athleteId: string;
  dataClass: DataClass;
  decision: RecommendationReviewDecision;
  note?: string | null;
  effectiveAt?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): RecommendationOutcomeEvidence {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const { db, sqlite } = resolveDbAndSqlite(input);
  const existing = getScopedActiveRecommendation({
    db,
    recommendationId: input.recommendationId,
    athleteId: input.athleteId,
    dataClass,
  });

  const ds = createScopedDatasetCache(db, input.athleteId, dataClass);
  const athlete = loadActiveAthleteRow(db, input.athleteId);
  const storedOutcome = parseStoredOutcomeTracking(existing.sourceMetadata);
  const nowIso = new Date().toISOString();

  const preservedPlan = createOrPreserveEvaluationPlan({
    recommendation: existing,
    athleteId: input.athleteId,
    playingRole: athlete?.playingRole ?? null,
    ds,
    existingPlan: storedOutcome?.evaluationPlan ?? null,
    actionStartDate: storedOutcome?.implementation?.actionStartDate ?? null,
  });

  const nextSourceMetadata = mergeOutcomeTrackingIntoSourceMetadata(existing.sourceMetadata, {
    evaluationPlan: preservedPlan,
    confirmedReviewDecision: {
      decision: input.decision,
      confirmedAt: nowIso,
      note: input.note ?? null,
    },
    lastEvaluatedAt: nowIso,
  });

  // Never automatically mutate athlete_goals or prescribe training; only reflect athlete's explicit recommendation status confirmation.
  const nextStatus: RecommendationStatus | undefined =
    input.decision === 'complete_review'
      ? 'completed'
      : input.decision === 'archive_recommendation' || input.decision === 'supersede_recommendation'
        ? 'dismissed'
        : undefined;

  runWriteTransaction(sqlite, () => {
    db.update(schema.recommendations)
      .set({
        sourceMetadata: nextSourceMetadata,
        ...(nextStatus ? { feedbackStatus: nextStatus, feedbackUpdatedAt: nowIso } : {}),
        updatedAt: nowIso,
      })
      .where(
        and(
          eq(schema.recommendations.id, existing.id),
          eq(schema.recommendations.athleteId, input.athleteId),
          eq(schema.recommendations.dataClass, dataClass)
        )
      )
      .run();
  });

  const refreshedDs = createScopedDatasetCache(db, input.athleteId, dataClass);
  const refreshedRow = getScopedActiveRecommendation({
    db,
    recommendationId: existing.id,
    athleteId: input.athleteId,
    dataClass,
  });

  return evaluateRecommendationOutcome({
    recommendation: refreshedRow,
    athlete,
    ds: refreshedDs,
    allRecommendations: refreshedDs.recommendations(),
    effectiveAt: input.effectiveAt,
  });
}

export function evaluateAndPersistOutcomeSnapshots(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  force?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): {
  bundle: OutcomeIntelligenceBundle;
  persistedSnapshotsCount: number;
  skippedUnchangedCount: number;
} {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const { db, sqlite } = resolveDbAndSqlite(input);
  const bundle = getOutcomeIntelligenceBundle({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt: input.effectiveAt,
    db,
    sqlite,
    datasetCache: input.datasetCache,
  });

  const existingSnapshots = listHistoricalOutcomeSnapshots({
    athleteId: input.athleteId,
    dataClass,
    limit: 100,
    db,
    sqlite,
  });

  let persistedSnapshotsCount = 0;
  let skippedUnchangedCount = 0;
  const nowIso = new Date().toISOString();

  runWriteTransaction(sqlite, () => {
    for (const ev of bundle.activeEvaluations) {
      const priorForRec = existingSnapshots.filter(
        s => s.recommendationId === ev.recommendationId
      );
      const latest = priorForRec[0];
      const nextSignature = `${ev.datasetWatermark}|${ev.outcomeClassification}|${ev.eligibilityStatus}|${ev.implementation.status}|${ev.perceivedFeedback?.usefulness ?? 'none'}|${ev.confirmedReviewDecision?.decision ?? 'none'}`;
      const latestSignature = latest
        ? `${latest.datasetWatermark}|${latest.outcomeClassification}|${latest.eligibilityStatus}|${latest.implementationStatus}|${latest.perceivedUsefulness ?? 'none'}|${latest.confirmedReviewDecision ?? 'none'}`
        : null;

      if (!input.force && latestSignature === nextSignature) {
        skippedUnchangedCount += 1;
        continue;
      }

      const nextVersion =
        priorForRec.reduce((maxV, s) => Math.max(maxV, s.version), 0) + 1;
      const versionedEvidence: RecommendationOutcomeEvidence = {
        ...ev,
        version: nextVersion,
      };

      // Also persist the frozen evaluationPlan on the recommendation if not saved yet so historical baselines survive future edits.
      const recRow = db
        .select()
        .from(schema.recommendations)
        .where(
          and(
            eq(schema.recommendations.id, ev.recommendationId),
            eq(schema.recommendations.athleteId, input.athleteId),
            eq(schema.recommendations.dataClass, dataClass)
          )
        )
        .get();
      if (recRow) {
        const nextMeta = mergeOutcomeTrackingIntoSourceMetadata(recRow.sourceMetadata, {
          evaluationPlan: ev.evaluationPlan,
          lastOutcomeClassification: ev.outcomeClassification,
          lastEvaluatedAt: nowIso,
        });
        db.update(schema.recommendations)
          .set({
            sourceMetadata: nextMeta,
            updatedAt: nowIso,
          })
          .where(eq(schema.recommendations.id, recRow.id))
          .run();
      }

      const dedupeKey = `OUTCOME_SNAP|${input.athleteId}|${dataClass}|${ev.recommendationId}|v${nextVersion}|${nowIso}`;
      db.insert(schema.intelligenceJobs)
        .values({
          id: crypto.randomUUID(),
          athleteId: input.athleteId,
          dataClass,
          triggerType: 'EVENT',
          eventName: 'outcomes.snapshot_persisted',
          targetDomain: 'outcome_eval',
          targetEntityId: ev.recommendationId,
          periodKey: bundle.effectiveAt,
          dedupeKey,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 1,
          payloadJson: JSON.stringify({
            recommendationId: ev.recommendationId,
            version: nextVersion,
            effectiveAt: bundle.effectiveAt,
          }),
          resultSummaryJson: JSON.stringify({
            snapshotVersion: nextVersion,
            evidence: versionedEvidence,
          }),
          scheduledFor: nowIso,
          startedAt: nowIso,
          completedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      persistedSnapshotsCount += 1;
    }
  });

  return {
    bundle,
    persistedSnapshotsCount,
    skippedUnchangedCount,
  };
}
