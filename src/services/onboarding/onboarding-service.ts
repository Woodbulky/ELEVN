import type Database from 'better-sqlite3';
import { and, eq, sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { Athlete } from '@/lib/db/schema';
import {
  AuthorizationAppError,
  ConflictAppError,
  DatabaseAppError,
  ValidationAppError,
} from '@/lib/errors/categories';
import { logger, startDurationTimer } from '@/lib/errors/logger';
import {
  validateCompleteOnboardingInput,
  validateOnboardingStepInput,
} from '@/lib/validation/schemas';
import {
  DEVELOPMENT_PRIORITIES,
  GOAL_CATEGORY_DEFINITIONS,
  type DataClass,
  type OnboardingStatus,
} from '@/types';

export type OnboardingDb = BetterSQLite3Database<typeof schema>;

export interface OnboardingScope {
  athleteId: string;
  dataClass: 'REAL' | 'DEMO';
  userId?: string;
}

export interface OnboardingDeps {
  db?: OnboardingDb;
  sqlite?: Database.Database;
}

export interface AthleteProfileView {
  id: string;
  name: string;
  dateOfBirth: string | null;
  ageYears: number | null;
  country: string | null;
  city: string | null;
  primarySport: string;
  playingRole: string | null;
  battingStyle: string | null;
  bowlingStyle: string | null;
  preferredBattingPosition: string | null;
  primaryFormats: string[];
  heightCm: number | null;
  weightKg: number | null;
  experienceLevel: string | null;
  teamOrAcademy: string | null;
  yearsExperience: number | null;
  trainingEnvironment: string | null;
  developmentPriorities: string[];
  primaryGoalTitle: string | null;
  primaryGoalTargetDate: string | null;
  primaryGoalSummary: string | null;
  cricketSessionsPerWeek: number | null;
  physicalSessionsPerWeek: number | null;
  avgSleepHours: number | null;
  preferredTrainingDays: string[];
  trainingAvailability: string | null;
  trainingLimitationNote: string | null;
  onboardingStatus: OnboardingStatus;
  onboardingStep: number;
  onboardingCompletedAt: string | null;
  guidanceDismissed: boolean;
  updatedAt: string | null;
}

export interface OnboardingActivityCounts {
  matches: number;
  sessions: number;
  sleep: number;
  recovery: number;
  nutrition: number;
  insights: number;
  goals: number;
}

export interface OnboardingStateDTO {
  profile: AthleteProfileView;
  isDemoMode: boolean;
  missingRequiredFields: string[];
  counts: OnboardingActivityCounts;
}

function resolvePair(deps?: OnboardingDeps): { db: OnboardingDb; sqlite: Database.Database } {
  const db = (deps?.db ?? (deps?.sqlite ? drizzle(deps.sqlite, { schema }) : getDb())) as OnboardingDb;
  const sqlite = resolveSqliteClient(db, deps?.sqlite);
  return { db, sqlite };
}

export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  } catch {
    return [];
  }
}

export function calculateAgeYears(dob: string | null | undefined, refDate = new Date()): number | null {
  if (!dob || !/^\d{4}-\d{2}-\d{2}$/.test(dob)) return null;
  const [y, m, d] = dob.split('-').map(Number);
  let age = refDate.getUTCFullYear() - y;
  const curMonth = refDate.getUTCMonth() + 1;
  const curDay = refDate.getUTCDate();
  if (curMonth < m || (curMonth === m && curDay < d)) {
    age -= 1;
  }
  return age >= 0 && age <= 125 ? age : null;
}

export function normalizeOnboardingStatus(raw: string | null | undefined): OnboardingStatus {
  if (raw === 'completed' || raw === 'in_progress' || raw === 'not_started') {
    return raw;
  }
  return 'not_started';
}

