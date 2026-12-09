'use server';

import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import { and, eq } from 'drizzle-orm';
import { ConflictAppError, DatabaseAppError } from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import { actionErrorResult } from '@/lib/errors/normalize';
import { getActiveScope } from '@/lib/environment';
import { validateProfileInput } from '@/lib/validation/schemas';
import { parseJsonStringArray } from '@/services/onboarding/onboarding-service';
import { revalidateAppPaths } from '@/lib/navigation/revalidate';
import type { ActionResult } from '@/types';
import type { Athlete, NewAthlete } from '@/lib/db/schema';

/**
 * Returns the active environment's athlete record (REAL or DEMO) if it exists, or null.
 * Never returns TEST or UNKNOWN athletes, and never crosses REAL/DEMO boundaries.
 */
export async function getAthlete(): Promise<Athlete | null> {
  const db = getDb();
  const scope = await getActiveScope();
  return (
    db
      .select()
      .from(schema.athletes)
      .where(
        and(
          eq(schema.athletes.id, scope.athleteId),
          eq(schema.athletes.dataClass, scope.dataClass),
          eq(schema.athletes.recordStatus, 'active')
        )
      )
      .get() ?? null
  );
}

/**
 * Returns the active environment's athlete record, creating a blank one if absent.
 * Verifies dataClass integrity if a row with the same ID already exists.
 */
export async function getOrInitAthlete(): Promise<Athlete> {
  const db = getDb();
  const sqlite = resolveSqliteClient(db);
  const scope = await getActiveScope();

  return runWriteTransaction(sqlite, () => {
    const existingById = db
      .select()
      .from(schema.athletes)
      .where(eq(schema.athletes.id, scope.athleteId))
      .get();

    if (existingById) {
      if (existingById.dataClass !== scope.dataClass) {
        throw new ConflictAppError(
          `Isolation error: athlete ${scope.athleteId} has data_class '${existingById.dataClass}', expected '${scope.dataClass}'.`
        );
      }
      return existingById;
    }

    const nowIso = new Date().toISOString();
    const blank: NewAthlete = {
      id: scope.athleteId,
      name: '',
      dataClass: scope.dataClass,
      source: 'manual',
      recordStatus: 'active',
      recordedAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    db.insert(schema.athletes).values(blank).run();
    const row = db
      .select()
      .from(schema.athletes)
      .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, scope.dataClass)))
      .get();
    if (!row) {
      throw new DatabaseAppError('Failed to verify created athlete profile.');
    }
    logger.info('profile.initialized', 'Blank athlete profile initialized cleanly', {
      athleteId: scope.athleteId,
      dataClass: scope.dataClass,
    });
    return row;
  });
}

export async function getAthleteProfile(): Promise<ActionResult<Athlete | null>> {
  try {
    const athlete = await getAthlete();
    return { success: true, data: athlete };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.getAthleteProfile',
      fallbackMessage: 'Failed to load profile.',
    });
  }
}

export type ProfileUpdateInput = Partial<NewAthlete> & {
  expectedUpdatedAt?: string;
  primaryFormats?: string[];
  developmentPriorities?: string[];
  preferredTrainingDays?: string[];
};

