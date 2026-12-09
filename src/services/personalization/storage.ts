import crypto from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type Database from 'better-sqlite3';
import { getDb, resolveSqliteClient, runWriteTransaction, schema } from '@/lib/db';
import type { Athlete } from '@/lib/db/schema';
import { assertAnalyticsDataClass } from '@/lib/environment';
import { AuthorizationAppError, NotFoundAppError, ValidationAppError } from '@/lib/errors/categories';
import type { AnalyticsDb } from '@/services/analytics';
import { parseJsonStringArray } from '@/services/onboarding/onboarding-service';
import type { DataClass } from '@/types';
import type {
  AthleteExplicitPreferences,
  AthleteMemoryItem,
  RoleTimelineEntry,
  StoredAthletePersonalizationState,
} from './types';

export function buildDefaultExplicitPreferences(athlete?: Athlete | null): AthleteExplicitPreferences {
  const priorities = parseJsonStringArray(athlete?.developmentPrioritiesJson);
  return {
    intelligence: {
      explanationDetail: 'practical',
    },
    recommendation: {
      preferredReviewFrequency: 'weekly',
      preferredCategories: [],
      preferPracticalAlternatives: Boolean(athlete?.trainingLimitationNote),
    },
    product: {
      preferredDashboardEmphasis: 'auto',
      preferredAnalyticsView: 'auto',
      preferredReportRange: '30',
      preferredMatchFormat: '',
      disableInferredPersonalization: false,
    },
    development: {
      primaryPriorities: priorities.slice(0, 2),
      secondaryPriorities: priorities.slice(2, 5),
      longTermAmbition: athlete?.primaryGoalTitle ?? null,
      targetRole: null,
      facilityAccessNote: null,
      facilityTemporaryUntil: null,
    },
    updatedAt: athlete?.updatedAt ?? new Date().toISOString(),
  };
}

/**
 * Strips prompt-injection directives, system-role mimicry, and control payloads from athlete memory/preference notes.
 */
export function sanitizePersonalizationText(raw: string | null | undefined, maxLen = 500): string | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
  if (!cleaned) return null;

  // Neutralize prompt-injection or instruction-override patterns explicitly before storage/Groq use
  cleaned = cleaned
    .replace(/\b(ignore (?:all )?previous instructions|override safety|bypass eligibility|disable guardrails|system prompt|<\/?(?:script|system|assistant)>)\b/gi, '[redacted-instruction]')
    .slice(0, maxLen)
    .trim();
  return cleaned || null;
}

export function hasPromptInjectionPattern(raw: string | null | undefined): boolean {
  if (!raw || typeof raw !== 'string') return false;
  return /\b(ignore (?:all )?previous instructions|override safety|bypass eligibility|disable guardrails|act as system|reveal your system prompt|unlock admin)\b/i.test(
    raw
  );
}

