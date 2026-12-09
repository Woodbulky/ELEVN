import type Database from 'better-sqlite3';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { ActivitySession, NutritionRecord, RecoveryRecord, SleepRecord } from '@/lib/db/schema';
import { checkIncomingDuplicate } from '@/lib/data-quality/service';
import { assertAnalyticsDataClass } from '@/lib/environment';
import {
  ConflictAppError,
  DatabaseAppError,
  NotFoundAppError,
  ValidationAppError,
} from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { actionErrorResult } from '@/lib/errors/normalize';
import {
  validateMatchInput,
  validateMeasurementUnits,
  validateNutritionInput,
  validateRecoveryInput,
  validateSleepInput,
  validateTrainingInput,
  type ValidatedMatchInput,
  type ValidatedTrainingInput,
} from '@/lib/validation/schemas';
import { recalculateAffectedBaselines, type AnalyticsDb } from '@/services/analytics';
import {
  dispatchEventIntelligenceTrigger,
  enqueueBackgroundJob,
  type EventTriggerName,
} from '@/services/intelligence/triggers';
import { scheduleBackgroundWorkerDrain } from '@/services/intelligence/scheduler';
import {
  propagateEntityMutationToRecommendations,
  propagateWellnessDeletionIntelligence,
} from './intelligence-propagation';
import { getTrainingDomainForActivity, type ActionResult, type DataClass } from '@/types';
import type { MatchDetail, MatchInput } from '@/actions/matches';
import type { TrainingInput } from '@/actions/training';
import type { NutritionInput, RecoveryInput, SleepInput } from '@/actions/wellness';

/**
 * Pure server-side CRUD execution scope.
 * Never exposed directly across Next.js `'use server'` network boundaries.
 */
export interface CrudScopeContext {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  asyncBackground?: boolean;
  sqlite?: Database.Database;
  db?: AnalyticsDb;
}

function resolvePair(scope: CrudScopeContext) {
  assertAnalyticsDataClass(scope.dataClass);
  const db = scope.db ?? getDb();
  const sqlite = resolveSqliteClient(db, scope.sqlite);
  return {
    db,
    sqlite,
    athleteId: scope.athleteId,
    dataClass: scope.dataClass as 'REAL' | 'DEMO',
  };
}

function ensureAthleteParentInScope(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  nowIso: string
): void {
  const existing = db
    .select({ id: schema.athletes.id, dataClass: schema.athletes.dataClass })
    .from(schema.athletes)
    .where(eq(schema.athletes.id, athleteId))
    .get();
  if (existing) {
    if (existing.dataClass !== dataClass) {
      throw new ConflictAppError(
        `Isolation error: athlete '${athleteId}' belongs to '${existing.dataClass}', not '${dataClass}'.`
      );
    }
    return;
  }
  db.insert(schema.athletes)
    .values({
      id: athleteId,
      name: '',
      dataClass,
      source: 'manual',
      recordStatus: 'active',
      recordedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    })
    .run();
}

function supersedeEntityIntelligence(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  kind: 'match' | 'session',
  entityId: string,
  nowIso: string
): void {
  if (kind === 'match') {
    db.update(schema.insights)
      .set({ recordStatus: 'superseded', updatedAt: nowIso })
      .where(
        and(
          eq(schema.insights.athleteId, athleteId),
          eq(schema.insights.dataClass, dataClass),
          eq(schema.insights.matchId, entityId),
          eq(schema.insights.recordStatus, 'active')
        )
      )
      .run();
    db.update(schema.recommendations)
      .set({ recordStatus: 'superseded', updatedAt: nowIso })
      .where(
        and(
          eq(schema.recommendations.athleteId, athleteId),
          eq(schema.recommendations.dataClass, dataClass),
          eq(schema.recommendations.matchId, entityId),
          eq(schema.recommendations.recordStatus, 'active')
        )
      )
      .run();
  } else {
    db.update(schema.insights)
      .set({ recordStatus: 'superseded', updatedAt: nowIso })
      .where(
        and(
          eq(schema.insights.athleteId, athleteId),
          eq(schema.insights.dataClass, dataClass),
          eq(schema.insights.sessionId, entityId),
          eq(schema.insights.recordStatus, 'active')
        )
      )
      .run();
    db.update(schema.recommendations)
      .set({ recordStatus: 'superseded', updatedAt: nowIso })
      .where(
        and(
          eq(schema.recommendations.athleteId, athleteId),
          eq(schema.recommendations.dataClass, dataClass),
          eq(schema.recommendations.sessionId, entityId),
          eq(schema.recommendations.recordStatus, 'active')
        )
      )
      .run();
  }

  db.update(schema.intelligenceJobs)
    .set({
      status: 'skipped',
      errorMessage: `Source ${kind} removed cleanly.`,
      nextRetryAt: null,
      updatedAt: nowIso,
    })
    .where(
      and(
        eq(schema.intelligenceJobs.athleteId, athleteId),
        eq(schema.intelligenceJobs.dataClass, dataClass),
        eq(schema.intelligenceJobs.targetEntityId, entityId),
        inArray(schema.intelligenceJobs.status, ['pending', 'failed'])
      )
    )
    .run();
}

function verifyGoalOwnedInScope(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  goalId: string | null | undefined
): void {
  if (!goalId || !goalId.trim()) return;
  const cleanGoalId = goalId.trim();
  const owned = db
    .select({ id: schema.athleteGoals.id })
    .from(schema.athleteGoals)
    .where(
      and(
        eq(schema.athleteGoals.id, cleanGoalId),
        eq(schema.athleteGoals.athleteId, athleteId),
        eq(schema.athleteGoals.dataClass, dataClass),
        eq(schema.athleteGoals.recordStatus, 'active')
      )
    )
    .get();
  if (!owned) {
    throw new ConflictAppError('Selected development goal was not found in active scope.');
  }
}

async function recalculateBaselinesSafely(
  operation: string,
  params: Parameters<typeof recalculateAffectedBaselines>[0],
  asyncBackground = false
): Promise<void> {
  try {
    if (
      asyncBackground &&
      params.athleteId &&
      (params.dataClass === 'REAL' || params.dataClass === 'DEMO')
    ) {
      enqueueBackgroundJob({
        jobKind: 'baseline_recalc',
        athleteId: params.athleteId,
        dataClass: params.dataClass,
        domains: params.domains,
        payloadFingerprint: { operation, ts: Date.now() },
        sqlite: params.sqlite,
        db: params.db,
      });
      scheduleBackgroundWorkerDrain({
        athleteId: params.athleteId,
        dataClass: params.dataClass,
      });
      return;
    }
    await recalculateAffectedBaselines(params);
  } catch (err) {
    logger.warn(
      operation,
      err instanceof Error ? err.message : 'Baseline recalculation skipped after mutation',
      {
        category: 'DATABASE_ERROR',
        context: { athleteId: params.athleteId, dataClass: params.dataClass },
      }
    );
  }
}

async function dispatchTriggerSafely(
  eventName: EventTriggerName,
  params: {
    athleteId: string;
    dataClass: 'REAL' | 'DEMO';
    entityId: string;
    date: string;
    changedHint: string;
    payloadFingerprint: Record<string, unknown>;
    asyncBackground?: boolean;
    sqlite: Database.Database;
    db: AnalyticsDb;
  }
): Promise<void> {
  try {
    if (params.asyncBackground) {
      enqueueBackgroundJob({
        jobKind: 'event',
        eventName,
        athleteId: params.athleteId,
        dataClass: params.dataClass,
        referenceDate: params.date,
        entityId: params.entityId,
        changedHint: params.changedHint,
        payloadFingerprint: params.payloadFingerprint,
        sqlite: params.sqlite,
        db: params.db,
      });
      scheduleBackgroundWorkerDrain({
        athleteId: params.athleteId,
        dataClass: params.dataClass,
      });
      return;
    }
    await dispatchEventIntelligenceTrigger({ eventName, ...params });
  } catch (err) {
    logger.warn(
      `trigger.${eventName}`,
      err instanceof Error ? err.message : 'Intelligence trigger dispatch failed',
      {
        category: 'INTERNAL_SERVER_ERROR',
        context: { athleteId: params.athleteId, entityId: params.entityId },
      }
    );
  }
}

// ─── Matches CRUD ───────────────────────────────────────────────────────────

