import { and, eq, inArray } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { logger } from '@/lib/errors/logger';
import { recalculateAffectedBaselines, type AnalyticsDb } from '@/services/analytics';

export type WellnessDeletionDomain = 'sleep' | 'recovery' | 'nutrition';

/**
 * Updates stored recommendations that reference a mutated/deleted match or training session
 * inside `sourceMetadata.outcomeTracking.implementation.linkedMatchIds` / `linkedSessionIds`,
 * ensuring linked outcome plans never silently retain stale source assumptions.
 */
export function propagateEntityMutationToRecommendations(params: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  entityKind: 'match' | 'session';
  entityId: string;
  changeType: 'updated' | 'deleted';
  nowIso?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): { auditedCount: number; updatedIds: string[] } {
  assertAnalyticsDataClass(params.dataClass);
  const db = params.db ?? getDb();
  const sqlite = resolveSqliteClient(db, params.sqlite);
  const nowIso = params.nowIso ?? new Date().toISOString();

  const rows = db
    .select()
    .from(schema.recommendations)
    .where(
      and(
        eq(schema.recommendations.athleteId, params.athleteId),
        eq(schema.recommendations.dataClass, params.dataClass),
        eq(schema.recommendations.recordStatus, 'active')
      )
    )
    .all();

  const updatedIds: string[] = [];

  runWriteTransaction(sqlite, () => {
    for (const row of rows) {
      const directMatch =
        (params.entityKind === 'match' && row.matchId === params.entityId) ||
        (params.entityKind === 'session' && row.sessionId === params.entityId);

      let parsedMeta: Record<string, unknown> | null = null;
      let linkedMatch = false;
      if (row.sourceMetadata) {
        try {
          parsedMeta = JSON.parse(row.sourceMetadata) as Record<string, unknown>;
          const outcome = parsedMeta?.outcomeTracking as
            | { implementation?: { linkedMatchIds?: unknown; linkedSessionIds?: unknown } }
            | undefined;
          const impl = outcome?.implementation;
          if (impl) {
            const ids =
              params.entityKind === 'match' ? impl.linkedMatchIds : impl.linkedSessionIds;
            if (Array.isArray(ids) && ids.includes(params.entityId)) {
              linkedMatch = true;
            }
          }
        } catch {
          parsedMeta = null;
        }
      }

      if (!directMatch && !linkedMatch) continue;

      const baseMeta = parsedMeta ?? {};
      const nextStatus =
        params.changeType === 'deleted' && directMatch ? 'superseded' : row.recordStatus;

      const updatedMeta: Record<string, unknown> = {
        ...baseMeta,
        sourceRecordRevision: {
          entityKind: params.entityKind,
          entityId: params.entityId,
          changeType: params.changeType,
          recordedAt: nowIso,
          note:
            params.changeType === 'deleted'
              ? `Referenced ${params.entityKind} (${params.entityId}) was deleted; linked evidence requires fresh verification.`
              : `Referenced ${params.entityKind} (${params.entityId}) was corrected; verify whether downstream baselines changed.`,
        },
        evidenceStale: params.changeType === 'deleted',
      };

      db.update(schema.recommendations)
        .set({
          sourceMetadata: JSON.stringify(updatedMeta),
          recordStatus: nextStatus,
          updatedAt: nowIso,
        })
        .where(
          and(
            eq(schema.recommendations.id, row.id),
            eq(schema.recommendations.athleteId, params.athleteId),
            eq(schema.recommendations.dataClass, params.dataClass)
          )
        )
        .run();

      updatedIds.push(row.id);
    }
  });

  if (updatedIds.length > 0) {
    logger.info(
      'crud.intelligence.propagation',
      `Propagated ${params.entityKind} ${params.changeType} to linked recommendations`,
      {
        event: 'crud.intelligence.propagation',
        context: {
          athleteId: params.athleteId,
          dataClass: params.dataClass,
          entityKind: params.entityKind,
          entityId: params.entityId,
          changeType: params.changeType,
          updatedCount: updatedIds.length,
        },
      }
    );
  }

  return { auditedCount: rows.length, updatedIds };
}