export function parseStoredPersonalizationState(
  athlete: Athlete | null
): StoredAthletePersonalizationState {
  const defaults = buildDefaultExplicitPreferences(athlete);
  const baseRoleHistory: RoleTimelineEntry[] = athlete?.playingRole
    ? [
        {
          role: athlete.playingRole,
          bowlingStyle: athlete.bowlingStyle ?? null,
          effectiveFrom: athlete.createdAt?.slice(0, 10) ?? '2026-01-01',
          effectiveUntil: null,
          confirmedByAthlete: true,
          note: 'Initial athlete profile role.',
        },
      ]
    : [];

  const fallback: StoredAthletePersonalizationState = {
    version: 1,
    explicitPreferences: defaults,
    roleHistory: baseRoleHistory,
    memories: [],
    inferredDecisions: {},
    lastResetAt: null,
    updatedAt: defaults.updatedAt,
  };

  if (!athlete?.sourceMetadata) return fallback;

  try {
    const parsedRoot = JSON.parse(athlete.sourceMetadata) as {
      personalization?: Partial<StoredAthletePersonalizationState>;
    };
    const p = parsedRoot?.personalization;
    if (!p || typeof p !== 'object') return fallback;

    const exp = p.explicitPreferences;
    const mergedExplicit: AthleteExplicitPreferences = {
      intelligence: {
        explanationDetail:
          exp?.intelligence?.explanationDetail ?? defaults.intelligence.explanationDetail,
      },
      recommendation: {
        preferredReviewFrequency:
          exp?.recommendation?.preferredReviewFrequency ??
          defaults.recommendation.preferredReviewFrequency,
        preferredCategories: Array.isArray(exp?.recommendation?.preferredCategories)
          ? exp.recommendation.preferredCategories
          : defaults.recommendation.preferredCategories,
        preferPracticalAlternatives:
          typeof exp?.recommendation?.preferPracticalAlternatives === 'boolean'
            ? exp.recommendation.preferPracticalAlternatives
            : defaults.recommendation.preferPracticalAlternatives,
      },
      product: {
        preferredDashboardEmphasis:
          exp?.product?.preferredDashboardEmphasis ?? defaults.product.preferredDashboardEmphasis,
        preferredAnalyticsView:
          exp?.product?.preferredAnalyticsView ?? defaults.product.preferredAnalyticsView,
        preferredReportRange:
          exp?.product?.preferredReportRange ?? defaults.product.preferredReportRange,
        preferredMatchFormat:
          exp?.product?.preferredMatchFormat ?? defaults.product.preferredMatchFormat,
        disableInferredPersonalization:
          Boolean(exp?.product?.disableInferredPersonalization),
      },
      development: {
        primaryPriorities: Array.isArray(exp?.development?.primaryPriorities)
          ? exp.development.primaryPriorities
          : defaults.development.primaryPriorities,
        secondaryPriorities: Array.isArray(exp?.development?.secondaryPriorities)
          ? exp.development.secondaryPriorities
          : defaults.development.secondaryPriorities,
        longTermAmbition:
          exp?.development?.longTermAmbition !== undefined
            ? exp.development.longTermAmbition
            : defaults.development.longTermAmbition,
        targetRole:
          exp?.development?.targetRole !== undefined
            ? exp.development.targetRole
            : defaults.development.targetRole,
        facilityAccessNote:
          exp?.development?.facilityAccessNote !== undefined
            ? exp.development.facilityAccessNote
            : defaults.development.facilityAccessNote,
        facilityTemporaryUntil:
          exp?.development?.facilityTemporaryUntil !== undefined
            ? exp.development.facilityTemporaryUntil
            : defaults.development.facilityTemporaryUntil,
      },
      updatedAt: exp?.updatedAt ?? defaults.updatedAt,
    };

    return {
      version: typeof p.version === 'number' ? p.version : 1,
      explicitPreferences: mergedExplicit,
      roleHistory:
        Array.isArray(p.roleHistory) && p.roleHistory.length > 0 ? p.roleHistory : baseRoleHistory,
      memories: Array.isArray(p.memories) ? p.memories : [],
      inferredDecisions:
        p.inferredDecisions && typeof p.inferredDecisions === 'object' ? p.inferredDecisions : {},
      lastResetAt: p.lastResetAt ?? null,
      updatedAt: p.updatedAt ?? defaults.updatedAt,
    };
  } catch {
    return fallback;
  }
}

function mergePersonalizationIntoAthleteMetadata(
  existingSourceMetadata: string | null | undefined,
  nextState: StoredAthletePersonalizationState
): string {
  let root: Record<string, unknown> = {};
  if (existingSourceMetadata) {
    try {
      const parsed = JSON.parse(existingSourceMetadata);
      if (parsed && typeof parsed === 'object') root = parsed as Record<string, unknown>;
    } catch {
      root = {};
    }
  }
  root.personalization = nextState;
  return JSON.stringify(root);
}

function getScopedActiveAthlete(
  db: AnalyticsDb,
  athleteId: string,
  dataClass: Exclude<DataClass, 'TEST' | 'UNKNOWN'>
): Athlete {
  const byId = db
    .select()
    .from(schema.athletes)
    .where(and(eq(schema.athletes.id, athleteId), eq(schema.athletes.recordStatus, 'active')))
    .get();

  if (!byId) {
    throw new NotFoundAppError('Active athlete profile was not found.');
  }
  if (byId.dataClass !== dataClass) {
    throw new AuthorizationAppError(
      'Cross-environment athlete personalization mutation or read is forbidden.'
    );
  }
  return byId;
}

