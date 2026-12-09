import { and, desc, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { ValidationAppError } from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import {
  createScopedDatasetCache,
  todayIsoDate,
  type AnalyticsDb,
  type ScopedDatasetCache,
} from '@/services/analytics';
import { evaluateAllGoalsProgress } from '@/services/goals/goal-monitor';
import { getAthleteMLFoundationBundle } from '@/services/ml';
import type { DataClass } from '@/types';
import { LONGITUDINAL_MODEL_VERSION } from './analytics';
import { computeLongitudinalAthleteState } from './synthesis';
import type {
  LongitudinalAthleteState,
  LongitudinalSnapshotSummary,
  LongitudinalTimescaleId,
} from './types';

function resolvePair(deps?: { db?: AnalyticsDb; sqlite?: Database.Database }) {
  const db = (deps?.db ?? getDb()) as AnalyticsDb;
  const sqlite = deps?.sqlite ?? resolveSqliteClient(db);
  return { db, sqlite };
}

function loadPhaseContextNotes(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO'
): Record<string, string> {
  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, athleteId),
        eq(schema.intelligenceJobs.dataClass, dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'longitudinal_phase_note'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.updatedAt))
    .all();

  const notes: Record<string, string> = {};
  for (const r of rows) {
    if (!r.targetEntityId || notes[r.targetEntityId]) continue;
    if (r.resultSummaryJson) {
      try {
        const parsed = JSON.parse(r.resultSummaryJson) as { note?: unknown };
        if (typeof parsed.note === 'string' && parsed.note.trim()) {
          notes[r.targetEntityId] = parsed.note.trim();
        }
      } catch {
        // ignore invalid json
      }
    }
  }
  return notes;
}

export function getLongitudinalAthleteModel(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  timescale?: LongitudinalTimescaleId;
  mode?: 'auto' | 'as_known_snapshot' | 'retrospective';
  includeMl?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): LongitudinalAthleteState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const timer = startDurationTimer();
  const { db, sqlite } = resolvePair(input);
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const ds = input.datasetCache ?? createScopedDatasetCache(db, input.athleteId, dataClass);

  // If explicitly requesting historical as-known snapshot for an effectiveAt date, check persisted snapshot first
  if (input.mode === 'as_known_snapshot') {
    const savedRow = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, input.athleteId),
          eq(schema.intelligenceJobs.dataClass, dataClass),
          eq(schema.intelligenceJobs.targetDomain, 'longitudinal_snapshot'),
          eq(schema.intelligenceJobs.periodKey, effectiveAt),
          eq(schema.intelligenceJobs.status, 'completed')
        )
      )
      .orderBy(desc(schema.intelligenceJobs.completedAt))
      .get();

    if (savedRow?.resultSummaryJson) {
      try {
        const parsed = JSON.parse(savedRow.resultSummaryJson) as {
          state?: LongitudinalAthleteState;
        };
        if (parsed?.state && parsed.state.athleteId === input.athleteId) {
          return {
            ...parsed.state,
            activeTimescale: input.timescale ?? parsed.state.activeTimescale,
            reconstructionMode: 'as_known_snapshot',
          };
        }
      } catch {
        // Fall back cleanly to retrospective reconstruction
      }
    }
  }

  const athlete =
    db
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

  const goalEvaluations = evaluateAllGoalsProgress({
    athleteId: input.athleteId,
    dataClass,
    referenceDate: effectiveAt,
    sqlite,
    db,
    datasetCache: ds,
  }).filter((g) => g.startDate <= effectiveAt);

  const mlBundle =
    input.includeMl === false
      ? null
      : getAthleteMLFoundationBundle({
          athleteId: input.athleteId,
          dataClass,
          referenceDate: effectiveAt,
          db,
          sqlite,
          datasetCache: ds,
        });

  const phaseNotesByPhaseId = loadPhaseContextNotes(db, input.athleteId, dataClass);

  const state = computeLongitudinalAthleteState(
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
      goalEvaluations,
      insights: ds.insights(),
      recommendations: ds.recommendations(),
      mlBundle,
      phaseNotesByPhaseId,
    },
    {
      timescale: input.timescale,
      reconstructionMode: 'retrospective',
    }
  );

  // Check if an identical watermark as-known snapshot already exists for this date
  const matchingSnapshot = db
    .select({ id: schema.intelligenceJobs.id })
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, dataClass),
        eq(schema.intelligenceJobs.targetDomain, 'longitudinal_snapshot'),
        eq(schema.intelligenceJobs.periodKey, effectiveAt),
        eq(schema.intelligenceJobs.targetEntityId, state.datasetWatermark),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .get();

  if (matchingSnapshot) {
    state.reconstructionMode = 'as_known_snapshot';
  }

  logger.perf('longitudinal.athlete_model.compute', timer(), {
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    watermark: state.datasetWatermark,
  });

  return state;
}

