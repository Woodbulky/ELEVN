import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { createScopedDatasetCache, type AnalyticsDb, type ScopedDatasetCache } from '@/services/analytics';
import { todayIsoDate } from '@/services/analytics/utils';
import { detectPersonalAnomalies } from './anomaly-detector';
import {
  ML_MODEL_CODE_VERSION,
  assessAthleteDataReadiness,
  buildNextHorizonQueryRow,
  buildTemporalTargetDataset,
  loadSourceBundleFromCache,
} from './dataset-builder';
import { evaluateTargetChronologically } from './models';
import type {
  MLFoundationBundle,
  MLModelRegistryEntry,
  MLQualifiedPrediction,
  MLTargetId,
} from './types';

function resolvePair(deps?: { db?: AnalyticsDb; sqlite?: Database.Database }) {
  const db = (deps?.db ?? getDb()) as AnalyticsDb;
  const sqlite = deps?.sqlite ?? resolveSqliteClient(db);
  return { db, sqlite };
}

const ALL_ML_TARGETS: MLTargetId[] = [
  'batting_runs_next_innings',
  'batting_sr_next_innings',
  'bowling_economy_next_match',
  'training_weekly_load_au',
];

function computeBundleFromSource(params: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  db: AnalyticsDb;
  referenceDate?: string;
  datasetCache?: ScopedDatasetCache;
}): { bundle: Omit<MLFoundationBundle, 'cacheStatus'>; hadExistingDifferentWatermark: boolean } {
  const source = loadSourceBundleFromCache(
    params.db,
    params.athleteId,
    params.dataClass,
    params.referenceDate,
    params.datasetCache
  );
  const readiness = assessAthleteDataReadiness(source);
  const watermark = readiness.watermark;

  const registryEntries: MLModelRegistryEntry[] = [];
  const predictions: MLQualifiedPrediction[] = [];

  for (const targetId of ALL_ML_TARGETS) {
    const built = buildTemporalTargetDataset(targetId, source);
    const nextHorizonRow = buildNextHorizonQueryRow(
      targetId,
      source,
      built.dominantContextSignature,
      built.dominantContextLabel
    );
    const evalOut = evaluateTargetChronologically({
      targetId,
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      rows: built.rows,
      nextHorizonRow,
      datasetFingerprint: watermark,
      contextSignature: built.dominantContextSignature,
      contextLabel: built.dominantContextLabel,
    });
    registryEntries.push(evalOut.registryEntry);
    predictions.push(evalOut.prediction);
  }

  const anomalies = detectPersonalAnomalies(source, 6);

  return {
    bundle: {
      athleteId: params.athleteId,
      dataClass: params.dataClass,
      generatedAt: new Date().toISOString(),
      datasetWatermark: watermark,
      dataReadiness: readiness,
      registryEntries,
      predictions,
      anomalies,
      architectureSummary: {
        executionMode: 'typescript_in_process_deterministic',
        selectedAlgorithms: ['Ridge Regression (L2)', 'Distance-Weighted KNN', 'MAD + IQR Anomaly Bounds'],
        rejectedAlgorithms: [
          'Deep Neural Networks / Transformers (sample size too small)',
          'Random Forest / Boosted Trees (high overfitting variance on single-athlete cohorts < 50 matches)',
        ],
      },
    },
    hadExistingDifferentWatermark: false,
  };
}

/**
 * Reads athlete ML bundle safely (never mutates SQLite during SSR GETs).
 * Reuses matching completed registry snapshot from `intelligence_jobs` if data watermark is still valid;
 * otherwise computes fresh in-process deterministically with `recomputed_after_invalidation` or `computed_fresh`.
 */
export function getAthleteMLFoundationBundle(input: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): MLFoundationBundle {
  assertAnalyticsDataClass(input.dataClass);
  const timer = startDurationTimer();
  const { db } = resolvePair(input);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, input.dataClass);
  const source = loadSourceBundleFromCache(db, input.athleteId, input.dataClass, input.referenceDate, ds);
  const readiness = assessAthleteDataReadiness(source);

  const priorRows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, input.dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'ml_foundation'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.completedAt))
    .limit(3)
    .all();

  const matchingRow = priorRows.find((r) => r.targetEntityId === readiness.watermark);
  if (matchingRow?.resultSummaryJson) {
    try {
      const parsed = JSON.parse(matchingRow.resultSummaryJson) as MLFoundationBundle;
      if (parsed && parsed.datasetWatermark === readiness.watermark && Array.isArray(parsed.registryEntries)) {
        return {
          ...parsed,
          cacheStatus: 'loaded_from_registry',
        };
      }
    } catch {
      // Fallback cleanly to deterministic recompute if stored summary JSON is malformed
    }
  }

  const computed = computeBundleFromSource({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    db,
    referenceDate: input.referenceDate,
    datasetCache: ds,
  });

  logger.perf('ml.foundation.read', timer(), {
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    watermark: readiness.watermark,
    invalidatedPrior: priorRows.length > 0,
  });

  return {
    ...computed.bundle,
    cacheStatus: priorRows.length > 0 ? 'recomputed_after_invalidation' : 'computed_fresh',
  };
}

/**
 * Computes a complete MLFoundationBundle snapshot for background job execution without inserting
 * a second intelligence_jobs row (caller executes inside executeJobById).
 */