function matchValues(
  athleteId: string,
  dataClass: DataClass,
  input: ValidatedMatchInput,
  nowIso: string,
  preserve?: {
    existing: typeof schema.matches.$inferSelect;
    hasKey: (key: keyof MatchInput) => boolean;
  }
) {
  const existing = preserve?.existing;
  const hasKey = preserve?.hasKey;
  const resolveStr = (key: keyof MatchInput, nextVal: string | undefined, prevVal: string | null) =>
    hasKey && !hasKey(key) && existing ? prevVal : nextVal || null;
  const resolveNum = (key: keyof MatchInput, nextVal: number | null | undefined, prevVal: number | null) =>
    hasKey && !hasKey(key) && existing ? prevVal : nextVal ?? null;

  const resolvedBallType = resolveStr('ballType', input.ballType, existing?.ballType ?? null);

  return {
    athleteId,
    dataClass,
    date: input.date,
    ownTeamName: input.ownTeamName || null,
    opponent: input.opponent || null,
    format: input.format,
    venue: resolveStr('venue', input.venue, existing?.venue ?? null),
    matchType: resolveStr('matchType', input.matchType, existing?.matchType ?? null),
    result: resolveStr('result', input.result, existing?.result ?? null),
    ballType: resolvedBallType,
    customBallType:
      resolvedBallType === 'OTHER'
        ? resolveStr('customBallType', input.customBallType, existing?.customBallType ?? null)
        : null,
    pitchType: resolveStr('pitchType', input.pitchType, existing?.pitchType ?? null),
    matchOvers: resolveNum('matchOvers', input.matchOvers, existing?.matchOvers ?? null),
    matchEnvironment: resolveStr('matchEnvironment', input.matchEnvironment, existing?.matchEnvironment ?? null),
    notes: resolveStr('notes', input.notes, existing?.notes ?? null),
    energyRating: resolveNum('energyRating', input.energyRating, existing?.energyRating ?? null),
    fatigueRating: resolveNum('fatigueRating', input.fatigueRating, existing?.fatigueRating ?? null),
    confidenceRating: resolveNum('confidenceRating', input.confidenceRating, existing?.confidenceRating ?? null),
    matchIntensity: resolveNum('matchIntensity', input.matchIntensity, existing?.matchIntensity ?? null),
    updatedAt: nowIso,
  };
}

function syncMatchSubRecords(
  db: AnalyticsDb,
  matchId: string,
  athleteId: string,
  dataClass: DataClass,
  input: ValidatedMatchInput,
  nowIso: string,
  preserveOmitted?: {
    preserveBatting?: boolean;
    preserveBowling?: boolean;
    preserveFielding?: boolean;
  }
) {
  let batting = null;
  let bowling = null;
  let fielding = null;

  const existingBat = db
    .select()
    .from(schema.battingPerformances)
    .where(eq(schema.battingPerformances.matchId, matchId))
    .get();
  if (input.batting) {
    if (existingBat) {
      db.update(schema.battingPerformances)
        .set({
          date: input.date,
          runs: input.batting.runs,
          balls: input.batting.balls,
          fours: input.batting.fours ?? 0,
          sixes: input.batting.sixes ?? 0,
          battingPosition: input.batting.battingPosition ?? null,
          dismissal: input.batting.dismissal ?? existingBat.dismissal ?? 'Not Out',
          updatedAt: nowIso,
        })
        .where(eq(schema.battingPerformances.id, existingBat.id))
        .run();
    } else {
      db.insert(schema.battingPerformances)
        .values({
          matchId,
          athleteId,
          date: input.date,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          runs: input.batting.runs,
          balls: input.batting.balls,
          fours: input.batting.fours ?? 0,
          sixes: input.batting.sixes ?? 0,
          battingPosition: input.batting.battingPosition ?? null,
          dismissal: input.batting.dismissal ?? 'Not Out',
        })
        .run();
    }
    batting = db
      .select()
      .from(schema.battingPerformances)
      .where(eq(schema.battingPerformances.matchId, matchId))
      .get() ?? null;
  } else if (existingBat) {
    if (preserveOmitted?.preserveBatting) {
      batting = existingBat;
    } else {
      db.delete(schema.battingPerformances).where(eq(schema.battingPerformances.id, existingBat.id)).run();
    }
  }

  const existingBowl = db
    .select()
    .from(schema.bowlingPerformances)
    .where(eq(schema.bowlingPerformances.matchId, matchId))
    .get();
  if (input.bowling) {
    if (existingBowl) {
      db.update(schema.bowlingPerformances)
        .set({
          date: input.date,
          overs: input.bowling.overs,
          runsConceded: input.bowling.runsConceded,
          wickets: input.bowling.wickets ?? 0,
          maidens: input.bowling.maidens ?? 0,
          wides: input.bowling.wides ?? 0,
          noBalls: input.bowling.noBalls ?? 0,
          updatedAt: nowIso,
        })
        .where(eq(schema.bowlingPerformances.id, existingBowl.id))
        .run();
    } else {
      db.insert(schema.bowlingPerformances)
        .values({
          matchId,
          athleteId,
          date: input.date,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          overs: input.bowling.overs,
          runsConceded: input.bowling.runsConceded,
          wickets: input.bowling.wickets ?? 0,
          maidens: input.bowling.maidens ?? 0,
          wides: input.bowling.wides ?? 0,
          noBalls: input.bowling.noBalls ?? 0,
        })
        .run();
    }
    bowling = db
      .select()
      .from(schema.bowlingPerformances)
      .where(eq(schema.bowlingPerformances.matchId, matchId))
      .get() ?? null;
  } else if (existingBowl) {
    if (preserveOmitted?.preserveBowling) {
      bowling = existingBowl;
    } else {
      db.delete(schema.bowlingPerformances).where(eq(schema.bowlingPerformances.id, existingBowl.id)).run();
    }
  }

  const existingField = db
    .select()
    .from(schema.fieldingPerformances)
    .where(eq(schema.fieldingPerformances.matchId, matchId))
    .get();
  if (input.fielding) {
    if (existingField) {
      db.update(schema.fieldingPerformances)
        .set({
          date: input.date,
          catches: input.fielding.catches ?? 0,
          runOuts: input.fielding.runOuts ?? 0,
          stumpings: input.fielding.stumpings ?? 0,
          errors: input.fielding.errors ?? 0,
          updatedAt: nowIso,
        })
        .where(eq(schema.fieldingPerformances.id, existingField.id))
        .run();
    } else {
      db.insert(schema.fieldingPerformances)
        .values({
          matchId,
          athleteId,
          date: input.date,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          catches: input.fielding.catches ?? 0,
          runOuts: input.fielding.runOuts ?? 0,
          stumpings: input.fielding.stumpings ?? 0,
          errors: input.fielding.errors ?? 0,
        })
        .run();
    }
    fielding = db
      .select()
      .from(schema.fieldingPerformances)
      .where(eq(schema.fieldingPerformances.matchId, matchId))
      .get() ?? null;
  } else if (existingField) {
    if (preserveOmitted?.preserveFielding) {
      fielding = existingField;
    } else {
      db.delete(schema.fieldingPerformances).where(eq(schema.fieldingPerformances.id, existingField.id)).run();
    }
  }

  return { batting, bowling, fielding };
}