export function toAthleteProfileView(row: Athlete | null, fallbackName = ''): AthleteProfileView {
  if (!row) {
    return {
      id: '',
      name: fallbackName,
      dateOfBirth: null,
      ageYears: null,
      country: null,
      city: null,
      primarySport: 'Cricket',
      playingRole: null,
      battingStyle: null,
      bowlingStyle: null,
      preferredBattingPosition: null,
      primaryFormats: [],
      heightCm: null,
      weightKg: null,
      experienceLevel: null,
      teamOrAcademy: null,
      yearsExperience: null,
      trainingEnvironment: null,
      developmentPriorities: [],
      primaryGoalTitle: null,
      primaryGoalTargetDate: null,
      primaryGoalSummary: null,
      cricketSessionsPerWeek: null,
      physicalSessionsPerWeek: null,
      avgSleepHours: null,
      preferredTrainingDays: [],
      trainingAvailability: null,
      trainingLimitationNote: null,
      onboardingStatus: 'not_started',
      onboardingStep: 1,
      onboardingCompletedAt: null,
      guidanceDismissed: false,
      updatedAt: null,
    };
  }

  return {
    id: row.id,
    name: row.name,
    dateOfBirth: row.dateOfBirth ?? null,
    ageYears: calculateAgeYears(row.dateOfBirth),
    country: row.country ?? null,
    city: row.city ?? null,
    primarySport: row.primarySport || 'Cricket',
    playingRole: row.playingRole ?? null,
    battingStyle: row.battingStyle ?? null,
    bowlingStyle: row.bowlingStyle ?? null,
    preferredBattingPosition: row.preferredBattingPosition ?? null,
    primaryFormats: parseJsonStringArray(row.primaryFormatsJson),
    heightCm: row.heightCm ?? null,
    weightKg: row.weightKg ?? null,
    experienceLevel: row.experienceLevel ?? null,
    teamOrAcademy: row.teamOrAcademy ?? null,
    yearsExperience: row.yearsExperience ?? null,
    trainingEnvironment: row.trainingEnvironment ?? null,
    developmentPriorities: parseJsonStringArray(row.developmentPrioritiesJson),
    primaryGoalTitle: row.primaryGoalTitle ?? null,
    primaryGoalTargetDate: row.primaryGoalTargetDate ?? null,
    primaryGoalSummary: row.primaryGoalSummary ?? null,
    cricketSessionsPerWeek: row.cricketSessionsPerWeek ?? null,
    physicalSessionsPerWeek: row.physicalSessionsPerWeek ?? null,
    avgSleepHours: row.avgSleepHours ?? null,
    preferredTrainingDays: parseJsonStringArray(row.preferredTrainingDaysJson),
    trainingAvailability: row.trainingAvailability ?? null,
    trainingLimitationNote: row.trainingLimitationNote ?? null,
    onboardingStatus: normalizeOnboardingStatus(row.onboardingStatus),
    onboardingStep: Math.min(6, Math.max(1, Number(row.onboardingStep ?? 1))),
    onboardingCompletedAt: row.onboardingCompletedAt ?? null,
    guidanceDismissed: Boolean(row.guidanceDismissed),
    updatedAt: row.updatedAt ?? null,
  };
}

export function getMissingRequiredProfileFields(profile: AthleteProfileView): string[] {
  const missing: string[] = [];
  if (!profile.name.trim()) missing.push('Full name');
  if (!profile.dateOfBirth) missing.push('Date of birth');
  if (!profile.country) missing.push('Country');
  if (!profile.playingRole) missing.push('Primary cricket role');
  if (!profile.battingStyle) missing.push('Batting hand');
  if (
    (profile.playingRole === 'Bowler' || profile.playingRole === 'Bowling all-rounder') &&
    (!profile.bowlingStyle || profile.bowlingStyle === 'None')
  ) {
    missing.push('Bowling style');
  }
  if (profile.primaryFormats.length === 0) missing.push('Primary cricket formats');
  if (!profile.experienceLevel) missing.push('Current playing level');
  if (!profile.trainingEnvironment) missing.push('Primary training environment');
  if (profile.developmentPriorities.length === 0) missing.push('Development priorities');
  if (!profile.primaryGoalTitle) missing.push('Primary development goal');
  return missing;
}