export function buildMLBundleSnapshotForWorker(input: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate?: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): MLFoundationBundle {
  assertAnalyticsDataClass(input.dataClass);
  const { db } = resolvePair(input);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, input.dataClass);
  const refDate = todayIsoDate(input.referenceDate);
  const computed = computeBundleFromSource({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    db,
    referenceDate: refDate,
    datasetCache: ds,
  });
  const priorCount = db
    .select({ id: schema.intelligenceJobs.id })
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, input.dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'ml_foundation'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .all().length;

  return {
    ...computed.bundle,
    cacheStatus: priorCount > 0 ? 'recomputed_after_invalidation' : 'computed_fresh',
  };
}

/**
 * Evaluates and persists a versioned athlete-scoped ML Model Registry & Monitoring snapshot
 * inside `intelligence_jobs` (`targetDomain = 'ml_foundation'`), strictly deduplicated per dataset watermark
 * unless `forceRecompute` is true. Never creates cross-athlete visibility or mixes DEMO/TEST into REAL.
 */
export function evaluateAndPersistAthleteMLPipeline(input: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  referenceDate?: string;
  forceRecompute?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): {
  jobId: string;
  deduped: boolean;
  bundle: MLFoundationBundle;
} {
  assertAnalyticsDataClass(input.dataClass);
  const timer = startDurationTimer();
  const { db, sqlite } = resolvePair(input);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, input.dataClass);
  const refDate = todayIsoDate(input.referenceDate);

  const computed = computeBundleFromSource({
    athleteId: input.athleteId,
    dataClass: input.dataClass,
    db,
    referenceDate: refDate,
    datasetCache: ds,
  });
  const watermark = computed.bundle.datasetWatermark;
  const dedupeKey = input.forceRecompute
    ? `ML_EVAL|${input.athleteId}|${input.dataClass}|${watermark}|${Date.now()}`
    : `ML_EVAL|${input.athleteId}|${input.dataClass}|${watermark}`;

  return runWriteTransaction(sqlite, () => {
    if (!input.forceRecompute) {
      const existing = db
        .select()
        .from(schema.intelligenceJobs)
        .where(
          and(
            eq(schema.intelligenceJobs.athleteId, input.athleteId),
            eq(schema.intelligenceJobs.dataClass, input.dataClass),
            eq(schema.intelligenceJobs.dedupeKey, dedupeKey),
            eq(schema.intelligenceJobs.status, 'completed')
          )
        )
        .get();

      if (existing?.resultSummaryJson) {
        try {
          const parsed = JSON.parse(existing.resultSummaryJson) as MLFoundationBundle;
          return {
            jobId: existing.id,
            deduped: true,
            bundle: { ...parsed, cacheStatus: 'loaded_from_registry' },
          };
        } catch {
          // continue cleanly
        }
      }
    }

    const priorCount = db
      .select({ id: schema.intelligenceJobs.id })
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, input.athleteId),
          eq(schema.intelligenceJobs.dataClass, input.dataClass),
          eq(schema.intelligenceJobs.targetDomain, 'ml_foundation')
        )
      )
      .all().length;

    const fullBundle: MLFoundationBundle = {
      ...computed.bundle,
      cacheStatus: priorCount > 0 ? 'recomputed_after_invalidation' : 'computed_fresh',
    };

    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();

    db.insert(schema.intelligenceJobs)
      .values({
        id: jobId,
        athleteId: input.athleteId,
        dataClass: input.dataClass,
        triggerType: 'EVENT',
        eventName: 'ml.evaluate',
        targetDomain: 'ml_foundation',
        targetEntityId: watermark,
        periodKey: refDate,
        dedupeKey,
        status: 'completed',
        attemptCount: 1,
        maxAttempts: 3,
        payloadJson: JSON.stringify({
          modelVersion: ML_MODEL_CODE_VERSION,
          watermark,
          targets: ALL_ML_TARGETS,
        }),
        resultSummaryJson: JSON.stringify(fullBundle),
        scheduledFor: nowIso,
        startedAt: nowIso,
        completedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    logger.info('ml.foundation.evaluated', 'Athlete ML registry snapshot evaluated and stored cleanly', {
      athleteId: input.athleteId,
      dataClass: input.dataClass,
      durationMs: timer(),
      context: {
        jobId,
        watermark,
        eligibleCount: fullBundle.registryEntries.filter(
          (e) => e.eligibilityStatus === 'VALIDATED_FOR_LIMITED_USE'
        ).length,
        anomalyCount: fullBundle.anomalies.length,
      },
    });

    return {
      jobId,
      deduped: false,
      bundle: fullBundle,
    };
  });
}

export function listAthleteMLRegistryHistory(options: {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  limit?: number;
  db?: AnalyticsDb;
}): Array<{
  jobId: string;
  evaluatedAt: string | null;
  watermark: string | null;
  registryEntries: MLModelRegistryEntry[];
}> {
  assertAnalyticsDataClass(options.dataClass);
  const { db } = resolvePair(options);
  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, options.athleteId),
        eq(schema.intelligenceJobs.dataClass, options.dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'ml_foundation'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.completedAt))
    .limit(Math.max(1, Math.min(20, options.limit ?? 10)))
    .all();

  return rows.map((row) => {
    let entries: MLModelRegistryEntry[] = [];
    if (row.resultSummaryJson) {
      try {
        const parsed = JSON.parse(row.resultSummaryJson) as Partial<MLFoundationBundle>;
        if (Array.isArray(parsed.registryEntries)) {
          entries = parsed.registryEntries;
        }
      } catch {
        // ignore invalid json
      }
    }
    return {
      jobId: row.id,
      evaluatedAt: row.completedAt,
      watermark: row.targetEntityId,
      registryEntries: entries,
    };
  });
}