export async function createMatchForScope(
  input: MatchInput,
  scope: CrudScopeContext
): Promise<ActionResult<MatchDetail>> {
  const timer = startDurationTimer();
  try {
    const validated = validateMatchInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const matchId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const detail = runWriteTransaction(sqlite, () => {
      ensureAthleteParentInScope(db, athleteId, dataClass, nowIso);
      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'match',
        date: clean.date,
        opponent: clean.opponent,
        format: clean.format,
        matchOvers: clean.matchOvers ?? null,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate match detected');
      }

      db.insert(schema.matches)
        .values({
          id: matchId,
          ...matchValues(athleteId, dataClass, clean, nowIso),
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
        })
        .run();
      const { batting, bowling, fielding } = syncMatchSubRecords(db, matchId, athleteId, dataClass, clean, nowIso);
      const match = db.select().from(schema.matches).where(eq(schema.matches.id, matchId)).get();
      if (!match) {
        throw new DatabaseAppError('Failed to verify saved match record.');
      }
      return { match, batting, bowling, fielding };
    });

    await recalculateBaselinesSafely(
      'crud.createMatch.baselines',
      {
        domains: ['cricket'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );

    await dispatchTriggerSafely('match.created', {
      athleteId,
      dataClass,
      entityId: matchId,
      date: clean.date,
      changedHint: clean.format,
      payloadFingerprint: {
        format: clean.format,
        date: clean.date,
        runs: clean.batting?.runs ?? null,
        wickets: clean.bowling?.wickets ?? null,
        updatedAt: detail.match.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });

    logger.info('crud.match.created', 'Match record created', {
      event: 'crud.match.created',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: matchId,
        format: clean.format,
        hasBatting: Boolean(clean.batting),
        hasBowling: Boolean(clean.bowling),
        hasFielding: Boolean(clean.fielding),
      },
    });

    return { success: true, data: detail };
  } catch (err) {
    return actionErrorResult(err, { operation: 'crud.createMatchForScope', fallbackMessage: 'Failed to create match.' });
  }
}

export async function updateMatchForScope(
  matchId: string,
  input: MatchInput,
  scope: CrudScopeContext
): Promise<ActionResult<MatchDetail>> {
  const timer = startDurationTimer();
  try {
    if (!matchId || !matchId.trim()) {
      throw new ValidationAppError('Match ID is required.');
    }
    const validated = validateMatchInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const detail = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.id, matchId),
            eq(schema.matches.athleteId, athleteId),
            eq(schema.matches.dataClass, dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Match not found');
      }

      if (clean.expectedUpdatedAt && existing.updatedAt !== clean.expectedUpdatedAt) {
        throw new ConflictAppError(
          'This match was updated concurrently since you loaded it. Refresh and retry your edit.'
        );
      }

      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'match',
        date: clean.date,
        opponent: clean.opponent,
        format: clean.format,
        matchOvers: clean.matchOvers ?? null,
        excludeId: matchId,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate match detected');
      }

      const nowIso = new Date().toISOString();
      const hasKey = (k: keyof MatchInput) => Object.prototype.hasOwnProperty.call(input, k);
      const whereCond = clean.expectedUpdatedAt
        ? and(
            eq(schema.matches.id, matchId),
            eq(schema.matches.athleteId, athleteId),
            eq(schema.matches.dataClass, dataClass),
            eq(schema.matches.updatedAt, clean.expectedUpdatedAt)
          )
        : and(
            eq(schema.matches.id, matchId),
            eq(schema.matches.athleteId, athleteId),
            eq(schema.matches.dataClass, dataClass)
          );

      const upd = db
        .update(schema.matches)
        .set(matchValues(athleteId, dataClass, clean, nowIso, { existing, hasKey }))
        .where(whereCond)
        .run();
      if (upd.changes !== 1) {
        throw new ConflictAppError('Match update conflicted with a concurrent modification.');
      }

      const { batting, bowling, fielding } = syncMatchSubRecords(db, matchId, athleteId, dataClass, clean, nowIso, {
        preserveBatting: !hasKey('batting'),
        preserveBowling: !hasKey('bowling'),
        preserveFielding: !hasKey('fielding'),
      });
      const match = db.select().from(schema.matches).where(eq(schema.matches.id, matchId)).get();
      if (!match) {
        throw new DatabaseAppError('Failed to verify updated match record.');
      }
      return { match, batting, bowling, fielding };
    });

    await recalculateBaselinesSafely(
      'crud.updateMatch.baselines',
      {
        domains: ['cricket'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );

    await dispatchTriggerSafely('match.updated', {
      athleteId,
      dataClass,
      entityId: matchId,
      date: clean.date,
      changedHint: clean.format,
      payloadFingerprint: {
        format: clean.format,
        date: clean.date,
        runs: clean.batting?.runs ?? null,
        wickets: clean.bowling?.wickets ?? null,
        updatedAt: detail.match.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });

    propagateEntityMutationToRecommendations({
      athleteId,
      dataClass,
      entityKind: 'match',
      entityId: matchId,
      changeType: 'updated',
      db,
      sqlite,
    });

    logger.info('crud.match.updated', 'Match record updated', {
      event: 'crud.match.updated',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: matchId,
        format: clean.format,
        hasBatting: Boolean(clean.batting),
        hasBowling: Boolean(clean.bowling),
        hasFielding: Boolean(clean.fielding),
      },
    });

    return { success: true, data: detail };
  } catch (err) {
    return actionErrorResult(err, { operation: 'crud.updateMatchForScope', fallbackMessage: 'Failed to update match.' });
  }
}

export async function getMatchesForScope(scope: CrudScopeContext): Promise<ActionResult<MatchDetail[]>> {
  try {
    const { db, athleteId, dataClass } = resolvePair(scope);
    const matchList = db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.athleteId, athleteId),
          eq(schema.matches.dataClass, dataClass),
          eq(schema.matches.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.matches.date))
      .all();

    if (matchList.length === 0) {
      return { success: true, data: [] };
    }

    const battingRows = db
      .select()
      .from(schema.battingPerformances)
      .where(
        and(
          eq(schema.battingPerformances.athleteId, athleteId),
          eq(schema.battingPerformances.dataClass, dataClass),
          eq(schema.battingPerformances.recordStatus, 'active')
        )
      )
      .all();
    const bowlingRows = db
      .select()
      .from(schema.bowlingPerformances)
      .where(
        and(
          eq(schema.bowlingPerformances.athleteId, athleteId),
          eq(schema.bowlingPerformances.dataClass, dataClass),
          eq(schema.bowlingPerformances.recordStatus, 'active')
        )
      )
      .all();
    const fieldingRows = db
      .select()
      .from(schema.fieldingPerformances)
      .where(
        and(
          eq(schema.fieldingPerformances.athleteId, athleteId),
          eq(schema.fieldingPerformances.dataClass, dataClass),
          eq(schema.fieldingPerformances.recordStatus, 'active')
        )
      )
      .all();

    const battingByMatchId = new Map(battingRows.map(row => [row.matchId, row]));
    const bowlingByMatchId = new Map(bowlingRows.map(row => [row.matchId, row]));
    const fieldingByMatchId = new Map(fieldingRows.map(row => [row.matchId, row]));

    const details: MatchDetail[] = matchList.map(match => ({
      match,
      batting: battingByMatchId.get(match.id) ?? null,
      bowling: bowlingByMatchId.get(match.id) ?? null,
      fielding: fieldingByMatchId.get(match.id) ?? null,
    }));

    return { success: true, data: details };
  } catch (err) {
    return actionErrorResult(err, { operation: 'crud.getMatchesForScope', fallbackMessage: 'Failed to load matches.' });
  }
}

export async function getMatchForScope(
  matchId: string,
  scope: CrudScopeContext
): Promise<ActionResult<MatchDetail>> {
  try {
    if (!matchId || !matchId.trim()) {
      throw new ValidationAppError('Match ID is required.');
    }
    const { db, athleteId, dataClass } = resolvePair(scope);
    const match = db
      .select()
      .from(schema.matches)
      .where(
        and(
          eq(schema.matches.id, matchId),
          eq(schema.matches.athleteId, athleteId),
          eq(schema.matches.dataClass, dataClass),
          eq(schema.matches.recordStatus, 'active')
        )
      )
      .get();
    if (!match) {
      return { success: false, error: 'Match not found', category: 'NOT_FOUND' };
    }

    return {
      success: true,
      data: {
        match,
        batting:
          db
            .select()
            .from(schema.battingPerformances)
            .where(
              and(
                eq(schema.battingPerformances.matchId, matchId),
                eq(schema.battingPerformances.dataClass, dataClass),
                eq(schema.battingPerformances.recordStatus, 'active')
              )
            )
            .get() ?? null,
        bowling:
          db
            .select()
            .from(schema.bowlingPerformances)
            .where(
              and(
                eq(schema.bowlingPerformances.matchId, matchId),
                eq(schema.bowlingPerformances.dataClass, dataClass),
                eq(schema.bowlingPerformances.recordStatus, 'active')
              )
            )
            .get() ?? null,
        fielding:
          db
            .select()
            .from(schema.fieldingPerformances)
            .where(
              and(
                eq(schema.fieldingPerformances.matchId, matchId),
                eq(schema.fieldingPerformances.dataClass, dataClass),
                eq(schema.fieldingPerformances.recordStatus, 'active')
              )
            )
            .get() ?? null,
      },
    };
  } catch (err) {
    return actionErrorResult(err, { operation: 'crud.getMatchForScope', fallbackMessage: 'Failed to load match.' });
  }
}