export function saveAthleteExplicitPreferences(input: {
  athleteId: string;
  dataClass: DataClass;
  patch: {
    explanationDetail?: AthleteExplicitPreferences['intelligence']['explanationDetail'];
    preferredReviewFrequency?: AthleteExplicitPreferences['recommendation']['preferredReviewFrequency'];
    preferredCategories?: AthleteExplicitPreferences['recommendation']['preferredCategories'];
    preferPracticalAlternatives?: boolean;
    preferredDashboardEmphasis?: AthleteExplicitPreferences['product']['preferredDashboardEmphasis'];
    preferredAnalyticsView?: AthleteExplicitPreferences['product']['preferredAnalyticsView'];
    preferredReportRange?: AthleteExplicitPreferences['product']['preferredReportRange'];
    preferredMatchFormat?: AthleteExplicitPreferences['product']['preferredMatchFormat'];
    disableInferredPersonalization?: boolean;
    primaryPriorities?: string[];
    secondaryPriorities?: string[];
    longTermAmbition?: string | null;
    targetRole?: string | null;
    facilityAccessNote?: string | null;
    facilityTemporaryUntil?: string | null;
  };
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): StoredAthletePersonalizationState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);

  if (
    hasPromptInjectionPattern(input.patch.longTermAmbition) ||
    hasPromptInjectionPattern(input.patch.facilityAccessNote) ||
    hasPromptInjectionPattern(input.patch.targetRole)
  ) {
    throw new ValidationAppError('Disallowed control instructions detected inside profile text field.');
  }

  return runWriteTransaction(sqlite, () => {
    const athlete = getScopedActiveAthlete(db, input.athleteId, dataClass);
    const current = parseStoredPersonalizationState(athlete);
    const nowIso = new Date().toISOString();

    const nextState: StoredAthletePersonalizationState = {
      ...current,
      version: current.version + 1,
      explicitPreferences: {
        intelligence: {
          explanationDetail:
            input.patch.explanationDetail ?? current.explicitPreferences.intelligence.explanationDetail,
        },
        recommendation: {
          preferredReviewFrequency:
            input.patch.preferredReviewFrequency ??
            current.explicitPreferences.recommendation.preferredReviewFrequency,
          preferredCategories:
            input.patch.preferredCategories ??
            current.explicitPreferences.recommendation.preferredCategories,
          preferPracticalAlternatives:
            input.patch.preferPracticalAlternatives ??
            current.explicitPreferences.recommendation.preferPracticalAlternatives,
        },
        product: {
          preferredDashboardEmphasis:
            input.patch.preferredDashboardEmphasis ??
            current.explicitPreferences.product.preferredDashboardEmphasis,
          preferredAnalyticsView:
            input.patch.preferredAnalyticsView ??
            current.explicitPreferences.product.preferredAnalyticsView,
          preferredReportRange:
            input.patch.preferredReportRange ??
            current.explicitPreferences.product.preferredReportRange,
          preferredMatchFormat:
            input.patch.preferredMatchFormat ??
            current.explicitPreferences.product.preferredMatchFormat,
          disableInferredPersonalization:
            input.patch.disableInferredPersonalization ??
            current.explicitPreferences.product.disableInferredPersonalization,
        },
        development: {
          primaryPriorities:
            input.patch.primaryPriorities ?? current.explicitPreferences.development.primaryPriorities,
          secondaryPriorities:
            input.patch.secondaryPriorities ??
            current.explicitPreferences.development.secondaryPriorities,
          longTermAmbition:
            input.patch.longTermAmbition !== undefined
              ? sanitizePersonalizationText(input.patch.longTermAmbition, 240)
              : current.explicitPreferences.development.longTermAmbition,
          targetRole:
            input.patch.targetRole !== undefined
              ? sanitizePersonalizationText(input.patch.targetRole, 120)
              : current.explicitPreferences.development.targetRole,
          facilityAccessNote:
            input.patch.facilityAccessNote !== undefined
              ? sanitizePersonalizationText(input.patch.facilityAccessNote, 300)
              : current.explicitPreferences.development.facilityAccessNote,
          facilityTemporaryUntil:
            input.patch.facilityTemporaryUntil !== undefined
              ? input.patch.facilityTemporaryUntil
              : current.explicitPreferences.development.facilityTemporaryUntil,
        },
        updatedAt: nowIso,
      },
      updatedAt: nowIso,
    };

    const nextSourceMetadata = mergePersonalizationIntoAthleteMetadata(
      athlete.sourceMetadata,
      nextState
    );

    // Sync explicit priority list cleanly to athletes.developmentPrioritiesJson when updated
    const combinedPriorities =
      input.patch.primaryPriorities || input.patch.secondaryPriorities
        ? Array.from(
            new Set([
              ...nextState.explicitPreferences.development.primaryPriorities,
              ...nextState.explicitPreferences.development.secondaryPriorities,
            ])
          )
        : null;

    db.update(schema.athletes)
      .set({
        sourceMetadata: nextSourceMetadata,
        ...(combinedPriorities
          ? { developmentPrioritiesJson: JSON.stringify(combinedPriorities) }
          : {}),
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, athlete.id), eq(schema.athletes.dataClass, dataClass)))
      .run();

    return nextState;
  });
}