function queryActivityCounts(db: OnboardingDb, athleteId: string, dataClass: DataClass): OnboardingActivityCounts {
  const countTable = (
    table:
      | typeof schema.matches
      | typeof schema.activitySessions
      | typeof schema.sleepRecords
      | typeof schema.recoveryRecords
      | typeof schema.nutritionRecords
      | typeof schema.insights
      | typeof schema.athleteGoals
  ) =>
    Number(
      db
        .select({ c: sql<number>`count(*)` })
        .from(table)
        .where(
          and(
            eq(table.athleteId, athleteId),
            eq(table.dataClass, dataClass),
            eq(table.recordStatus, 'active')
          )
        )
        .get()?.c ?? 0
    );

  return {
    matches: countTable(schema.matches),
    sessions: countTable(schema.activitySessions),
    sleep: countTable(schema.sleepRecords),
    recovery: countTable(schema.recoveryRecords),
    nutrition: countTable(schema.nutritionRecords),
    insights: countTable(schema.insights),
    goals: countTable(schema.athleteGoals),
  };
}

function assertMutableRealAthlete(scope: OnboardingScope, requestedAthleteId?: unknown): void {
  if (typeof requestedAthleteId === 'string' && requestedAthleteId.trim() && requestedAthleteId !== scope.athleteId) {
    throw new AuthorizationAppError('Cross-athlete profile modification is not permitted.');
  }
  if (scope.dataClass !== 'REAL') {
    throw new ValidationAppError('Switch to Real Athlete Mode before modifying personal onboarding settings.');
  }
}

function resolvePrimaryPriorityGoalCategory(priorities: string[]) {
  const first = priorities[0];
  const match = DEVELOPMENT_PRIORITIES.find((p) => p.value === first);
  return match?.goalCategory ?? 'overall';
}

export function getOnboardingStateForScope(
  scope: OnboardingScope,
  deps?: OnboardingDeps
): OnboardingStateDTO {
  const { db } = resolvePair(deps);
  const athlete =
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
      .get() ?? null;

  const profile = toAthleteProfileView(athlete);
  const counts = athlete
    ? queryActivityCounts(db, athlete.id, scope.dataClass)
    : { matches: 0, sessions: 0, sleep: 0, recovery: 0, nutrition: 0, insights: 0, goals: 0 };

  return {
    profile,
    isDemoMode: scope.dataClass === 'DEMO',
    missingRequiredFields: getMissingRequiredProfileFields(profile),
    counts,
  };
}