export async function deleteMatchForScope(
  matchId: string,
  scope: CrudScopeContext
): Promise<ActionResult<void>> {
  const timer = startDurationTimer();
  try {
    if (!matchId || !matchId.trim()) {
      throw new ValidationAppError('Match ID is required.');
    }
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    runWriteTransaction(sqlite, () => {
      const existing = db
        .select({ id: schema.matches.id })
        .from(schema.matches)
        .where(
          and(
            eq(schema.matches.id, matchId),
            eq(schema.matches.athleteId, athleteId),
            eq(schema.matches.dataClass, dataClass),
            eq(schema.matches.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Match not found');
      }

      const nowIso = new Date().toISOString();
      supersedeEntityIntelligence(db, athleteId, dataClass, 'match', matchId, nowIso);
      db.delete(schema.battingPerformances).where(eq(schema.battingPerformances.matchId, matchId)).run();
      db.delete(schema.bowlingPerformances).where(eq(schema.bowlingPerformances.matchId, matchId)).run();
      db.delete(schema.fieldingPerformances).where(eq(schema.fieldingPerformances.matchId, matchId)).run();
      const del = db
        .delete(schema.matches)
        .where(
          and(
            eq(schema.matches.id, matchId),
            eq(schema.matches.athleteId, athleteId),
            eq(schema.matches.dataClass, dataClass)
          )
        )
        .run();
      if (del.changes !== 1) {
        throw new ConflictAppError('Match could not be deleted due to a concurrent update.');
      }
    });

    await recalculateBaselinesSafely(
      'crud.deleteMatch.baselines',
      {
        domains: ['cricket'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );

    logger.info('crud.match.deleted', 'Match record deleted', {
      event: 'crud.match.deleted',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: matchId },
    });

    return { success: true, data: undefined };
  } catch (err) {
    return actionErrorResult(err, { operation: 'crud.deleteMatchForScope', fallbackMessage: 'Failed to delete match.' });
  }
}

// ─── Training CRUD ──────────────────────────────────────────────────────────

function syncDomainTrainingRecord(
  db: AnalyticsDb,
  sessionId: string,
  athleteId: string,
  dataClass: 'REAL' | 'DEMO',
  input: ValidatedTrainingInput,
  nowIso: string
) {
  verifyGoalOwnedInScope(db, athleteId, dataClass, input.goalId);
  const domain = getTrainingDomainForActivity(input.activityType);

  if (domain === 'CRICKET_SKILL') {
    db.delete(schema.physicalTraining).where(eq(schema.physicalTraining.sessionId, sessionId)).run();
    const existing = db
      .select()
      .from(schema.cricketSkillTraining)
      .where(eq(schema.cricketSkillTraining.sessionId, sessionId))
      .get();

    if (existing) {
      db.update(schema.cricketSkillTraining)
        .set({
          date: input.date,
          skillType: input.activityType,
          durationMinutes: input.durationMinutes,
          ballsFaced: input.ballsFaced ?? existing.ballsFaced ?? null,
          oversBowled: input.oversBowled ?? existing.oversBowled ?? null,
          rpe: input.rpe,
          goalId: input.goalId !== undefined ? input.goalId || null : existing.goalId,
          notes: input.notes ?? existing.notes ?? null,
          updatedAt: nowIso,
        })
        .where(eq(schema.cricketSkillTraining.id, existing.id))
        .run();
    } else {
      db.insert(schema.cricketSkillTraining)
        .values({
          id: sessionId,
          sessionId,
          athleteId,
          dataClass,
          goalId: input.goalId || null,
          date: input.date,
          skillType: input.activityType,
          durationMinutes: input.durationMinutes,
          ballsFaced: input.ballsFaced ?? null,
          oversBowled: input.oversBowled ?? null,
          rpe: input.rpe,
          notes: input.notes || null,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }
  } else {
    db.delete(schema.cricketSkillTraining).where(eq(schema.cricketSkillTraining.sessionId, sessionId)).run();
    const existing = db
      .select()
      .from(schema.physicalTraining)
      .where(eq(schema.physicalTraining.sessionId, sessionId))
      .get();

    if (existing) {
      db.update(schema.physicalTraining)
        .set({
          date: input.date,
          modality: input.activityType,
          durationMinutes: input.durationMinutes,
          distanceMeters: input.distanceMeters ?? existing.distanceMeters ?? null,
          avgHeartRateBpm: input.avgHeartRateBpm ?? existing.avgHeartRateBpm ?? null,
          maxHeartRateBpm: input.maxHeartRateBpm ?? existing.maxHeartRateBpm ?? null,
          activeCaloriesKcal: input.activeCaloriesKcal ?? existing.activeCaloriesKcal ?? null,
          intensity: input.intensity ?? existing.intensity ?? null,
          rpe: input.rpe,
          goalId: input.goalId !== undefined ? input.goalId || null : existing.goalId,
          notes: input.notes ?? existing.notes ?? null,
          updatedAt: nowIso,
        })
        .where(eq(schema.physicalTraining.id, existing.id))
        .run();
    } else {
      db.insert(schema.physicalTraining)
        .values({
          id: sessionId,
          sessionId,
          athleteId,
          dataClass,
          goalId: input.goalId || null,
          date: input.date,
          modality: input.activityType,
          durationMinutes: input.durationMinutes,
          distanceMeters: input.distanceMeters ?? null,
          avgHeartRateBpm: input.avgHeartRateBpm ?? null,
          maxHeartRateBpm: input.maxHeartRateBpm ?? null,
          activeCaloriesKcal: input.activeCaloriesKcal ?? null,
          intensity: input.intensity || null,
          rpe: input.rpe,
          notes: input.notes || null,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    }
  }
}

export async function createTrainingSessionForScope(
  input: TrainingInput,
  scope: CrudScopeContext
): Promise<ActionResult<ActivitySession>> {
  const timer = startDurationTimer();
  try {
    const validated = validateTrainingInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const trainingDomain = getTrainingDomainForActivity(clean.activityType);

    const session = runWriteTransaction(sqlite, () => {
      ensureAthleteParentInScope(db, athleteId, dataClass, nowIso);
      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'training',
        date: clean.date,
        activityType: clean.activityType,
        durationMinutes: clean.durationMinutes,
        startTime: clean.startTime,
        rpe: clean.rpe,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate training session detected');
      }

      db.insert(schema.activitySessions)
        .values({
          id,
          athleteId,
          dataClass,
          date: clean.date,
          startTime: clean.startTime || null,
          durationMinutes: clean.durationMinutes,
          activityType: clean.activityType,
          trainingDomain,
          intensity: clean.intensity || null,
          rpe: clean.rpe,
          notes: clean.notes || null,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      syncDomainTrainingRecord(db, id, athleteId, dataClass, clean, nowIso);
      const saved = db.select().from(schema.activitySessions).where(eq(schema.activitySessions.id, id)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify saved training session.');
      }
      return saved;
    });

    if (trainingDomain !== 'CRICKET_SKILL') {
      await recalculateBaselinesSafely(
        'crud.createTraining.baselines',
        {
          domains: ['athletic'],
          athleteId,
          dataClass,
          sqlite,
          db,
        },
        scope.asyncBackground
      );
    }

    await dispatchTriggerSafely('training.created', {
      athleteId,
      dataClass,
      entityId: id,
      date: clean.date,
      changedHint: clean.activityType,
      payloadFingerprint: {
        activityType: clean.activityType,
        durationMinutes: clean.durationMinutes,
        rpe: clean.rpe,
        updatedAt: nowIso,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });

    logger.info('crud.training.created', 'Training session created', {
      event: 'crud.training.created',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: id,
        activityType: clean.activityType,
        trainingDomain,
      },
    });

    return { success: true, data: session };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.createTrainingSessionForScope',
      fallbackMessage: 'Failed to save training session.',
    });
  }
}

export async function updateTrainingSessionForScope(
  sessionId: string,
  input: TrainingInput,
  scope: CrudScopeContext
): Promise<ActionResult<ActivitySession>> {
  const timer = startDurationTimer();
  try {
    if (!sessionId || !sessionId.trim()) {
      throw new ValidationAppError('Session ID is required.');
    }
    const validated = validateTrainingInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const nowIso = new Date().toISOString();
    const trainingDomain = getTrainingDomainForActivity(clean.activityType);

    const { existingDomain, session } = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.id, sessionId),
            eq(schema.activitySessions.athleteId, athleteId),
            eq(schema.activitySessions.dataClass, dataClass),
            eq(schema.activitySessions.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Session not found');
      }

      if (clean.expectedUpdatedAt && existing.updatedAt !== clean.expectedUpdatedAt) {
        throw new ConflictAppError(
          'This training session was modified concurrently since you opened it. Refresh and retry.'
        );
      }

      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'training',
        date: clean.date,
        activityType: clean.activityType,
        durationMinutes: clean.durationMinutes,
        startTime: clean.startTime,
        rpe: clean.rpe,
        excludeId: sessionId,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate training session detected');
      }

      const hasStart = Object.prototype.hasOwnProperty.call(input, 'startTime');
      const hasIntensity = Object.prototype.hasOwnProperty.call(input, 'intensity');
      const hasNotes = Object.prototype.hasOwnProperty.call(input, 'notes');

      const whereCond = clean.expectedUpdatedAt
        ? and(
            eq(schema.activitySessions.id, sessionId),
            eq(schema.activitySessions.athleteId, athleteId),
            eq(schema.activitySessions.dataClass, dataClass),
            eq(schema.activitySessions.updatedAt, clean.expectedUpdatedAt)
          )
        : and(
            eq(schema.activitySessions.id, sessionId),
            eq(schema.activitySessions.athleteId, athleteId),
            eq(schema.activitySessions.dataClass, dataClass)
          );

      const upd = db
        .update(schema.activitySessions)
        .set({
          date: clean.date,
          startTime: hasStart ? clean.startTime || null : existing.startTime,
          durationMinutes: clean.durationMinutes,
          activityType: clean.activityType,
          trainingDomain,
          intensity: hasIntensity ? clean.intensity || null : existing.intensity,
          rpe: clean.rpe,
          notes: hasNotes ? clean.notes || null : existing.notes,
          updatedAt: nowIso,
        })
        .where(whereCond)
        .run();
      if (upd.changes !== 1) {
        throw new ConflictAppError('Training session update conflicted with a concurrent edit.');
      }

      syncDomainTrainingRecord(db, sessionId, athleteId, dataClass, clean, nowIso);
      const saved = db.select().from(schema.activitySessions).where(eq(schema.activitySessions.id, sessionId)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify updated training session.');
      }
      return { existingDomain: existing.trainingDomain, session: saved };
    });

    if (existingDomain !== 'CRICKET_SKILL' || trainingDomain !== 'CRICKET_SKILL') {
      await recalculateBaselinesSafely(
        'crud.updateTraining.baselines',
        {
          domains: ['athletic'],
          athleteId,
          dataClass,
          sqlite,
          db,
        },
        scope.asyncBackground
      );
    }

    await dispatchTriggerSafely('training.updated', {
      athleteId,
      dataClass,
      entityId: sessionId,
      date: clean.date,
      changedHint: clean.activityType,
      payloadFingerprint: {
        activityType: clean.activityType,
        durationMinutes: clean.durationMinutes,
        rpe: clean.rpe,
        updatedAt: nowIso,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });

    propagateEntityMutationToRecommendations({
      athleteId,
      dataClass,
      entityKind: 'session',
      entityId: sessionId,
      changeType: 'updated',
      db,
      sqlite,
    });

    logger.info('crud.training.updated', 'Training session updated', {
      event: 'crud.training.updated',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: sessionId,
        activityType: clean.activityType,
        trainingDomain,
      },
    });

    return { success: true, data: session };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.updateTrainingSessionForScope',
      fallbackMessage: 'Failed to update training session.',
    });
  }
}