/**
 * Supersedes targeted date-scoped wellness insights and linked active recommendations
 * when a sleep, recovery, or nutrition record is deleted, then recalculates baselines when applicable.
 */
export async function propagateWellnessDeletionIntelligence(params: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  domain: WellnessDeletionDomain;
  entityId: string;
  deletedDate?: string | null;
  nowIso?: string;
  asyncBackground?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): Promise<{ supersededInsightCount: number; supersededRecommendationCount: number }> {
  assertAnalyticsDataClass(params.dataClass);
  const db = params.db ?? getDb();
  const sqlite = resolveSqliteClient(db, params.sqlite);
  const nowIso = params.nowIso ?? new Date().toISOString();

  let supersededInsightCount = 0;
  let supersededRecommendationCount = 0;

  if (params.deletedDate) {
    const activeInsights = db
      .select()
      .from(schema.insights)
      .where(
        and(
          eq(schema.insights.athleteId, params.athleteId),
          eq(schema.insights.dataClass, params.dataClass),
          eq(schema.insights.date, params.deletedDate),
          eq(schema.insights.recordStatus, 'active')
        )
      )
      .all();

    const matchingInsights = activeInsights.filter((ins) => {
      if (params.domain === 'sleep') return ins.category === 'sleep';
      if (params.domain === 'recovery') return ins.category === 'recovery';
      return (
        ins.category === 'general' &&
        typeof ins.dedupeKey === 'string' &&
        ins.dedupeKey.includes(`|nutrition|${params.deletedDate}`)
      );
    });

    if (matchingInsights.length > 0) {
      const insightIds = matchingInsights.map((i) => i.id);
      runWriteTransaction(sqlite, () => {
        const resIns = db
          .update(schema.insights)
          .set({ recordStatus: 'superseded', updatedAt: nowIso })
          .where(
            and(
              inArray(schema.insights.id, insightIds),
              eq(schema.insights.athleteId, params.athleteId),
              eq(schema.insights.dataClass, params.dataClass),
              eq(schema.insights.recordStatus, 'active')
            )
          )
          .run();
        supersededInsightCount = resIns.changes;

        const resRec = db
          .update(schema.recommendations)
          .set({ recordStatus: 'superseded', updatedAt: nowIso })
          .where(
            and(
              inArray(schema.recommendations.insightId, insightIds),
              eq(schema.recommendations.athleteId, params.athleteId),
              eq(schema.recommendations.dataClass, params.dataClass),
              eq(schema.recommendations.recordStatus, 'active')
            )
          )
          .run();
        supersededRecommendationCount = resRec.changes;
      });
    }
  }

  if (params.domain === 'sleep' || params.domain === 'recovery') {
    if (!params.asyncBackground) {
      try {
        recalculateAffectedBaselines({
          domains: ['recovery'],
          athleteId: params.athleteId,
          dataClass: params.dataClass,
          sqlite,
          db,
        });
      } catch (err) {
        logger.warn('crud.wellness.delete_baseline', 'Failed recalculating recovery baselines after delete', {
          error: err,
          context: { athleteId: params.athleteId, dataClass: params.dataClass, domain: params.domain },
        });
      }
    }
  }

  if (supersededInsightCount > 0 || supersededRecommendationCount > 0) {
    logger.info('crud.wellness.superseded', 'Superseded dependent insights on wellness delete', {
      event: 'crud.wellness.superseded',
      context: {
        athleteId: params.athleteId,
        dataClass: params.dataClass,
        domain: params.domain,
        entityId: params.entityId,
        deletedDate: params.deletedDate ?? null,
        supersededInsightCount,
        supersededRecommendationCount,
      },
    });
  }

  return { supersededInsightCount, supersededRecommendationCount };
}