export function captureLongitudinalSnapshot(input: {
  athleteId: string;
  dataClass: DataClass;
  effectiveAt?: string;
  reason?: string;
  force?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
  datasetCache?: ScopedDatasetCache;
}): {
  jobId: string;
  deduped: boolean;
  snapshot: LongitudinalSnapshotSummary;
  state: LongitudinalAthleteState;
} {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  const { db, sqlite } = resolvePair(input);
  const effectiveAt = todayIsoDate(input.effectiveAt);
  const reason = (input.reason || 'manual_review').trim().slice(0, 120);

  const state = getLongitudinalAthleteModel({
    athleteId: input.athleteId,
    dataClass,
    effectiveAt,
    mode: 'retrospective',
    db,
    sqlite,
    datasetCache: input.datasetCache,
  });

  const dedupeKey = input.force
    ? `LONGITUDINAL|${input.athleteId}|${dataClass}|${effectiveAt}|${state.datasetWatermark}|${Date.now()}`
    : `LONGITUDINAL|${input.athleteId}|${dataClass}|${effectiveAt}|${state.datasetWatermark}`;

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
            summary?: LongitudinalSnapshotSummary;
            state?: LongitudinalAthleteState;
          };
          if (parsed?.summary && parsed?.state) {
            return {
              jobId: existing.id,
              deduped: true,
              snapshot: parsed.summary,
              state: { ...parsed.state, reconstructionMode: 'as_known_snapshot' },
            };
          }
        } catch {
          // continue cleanly
        }
      }
    }

    const jobId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const storedState: LongitudinalAthleteState = {
      ...state,
      reconstructionMode: 'as_known_snapshot',
    };
    const allWindow = storedState.timescales.all;
    const summary: LongitudinalSnapshotSummary = {
      jobId,
      effectiveAt,
      capturedAt: nowIso,
      mode: 'as_known_snapshot',
      watermark: storedState.datasetWatermark,
      modelVersion: LONGITUDINAL_MODEL_VERSION,
      reason,
      headlineMetrics: {
        matchesCount: allWindow.contributingMatches,
        sessionsCount: allWindow.contributingTrainingSessions,
        activeGoalsCount: storedState.goalsSummary.activeCount,
        pbCount: storedState.personalBests.length,
        strengthCount: storedState.strengths.length,
        opportunityCount: storedState.developmentOpportunities.length,
      },
    };

    db.insert(schema.intelligenceJobs)
      .values({
        id: jobId,
        athleteId: input.athleteId,
        dataClass,
        triggerType: 'EVENT',
        eventName: 'longitudinal.snapshot',
        targetDomain: 'longitudinal_snapshot',
        targetEntityId: storedState.datasetWatermark,
        periodKey: effectiveAt,
        dedupeKey,
        status: 'completed',
        attemptCount: 1,
        maxAttempts: 3,
        payloadJson: JSON.stringify({
          modelVersion: LONGITUDINAL_MODEL_VERSION,
          effectiveAt,
          reason,
          watermark: storedState.datasetWatermark,
        }),
        resultSummaryJson: JSON.stringify({ summary, state: storedState }),
        scheduledFor: nowIso,
        startedAt: nowIso,
        completedAt: nowIso,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    logger.info('longitudinal.snapshot.captured', 'Captured point-in-time longitudinal athlete snapshot', {
      athleteId: input.athleteId,
      dataClass,
      context: {
        jobId,
        effectiveAt,
        watermark: storedState.datasetWatermark,
        reason,
      },
    });

    return {
      jobId,
      deduped: false,
      snapshot: summary,
      state: storedState,
    };
  });
}