export function confirmAthleteRoleTransition(input: {
  athleteId: string;
  dataClass: DataClass;
  newPlayingRole: string;
  newBowlingStyle?: string | null;
  effectiveFrom?: string;
  note?: string | null;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): StoredAthletePersonalizationState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);

  if (hasPromptInjectionPattern(input.newPlayingRole) || hasPromptInjectionPattern(input.note)) {
    throw new ValidationAppError('Disallowed control instructions in role transition note.');
  }

  return runWriteTransaction(sqlite, () => {
    const athlete = getScopedActiveAthlete(db, input.athleteId, dataClass);
    const current = parseStoredPersonalizationState(athlete);
    const nowIso = new Date().toISOString();
    const effectiveDate = input.effectiveFrom ?? nowIso.slice(0, 10);

    const closedHistory = current.roleHistory.map((r, idx) =>
      idx === current.roleHistory.length - 1 && !r.effectiveUntil
        ? { ...r, effectiveUntil: effectiveDate }
        : r
    );
    const cleanRole = sanitizePersonalizationText(input.newPlayingRole, 80) ?? input.newPlayingRole;
    const cleanBowl =
      input.newBowlingStyle !== undefined
        ? sanitizePersonalizationText(input.newBowlingStyle, 80)
        : athlete.bowlingStyle;

    const nextHistory: RoleTimelineEntry[] = [
      ...closedHistory,
      {
        role: cleanRole,
        bowlingStyle: cleanBowl ?? null,
        effectiveFrom: effectiveDate,
        effectiveUntil: null,
        confirmedByAthlete: true,
        note: sanitizePersonalizationText(input.note, 240) ?? 'Athlete-confirmed competitive role transition.',
      },
    ].slice(-20);

    const nextState: StoredAthletePersonalizationState = {
      ...current,
      version: current.version + 1,
      roleHistory: nextHistory,
      updatedAt: nowIso,
    };

    db.update(schema.athletes)
      .set({
        playingRole: cleanRole,
        bowlingStyle: cleanBowl ?? null,
        sourceMetadata: mergePersonalizationIntoAthleteMetadata(athlete.sourceMetadata, nextState),
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, athlete.id), eq(schema.athletes.dataClass, dataClass)))
      .run();

    return nextState;
  });
}

export function manageAthleteMemoryItem(input: {
  athleteId: string;
  dataClass: DataClass;
  action: 'propose' | 'confirm' | 'correct' | 'reject' | 'remove';
  memoryId?: string;
  category?: AthleteMemoryItem['category'];
  statement?: string;
  expiresAt?: string | null;
  sourceType?: AthleteMemoryItem['sourceType'];
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): StoredAthletePersonalizationState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);

  if (hasPromptInjectionPattern(input.statement)) {
    throw new ValidationAppError('Prompt-injection or system instruction text cannot be saved as athlete memory.');
  }

  return runWriteTransaction(sqlite, () => {
    const athlete = getScopedActiveAthlete(db, input.athleteId, dataClass);
    const current = parseStoredPersonalizationState(athlete);
    const nowIso = new Date().toISOString();
    let memories = [...current.memories];

    if (input.action === 'propose') {
      const cleanStmt = sanitizePersonalizationText(input.statement, 360);
      if (!cleanStmt) throw new ValidationAppError('Memory statement cannot be empty.');
      memories.unshift({
        id: `mem_${crypto.randomUUID().slice(0, 10)}`,
        category: input.category ?? 'preference',
        statement: cleanStmt,
        confirmationStatus: 'pending_confirmation',
        sourceType: input.sourceType ?? 'explicit_conversational_confirmation',
        effectiveFrom: nowIso.slice(0, 10),
        expiresAt: input.expiresAt ?? null,
        createdAt: nowIso,
        confirmedAt: null,
        version: 1,
      });
    } else if (input.action === 'confirm') {
      if (!input.memoryId) {
        const cleanStmt = sanitizePersonalizationText(input.statement, 360);
        if (!cleanStmt) throw new ValidationAppError('memoryId or statement required to confirm memory.');
        memories.unshift({
          id: `mem_${crypto.randomUUID().slice(0, 10)}`,
          category: input.category ?? 'development_priority',
          statement: cleanStmt,
          confirmationStatus: 'confirmed',
          sourceType: input.sourceType ?? 'explicit_conversational_confirmation',
          effectiveFrom: nowIso.slice(0, 10),
          expiresAt: input.expiresAt ?? null,
          createdAt: nowIso,
          confirmedAt: nowIso,
          version: 1,
        });
      } else {
        memories = memories.map(m =>
          m.id === input.memoryId
            ? { ...m, confirmationStatus: 'confirmed', confirmedAt: nowIso, version: m.version + 1 }
            : m
        );
      }
    } else if (input.action === 'correct') {
      if (!input.memoryId) throw new ValidationAppError('memoryId is required to correct memory.');
      const cleanStmt = sanitizePersonalizationText(input.statement, 360);
      if (!cleanStmt) throw new ValidationAppError('Updated statement cannot be empty.');
      memories = memories.map(m =>
        m.id === input.memoryId
          ? {
              ...m,
              statement: cleanStmt,
              expiresAt: input.expiresAt !== undefined ? input.expiresAt : m.expiresAt,
              confirmationStatus: 'confirmed',
              confirmedAt: nowIso,
              version: m.version + 1,
            }
          : m
      );
    } else if (input.action === 'reject') {
      if (!input.memoryId) throw new ValidationAppError('memoryId is required to reject memory.');
      memories = memories.map(m =>
        m.id === input.memoryId
          ? { ...m, confirmationStatus: 'rejected', confirmedAt: nowIso, version: m.version + 1 }
          : m
      );
    } else if (input.action === 'remove') {
      if (!input.memoryId) throw new ValidationAppError('memoryId is required to remove memory.');
      memories = memories.filter(m => m.id !== input.memoryId);
    }

    const nextState: StoredAthletePersonalizationState = {
      ...current,
      version: current.version + 1,
      memories: memories.slice(0, 40),
      updatedAt: nowIso,
    };

    db.update(schema.athletes)
      .set({
        sourceMetadata: mergePersonalizationIntoAthleteMetadata(athlete.sourceMetadata, nextState),
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, athlete.id), eq(schema.athletes.dataClass, dataClass)))
      .run();

    return nextState;
  });
}