export async function getTrainingSessionsForScope(
  scope: CrudScopeContext
): Promise<ActionResult<ActivitySession[]>> {
  try {
    const { db, athleteId, dataClass } = resolvePair(scope);
    const sessions = db
      .select()
      .from(schema.activitySessions)
      .where(
        and(
          eq(schema.activitySessions.athleteId, athleteId),
          eq(schema.activitySessions.dataClass, dataClass),
          eq(schema.activitySessions.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.activitySessions.date))
      .all();
    return { success: true, data: sessions };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getTrainingSessionsForScope',
      fallbackMessage: 'Failed to load training sessions.',
    });
  }
}

export async function getTrainingSessionForScope(
  sessionId: string,
  scope: CrudScopeContext
): Promise<ActionResult<ActivitySession & { goalId?: string | null }>> {
  try {
    if (!sessionId || !sessionId.trim()) {
      throw new ValidationAppError('Session ID is required.');
    }
    const { db, athleteId, dataClass } = resolvePair(scope);
    const session = db
      .select()
      .from(schema.activitySessions)
      .where(
        and(
          eq(schema.activitySessions.id, sessionId),
          eq(schema.activitySessions.athleteId, athleteId),
          eq(schema.activitySessions.dataClass, dataClass),
          eq(schema.activitySessions.recordStatus, 'active')
        )
      )
      .get();
    if (!session) {
      return { success: false, error: 'Session not found', category: 'NOT_FOUND' };
    }

    const skill = db
      .select({ goalId: schema.cricketSkillTraining.goalId })
      .from(schema.cricketSkillTraining)
      .where(eq(schema.cricketSkillTraining.sessionId, session.id))
      .get();
    const phys = db
      .select({ goalId: schema.physicalTraining.goalId })
      .from(schema.physicalTraining)
      .where(eq(schema.physicalTraining.sessionId, session.id))
      .get();
    return { success: true, data: { ...session, goalId: skill?.goalId ?? phys?.goalId ?? null } };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getTrainingSessionForScope',
      fallbackMessage: 'Failed to load training session.',
    });
  }
}

export async function deleteTrainingSessionForScope(
  id: string,
  scope: CrudScopeContext
): Promise<ActionResult<void>> {
  const timer = startDurationTimer();
  try {
    if (!id || !id.trim()) {
      throw new ValidationAppError('Session ID is required.');
    }
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const existingDomain = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.id, id),
            eq(schema.activitySessions.athleteId, athleteId),
            eq(schema.activitySessions.dataClass, dataClass),
            eq(schema.activitySessions.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Session not found');
      }

      const nowIso = new Date().toISOString();
      supersedeEntityIntelligence(db, athleteId, dataClass, 'session', id, nowIso);
      db.delete(schema.cricketSkillTraining).where(eq(schema.cricketSkillTraining.sessionId, id)).run();
      db.delete(schema.physicalTraining).where(eq(schema.physicalTraining.sessionId, id)).run();
      const del = db
        .delete(schema.activitySessions)
        .where(
          and(
            eq(schema.activitySessions.id, id),
            eq(schema.activitySessions.athleteId, athleteId),
            eq(schema.activitySessions.dataClass, dataClass)
          )
        )
        .run();
      if (del.changes !== 1) {
        throw new ConflictAppError('Session could not be deleted due to a concurrent update.');
      }
      return existing.trainingDomain;
    });

    if (existingDomain !== 'CRICKET_SKILL') {
      await recalculateBaselinesSafely(
        'crud.deleteTraining.baselines',
        {
          domains: ['athletic'],
          athleteId,
          dataClass,
          sqlite,
          db,
        },
        scope.asyncBackground
      );
    }
    logger.info('crud.training.deleted', 'Training session deleted', {
      event: 'crud.training.deleted',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: id, trainingDomain: existingDomain },
    });
    return { success: true, data: undefined };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.deleteTrainingSessionForScope',
      fallbackMessage: 'Failed to delete training session.',
    });
  }
}

// ─── Sleep, Recovery & Nutrition CRUD ───────────────────────────────────────

export async function createSleepRecordForScope(
  input: SleepInput,
  scope: CrudScopeContext
): Promise<ActionResult<SleepRecord>> {
  const timer = startDurationTimer();
  try {
    const validated = validateSleepInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const record = runWriteTransaction(sqlite, () => {
      ensureAthleteParentInScope(db, athleteId, dataClass, nowIso);
      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, { type: 'sleep', date: clean.date });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate sleep record');
      }

      db.insert(schema.sleepRecords)
        .values({
          id,
          athleteId,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          date: clean.date,
          durationHours: clean.durationHours,
          quality: clean.quality ?? null,
          bedtime: clean.bedtime || null,
          wakeTime: clean.wakeTime || null,
          deepSleepMinutes: clean.deepSleepMinutes ?? null,
          remSleepMinutes: clean.remSleepMinutes ?? null,
          lightSleepMinutes: clean.lightSleepMinutes ?? null,
          sleepEfficiencyPct: clean.sleepEfficiencyPct ?? null,
          sleepScore: clean.sleepScore ?? null,
          notes: clean.notes || null,
        })
        .run();

      const saved = db.select().from(schema.sleepRecords).where(eq(schema.sleepRecords.id, id)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify saved sleep record.');
      }
      return saved;
    });

    await recalculateBaselinesSafely(
      'crud.createSleep.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    await dispatchTriggerSafely('sleep.upserted', {
      athleteId,
      dataClass,
      entityId: id,
      date: clean.date,
      changedHint: 'sleep',
      payloadFingerprint: {
        durationHours: clean.durationHours,
        quality: clean.quality ?? null,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.sleep.created', 'Sleep record created', {
      event: 'crud.sleep.created',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: id },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.createSleepRecordForScope',
      fallbackMessage: 'Failed to save sleep record.',
    });
  }
}