export function saveOnboardingStepForScope(
  scope: OnboardingScope,
  rawInput: unknown,
  deps?: OnboardingDeps
): OnboardingStateDTO {
  const elapsed = startDurationTimer();
  const bodyObj = typeof rawInput === 'object' && rawInput !== null ? (rawInput as Record<string, unknown>) : {};
  assertMutableRealAthlete(scope, bodyObj.athleteId);

  const parsed = validateOnboardingStepInput(rawInput);
  if (!parsed.success) {
    throw new ValidationAppError(parsed.error, parsed.fieldErrors);
  }

  const { db, sqlite } = resolvePair(deps);
  const { step, currentStep, data } = parsed.data;
  const hasField = (k: keyof typeof data) => Object.prototype.hasOwnProperty.call(data, k);

  runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.athletes)
      .where(eq(schema.athletes.id, scope.athleteId))
      .get();

    if (existing && existing.dataClass !== scope.dataClass) {
      throw new ConflictAppError(
        `Isolation error: athlete ${scope.athleteId} has data_class '${existing.dataClass}', expected '${scope.dataClass}'.`
      );
    }

    const nowIso = new Date().toISOString();
    const nextStep = Math.min(6, Math.max(1, currentStep ?? step));

    if (!existing) {
      db.insert(schema.athletes)
        .values({
          id: scope.athleteId,
          userId: scope.userId ?? null,
          name: data.name?.trim() || '',
          dateOfBirth: data.dateOfBirth ?? null,
          country: data.country ?? null,
          city: data.city ?? null,
          primarySport: data.primarySport ?? 'Cricket',
          playingRole: data.playingRole ?? null,
          battingStyle: data.battingStyle ?? null,
          bowlingStyle: data.bowlingStyle ?? null,
          preferredBattingPosition: data.preferredBattingPosition ?? null,
          primaryFormatsJson: JSON.stringify(data.primaryFormats ?? []),
          heightCm: data.heightCm ?? null,
          weightKg: data.weightKg ?? null,
          experienceLevel: data.experienceLevel ?? null,
          teamOrAcademy: data.teamOrAcademy ?? null,
          yearsExperience: data.yearsExperience ?? null,
          trainingEnvironment: data.trainingEnvironment ?? null,
          developmentPrioritiesJson: JSON.stringify(data.developmentPriorities ?? []),
          primaryGoalTitle: data.primaryGoalTitle ?? null,
          primaryGoalTargetDate: data.primaryGoalTargetDate ?? null,
          primaryGoalSummary: data.primaryGoalSummary ?? null,
          cricketSessionsPerWeek: data.cricketSessionsPerWeek ?? null,
          physicalSessionsPerWeek: data.physicalSessionsPerWeek ?? null,
          avgSleepHours: data.avgSleepHours ?? null,
          preferredTrainingDaysJson: JSON.stringify(data.preferredTrainingDays ?? []),
          trainingAvailability: data.trainingAvailability ?? null,
          trainingLimitationNote: data.trainingLimitationNote ?? null,
          onboardingStatus: 'in_progress',
          onboardingStep: nextStep,
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
      return;
    }

    const preserveCompleted = existing.onboardingStatus === 'completed';

    db.update(schema.athletes)
      .set({
        name: hasField('name') && data.name?.trim() ? data.name.trim() : existing.name,
        dateOfBirth: hasField('dateOfBirth') ? (data.dateOfBirth ?? null) : existing.dateOfBirth,
        country: hasField('country') ? (data.country ?? null) : existing.country,
        city: hasField('city') ? (data.city ?? null) : existing.city,
        primarySport: hasField('primarySport') ? (data.primarySport ?? 'Cricket') : existing.primarySport,
        playingRole: hasField('playingRole') ? (data.playingRole ?? null) : existing.playingRole,
        battingStyle: hasField('battingStyle') ? (data.battingStyle ?? null) : existing.battingStyle,
        bowlingStyle: hasField('bowlingStyle') ? (data.bowlingStyle ?? null) : existing.bowlingStyle,
        preferredBattingPosition: hasField('preferredBattingPosition')
          ? (data.preferredBattingPosition ?? null)
          : existing.preferredBattingPosition,
        primaryFormatsJson: hasField('primaryFormats')
          ? JSON.stringify(data.primaryFormats ?? [])
          : existing.primaryFormatsJson,
        heightCm: hasField('heightCm') ? (data.heightCm ?? null) : existing.heightCm,
        weightKg: hasField('weightKg') ? (data.weightKg ?? null) : existing.weightKg,
        experienceLevel: hasField('experienceLevel') ? (data.experienceLevel ?? null) : existing.experienceLevel,
        teamOrAcademy: hasField('teamOrAcademy') ? (data.teamOrAcademy ?? null) : existing.teamOrAcademy,
        yearsExperience: hasField('yearsExperience') ? (data.yearsExperience ?? null) : existing.yearsExperience,
        trainingEnvironment: hasField('trainingEnvironment')
          ? (data.trainingEnvironment ?? null)
          : existing.trainingEnvironment,
        developmentPrioritiesJson: hasField('developmentPriorities')
          ? JSON.stringify(data.developmentPriorities ?? [])
          : existing.developmentPrioritiesJson,
        primaryGoalTitle: hasField('primaryGoalTitle') ? (data.primaryGoalTitle ?? null) : existing.primaryGoalTitle,
        primaryGoalTargetDate: hasField('primaryGoalTargetDate')
          ? (data.primaryGoalTargetDate ?? null)
          : existing.primaryGoalTargetDate,
        primaryGoalSummary: hasField('primaryGoalSummary')
          ? (data.primaryGoalSummary ?? null)
          : existing.primaryGoalSummary,
        cricketSessionsPerWeek: hasField('cricketSessionsPerWeek')
          ? (data.cricketSessionsPerWeek ?? null)
          : existing.cricketSessionsPerWeek,
        physicalSessionsPerWeek: hasField('physicalSessionsPerWeek')
          ? (data.physicalSessionsPerWeek ?? null)
          : existing.physicalSessionsPerWeek,
        avgSleepHours: hasField('avgSleepHours') ? (data.avgSleepHours ?? null) : existing.avgSleepHours,
        preferredTrainingDaysJson: hasField('preferredTrainingDays')
          ? JSON.stringify(data.preferredTrainingDays ?? [])
          : existing.preferredTrainingDaysJson,
        trainingAvailability: hasField('trainingAvailability')
          ? (data.trainingAvailability ?? null)
          : existing.trainingAvailability,
        trainingLimitationNote: hasField('trainingLimitationNote')
          ? (data.trainingLimitationNote ?? null)
          : existing.trainingLimitationNote,
        onboardingStatus: preserveCompleted ? 'completed' : 'in_progress',
        onboardingStep: preserveCompleted ? 6 : nextStep,
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, 'REAL')))
      .run();
  });

  logger.info('onboarding.step_saved', 'Saved onboarding draft step cleanly', {
    durationMs: elapsed(),
    context: { athleteId: scope.athleteId, step },
  });

  return getOnboardingStateForScope(scope, deps);
}