export async function updateAthleteProfile(data: ProfileUpdateInput): Promise<ActionResult<Athlete>> {
  const elapsed = startDurationTimer();
  try {
    const existing = await getAthlete();
    const hasField = (key: keyof ProfileUpdateInput) => Object.prototype.hasOwnProperty.call(data, key);

    const validated = validateProfileInput({
      name: hasField('name') ? (data.name ?? '') : (existing?.name ?? ''),
      dateOfBirth: hasField('dateOfBirth') ? (data.dateOfBirth || null) : (existing?.dateOfBirth ?? null),
      country: hasField('country') ? (data.country ?? null) : (existing?.country ?? null),
      city: hasField('city') ? (data.city ?? null) : (existing?.city ?? null),
      primarySport: hasField('primarySport') ? (data.primarySport || null) : (existing?.primarySport ?? 'Cricket'),
      playingRole: hasField('playingRole') ? (data.playingRole || null) : (existing?.playingRole ?? null),
      battingStyle: hasField('battingStyle') ? (data.battingStyle || null) : (existing?.battingStyle ?? null),
      bowlingStyle: hasField('bowlingStyle') ? (data.bowlingStyle || null) : (existing?.bowlingStyle ?? null),
      preferredBattingPosition: hasField('preferredBattingPosition')
        ? (data.preferredBattingPosition || null)
        : (existing?.preferredBattingPosition ?? null),
      primaryFormats: hasField('primaryFormats')
        ? data.primaryFormats
        : hasField('primaryFormatsJson')
          ? parseJsonStringArray(data.primaryFormatsJson)
          : parseJsonStringArray(existing?.primaryFormatsJson),
      heightCm: hasField('heightCm') ? (data.heightCm ?? null) : (existing?.heightCm ?? null),
      weightKg: hasField('weightKg') ? (data.weightKg ?? null) : (existing?.weightKg ?? null),
      experienceLevel: hasField('experienceLevel')
        ? (data.experienceLevel || null)
        : (existing?.experienceLevel ?? null),
      teamOrAcademy: hasField('teamOrAcademy') ? (data.teamOrAcademy ?? null) : (existing?.teamOrAcademy ?? null),
      yearsExperience: hasField('yearsExperience') ? (data.yearsExperience ?? null) : (existing?.yearsExperience ?? null),
      trainingEnvironment: hasField('trainingEnvironment')
        ? (data.trainingEnvironment || null)
        : (existing?.trainingEnvironment ?? null),
      developmentPriorities: hasField('developmentPriorities')
        ? data.developmentPriorities
        : hasField('developmentPrioritiesJson')
          ? parseJsonStringArray(data.developmentPrioritiesJson)
          : parseJsonStringArray(existing?.developmentPrioritiesJson),
      primaryGoalTitle: hasField('primaryGoalTitle')
        ? (data.primaryGoalTitle ?? null)
        : (existing?.primaryGoalTitle ?? null),
      primaryGoalTargetDate: hasField('primaryGoalTargetDate')
        ? (data.primaryGoalTargetDate ?? null)
        : (existing?.primaryGoalTargetDate ?? null),
      primaryGoalSummary: hasField('primaryGoalSummary')
        ? (data.primaryGoalSummary ?? null)
        : (existing?.primaryGoalSummary ?? null),
      cricketSessionsPerWeek: hasField('cricketSessionsPerWeek')
        ? (data.cricketSessionsPerWeek ?? null)
        : (existing?.cricketSessionsPerWeek ?? null),
      physicalSessionsPerWeek: hasField('physicalSessionsPerWeek')
        ? (data.physicalSessionsPerWeek ?? null)
        : (existing?.physicalSessionsPerWeek ?? null),
      avgSleepHours: hasField('avgSleepHours') ? (data.avgSleepHours ?? null) : (existing?.avgSleepHours ?? null),
      preferredTrainingDays: hasField('preferredTrainingDays')
        ? data.preferredTrainingDays
        : hasField('preferredTrainingDaysJson')
          ? parseJsonStringArray(data.preferredTrainingDaysJson)
          : parseJsonStringArray(existing?.preferredTrainingDaysJson),
      trainingAvailability: hasField('trainingAvailability')
        ? (data.trainingAvailability || null)
        : (existing?.trainingAvailability ?? null),
      trainingLimitationNote: hasField('trainingLimitationNote')
        ? (data.trainingLimitationNote ?? null)
        : (existing?.trainingLimitationNote ?? null),
      expectedUpdatedAt: data.expectedUpdatedAt,
    });
    if (!validated.success) {
      logger.warn('profile.validation_failed', 'Athlete profile update rejected due to validation error', {
        category: 'VALIDATION_ERROR',
        durationMs: elapsed(),
      });
      return {
        success: false,
        error: validated.error,
        category: 'VALIDATION_ERROR',
        fieldErrors: validated.fieldErrors,
      };
    }

    const db = getDb();
    const sqlite = resolveSqliteClient(db);
    const scope = await getActiveScope();
    const isInitialCreate = !existing;
    const v = validated.data;

    const updated = runWriteTransaction(sqlite, () => {
      const current = db
        .select()
        .from(schema.athletes)
        .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, scope.dataClass)))
        .get();

      const nowIso = new Date().toISOString();
      const hasCoreComplete = Boolean(v.playingRole && v.battingStyle && v.experienceLevel);
      if (!current) {
        const createdPayload: NewAthlete = {
          id: scope.athleteId,
          userId: scope.userId,
          name: v.name,
          dateOfBirth: v.dateOfBirth ?? null,
          country: v.country ?? null,
          city: v.city ?? null,
          primarySport: v.primarySport ?? 'Cricket',
          playingRole: v.playingRole ?? null,
          battingStyle: v.battingStyle ?? null,
          bowlingStyle: v.bowlingStyle ?? null,
          preferredBattingPosition: v.preferredBattingPosition ?? null,
          primaryFormatsJson: JSON.stringify(v.primaryFormats ?? []),
          heightCm: v.heightCm ?? null,
          weightKg: v.weightKg ?? null,
          experienceLevel: v.experienceLevel ?? null,
          teamOrAcademy: v.teamOrAcademy ?? null,
          yearsExperience: v.yearsExperience ?? null,
          trainingEnvironment: v.trainingEnvironment ?? null,
          developmentPrioritiesJson: JSON.stringify(v.developmentPriorities ?? []),
          primaryGoalTitle: v.primaryGoalTitle ?? null,
          primaryGoalTargetDate: v.primaryGoalTargetDate ?? null,
          primaryGoalSummary: v.primaryGoalSummary ?? null,
          cricketSessionsPerWeek: v.cricketSessionsPerWeek ?? null,
          physicalSessionsPerWeek: v.physicalSessionsPerWeek ?? null,
          avgSleepHours: v.avgSleepHours ?? null,
          preferredTrainingDaysJson: JSON.stringify(v.preferredTrainingDays ?? []),
          trainingAvailability: v.trainingAvailability ?? null,
          trainingLimitationNote: v.trainingLimitationNote ?? null,
          onboardingStatus: hasCoreComplete ? 'completed' : 'in_progress',
          onboardingStep: hasCoreComplete ? 6 : 1,
          onboardingCompletedAt: hasCoreComplete ? nowIso : null,
          dataClass: scope.dataClass,
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        db.insert(schema.athletes).values(createdPayload).run();
      } else {
        const whereCond = v.expectedUpdatedAt
          ? and(
              eq(schema.athletes.id, current.id),
              eq(schema.athletes.dataClass, scope.dataClass),
              eq(schema.athletes.updatedAt, v.expectedUpdatedAt)
            )
          : and(eq(schema.athletes.id, current.id), eq(schema.athletes.dataClass, scope.dataClass));

        const nextOnboardingStatus =
          current.onboardingStatus === 'completed'
            ? 'completed'
            : hasCoreComplete
              ? 'completed'
              : current.onboardingStatus;

        const upd = db
          .update(schema.athletes)
          .set({
            name: v.name,
            dateOfBirth: v.dateOfBirth ?? null,
            country: v.country ?? null,
            city: v.city ?? null,
            primarySport: v.primarySport ?? current.primarySport ?? 'Cricket',
            playingRole: v.playingRole ?? null,
            battingStyle: v.battingStyle ?? null,
            bowlingStyle: v.bowlingStyle ?? null,
            preferredBattingPosition: v.preferredBattingPosition ?? null,
            primaryFormatsJson: JSON.stringify(v.primaryFormats ?? []),
            heightCm: v.heightCm ?? null,
            weightKg: v.weightKg ?? null,
            experienceLevel: v.experienceLevel ?? null,
            teamOrAcademy: v.teamOrAcademy ?? null,
            yearsExperience: v.yearsExperience ?? null,
            trainingEnvironment: v.trainingEnvironment ?? null,
            developmentPrioritiesJson: JSON.stringify(v.developmentPriorities ?? []),
            primaryGoalTitle: v.primaryGoalTitle ?? null,
            primaryGoalTargetDate: v.primaryGoalTargetDate ?? null,
            primaryGoalSummary: v.primaryGoalSummary ?? null,
            cricketSessionsPerWeek: v.cricketSessionsPerWeek ?? null,
            physicalSessionsPerWeek: v.physicalSessionsPerWeek ?? null,
            avgSleepHours: v.avgSleepHours ?? null,
            preferredTrainingDaysJson: JSON.stringify(v.preferredTrainingDays ?? []),
            trainingAvailability: v.trainingAvailability ?? null,
            trainingLimitationNote: v.trainingLimitationNote ?? null,
            onboardingStatus: nextOnboardingStatus,
            onboardingStep: nextOnboardingStatus === 'completed' ? 6 : current.onboardingStep,
            onboardingCompletedAt:
              current.onboardingCompletedAt ?? (nextOnboardingStatus === 'completed' ? nowIso : null),
            updatedAt: nowIso,
          })
          .where(whereCond)
          .run();

        if (upd.changes !== 1) {
          throw new ConflictAppError(
            'Profile update conflicted with a newer save. Refresh the page and retry.'
          );
        }
      }

      const row = db
        .select()
        .from(schema.athletes)
        .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, scope.dataClass)))
        .get();
      if (!row) {
        throw new DatabaseAppError('Failed to reload updated profile.');
      }
      return row;
    });

    logger.info(isInitialCreate ? 'profile.created' : 'profile.updated', 'Athlete profile saved cleanly', {
      durationMs: elapsed(),
      context: {
        athleteId: scope.athleteId,
        dataClass: scope.dataClass,
        onboardingCompleted: updated.onboardingStatus === 'completed',
      },
    });
    revalidateAppPaths(['/', '/profile', '/onboarding', '/insights', '/performance', '/goals']);
    return { success: true, data: updated };
  } catch (error) {
    return actionErrorResult(error, {
      operation: 'actions.updateAthleteProfile',
      fallbackMessage: 'Failed to update profile.',
    });
  }
}