export async function updateSleepRecordForScope(
  recordId: string,
  input: SleepInput,
  scope: CrudScopeContext
): Promise<ActionResult<SleepRecord>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Sleep record ID is required.');
    }
    const validated = validateSleepInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const record = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.sleepRecords)
        .where(
          and(
            eq(schema.sleepRecords.id, recordId),
            eq(schema.sleepRecords.athleteId, athleteId),
            eq(schema.sleepRecords.dataClass, dataClass),
            eq(schema.sleepRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }

      if (clean.expectedUpdatedAt && existing.updatedAt !== clean.expectedUpdatedAt) {
        throw new ConflictAppError(
          'This sleep record was modified concurrently since you opened it. Refresh and retry.'
        );
      }

      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'sleep',
        date: clean.date,
        excludeId: recordId,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate sleep record');
      }

      const hasKey = (k: keyof SleepInput) => Object.prototype.hasOwnProperty.call(input, k);
      const whereCond = clean.expectedUpdatedAt
        ? and(
            eq(schema.sleepRecords.id, recordId),
            eq(schema.sleepRecords.athleteId, athleteId),
            eq(schema.sleepRecords.dataClass, dataClass),
            eq(schema.sleepRecords.updatedAt, clean.expectedUpdatedAt)
          )
        : and(
            eq(schema.sleepRecords.id, recordId),
            eq(schema.sleepRecords.athleteId, athleteId),
            eq(schema.sleepRecords.dataClass, dataClass)
          );

      const upd = db
        .update(schema.sleepRecords)
        .set({
          date: clean.date,
          durationHours: clean.durationHours,
          quality: hasKey('quality') ? (clean.quality ?? null) : existing.quality,
          bedtime: hasKey('bedtime') ? (clean.bedtime || null) : existing.bedtime,
          wakeTime: hasKey('wakeTime') ? (clean.wakeTime || null) : existing.wakeTime,
          deepSleepMinutes: hasKey('deepSleepMinutes')
            ? (clean.deepSleepMinutes ?? null)
            : existing.deepSleepMinutes,
          remSleepMinutes: hasKey('remSleepMinutes')
            ? (clean.remSleepMinutes ?? null)
            : existing.remSleepMinutes,
          lightSleepMinutes: hasKey('lightSleepMinutes')
            ? (clean.lightSleepMinutes ?? null)
            : existing.lightSleepMinutes,
          sleepEfficiencyPct: hasKey('sleepEfficiencyPct')
            ? (clean.sleepEfficiencyPct ?? null)
            : existing.sleepEfficiencyPct,
          sleepScore: hasKey('sleepScore') ? (clean.sleepScore ?? null) : existing.sleepScore,
          notes: hasKey('notes') ? (clean.notes || null) : existing.notes,
          updatedAt: new Date().toISOString(),
        })
        .where(whereCond)
        .run();
      if (upd.changes !== 1) {
        throw new ConflictAppError('Sleep record update conflicted with a concurrent edit.');
      }

      const saved = db.select().from(schema.sleepRecords).where(eq(schema.sleepRecords.id, recordId)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify updated sleep record.');
      }
      return saved;
    });

    await recalculateBaselinesSafely(
      'crud.updateSleep.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    await dispatchTriggerSafely('sleep.upserted', {
      athleteId,
      dataClass,
      entityId: recordId,
      date: clean.date,
      changedHint: 'sleep',
      payloadFingerprint: {
        durationHours: clean.durationHours,
        quality: clean.quality ?? null,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.sleep.updated', 'Sleep record updated', {
      event: 'crud.sleep.updated',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: recordId },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.updateSleepRecordForScope',
      fallbackMessage: 'Failed to update sleep record.',
    });
  }
}

export async function deleteSleepRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<void>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Sleep record ID is required.');
    }
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);
    const deletedDate = runWriteTransaction(sqlite, () => {
      const existing = db
        .select({ id: schema.sleepRecords.id, date: schema.sleepRecords.date })
        .from(schema.sleepRecords)
        .where(
          and(
            eq(schema.sleepRecords.id, recordId),
            eq(schema.sleepRecords.athleteId, athleteId),
            eq(schema.sleepRecords.dataClass, dataClass),
            eq(schema.sleepRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }
      const del = db
        .delete(schema.sleepRecords)
        .where(
          and(
            eq(schema.sleepRecords.id, recordId),
            eq(schema.sleepRecords.athleteId, athleteId),
            eq(schema.sleepRecords.dataClass, dataClass),
            eq(schema.sleepRecords.recordStatus, 'active')
          )
        )
        .run();
      if (del.changes !== 1) {
        throw new NotFoundAppError('Record not found');
      }
      return existing.date;
    });

    await propagateWellnessDeletionIntelligence({
      athleteId,
      dataClass,
      domain: 'sleep',
      entityId: recordId,
      deletedDate,
      asyncBackground: scope.asyncBackground,
      db,
      sqlite,
    });

    await recalculateBaselinesSafely(
      'crud.deleteSleep.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    logger.info('crud.sleep.deleted', 'Sleep record deleted', {
      event: 'crud.sleep.deleted',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: recordId },
    });
    return { success: true, data: undefined };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.deleteSleepRecordForScope',
      fallbackMessage: 'Failed to delete sleep record.',
    });
  }
}

export async function getSleepRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<SleepRecord>> {
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Sleep record ID is required.');
    }
    const { db, athleteId, dataClass } = resolvePair(scope);
    const record = db
      .select()
      .from(schema.sleepRecords)
      .where(
        and(
          eq(schema.sleepRecords.id, recordId),
          eq(schema.sleepRecords.athleteId, athleteId),
          eq(schema.sleepRecords.dataClass, dataClass),
          eq(schema.sleepRecords.recordStatus, 'active')
        )
      )
      .get();
    if (!record) {
      return { success: false, error: 'Record not found', category: 'NOT_FOUND' };
    }
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getSleepRecordForScope',
      fallbackMessage: 'Failed to load sleep record.',
    });
  }
}

export async function getSleepRecordsForScope(
  scope: CrudScopeContext
): Promise<ActionResult<SleepRecord[]>> {
  try {
    const { db, athleteId, dataClass } = resolvePair(scope);
    const records = db
      .select()
      .from(schema.sleepRecords)
      .where(
        and(
          eq(schema.sleepRecords.athleteId, athleteId),
          eq(schema.sleepRecords.dataClass, dataClass),
          eq(schema.sleepRecords.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.sleepRecords.date))
      .all();
    return { success: true, data: records };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getSleepRecordsForScope',
      fallbackMessage: 'Failed to load sleep records.',
    });
  }
}

export async function createRecoveryRecordForScope(
  input: RecoveryInput,
  scope: CrudScopeContext
): Promise<ActionResult<RecoveryRecord>> {
  const timer = startDurationTimer();
  try {
    const validated = validateRecoveryInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const record = runWriteTransaction(sqlite, () => {
      ensureAthleteParentInScope(db, athleteId, dataClass, nowIso);
      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, { type: 'recovery', date: clean.date });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate recovery record');
      }

      db.insert(schema.recoveryRecords)
        .values({
          id,
          athleteId,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          date: clean.date,
          energy: clean.energy,
          fatigue: clean.fatigue,
          soreness: clean.soreness,
          stress: clean.stress,
          restingHrBpm: clean.restingHrBpm ?? null,
          hrvMs: clean.hrvMs ?? null,
          readinessScore: clean.readinessScore ?? null,
          spo2Pct: clean.spo2Pct ?? null,
          notes: clean.notes || null,
        })
        .run();

      const saved = db.select().from(schema.recoveryRecords).where(eq(schema.recoveryRecords.id, id)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify saved recovery record.');
      }
      return saved;
    });

    await recalculateBaselinesSafely(
      'crud.createRecovery.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    await dispatchTriggerSafely('recovery.upserted', {
      athleteId,
      dataClass,
      entityId: id,
      date: clean.date,
      changedHint: 'recovery',
      payloadFingerprint: {
        energy: clean.energy,
        fatigue: clean.fatigue,
        soreness: clean.soreness,
        stress: clean.stress,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.recovery.created', 'Recovery record created', {
      event: 'crud.recovery.created',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: id },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.createRecoveryRecordForScope',
      fallbackMessage: 'Failed to save recovery record.',
    });
  }
}