export function listLongitudinalSnapshots(input: {
  athleteId: string;
  dataClass: DataClass;
  limit?: number;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): LongitudinalSnapshotSummary[] {
  assertAnalyticsDataClass(input.dataClass);
  const { db } = resolvePair(input);
  const rows = db
    .select()
    .from(schema.intelligenceJobs)
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, input.athleteId),
        eq(schema.intelligenceJobs.dataClass, input.dataClass as 'REAL' | 'DEMO'),
        eq(schema.intelligenceJobs.targetDomain, 'longitudinal_snapshot'),
        eq(schema.intelligenceJobs.status, 'completed')
      )
    )
    .orderBy(desc(schema.intelligenceJobs.completedAt))
    .limit(Math.max(1, Math.min(25, input.limit ?? 10)))
    .all();

  const out: LongitudinalSnapshotSummary[] = [];
  for (const r of rows) {
    if (!r.resultSummaryJson) continue;
    try {
      const parsed = JSON.parse(r.resultSummaryJson) as { summary?: LongitudinalSnapshotSummary };
      if (parsed?.summary) out.push(parsed.summary);
    } catch {
      // ignore invalid json
    }
  }
  return out;
}

export function saveDevelopmentPhaseNote(input: {
  athleteId: string;
  dataClass: DataClass;
  phaseId: string;
  note: string;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): { phaseId: string; note: string; savedAt: string } {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass: 'REAL' | 'DEMO' = input.dataClass;
  if (!/^phase-\d{4}-\d{2}$/.test(input.phaseId)) {
    throw new ValidationAppError('Invalid phaseId. Expected format phase-YYYY-MM.');
  }
  const cleanNote = input.note.trim();
  if (!cleanNote || cleanNote.length > 400) {
    throw new ValidationAppError('Phase context note must be between 1 and 400 characters.');
  }

  const { db, sqlite } = resolvePair(input);
  const nowIso = new Date().toISOString();
  const dedupeKey = `PHASE_NOTE|${input.athleteId}|${dataClass}|${input.phaseId}`;

  return runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.intelligenceJobs)
      .where(
        and(
          eq(schema.intelligenceJobs.athleteId, input.athleteId),
          eq(schema.intelligenceJobs.dataClass, dataClass),
          eq(schema.intelligenceJobs.dedupeKey, dedupeKey)
        )
      )
      .get();

    const summaryJson = JSON.stringify({ phaseId: input.phaseId, note: cleanNote, savedAt: nowIso });
    if (existing) {
      db.update(schema.intelligenceJobs)
        .set({
          resultSummaryJson: summaryJson,
          completedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(schema.intelligenceJobs.id, existing.id))
        .run();
    } else {
      db.insert(schema.intelligenceJobs)
        .values({
          id: crypto.randomUUID(),
          athleteId: input.athleteId,
          dataClass,
          triggerType: 'EVENT',
          eventName: 'longitudinal.phase_note',
          targetDomain: 'longitudinal_phase_note',
          targetEntityId: input.phaseId,
          periodKey: input.phaseId.replace('phase-', ''),
          dedupeKey,
          status: 'completed',
          attemptCount: 1,
          maxAttempts: 1,
          payloadJson: JSON.stringify({ phaseId: input.phaseId }),
          resultSummaryJson: summaryJson,
          scheduledFor: nowIso,
          startedAt: nowIso,
          completedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }

    return { phaseId: input.phaseId, note: cleanNote, savedAt: nowIso };
  });
}