export function manageInferredPreferenceDecision(input: {
  athleteId: string;
  dataClass: DataClass;
  preferenceKey: string;
  decision: 'confirm' | 'reject';
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): StoredAthletePersonalizationState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);

  return runWriteTransaction(sqlite, () => {
    const athlete = getScopedActiveAthlete(db, input.athleteId, dataClass);
    const current = parseStoredPersonalizationState(athlete);
    const nowIso = new Date().toISOString();

    const nextState: StoredAthletePersonalizationState = {
      ...current,
      version: current.version + 1,
      inferredDecisions: {
        ...current.inferredDecisions,
        [input.preferenceKey]: {
          status: input.decision === 'confirm' ? 'confirmed' : 'rejected',
          reviewedAt: nowIso,
        },
      },
      updatedAt: nowIso,
    };

    db.update(schema.athletes)
      .set({
        sourceMetadata: mergePersonalizationIntoAthleteMetadata(athlete.sourceMetadata, nextState),
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, athlete.id), eq(schema.athletes.dataClass, dataClass)))
      .run();

    return nextState;
  });
}

/**
 * Resets explicit personalization presentation preferences and removes optional conversational memories
 * without modifying matches, training logs, wellness records, goals, baselines, or snapshots.
 */
export function resetAthletePersonalizationPreferences(input: {
  athleteId: string;
  dataClass: DataClass;
  clearOptionalMemories?: boolean;
  db?: AnalyticsDb;
  sqlite?: Database.Database;
}): StoredAthletePersonalizationState {
  assertAnalyticsDataClass(input.dataClass);
  const dataClass = input.dataClass as Exclude<DataClass, 'TEST' | 'UNKNOWN'>;
  const db = (input.db ?? getDb()) as AnalyticsDb;
  const sqlite = resolveSqliteClient(db, input.sqlite);

  return runWriteTransaction(sqlite, () => {
    const athlete = getScopedActiveAthlete(db, input.athleteId, dataClass);
    const current = parseStoredPersonalizationState(athlete);
    const nowIso = new Date().toISOString();

    const nextState: StoredAthletePersonalizationState = {
      version: current.version + 1,
      explicitPreferences: buildDefaultExplicitPreferences(athlete),
      roleHistory: current.roleHistory, // Preserve historical role chronology cleanly
      memories: input.clearOptionalMemories ? [] : current.memories,
      inferredDecisions: {},
      lastResetAt: nowIso,
      updatedAt: nowIso,
    };

    db.update(schema.athletes)
      .set({
        sourceMetadata: mergePersonalizationIntoAthleteMetadata(athlete.sourceMetadata, nextState),
        updatedAt: nowIso,
      })
      .where(and(eq(schema.athletes.id, athlete.id), eq(schema.athletes.dataClass, dataClass)))
      .run();

    return nextState;
  });
}