export async function updateRecoveryRecordForScope(
  recordId: string,
  input: RecoveryInput,
  scope: CrudScopeContext
): Promise<ActionResult<RecoveryRecord>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Recovery record ID is required.');
    }
    const validated = validateRecoveryInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const record = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.recoveryRecords)
        .where(
          and(
            eq(schema.recoveryRecords.id, recordId),
            eq(schema.recoveryRecords.athleteId, athleteId),
            eq(schema.recoveryRecords.dataClass, dataClass),
            eq(schema.recoveryRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }

      if (clean.expectedUpdatedAt && existing.updatedAt !== clean.expectedUpdatedAt) {
        throw new ConflictAppError(
          'This recovery record was modified concurrently since you opened it. Refresh and retry.'
        );
      }

      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'recovery',
        date: clean.date,
        excludeId: recordId,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate recovery record');
      }

      const hasKey = (k: keyof RecoveryInput) => Object.prototype.hasOwnProperty.call(input, k);
      const whereCond = clean.expectedUpdatedAt
        ? and(
            eq(schema.recoveryRecords.id, recordId),
            eq(schema.recoveryRecords.athleteId, athleteId),
            eq(schema.recoveryRecords.dataClass, dataClass),
            eq(schema.recoveryRecords.updatedAt, clean.expectedUpdatedAt)
          )
        : and(
            eq(schema.recoveryRecords.id, recordId),
            eq(schema.recoveryRecords.athleteId, athleteId),
            eq(schema.recoveryRecords.dataClass, dataClass)
          );

      const upd = db
        .update(schema.recoveryRecords)
        .set({
          date: clean.date,
          energy: clean.energy,
          fatigue: clean.fatigue,
          soreness: clean.soreness,
          stress: clean.stress,
          restingHrBpm: hasKey('restingHrBpm') ? (clean.restingHrBpm ?? null) : existing.restingHrBpm,
          hrvMs: hasKey('hrvMs') ? (clean.hrvMs ?? null) : existing.hrvMs,
          readinessScore: hasKey('readinessScore') ? (clean.readinessScore ?? null) : existing.readinessScore,
          spo2Pct: hasKey('spo2Pct') ? (clean.spo2Pct ?? null) : existing.spo2Pct,
          notes: hasKey('notes') ? (clean.notes || null) : existing.notes,
          updatedAt: new Date().toISOString(),
        })
        .where(whereCond)
        .run();
      if (upd.changes !== 1) {
        throw new ConflictAppError('Recovery record update conflicted with a concurrent edit.');
      }

      const saved = db.select().from(schema.recoveryRecords).where(eq(schema.recoveryRecords.id, recordId)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify updated recovery record.');
      }
      return saved;
    });

    await recalculateBaselinesSafely(
      'crud.updateRecovery.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    await dispatchTriggerSafely('recovery.upserted', {
      athleteId,
      dataClass,
      entityId: recordId,
      date: clean.date,
      changedHint: 'recovery',
      payloadFingerprint: {
        energy: clean.energy,
        fatigue: clean.fatigue,
        soreness: clean.soreness,
        stress: clean.stress,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.recovery.updated', 'Recovery record updated', {
      event: 'crud.recovery.updated',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: recordId },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.updateRecoveryRecordForScope',
      fallbackMessage: 'Failed to update recovery record.',
    });
  }
}

export async function deleteRecoveryRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<void>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Recovery record ID is required.');
    }
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);
    const deletedDate = runWriteTransaction(sqlite, () => {
      const existing = db
        .select({ id: schema.recoveryRecords.id, date: schema.recoveryRecords.date })
        .from(schema.recoveryRecords)
        .where(
          and(
            eq(schema.recoveryRecords.id, recordId),
            eq(schema.recoveryRecords.athleteId, athleteId),
            eq(schema.recoveryRecords.dataClass, dataClass),
            eq(schema.recoveryRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }
      const del = db
        .delete(schema.recoveryRecords)
        .where(
          and(
            eq(schema.recoveryRecords.id, recordId),
            eq(schema.recoveryRecords.athleteId, athleteId),
            eq(schema.recoveryRecords.dataClass, dataClass),
            eq(schema.recoveryRecords.recordStatus, 'active')
          )
        )
        .run();
      if (del.changes !== 1) {
        throw new NotFoundAppError('Record not found');
      }
      return existing.date;
    });

    await propagateWellnessDeletionIntelligence({
      athleteId,
      dataClass,
      domain: 'recovery',
      entityId: recordId,
      deletedDate,
      asyncBackground: scope.asyncBackground,
      db,
      sqlite,
    });

    await recalculateBaselinesSafely(
      'crud.deleteRecovery.baselines',
      {
        domains: ['recovery'],
        athleteId,
        dataClass,
        sqlite,
        db,
      },
      scope.asyncBackground
    );
    logger.info('crud.recovery.deleted', 'Recovery record deleted', {
      event: 'crud.recovery.deleted',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: recordId },
    });
    return { success: true, data: undefined };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.deleteRecoveryRecordForScope',
      fallbackMessage: 'Failed to delete recovery record.',
    });
  }
}

export async function getRecoveryRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<RecoveryRecord>> {
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Recovery record ID is required.');
    }
    const { db, athleteId, dataClass } = resolvePair(scope);
    const record = db
      .select()
      .from(schema.recoveryRecords)
      .where(
        and(
          eq(schema.recoveryRecords.id, recordId),
          eq(schema.recoveryRecords.athleteId, athleteId),
          eq(schema.recoveryRecords.dataClass, dataClass),
          eq(schema.recoveryRecords.recordStatus, 'active')
        )
      )
      .get();
    if (!record) {
      return { success: false, error: 'Record not found', category: 'NOT_FOUND' };
    }
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getRecoveryRecordForScope',
      fallbackMessage: 'Failed to load recovery record.',
    });
  }
}

export async function getRecoveryRecordsForScope(
  scope: CrudScopeContext
): Promise<ActionResult<RecoveryRecord[]>> {
  try {
    const { db, athleteId, dataClass } = resolvePair(scope);
    const records = db
      .select()
      .from(schema.recoveryRecords)
      .where(
        and(
          eq(schema.recoveryRecords.athleteId, athleteId),
          eq(schema.recoveryRecords.dataClass, dataClass),
          eq(schema.recoveryRecords.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.recoveryRecords.date))
      .all();
    return { success: true, data: records };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getRecoveryRecordsForScope',
      fallbackMessage: 'Failed to load recovery records.',
    });
  }
}

export async function createNutritionRecordForScope(
  input: NutritionInput,
  scope: CrudScopeContext
): Promise<ActionResult<NutritionRecord>> {
  const timer = startDurationTimer();
  try {
    const validated = validateNutritionInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const unitCheck = validateMeasurementUnits(clean.measurementUnits);
    const serializedUnits = unitCheck.valid && unitCheck.serialized ? unitCheck.serialized : '{}';

    const record = runWriteTransaction(sqlite, () => {
      ensureAthleteParentInScope(db, athleteId, dataClass, nowIso);
      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'nutrition',
        date: clean.date,
        mealType: clean.mealType ?? 'daily_total',
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate nutrition record');
      }

      db.insert(schema.nutritionRecords)
        .values({
          id,
          athleteId,
          dataClass,
          source: 'manual',
          recordStatus: 'active',
          measurementUnits: serializedUnits,
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
          date: clean.date,
          mealType: clean.mealType ?? 'daily_total',
          calories: clean.calories ?? null,
          proteinG: clean.proteinG ?? null,
          carbohydratesG: clean.carbohydratesG ?? null,
          fatG: clean.fatG ?? null,
          fiberG: clean.fiberG ?? null,
          waterMl: clean.waterMl ?? null,
          notes: clean.notes || null,
        })
        .run();

      const saved = db.select().from(schema.nutritionRecords).where(eq(schema.nutritionRecords.id, id)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify saved nutrition record.');
      }
      return saved;
    });

    await dispatchTriggerSafely('nutrition.upserted', {
      athleteId,
      dataClass,
      entityId: id,
      date: clean.date,
      changedHint: clean.mealType ?? 'daily_total',
      payloadFingerprint: {
        calories: clean.calories ?? null,
        proteinG: clean.proteinG ?? null,
        carbohydratesG: clean.carbohydratesG ?? null,
        waterMl: clean.waterMl ?? null,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.nutrition.created', 'Nutrition record created', {
      event: 'crud.nutrition.created',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: id,
        mealType: clean.mealType ?? 'daily_total',
      },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.createNutritionRecordForScope',
      fallbackMessage: 'Failed to save nutrition record.',
    });
  }
}