export function completeOnboardingForScope(
  scope: OnboardingScope,
  rawInput: unknown,
  deps?: OnboardingDeps
): OnboardingStateDTO {
  const elapsed = startDurationTimer();
  const payload = typeof rawInput === 'object' && rawInput !== null ? (rawInput as Record<string, unknown>) : {};
  assertMutableRealAthlete(scope, payload.athleteId);

  const { db, sqlite } = resolvePair(deps);

  const state = runWriteTransaction(sqlite, () => {
    const existing = db
      .select()
      .from(schema.athletes)
      .where(eq(schema.athletes.id, scope.athleteId))
      .get();

    if (existing && existing.dataClass !== scope.dataClass) {
      throw new ConflictAppError(
        `Isolation error: athlete ${scope.athleteId} has data_class '${existing.dataClass}', expected '${scope.dataClass}'.`
      );
    }

    const mergedCandidate = {
      name: payload.name !== undefined ? payload.name : existing?.name ?? '',
      dateOfBirth: payload.dateOfBirth !== undefined ? payload.dateOfBirth : existing?.dateOfBirth ?? null,
      country: payload.country !== undefined ? payload.country : existing?.country ?? null,
      city: payload.city !== undefined ? payload.city : existing?.city ?? null,
      primarySport: payload.primarySport !== undefined ? payload.primarySport : existing?.primarySport ?? 'Cricket',
      playingRole: payload.playingRole !== undefined ? payload.playingRole : existing?.playingRole ?? null,
      battingStyle: payload.battingStyle !== undefined ? payload.battingStyle : existing?.battingStyle ?? null,
      bowlingStyle: payload.bowlingStyle !== undefined ? payload.bowlingStyle : existing?.bowlingStyle ?? null,
      preferredBattingPosition:
        payload.preferredBattingPosition !== undefined
          ? payload.preferredBattingPosition
          : existing?.preferredBattingPosition ?? null,
      primaryFormats:
        payload.primaryFormats !== undefined
          ? payload.primaryFormats
          : parseJsonStringArray(existing?.primaryFormatsJson),
      heightCm: payload.heightCm !== undefined ? payload.heightCm : existing?.heightCm ?? null,
      weightKg: payload.weightKg !== undefined ? payload.weightKg : existing?.weightKg ?? null,
      experienceLevel:
        payload.experienceLevel !== undefined ? payload.experienceLevel : existing?.experienceLevel ?? null,
      teamOrAcademy: payload.teamOrAcademy !== undefined ? payload.teamOrAcademy : existing?.teamOrAcademy ?? null,
      yearsExperience:
        payload.yearsExperience !== undefined ? payload.yearsExperience : existing?.yearsExperience ?? null,
      trainingEnvironment:
        payload.trainingEnvironment !== undefined
          ? payload.trainingEnvironment
          : existing?.trainingEnvironment ?? null,
      developmentPriorities:
        payload.developmentPriorities !== undefined
          ? payload.developmentPriorities
          : parseJsonStringArray(existing?.developmentPrioritiesJson),
      primaryGoalTitle:
        payload.primaryGoalTitle !== undefined ? payload.primaryGoalTitle : existing?.primaryGoalTitle ?? null,
      primaryGoalTargetDate:
        payload.primaryGoalTargetDate !== undefined
          ? payload.primaryGoalTargetDate
          : existing?.primaryGoalTargetDate ?? null,
      primaryGoalSummary:
        payload.primaryGoalSummary !== undefined ? payload.primaryGoalSummary : existing?.primaryGoalSummary ?? null,
      cricketSessionsPerWeek:
        payload.cricketSessionsPerWeek !== undefined
          ? payload.cricketSessionsPerWeek
          : existing?.cricketSessionsPerWeek ?? null,
      physicalSessionsPerWeek:
        payload.physicalSessionsPerWeek !== undefined
          ? payload.physicalSessionsPerWeek
          : existing?.physicalSessionsPerWeek ?? null,
      avgSleepHours: payload.avgSleepHours !== undefined ? payload.avgSleepHours : existing?.avgSleepHours ?? null,
      preferredTrainingDays:
        payload.preferredTrainingDays !== undefined
          ? payload.preferredTrainingDays
          : parseJsonStringArray(existing?.preferredTrainingDaysJson),
      trainingAvailability:
        payload.trainingAvailability !== undefined
          ? payload.trainingAvailability
          : existing?.trainingAvailability ?? null,
      trainingLimitationNote:
        payload.trainingLimitationNote !== undefined
          ? payload.trainingLimitationNote
          : existing?.trainingLimitationNote ?? null,
    };

    const validated = validateCompleteOnboardingInput(mergedCandidate);
    if (!validated.success) {
      throw new ValidationAppError(validated.error, validated.fieldErrors);
    }

    const v = validated.data;
    const nowIso = new Date().toISOString();
    const todayIso = nowIso.slice(0, 10);
    const completedAt = existing?.onboardingCompletedAt ?? nowIso;

    if (!existing) {
      db.insert(schema.athletes)
        .values({
          id: scope.athleteId,
          userId: scope.userId ?? null,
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
          onboardingStatus: 'completed',
          onboardingStep: 6,
          onboardingCompletedAt: completedAt,
          dataClass: 'REAL',
          source: 'manual',
          recordStatus: 'active',
          recordedAt: nowIso,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();
    } else {
      const upd = db
        .update(schema.athletes)
        .set({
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
          onboardingStatus: 'completed',
          onboardingStep: 6,
          onboardingCompletedAt: completedAt,
          updatedAt: nowIso,
        })
        .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, 'REAL')))
        .run();

      if (upd.changes !== 1) {
        throw new DatabaseAppError('Failed to finalize athlete onboarding profile.');
      }
    }

    // Keep user display name aligned with saved athlete name without altering credentials
    db.update(schema.users)
      .set({ name: v.name, updatedAt: nowIso })
      .where(eq(schema.users.athleteId, scope.athleteId))
      .run();

    // Idempotently mirror stated primary goal into athlete_goals WITHOUT inventing numeric targets
    if (v.primaryGoalTitle) {
      const category = resolvePrimaryPriorityGoalCategory(v.developmentPriorities ?? []);
      const catDef =
        GOAL_CATEGORY_DEFINITIONS.find((d) => d.value === category) ?? GOAL_CATEGORY_DEFINITIONS[0];
      const existingOnboardingGoal = db
        .select()
        .from(schema.athleteGoals)
        .where(
          and(
            eq(schema.athleteGoals.athleteId, scope.athleteId),
            eq(schema.athleteGoals.dataClass, 'REAL'),
            eq(schema.athleteGoals.externalId, 'onboarding-primary-goal'),
            eq(schema.athleteGoals.recordStatus, 'active')
          )
        )
        .get();

      if (!existingOnboardingGoal) {
        db.insert(schema.athleteGoals)
          .values({
            id: crypto.randomUUID(),
            athleteId: scope.athleteId,
            date: todayIso,
            startDate: todayIso,
            title: v.primaryGoalTitle,
            description: v.primaryGoalSummary ?? null,
            domain: category,
            category,
            targetMetric: catDef.defaultMetric,
            unit: catDef.defaultUnit,
            baselineValue: null,
            targetValue: null,
            currentValue: null,
            targetDate: v.primaryGoalTargetDate ?? null,
            goalStatus: 'active',
            progressStatus: 'not_started',
            priority: 'high',
            improvementDirection: 'qualitative',
            isNumeric: false,
            dataSourceLabel: 'Onboarding primary goal',
            relevantMetricsJson: JSON.stringify(catDef.defaultRelevantMetrics),
            dataClass: 'REAL',
            source: 'manual',
            externalId: 'onboarding-primary-goal',
            recordStatus: 'active',
            recordedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      } else {
        db.update(schema.athleteGoals)
          .set({
            title: v.primaryGoalTitle,
            description: v.primaryGoalSummary ?? null,
            domain: category,
            category,
            targetMetric: catDef.defaultMetric,
            unit: catDef.defaultUnit,
            targetDate: v.primaryGoalTargetDate ?? null,
            priority: 'high',
            dataSourceLabel: 'Onboarding primary goal',
            relevantMetricsJson: JSON.stringify(catDef.defaultRelevantMetrics),
            updatedAt: nowIso,
          })
          .where(eq(schema.athleteGoals.id, existingOnboardingGoal.id))
          .run();
      }
    }

    return getOnboardingStateForScope(scope, { db, sqlite });
  });

  logger.info('onboarding.completed', 'Completed athlete onboarding cleanly', {
    durationMs: elapsed(),
    context: {
      athleteId: scope.athleteId,
      playingRole: state.profile.playingRole,
      experienceLevel: state.profile.experienceLevel,
    },
  });

  return state;
}

export function dismissGuidanceForScope(
  scope: OnboardingScope,
  deps?: OnboardingDeps
): OnboardingStateDTO {
  const { db, sqlite } = resolvePair(deps);
  if (scope.dataClass !== 'REAL') {
    return getOnboardingStateForScope(scope, deps);
  }
  const nowIso = new Date().toISOString();
  runWriteTransaction(sqlite, () => {
    db.update(schema.athletes)
      .set({ guidanceDismissed: 1, updatedAt: nowIso })
      .where(and(eq(schema.athletes.id, scope.athleteId), eq(schema.athletes.dataClass, 'REAL')))
      .run();
  });
  return getOnboardingStateForScope(scope, deps);
}
