import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import {
  createScopedDatasetCache,
  todayIsoDate,
  type AnalyticsDb,
  type ScopedDatasetCache,
} from '@/services/analytics';
import type { CricketContextFilter } from '@/services/analytics/cricket-performance';
import type { DataClass } from '@/types';
import { evaluateContextualRelationships } from './engine';
import type {
  ContextualRelationshipBundle,
  ContextualRelationshipEvaluationSnapshot,
} from './types';

function resolvePair(deps?: { db?: AnalyticsDb; sqlite?: Database.Database }) {
  const db = (deps?.db ?? getDb()) as AnalyticsDb;
  const sqlite = deps?.sqlite ?? resolveSqliteClient(db);
  return { db, sqlite };
}

export function listRelationshipEvaluationHistory(input: {
  athleteId: string;
  dataClass: DataClass;
  limit?: number;
  db?: AnalyticsDb;
}): ContextualRelationshipEvaluationSnapshot[] {
  assertAnalyticsDataClass(input.dataClass);
  const { db } = resolvePair(input);
  const limit = Math.max(1, Math.min(30, input.limit ?? 10));

  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, input.dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'relationship_kb'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.completedAt))
    .limit(limit)
    .all();

  const list: ContextualRelationshipEvaluationSnapshot[] = [];
  for (const row of rows) {
    if (!row.resultSummaryJson) continue;
    try {
      const parsed = JSON.parse(row.resultSummaryJson) as {
        snapshot?: ContextualRelationshipEvaluationSnapshot;
      };
      if (parsed?.snapshot) list.push(parsed.snapshot);
    } catch {
      // Skip malformed historical summaries cleanly
    }
  }
  return list;
}

export function getContextualRelationshipBundle(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  cricketFilter?: CricketContextFilter;
  includeExploratoryLags?: boolean;
  includeMultivariable?: boolean;
  includeHistory?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): ContextualRelationshipBundle {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const timer = startDurationTimer();
  const { db } = resolvePair(input);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, dataClass);
  const effectiveAt = todayIsoDate(input.effectiveAt);

  const athlete =
    input.includeHistory === false
      ? null
      : db
          .select()
          .from(schema.athletes)
          .where(
            and(
              eq(schema.athletes.id, input.athleteId),
              eq(schema.athletes.dataClass, dataClass),
              eq(schema.athletes.recordStatus, 'active')
            )
          )
          .get() ?? null;

  const bundle = evaluateContextualRelationships(
    {
      athleteId: input.athleteId,
      dataClass,
      effectiveAt,
      athlete,
      matches: ds.matches(),
      battingPerformances: ds.battingPerformances(),
      bowlingPerformances: ds.bowlingPerformances(),
      fieldingPerformances: ds.fieldingPerformances(),
      activitySessions: ds.activitySessions(),
      cricketSkillTraining: ds.cricketSkillTraining(),
      physicalTraining: ds.physicalTraining(),
      sleepRecords: ds.sleepRecords(),
      recoveryRecords: ds.recoveryRecords(),
      nutritionRecords: ds.nutritionRecords(),
      goals: ds.goals(),
    },
    {
      cricketFilter: input.cricketFilter,
      includeExploratoryLags: input.includeExploratoryLags,
      includeMultivariable: input.includeMultivariable,
    }
  );

  if (input.includeHistory !== false) {
    bundle.history = listRelationshipEvaluationHistory({
      athleteId: input.athleteId,
      dataClass,
      limit: 8,
      db,
    });
  }

  logger.perf('relationships.contextual.evaluate', timer(), {
    athleteId: input.athleteId,
    dataClass,
    evaluated: bundle.summaryCounts.evaluated,
  });

  return bundle;
}

export function evaluateAndPersistRelationshipKB(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  force?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): {
  jobId: string;
  deduped: boolean;
  snapshot: ContextualRelationshipEvaluationSnapshot;
  bundle: ContextualRelationshipBundle;
} {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolvePair(input);
  const effectiveAt = todayIsoDate(input.effectiveAt);

  const bundle = getContextualRelationshipBundle({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    db,
    sqlite,
    datasetCache: input.datasetCache,
  });

  const dedupeKey = input.force
    ? `REL_KB|${input.athleteId}|${dataClass}|${effectiveAt}|${bundle.datasetWatermark}|${Date.now()}`
    : `REL_KB|${input.athleteId}|${dataClass}|${effectiveAt}|${bundle.datasetWatermark}`;

  return runWriteTransaction(sqlite, () => {
    if (!input.force) {
      const existing = db
        .select()
        .from(schema.intelligenceJobs)
        .where(
          and(
            eq(schema.intelligenceJobs.athleteId, input.athleteId),
            eq(schema.intelligenceJobs.dataClass, dataClass),
            eq(schema.intelligenceJobs.dedupeKey, dedupeKey),
            eq(schema.intelligenceJobs.status, 'completed')
          )
        )
        .get();

      if (existing?.resultSummaryJson) {
        try {
          const parsed = JSON.parse(existing.resultSummaryJson) as {
            snapshot?: ContextualRelationshipEvaluationSnapshot;
          };
          if (parsed?.snapshot) {
            return {
              jobId: existing.id,
              deduped: true,
              snapshot: parsed.snapshot,
              bundle,
            };
          }
        } catch {
          // Proceed with clean evaluation write
        }
      }
    }

    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const topSupported = bundle.prioritizedFindings.find(
      (f) =>
        f.eligibilityStatus === 'ROBUST_HISTORICAL_ASSOCIATION' ||
        f.eligibilityStatus === 'SUPPORTED_HISTORICAL_ASSOCIATION'
    );

    const snapshot: ContextualRelationshipEvaluationSnapshot = {
      jobId,
      effectiveAt,
      evaluatedAt: nowIso,
      watermark: bundle.datasetWatermark,
      calculationVersion: bundle.calculationVersion,
      supportedCount: bundle.summaryCounts.robustCount + bundle.summaryCounts.supportedCount,
      exploratoryCount: bundle.summaryCounts.exploratoryCount,
      insufficientCount: bundle.summaryCounts.insufficientCount,
      topFindingTitle: topSupported ? `${topSupported.name} (${topSupported.contextLabel})` : null,
    };

    db.insert(schema.intelligenceJobs)
      .values({
        id: jobId,
        athleteId: input.athleteId,
        dataClass,
        triggerType: 'EVENT',
        eventName: 'relationships.evaluated',
        targetDomain: 'relationship_kb',
        targetEntityId: bundle.datasetWatermark,
        periodKey: effectiveAt,
        dedupeKey,
        status: 'completed',
        attemptCount: 1,
        maxAttempts: 3,
        payloadJson: JSON.stringify({
          calculationVersion: bundle.calculationVersion,
          effectiveAt,
          watermark: bundle.datasetWatermark,
        }),
        scheduledFor: nowIso,
        startedAt: nowIso,
        completedAt: nowIso,
        resultSummaryJson: JSON.stringify({ snapshot }),
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    bundle.history = [snapshot, ...bundle.history].slice(0, 8);

    return {
      jobId,
      deduped: false,
      snapshot,
      bundle,
    };
  });
}