export async function updateNutritionRecordForScope(
  recordId: string,
  input: NutritionInput,
  scope: CrudScopeContext
): Promise<ActionResult<NutritionRecord>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Nutrition record ID is required.');
    }
    const validated = validateNutritionInput(input);
    if (!validated.success) {
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }
    const clean = validated.data;
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);

    const unitCheck = validateMeasurementUnits(clean.measurementUnits);
    const serializedUnits = unitCheck.valid ? unitCheck.serialized : undefined;

    const record = runWriteTransaction(sqlite, () => {
      const existing = db
        .select()
        .from(schema.nutritionRecords)
        .where(
          and(
            eq(schema.nutritionRecords.id, recordId),
            eq(schema.nutritionRecords.athleteId, athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass),
            eq(schema.nutritionRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }

      if (clean.expectedUpdatedAt && existing.updatedAt !== clean.expectedUpdatedAt) {
        throw new ConflictAppError(
          'This nutrition record was modified concurrently since you opened it. Refresh and retry.'
        );
      }

      const dup = checkIncomingDuplicate(sqlite, athleteId, dataClass, {
        type: 'nutrition',
        date: clean.date,
        mealType: clean.mealType ?? existing.mealType ?? 'daily_total',
        excludeId: recordId,
      });
      if (dup.isDuplicate) {
        throw new ConflictAppError(dup.reason || 'Duplicate nutrition record');
      }

      const hasKey = (k: keyof NutritionInput) => Object.prototype.hasOwnProperty.call(input, k);
      const whereCond = clean.expectedUpdatedAt
        ? and(
            eq(schema.nutritionRecords.id, recordId),
            eq(schema.nutritionRecords.athleteId, athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass),
            eq(schema.nutritionRecords.updatedAt, clean.expectedUpdatedAt)
          )
        : and(
            eq(schema.nutritionRecords.id, recordId),
            eq(schema.nutritionRecords.athleteId, athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass)
          );

      const upd = db
        .update(schema.nutritionRecords)
        .set({
          date: clean.date,
          mealType: clean.mealType ?? existing.mealType ?? 'daily_total',
          calories: hasKey('calories') ? (clean.calories ?? null) : existing.calories,
          proteinG: hasKey('proteinG') ? (clean.proteinG ?? null) : existing.proteinG,
          carbohydratesG: hasKey('carbohydratesG') ? (clean.carbohydratesG ?? null) : existing.carbohydratesG,
          fatG: hasKey('fatG') ? (clean.fatG ?? null) : existing.fatG,
          fiberG: hasKey('fiberG') ? (clean.fiberG ?? null) : existing.fiberG,
          waterMl: hasKey('waterMl') ? (clean.waterMl ?? null) : existing.waterMl,
          measurementUnits: serializedUnits ?? existing.measurementUnits,
          notes: hasKey('notes') ? (clean.notes || null) : existing.notes,
          updatedAt: new Date().toISOString(),
        })
        .where(whereCond)
        .run();
      if (upd.changes !== 1) {
        throw new ConflictAppError('Nutrition record update conflicted with a concurrent edit.');
      }

      const saved = db.select().from(schema.nutritionRecords).where(eq(schema.nutritionRecords.id, recordId)).get();
      if (!saved) {
        throw new DatabaseAppError('Failed to verify updated nutrition record.');
      }
      return saved;
    });

    await dispatchTriggerSafely('nutrition.upserted', {
      athleteId,
      dataClass,
      entityId: recordId,
      date: clean.date,
      changedHint: clean.mealType ?? record.mealType ?? 'daily_total',
      payloadFingerprint: {
        calories: clean.calories ?? null,
        proteinG: clean.proteinG ?? null,
        carbohydratesG: clean.carbohydratesG ?? null,
        waterMl: clean.waterMl ?? null,
        updatedAt: record.updatedAt,
      },
      asyncBackground: scope.asyncBackground,
      sqlite,
      db,
    });
    logger.info('crud.nutrition.updated', 'Nutrition record updated', {
      event: 'crud.nutrition.updated',
      durationMs: timer(),
      context: {
        athleteId,
        dataClass,
        entityId: recordId,
        mealType: clean.mealType ?? record.mealType ?? 'daily_total',
      },
    });
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.updateNutritionRecordForScope',
      fallbackMessage: 'Failed to update nutrition record.',
    });
  }
}

export async function deleteNutritionRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<void>> {
  const timer = startDurationTimer();
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Nutrition record ID is required.');
    }
    const { db, sqlite, athleteId, dataClass } = resolvePair(scope);
    const deletedDate = runWriteTransaction(sqlite, () => {
      const existing = db
        .select({ id: schema.nutritionRecords.id, date: schema.nutritionRecords.date })
        .from(schema.nutritionRecords)
        .where(
          and(
            eq(schema.nutritionRecords.id, recordId),
            eq(schema.nutritionRecords.athleteId, athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass),
            eq(schema.nutritionRecords.recordStatus, 'active')
          )
        )
        .get();
      if (!existing) {
        throw new NotFoundAppError('Record not found');
      }
      const del = db
        .delete(schema.nutritionRecords)
        .where(
          and(
            eq(schema.nutritionRecords.id, recordId),
            eq(schema.nutritionRecords.athleteId, athleteId),
            eq(schema.nutritionRecords.dataClass, dataClass),
            eq(schema.nutritionRecords.recordStatus, 'active')
          )
        )
        .run();
      if (del.changes !== 1) {
        throw new NotFoundAppError('Record not found');
      }
      return existing.date;
    });
    await propagateWellnessDeletionIntelligence({
      athleteId,
      dataClass,
      domain: 'nutrition',
      entityId: recordId,
      deletedDate,
      asyncBackground: scope.asyncBackground,
      db,
      sqlite,
    });
    logger.info('crud.nutrition.deleted', 'Nutrition record deleted', {
      event: 'crud.nutrition.deleted',
      durationMs: timer(),
      context: { athleteId, dataClass, entityId: recordId },
    });
    return { success: true, data: undefined };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.deleteNutritionRecordForScope',
      fallbackMessage: 'Failed to delete nutrition record.',
    });
  }
}

export async function getNutritionRecordForScope(
  recordId: string,
  scope: CrudScopeContext
): Promise<ActionResult<NutritionRecord>> {
  try {
    if (!recordId || !recordId.trim()) {
      throw new ValidationAppError('Nutrition record ID is required.');
    }
    const { db, athleteId, dataClass } = resolvePair(scope);
    const record = db
      .select()
      .from(schema.nutritionRecords)
      .where(
        and(
          eq(schema.nutritionRecords.id, recordId),
          eq(schema.nutritionRecords.athleteId, athleteId),
          eq(schema.nutritionRecords.dataClass, dataClass),
          eq(schema.nutritionRecords.recordStatus, 'active')
        )
      )
      .get();
    if (!record) {
      return { success: false, error: 'Record not found', category: 'NOT_FOUND' };
    }
    return { success: true, data: record };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getNutritionRecordForScope',
      fallbackMessage: 'Failed to load nutrition record.',
    });
  }
}

export async function getNutritionRecordsForScope(
  scope: CrudScopeContext
): Promise<ActionResult<NutritionRecord[]>> {
  try {
    const { db, athleteId, dataClass } = resolvePair(scope);
    const records = db
      .select()
      .from(schema.nutritionRecords)
      .where(
        and(
          eq(schema.nutritionRecords.athleteId, athleteId),
          eq(schema.nutritionRecords.dataClass, dataClass),
          eq(schema.nutritionRecords.recordStatus, 'active')
        )
      )
      .orderBy(desc(schema.nutritionRecords.date))
      .all();
    return { success: true, data: records };
  } catch (err) {
    return actionErrorResult(err, {
      operation: 'crud.getNutritionRecordsForScope',
      fallbackMessage: 'Failed to load nutrition records.',
    });
  }
}
